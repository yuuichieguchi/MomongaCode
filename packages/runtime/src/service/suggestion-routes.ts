import { SUGGESTION_INSTRUCTION, suggestionLineOf } from '@momonga/protocol';
import type { CallTiming, CreateResponseBody, MomongaResponseExtension, RunEvent, Usage } from '@momonga/protocol';
import type { Run, RunCharge, RuntimeStore, Session } from '@momonga/store';
import { GatewayRequestError } from '../gateway-client.ts';
import type { GatewayChainMember } from '../gateway-client.ts';
import type { Clock, GatewayPort, KeylessStreamPort } from '../ports.ts';
import { spokenTurnsOf, suggestionBodyOf, suggestionInputOf, suggestionOutputTokensOf, suggestionSkipOf, suggestionTranscriptOf } from '../suggestion/request.ts';
import { streamAdmittedKeyless, withAdmission } from '../worker/admitted-request.ts';
import type { BudgetAccount } from '../worker/admitted-request.ts';
import { openSessionsModelUse } from '../model-warnings.ts';
import type { ModelNotices } from '../model-warnings.ts';
import { ownCapabilitiesOf } from '../model-capabilities.ts';
import { readCompactPin } from '../worker/compact-pin.ts';
import { pinnedConversationOf } from '../worker/pins.ts';
import { EXACT_MODEL } from '../worker/exact-model.ts';
import { readRunLimits } from '../worker/limits.ts';
import { billedDetailOf, carriesOutput, terminalResultOf } from '../worker/model-stream.ts';
import type { ModelResult } from '../worker/model-stream.ts';
import type { Handler, RouteRegistrar, RunServiceDefaults } from './app.ts';
import { notFound } from './errors.ts';
import type { RunNotifier } from './notifier.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';
import type { SessionSlotRegistry } from './session-slots.ts';
import { elapsedMsSince } from './timers.ts';
import type { ServiceTimers } from './timers.ts';

export type SuggestionGateway = Pick<GatewayPort, 'countTokens' | 'model' | 'quote'> & KeylessStreamPort;

export type SuggestionRoutesDeps = {
  store: Pick<
    RuntimeStore,
    'getSession' | 'getRun' | 'listRuns' | 'rootSessionId' | 'userShell' | 'inbox' | 'readLatestRunEventBefore' | 'readRunEventsOfTypes' | 'treeSpend' | 'admitModelRequest' | 'chargeEndedRun' | 'warnings'
  >;
  gateway: SuggestionGateway;
  notifier: Pick<RunNotifier, 'subscribe' | 'watchedSessionIds'>;
  modelReasoningNotices: ModelNotices;
  suggestions: SessionSlotRegistry;
  clock: Clock;
  timers: ServiceTimers;
  defaults: RunServiceDefaults;
  maxBodyBytes: number;
  closeSignal: AbortSignal;
};

type SuggestionRequestBody = { runId: string };

type Streamed = { terminal: ModelResult | undefined };

const NO_SUGGESTION = { suggestion: null };

const UNREADABLE_REPLY_CODES: ReadonlySet<string> = new Set(['unexpected_content_type', 'invalid_response']);

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const isAbortBy = (error: unknown, signal: AbortSignal): boolean => signal.aborted && (error === signal.reason || (error instanceof Error && error.cause === signal.reason));

const recordedBodyOf = (event: Extract<RunEvent, { type: 'model.requested' }>): CreateResponseBody => {
  const { body } = event;
  if (typeof body !== 'object' || body === null || typeof (body as { model?: unknown }).model !== 'string') throw new TypeError(`the model request ${event.seq} carries no recorded body`);
  return body as CreateResponseBody;
};

