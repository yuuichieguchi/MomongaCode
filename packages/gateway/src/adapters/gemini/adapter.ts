import { SAMPLING_FIELDS, summaryTokenCapFor } from '@momonga/protocol';
import type { AdapterCompactRequest, AdapterCompactResult, AdapterContext, AdapterRequest, AdapterTarget, Capabilities, ReasoningOrigin, StreamEvent, ToolChoiceWire } from '@momonga/protocol';
import { carryRefusalOfRender } from '../../core/unsupported-input.ts';
import { estimatedUsage, tokensForText, wireTokensOf } from '../../core/estimate.ts';
import { resolveToolChoice } from '../../core/tool-choice.ts';
import { NO_USER_DIALECTS, resolveDialect } from '../../dialect/choice.ts';
import { RenderLedger } from '../../dialect/ledger.ts';
import { sendAuthorized } from '../shared/auth.ts';
import { upstreamSseEvents } from '../shared/body-reading.ts';
import { createUpstreamClassifier } from '../shared/classify.ts';
import { summaryOfTerminal, summaryRequestOf } from '../shared/compact.ts';
import { gatewayOutputCeilingOf, watchContent, watchedPostOf } from '../shared/content-idle.ts';
import type { ContentWatch } from '../shared/content-idle.ts';
import { StreamFailure, UpstreamProtocolError } from '../shared/failures.ts';
import { createEndpointPool, routeReportOf } from '../shared/http-client.ts';
import { httpErrorOf, retryAfterHint } from '../shared/http-error.ts';
import { idempotencyHeaderOf } from '../shared/idempotency-header.ts';
import { jsonReplyPathOf, jsonReplyPlanOf } from '../shared/json-reply.ts';
import { ResponseEmitter } from '../shared/response-emitter.ts';
import { GEMINI_KEY_HEADER, GEMINI_MODELS_PATH, GEMINI_PROVIDER_LABEL, GEMINI_STREAM_METHOD } from './constants.ts';
import { GEMINI_ERROR_VOCABULARY, geminiErrorDetail } from './errors.ts';
import { parseGeminiChunk } from './events.ts';
import { buildGeminiBody } from './request.ts';
import type { GeminiRequestBody } from './request.ts';
import { GeminiStreamDriver } from './stream-driver.ts';
import type { GeminiAdapter, GeminiAdapterOptions } from './types.ts';

const GEMINI_TOOL_CHOICE: ToolChoiceWire = { forms: ['single_tool', 'filter'], expressesRequired: true };

export const geminiStreamSubpath = (model: string): string => `/${encodeURIComponent(model)}${GEMINI_STREAM_METHOD}`;

