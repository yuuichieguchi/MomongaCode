import { EXACT_ERROR_SHAPE, cachedDetailOf, countReplyOf, isUnavailableCapabilities, modelJobRefusal, outputKindOf } from '@momonga/protocol';
import type {
  AdapterContext,
  AdapterCountTokensResult,
  AdapterInputItem,
  AdapterRequest,
  AdapterTarget,
  Capabilities,
  ClassifiedError,
  CountTokensRequest,
  ProviderAdapter,
  StreamEvent,
  ToolChoiceWire,
  Usage,
} from '@momonga/protocol';
import type { Clock } from '@momonga/foundation';
import { unavailableError } from '../../core/unavailable.ts';
import { createUpstreamClassifier } from '../shared/classify.ts';
import { CONTEXT_WINDOW_EXCEEDED, UnsupportedInputError } from '../shared/failures.ts';
import { ResponseEmitter } from '../shared/response-emitter.ts';
import { LocalGuardError } from './supervisor.ts';
import type { LocalGuardSupervisor } from './supervisor.ts';

const LOCAL_GUARD_PROVIDER_LABEL = 'local-guard';
const NO_TOOL_CHOICE: ToolChoiceWire = { forms: [], expressesRequired: false };

export type LocalGuardAdapterOptions = {
  readonly capabilities: (target: AdapterTarget) => Promise<Capabilities>;
  readonly supervisor: LocalGuardSupervisor;
  readonly clock: Clock;
};

const stateTextOf = (input: string | readonly AdapterInputItem[] | null | undefined): string => {
  if (input === undefined || input === null) return '';
  if (typeof input === 'string') return input;
  const parts: string[] = [];
  for (const item of input) {
    if (item.type !== 'message') continue;
    if (typeof item.content === 'string') {
      parts.push(item.content);
      continue;
    }
    for (const part of item.content) {
      if (part.type === 'input_text' || part.type === 'output_text') parts.push(part.text);
    }
  }
  return parts.join('\n');
};

const zeroOutputUsage = (inputTokens: number): Usage => ({
  input_tokens: inputTokens,
  output_tokens: 0,
  total_tokens: inputTokens,
  input_tokens_details: cachedDetailOf(0),
  output_tokens_details: { reasoning_tokens: 0 },
});

export const createLocalGuardAdapter = (options: LocalGuardAdapterOptions): ProviderAdapter => {
  const upstreamClassify = createUpstreamClassifier(LOCAL_GUARD_PROVIDER_LABEL);
  let closed = false;
  let closing: Promise<void> | undefined;

  const classify = (error: unknown): ClassifiedError => {
    if (error instanceof LocalGuardError) {
      const isOverflow = error.code === 'context_length_exceeded';
      return {
        retryable: false,
        error: {
          code: isOverflow ? CONTEXT_WINDOW_EXCEEDED : error.code,
          type: isOverflow ? 'invalid_request' : 'server_error',
          message: error.message,
          param: isOverflow ? 'input' : null,
        },
      };
    }
    return upstreamClassify(error);
  };

  const countTokens = async (request: CountTokensRequest, ctx: AdapterContext): Promise<AdapterCountTokensResult> => {
    if (closed) throw new Error('the local-guard adapter is closed');
    const text = stateTextOf(request.input as string | readonly AdapterInputItem[] | null | undefined);
    const inputTokens = await options.supervisor.countTokens(text, ctx.signal);
    return countReplyOf(inputTokens, 'exact', EXACT_ERROR_SHAPE);
  };

  async function* create(request: AdapterRequest, ctx: AdapterContext): AsyncGenerator<StreamEvent> {
    if (closed) throw new Error('the local-guard adapter is closed');
    const capabilities = ctx.capabilities;
    if (isUnavailableCapabilities(capabilities)) throw unavailableError(capabilities.toolCalling);
    if (request.choices === undefined) {
      throw new UnsupportedInputError('unsupported_request', modelJobRefusal(ctx.target.display, 'session', outputKindOf(capabilities)), 'model');
    }
    const prompt = stateTextOf(request.input);
    const verdict = await options.supervisor.classify(prompt, ctx.signal);
    const emitter = new ResponseEmitter({
      clock: options.clock,
      model: request.model,
      request,
      signal: ctx.signal,
      jsonReply: 'enforced',
    });
    emitter.start();
    emitter.appendText(JSON.stringify({ verdict: verdict.verdict, confidence: verdict.confidence }));
    await emitter.complete(zeroOutputUsage(verdict.inputTokens));
    for (const event of emitter.take()) {
      ctx.signal.throwIfAborted();
      yield event;
    }
  }

  return {
    kind: LOCAL_GUARD_PROVIDER_LABEL,
    sampling: { renders: [] },
    relaysClientBody: [],
    capabilities: (target) => options.capabilities(target),
    countTokens,
    create,
    classify,
    toolChoiceWire: () => NO_TOOL_CHOICE,
    close: () => {
      closed = true;
      closing ??= options.supervisor.close();
      return closing;
    },
  };
};