export const registerSuggestionRoutes = (route: RouteRegistrar, deps: SuggestionRoutesDeps): void => {
  const { store, gateway, notifier, suggestions } = deps;

  const spokenEventsOf = (session: Session, asked: Run): RunEvent[] => {
    const runs = store.listRuns(session.id);
    const askedIndex = runs.findIndex((candidate) => candidate.id === asked.id);
    if (askedIndex === -1) throw new TypeError(`run ${asked.id} is not listed among the runs of session ${session.id}`);
    return runs
      .slice(0, askedIndex + 1)
      .filter((candidate) => readCompactPin(candidate.pins) === undefined)
      .flatMap((candidate) => {
        const events = store.readRunEventsOfTypes(candidate.id, ['user.message', 'model.responded']);
        return candidate.id === asked.id ? events.filter((event) => event.seq <= asked.lastSeq) : events;
      });
  };

  const answeringMemberOf = async (model: string, target: string | undefined, signal: AbortSignal): Promise<GatewayChainMember> => {
    if (target === undefined) throw new TypeError(`the last model response for ${model} names no model that answered`);
    const listed = await gateway.model(model, { signal });
    const member = listed.chain.find((candidate) => candidate.model === target);
    if (member === undefined) throw new TypeError(`the listing of ${model} carries no chain member for the model that answered, ${target}`);
    return member;
  };

  const suggest = async (session: Session, run: Run, signal: AbortSignal): Promise<string | null> => {
    const skip = suggestionSkipOf({
      runStatus: run.status,
      compaction: readCompactPin(run.pins) !== undefined,
      mode: session.permissionMode,
      queued: store.inbox.list(session.id).length,
      activeRun: store.userShell.runActive(session.id),
      rootSession: store.rootSessionId(session.id) === session.id,
      conversation: pinnedConversationOf(store, run.id),
    });
    if (skip !== undefined) return null;
    const requested = store.readLatestRunEventBefore(run.id, 'model.requested', run.lastSeq + 1);
    const responded = store.readLatestRunEventBefore(run.id, 'model.responded', run.lastSeq + 1);
    if (requested === undefined || responded === undefined) return null;
    const recorded = recordedBodyOf(requested);
    const member = await answeringMemberOf(recorded.model, responded.target, signal);
    const transcript = suggestionTranscriptOf(spokenTurnsOf(spokenEventsOf(session, run)));
    if (transcript === undefined) return null;
    const model = recorded.model;
    const memberCapabilities = ownCapabilitiesOf(member.capabilities, model);
    const outputCap = suggestionOutputTokensOf(memberCapabilities);
    const counted = await gateway.countTokens({ model, input: suggestionInputOf(transcript), instructions: SUGGESTION_INSTRUCTION, momonga: { ...EXACT_MODEL } }, { signal });
    const limits = readRunLimits(run.limits, deps.defaults.limits);
    const account: BudgetAccount = {
      limits: { maxTotalTokens: limits.maxTotalTokens, ...(limits.maxCostNano === undefined ? {} : { maxCostNano: limits.maxCostNano }) },
      quote: (model) => gateway.quote(model, { signal }),
      spend: () => store.treeSpend(run.id),
      ledger: { admitModelRequest: (ask) => store.admitModelRequest({ runId: run.id, settled: true }, ask) },
      tail: Promise.resolve(),
    };
    let charge: RunCharge | undefined;
    const sent = await withAdmission(
      account,
      { model, size: { inputTokens: counted.input_tokens, marginTokens: counted.error_bound, maxOutputTokens: outputCap, outputFloor: outputCap } },
      async ({ admitted, proof }): Promise<Streamed | undefined> => {
        if (store.userShell.runActive(session.id)) return undefined;
        const runStarted = new AbortController();
        const unwatch = notifier.subscribe(() => {
          if (store.userShell.runActive(session.id)) runStarted.abort(new Error(`a run of session ${session.id} started, so the suggestion is no longer wanted`));
        });
        const callSignal = AbortSignal.any([signal, runStarted.signal]);
        const startedAt = deps.timers.monotonicMs();
        const body = suggestionBodyOf({ model, runId: run.id, transcript, capabilities: memberCapabilities, sampling: member.sampling, admitted });
        const events = streamAdmittedKeyless(
          gateway,
          proof,
          body,
          { deadlineAt: deps.clock.now() + deps.defaults.runTimeoutMs, signal: callSignal, role: 'suggestion', runId: run.id, sessionId: session.id },
          openSessionsModelUse({ store, notices: deps.modelReasoningNotices }, () => [store.rootSessionId(run.sessionId)], () => notifier.watchedSessionIds()),
        )[Symbol.asyncIterator]();
        let next = events.next();
        let terminal: ModelResult | undefined;
        let firstEventMs: number | undefined;
        try {
          for (let result = await next; result.done !== true; result = await next) {
            const event = result.value;
            if (firstEventMs === undefined && carriesOutput(event)) firstEventMs = elapsedMsSince(deps.timers, startedAt);
            terminal = terminalResultOf(event) ?? terminal;
            if ((event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') && event.response.usage !== null) {
              const usage: Usage = event.response.usage;
              const extension: MomongaResponseExtension | undefined = event.response.momonga;
              const timing: CallTiming = { ...(firstEventMs === undefined ? {} : { firstEventMs }), durationMs: elapsedMsSince(deps.timers, startedAt) };
              charge = {
                runId: run.id,
                charged: {
                  type: 'usage.charged',
                  purpose: 'suggestion',
                  inputTokens: usage.input_tokens,
                  outputTokens: usage.output_tokens,
                  totalTokens: usage.total_tokens,
                  ...billedDetailOf(usage, extension, timing, event.response.id),
                },
              };
            }
            next = events.next();
          }
        } catch (error) {
          if (isAbortBy(error, runStarted.signal)) return undefined;
          throw error;
        } finally {
          unwatch();
          if (charge !== undefined) store.chargeEndedRun(charge);
        }
        return { terminal };
      },
    );
    if (sent.kind !== 'sent' || sent.value === undefined) return null;
    const { terminal } = sent.value;
    if (terminal === undefined || terminal.kind === 'failed') return null;
    return suggestionLineOf(terminal.response.output) ?? null;
  };

  const ask: Handler = async (context) => {
    const sessionId = context.req.param('id') ?? '';
    const session = store.getSession(sessionId);
    if (session === undefined) throw notFound(`session ${sessionId} does not exist`);
    const body = validateBody<SuggestionRequestBody>('SuggestionRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const run = store.getRun(body.runId);
    if (run === undefined || run.sessionId !== session.id) throw notFound(`run ${body.runId} of session ${session.id} does not exist`);
    const slot = suggestions.start(session.id);
    if (slot === undefined) return json(NO_SUGGESTION);
    const signal = AbortSignal.any([slot, context.req.raw.signal, deps.closeSignal]);
    try {
      return json({ suggestion: await suggest(session, run, signal) });
    } catch (error) {
      if (isAbortBy(error, signal) || (error instanceof GatewayRequestError && !UNREADABLE_REPLY_CODES.has(error.code))) return json(NO_SUGGESTION);
      throw error;
    } finally {
      suggestions.finish(session.id);
    }
  };

  route('/v1/sessions/:id/suggestion', { POST: ask }, { person: ['POST'] });
};