export const createGeminiAdapter = (options: GeminiAdapterOptions): GeminiAdapter => {
  const pool = createEndpointPool({ label: GEMINI_PROVIDER_LABEL, unixPath: GEMINI_MODELS_PATH, urlSuffix: GEMINI_MODELS_PATH }, options.liveness);
  const { health } = options;
  let closing: Promise<void> | undefined;
  let closed = false;

  const headersFor = (key: string | undefined): Record<string, string> => ({
    'content-type': 'application/json',
    accept: 'text/event-stream',
    ...(key === undefined ? {} : { [GEMINI_KEY_HEADER]: key }),
  });

  const dialectOf = (capabilities: Capabilities) => resolveDialect(capabilities.schemaDialect, options.userDialects ?? NO_USER_DIALECTS);

  const planOf = (request: AdapterRequest, target: AdapterTarget, capabilities: Capabilities, origin: ReasoningOrigin) => {
    const ledger = new RenderLedger();
    const jsonReply = jsonReplyPlanOf(request, capabilities);
    const body = buildGeminiBody(
      resolveToolChoice(request, capabilities.allowedTools, target.display, GEMINI_TOOL_CHOICE),
      { maxOutputTokens: capabilities.maxOutputTokens, reasoning: capabilities.reasoning, dialect: dialectOf(capabilities), ledger, jsonReply },
      origin,
    );
    return { ledger, jsonReply, body };
  };

  async function* stream(request: AdapterRequest, ctx: AdapterContext): AsyncGenerator<StreamEvent> {
    if (closed) throw new Error('the gemini adapter is closed');
    const { capabilities } = ctx;
    const { ledger, jsonReply, body } = planOf(request, ctx.target, capabilities, ctx.reasoningOrigin);
    const upstream = new AbortController();
    const signal = AbortSignal.any([ctx.signal, upstream.signal]);
    let watch: ContentWatch | undefined;
    try {
      const endpoint = await options.resolveEndpoint(ctx.target, signal);
      const response = await sendAuthorized(options.authSource(ctx.target), signal, (key) =>
        pool.clientFor(endpoint).post({
          ...routeReportOf(ctx),
          headers: { ...idempotencyHeaderOf(ctx), ...headersFor(key) },
          body: JSON.stringify(body),
          signal,
          subpath: geminiStreamSubpath(request.model),
          ...watchedPostOf(options.liveness),
        }),
      );
      if (response.status !== 200) throw await httpErrorOf(response, options.clock, geminiErrorDetail, GEMINI_ERROR_VOCABULARY);
      const contentWatch = watchContent(options.liveness);
      watch = contentWatch;
      const emitter = new ResponseEmitter({
        clock: options.clock,
        model: request.model,
        request,
        signal: ctx.signal,
        wraps: ledger.wraps,
        nonStrict: ledger.nonStrict,
        narrowings: ledger.narrowings,
        jsonReply: jsonReplyPathOf(jsonReply),
        onOutput: contentWatch.touch,
        outputCeiling: gatewayOutputCeilingOf(capabilities),
        ...retryAfterHint(response, options.clock),
      });
      const driver = new GeminiStreamDriver(emitter, options.clock);
      try {
        for await (const message of upstreamSseEvents(contentWatch.source(response.body))) {
          ctx.signal.throwIfAborted();
          for (const event of await driver.accept(parseGeminiChunk(message.data))) {
            ctx.signal.throwIfAborted();
            yield event;
          }
        }
        for (const event of await driver.end()) {
          ctx.signal.throwIfAborted();
          yield event;
        }
      } catch (error) {
        if (!(error instanceof UpstreamProtocolError) || !driver.hasStarted) throw error;
        for (const event of driver.fail(error)) {
          ctx.signal.throwIfAborted();
          yield event;
        }
      }
    } finally {
      watch?.dispose();
      upstream.abort();
    }
  }

  const renderSummary = (request: AdapterCompactRequest, cap: number, origin: ReasoningOrigin, capabilities: Capabilities): GeminiRequestBody =>
    buildGeminiBody(summaryRequestOf(request, cap, origin), { maxOutputTokens: cap, reasoning: capabilities.reasoning, dialect: dialectOf(capabilities) }, origin);

  const compact = async (request: AdapterCompactRequest, ctx: AdapterContext): Promise<AdapterCompactResult> => {
    const { capabilities } = ctx;
    const cap = request.momonga?.max_summary_tokens ?? summaryTokenCapFor(capabilities);
    const summaryRequest = summaryRequestOf(request, cap, ctx.reasoningOrigin);
    for await (const event of stream(summaryRequest, ctx)) {
      const collected = summaryOfTerminal(event, cap);
      if (collected === undefined) continue;
      const usage = collected.usage ?? estimatedUsage(wireTokensOf(renderSummary(request, cap, ctx.reasoningOrigin, capabilities), capabilities.imageTokens), tokensForText(collected.summary));
      return { summary: collected.summary, usage, usageSource: collected.usage === null ? ('estimated' as const) : ('reported' as const) };
    }
    throw new StreamFailure('upstream_protocol_error', 'model_error', 'the upstream ended without a terminal event');
  };

  const renderCompactWire = (request: AdapterCompactRequest, _target: AdapterTarget, cap: number, origin: ReasoningOrigin, capabilities: Capabilities): Record<string, unknown> =>
    renderSummary(request, cap, origin, capabilities);

  return {
    kind: GEMINI_PROVIDER_LABEL,
    sampling: { renders: SAMPLING_FIELDS },
    relaysClientBody: [],
    capabilities: (target) => options.capabilities(target),
    create: stream,
    compact,
    renderCompactWire,
    toolChoiceWire: () => GEMINI_TOOL_CHOICE,
    carryRefusalOf: (request, target, capabilities, origin) => carryRefusalOfRender(() => planOf(request, target, capabilities, origin)),
    classify: createUpstreamClassifier(GEMINI_PROVIDER_LABEL),
    ...(health === undefined ? {} : { health: (target: AdapterTarget) => health(target) }),
    close: () => {
      closed = true;
      closing ??= pool.close();
      return closing;
    },
  };
};
