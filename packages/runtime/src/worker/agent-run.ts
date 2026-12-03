import type { ContentBlock } from '@agentclientprotocol/sdk';
import { ABORT_SETTLE_LIMIT_MS, Deadline, canonicalJson, isRecord, sha256Hex } from '@momonga/foundation';
import { SIGN_IN_REQUIRED_CODE, UNPRICED_CODE_TEXT, agentChoicesOf, agentStateFactOf, closeOpenAgentCalls, sessionFenceOf, userMessageContent } from '@momonga/protocol';
import type { ImageAttachment, MessageAttachment, PeerSenderMetadata, RunEvent, RunEventPayload, StopReason } from '@momonga/protocol';
import type { Claim, Run, RunError } from '@momonga/store';
import type { HeldSession } from './known.ts';
import type { AgentAnswer, AgentCallStart, AgentError } from '../acp-agent/connection.ts';
import { SIGNED_OUT_CODE } from '../acp-agent/calls.ts';
import type { AgentLive, AgentOpened, AgentSessionOpening, AgentTurn, TurnEvent } from '../acp-agent/sessions.ts';
import {
  AGENT_FAILURE_CODE,
  AGENT_INTERRUPTED_CODE,
  AGENT_PROGRAMS_UNAVAILABLE,
  AGENT_TURN_INTERRUPTED,
  AGENT_TURN_INTERRUPTED_WITH_APPROVAL,
} from '../acp-agent/texts.ts';
import { mapAgentUpdate } from '../acp-agent/updates.ts';
import type { AgentUpdateEffect } from '../acp-agent/updates.ts';
import { MODEL_NOT_FOUND_CODE } from '../gateway-client.ts';
import { imageInputUnsupportedText } from '../model-capabilities.ts';
import { reapTimingOf } from '../process/reap-timing.ts';
import { signalUntil } from '../memory/deadline-signal.ts';
import type { ClaimControl } from './claim-control.ts';
import type { Terminals } from './claim-context.ts';
import { CancelRequestedError, LeaseLostError, ShutdownError, describeError } from './errors.ts';
import { askOfAgent, settlePending } from './agent-requests.ts';
import { handOverOf } from './agent-hand-over.ts';
import { takeHeldFactsWithoutActing } from './hook-step.ts';
import type { Journal } from './journal.ts';
import type { ConversationRunPins } from './pins.ts';
import { sessionModelNotConfiguredText } from './model-texts.ts';
import type { AgentTarget } from '../ports.ts';
import type { WorkerOptions } from './types.ts';
import { isFatalStoreError } from '@momonga/store';

export type AgentRunInput = {
  readonly options: WorkerOptions;
  readonly claim: Claim;
  readonly run: Run;
  readonly session: HeldSession;
  readonly journal: Journal;
  readonly control: ClaimControl;
  readonly terminals: Terminals;
  readonly pins: ConversationRunPins | undefined;
};

const STEP = 1;
const UNBOUNDED_WINDOW_TOKENS = Number.MAX_SAFE_INTEGER;
const ATTEMPT = 1;

type Prompted = { readonly text: string; readonly images?: readonly ImageAttachment[] | undefined; readonly attachments?: readonly MessageAttachment[] | undefined; readonly peerSender?: PeerSenderMetadata | undefined };

type Usage = { readonly inputTokens: number; readonly outputTokens: number; readonly cachedReadTokens: number; readonly thoughtTokens: number; readonly totalTokens: number };

const NO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, thoughtTokens: 0, totalTokens: 0 };

const countOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);

const usageOf = (answer: unknown): Usage => {
  const usage = isRecord(answer) ? answer['usage'] : undefined;
  if (!isRecord(usage)) return NO_USAGE;
  const inputTokens = countOf(usage['inputTokens']);
  const outputTokens = countOf(usage['outputTokens']);
  return { inputTokens, outputTokens, cachedReadTokens: countOf(usage['cachedReadTokens']), thoughtTokens: countOf(usage['thoughtTokens']), totalTokens: usage['totalTokens'] === undefined ? inputTokens + outputTokens : countOf(usage['totalTokens']) };
};

type Ending =
  | { readonly kind: 'answered'; readonly stopReason: string; readonly usage: Usage }
  | { readonly kind: 'refused'; readonly error: AgentError }
  | { readonly kind: 'exited'; readonly message: string };

const blocksOf = (prompted: Prompted, session: HeldSession): ContentBlock[] => {
  const parts = userMessageContent(prompted.text, prompted.images, { attachments: prompted.attachments, peerSender: prompted.peerSender }, sessionFenceOf(session));
  const text = parts.flatMap((part): ContentBlock[] => (part.type === 'input_text' ? [{ type: 'text', text: part.text }] : []));
  const images = (prompted.images ?? []).map((image): ContentBlock => ({ type: 'image', data: image.data, mimeType: image.mediaType }));
  return [...text, ...images];
};

const promptedOf = (event: RunEvent): Prompted | undefined =>
  event.type === 'user.message' ? { text: event.text, images: event.images, attachments: event.attachments, peerSender: event.peerSender } : undefined;

const closeOpenCalls = (journal: Journal): void => {
  const closures = closeOpenAgentCalls(journal.state.agentCalls);
  if (closures.length > 0) journal.append(closures);
};

const answerTextOf = (items: ReadonlyMap<string, string>): string => [...items.values()].join('');

const approvalWaitedOf = (store: WorkerOptions['store'], runId: string): boolean => {
  const asked = new Set<string>();
  for (const event of store.readRunEventsOfTypes(runId, ['tool.permission.requested', 'tool.permission.resolved'])) {
    if (event.type === 'tool.permission.requested') asked.add(event.approvalId);
    else if (event.type === 'tool.permission.resolved') asked.delete(event.approvalId);
  }
  return asked.size > 0;
};

export const driveAcpRun = async (input: AgentRunInput): Promise<void> => {
  const { options, claim, run, session, journal, control, terminals } = input;
  const { store, clock, settings } = options;
  const model = input.pins?.model ?? session.model;
  const target = await settings.agentTarget(model, control.signal);
  if (target === undefined) {
    await terminals.finish('FAILED', { error: { code: MODEL_NOT_FOUND_CODE, message: sessionModelNotConfiguredText(model) } });
    return;
  }
  const failedWith = (code: string, message: string, plan?: RunError['plan']): Promise<'done'> => terminals.finish('FAILED', { error: { code, message, ...(plan === undefined ? {} : { plan }) } });
  const signInFailure = (message: string): Promise<'done'> => failedWith(SIGN_IN_REQUIRED_CODE, message, { profile: target.profile });
  const sessions = options.agentSessions;
  if (sessions === undefined) {
    await failedWith(AGENT_FAILURE_CODE, AGENT_PROGRAMS_UNAVAILABLE);
    return;
  }
  const timing = reapTimingOf(clock, options.timers);
  const interrupted = async (): Promise<void> => {
    const approvalPending = approvalWaitedOf(store, run.id);
    closeOpenCalls(journal);
    journal.append([{ type: 'notice', level: 'error', message: approvalPending ? AGENT_TURN_INTERRUPTED_WITH_APPROVAL : AGENT_TURN_INTERRUPTED, code: AGENT_INTERRUPTED_CODE }]);
    await failedWith(AGENT_INTERRUPTED_CODE, approvalPending ? AGENT_TURN_INTERRUPTED_WITH_APPROVAL : AGENT_TURN_INTERRUPTED);
  };
  try {
    if (journal.needsWindow()) journal.installWindow(await store.journalFacts.inheritedWindow({ runId: run.id, windowTokens: UNBOUNDED_WINDOW_TOKENS, floorTokens: 1 }, control.signal));
    if (journal.state.pins === undefined) {
      journal.append([{ type: 'run.started', attempt: claim.attempt, now: clock.now(), pins: pinsRecord(model, target.profile, session), mode: session.permissionMode }]);
    }
    const sentBefore = journal.state.inFlightModelRequest !== undefined || journal.state.lastResponse !== undefined;
    if (sentBefore) {
      const turn = sessions.turnOf(session.id, run.id);
      if (turn === undefined || journal.state.inFlightModelRequest === undefined) {
        await interrupted();
        return;
      }
      await attend({ ...input, turn, live: undefined, model, target, failedWith, signInFailure, timing, sessions });
      return;
    }
    if ((await takeHeldFactsWithoutActing({ options, run, claim, control, terminals, journal })) === 'stopped') return;
    const known = store.readAgentSession(session.id);
    const opened: AgentOpened = await sessions.open(
      { sessionId: session.id, profile: target.profile, program: target.program, cwd: session.cwd, agentSessionId: known?.profile === target.profile ? known.agentSessionId : undefined },
      control.signal,
    );
    if (opened.kind === 'missing') {
      await signInFailure(target.program.installText);
      return;
    }
    if (opened.kind === 'signedOut') {
      await signInFailure(target.program.signInText);
      return;
    }
    if (opened.kind === 'failed') {
      await failedWith(AGENT_FAILURE_CODE, opened.message);
      return;
    }
    await begin({ ...input, live: opened.live, opening: opened.opening, model, target, failedWith, signInFailure, timing, sessions, known: known?.profile === target.profile ? known : undefined });
  } catch (error) {
    if (error instanceof CancelRequestedError || error instanceof LeaseLostError || error instanceof ShutdownError || isFatalStoreError(error) || control.leaseLost() || control.shuttingDown() || control.cancelRequested()) throw error;
    await failedWith(AGENT_FAILURE_CODE, describeError(error));
  } finally {
    sessions.recheck(session.id);
  }
};

const pinsRecord = (model: string, profile: string, session: HeldSession): Record<string, unknown> => ({
  model,
  outputKind: 'conversation',
  profile,
  ...(session.effort === null ? {} : { effort: session.effort }),
});

type Attend = AgentRunInput & {
  readonly live: AgentLive | undefined;
  readonly opening?: AgentSessionOpening;
  readonly turn?: AgentTurn;
  readonly prompts?: readonly AgentCallStart[];
  readonly model: string;
  readonly target: AgentTarget;
  readonly failedWith: (code: string, message: string, plan?: RunError['plan']) => Promise<'done'>;
  readonly signInFailure: (message: string) => Promise<'done'>;
  readonly timing: ReturnType<typeof reapTimingOf>;
  readonly sessions: NonNullable<WorkerOptions['agentSessions']>;
  readonly known?: { readonly profile: string; readonly agentSessionId: string; readonly throughRunId: string } | undefined;
};

const begin = async (input: Attend): Promise<void> => {
  const { live, options, session, run, journal, failedWith } = input;
  if (live === undefined) throw new Error('a turn begins on a live agent');
  const { store } = options;
  const first = store.readRunEventsOfTypes(run.id, ['user.message']).flatMap((event) => promptedOf(event) ?? [])[0];
  if (first === undefined) throw new Error(`run ${run.id} of an agent program has no user message to send`);
  if ((first.images ?? []).length > 0 && !live.facts.promptCapabilities.image) {
    await failedWith('image_input_unsupported', imageInputUnsupportedText(input.model));
    return;
  }
  const opening = input.opening ?? live.opening;
  const refused = await ensureChoices(live, input);
  if (refused !== undefined) {
    await (refused.kind === 'signedOut' ? input.signInFailure(input.target.program.signInText) : failedWith(AGENT_FAILURE_CODE, refused.message));
    return;
  }
  const handOver = await handOverOf({ options: input.options, claim: input.claim, run, session, journal, control: input.control, model: input.model, profile: input.target.profile, opening, known: input.known, promptText: first.text });
  if (handOver.kind === 'refused') {
    await failedWith(AGENT_FAILURE_CODE, handOver.message);
    return;
  }
  if (opening === 'new' || opening === 'reopened' || input.known?.profile !== input.target.profile || input.known?.agentSessionId !== live.agentSessionId) {
    store.recordAgentSessionEvent(session.id, { type: 'agent.session', profile: input.target.profile, agentSessionId: live.agentSessionId, throughRunId: run.id });
  }
  const blocks = [...(handOver.kind === 'sent' ? [handOver.block] : []), ...blocksOf(first, session)];
  const body = { model: input.model, prompt: blocks };
  journal.append([{ type: 'model.requested', step: STEP, attempt: ATTEMPT, digest: sha256Hex(canonicalJson(body)), body }]);
  const turn = live.openTurn(run.id);
  const start = live.prompt(blocks);
  await attend({ ...input, turn, live, prompts: [start] });
};

type Refusal = { readonly kind: 'signedOut' } | { readonly kind: 'failed'; readonly message: string };

const refusalOf = (live: AgentLive, answer: AgentAnswer<unknown>): Refusal | undefined => {
  if (answer.kind === 'answered') return undefined;
  if (answer.kind === 'refused') return answer.error.code === SIGNED_OUT_CODE ? { kind: 'signedOut' } : { kind: 'failed', message: answer.error.message };
  return { kind: 'failed', message: live.endText(answer.end) };
};

const ensureChoices = async (live: AgentLive, input: Attend): Promise<Refusal | undefined> => {
  const { store } = input.options;
  const sessionId = input.session.id;
  const absorbed = (answer: AgentAnswer<unknown>): void => {
    const result = answer.kind === 'answered' && isRecord(answer.result) ? answer.result : undefined;
    const fact = result === undefined || result['configOptions'] === undefined ? undefined : agentStateFactOf({ fact: 'configOptions', configOptions: result['configOptions'] });
    if (fact !== undefined) store.recordAgentSessionEvent(sessionId, { type: 'agent.state', ...fact });
  };
  const setOption = async (category: 'model' | 'thought_level', wanted: string): Promise<Refusal | undefined> => {
    const option = agentChoicesOf(store.readAgentState(sessionId), category);
    if (option === undefined || option.current === wanted) return undefined;
    const answer = await live.setConfigOption(option.configId, wanted);
    absorbed(answer);
    return refusalOf(live, answer);
  };
  const modelRefused = await setOption('model', input.target.model);
  if (modelRefused !== undefined) return modelRefused;
  const chosen = store.getSession(sessionId);
  if (chosen?.effort !== null && chosen?.effort !== undefined) {
    const effortRefused = await setOption('thought_level', chosen.effort);
    if (effortRefused !== undefined) return effortRefused;
  }
  const pending = chosen?.agentMode ?? null;
  if (pending === null) return undefined;
  const state = store.readAgentState(sessionId);
  if ((state.mode ?? agentChoicesOf(state, 'mode')?.current) !== pending) {
    const answer = await live.setMode(pending);
    const modeRefused = refusalOf(live, answer);
    if (modeRefused !== undefined) return modeRefused;
  }
  store.setAgentMode(sessionId, null);
  return undefined;
};

const attend = async (input: Attend): Promise<void> => {
  const { options, claim, run, session, journal, control, terminals, sessions } = input;
  const { store } = options;
  const turn = input.turn;
  const live = input.live ?? sessions.live(session.id);
  if (turn === undefined || live === undefined) throw new Error('a turn is attended with its live agent');
  turn.attached = true;
  for (const start of input.prompts ?? []) if (start.kind === 'sent') turn.prompts.push(start.call);
  const openCalls = turn.prompts;
  const asks: Extract<TurnEvent, { kind: 'permission' | 'elicitation' }>[] = [];
  const requests = { options, claim, run, journal, control, live, turn, profile: input.target.profile };
  let ending: Ending | undefined = input.prompts?.some((start) => start.kind === 'ended') === true ? { kind: 'exited', message: 'the agent had ended' } : undefined;
  const never = new AbortController();
  const deadline = signalUntil(input.timing, run.deadlineAt, never.signal);
  const answerItems = new Map<string, string>();
  let cancelling: 'cancel' | 'timeout' | undefined;
  let settle: Deadline | undefined;
  const wake = options.wake?.subscribe(() => turn.inbox.poke());
  const effectsOf = (event: Extract<TurnEvent, { kind: 'update' }>): readonly AgentUpdateEffect[] =>
    mapAgentUpdate(event.params, { phase: event.phase, position: { step: STEP, attempt: ATTEMPT }, stageOf: (callId) => journal.state.agentCalls[callId] });
  const apply = (effects: readonly AgentUpdateEffect[]): void => {
    const payloads: RunEventPayload[] = [];
    for (const effect of effects) {
      if (effect.kind === 'run') {
        payloads.push(effect.payload);
        if (effect.payload.type === 'agent.message.delta') answerItems.set(effect.payload.itemId, `${answerItems.get(effect.payload.itemId) ?? ''}${effect.payload.text}`);
      }
      else if (effect.kind === 'session') store.recordAgentSessionEvent(session.id, effect.payload);
      else payloads.push({ type: 'notice', level: 'warning', message: effect.message });
    }
    if (payloads.length > 0) journal.append(payloads);
  };
  const handle = (event: TurnEvent): void => {
    switch (event.kind) {
      case 'update':
        apply(effectsOf(event));
        return;
      case 'notice':
        apply([{ kind: 'notice', message: event.message }]);
        return;
      case 'answer': {
        const index = openCalls.indexOf(event.call);
        if (index < 0) return;
        openCalls.splice(index, 1);
        if (openCalls.length > 0) {
          if (event.answer.kind === 'refused') apply([{ kind: 'notice', message: event.answer.error.message }]);
          return;
        }
        if (event.answer.kind === 'answered') {
          const result = event.answer.result;
          ending = { kind: 'answered', stopReason: isRecord(result) && typeof result['stopReason'] === 'string' ? result['stopReason'] : 'end_turn', usage: usageOf(result) };
        } else if (event.answer.kind === 'refused') ending = { kind: 'refused', error: event.answer.error };
        return;
      }
      case 'ended':
        ending ??= { kind: 'exited', message: event.cause };
        return;
      case 'permission':
      case 'elicitation':
        asks.push(event);
        return;
    }
  };
  try {
    for (;;) {
      for (let next = turn.inbox.take(); next !== undefined; next = turn.inbox.take()) handle(next);
      if (ending !== undefined) break;
      for (const ask of asks.splice(0)) await askOfAgent(requests, ask);
      if ((await settlePending(requests)) > 0) continue;
      const delivered = store.inbox.deliverSteering(claim);
      if (delivered.kind === 'lease_lost') return control.lost();
      if (delivered.delivered.length > 0) {
        journal.sync();
        for (const row of delivered.delivered) {
          const hasImages = (row.images ?? []).length > 0;
          const imageBlocked = hasImages && !live.facts.promptCapabilities.image;
          if (imageBlocked) journal.append([{ type: 'notice', level: 'warning', message: imageInputUnsupportedText(input.model) }]);
          if (imageBlocked && row.text.length === 0 && (row.attachments?.length ?? 0) === 0 && row.peerSender === undefined) continue;
          const blocks = blocksOf({ text: row.text, ...(imageBlocked ? {} : { images: row.images }), attachments: row.attachments, peerSender: row.peerSender }, session);
          if (blocks.length === 0) continue;
          const start = live.prompt(blocks);
          if (start.kind === 'sent') openCalls.push(start.call);
        }
        continue;
      }
      if (control.shuttingDown()) {
        await terminals.yieldLease();
        return;
      }
      if (control.leaseLost()) control.lost();
      if (control.failure() !== undefined) throw control.failure();
      if (cancelling === undefined && control.cancelRequested()) {
        cancelling = 'cancel';
        await live.cancel();
        settle = Deadline.after(ABORT_SETTLE_LIMIT_MS, input.timing);
        continue;
      }
      if (cancelling === undefined && deadline.signal.aborted) {
        cancelling = 'timeout';
        await live.cancel();
        settle = Deadline.after(ABORT_SETTLE_LIMIT_MS, input.timing);
        continue;
      }
      if (turn.pending.size > 0 && cancelling === undefined) {
        turn.attached = false;
        await terminals.yieldTo('WAITING_HUMAN');
        return;
      }
      if (settle?.signal.aborted === true) {
        await sessions.stop(session.id);
        ending = { kind: 'answered', stopReason: 'cancelled', usage: NO_USAGE };
        break;
      }
      await Promise.race([turn.inbox.changed(), ...(cancelling === undefined ? [aborted(control.signal)] : []), ...(cancelling === undefined ? [aborted(deadline.signal)] : []), ...(settle === undefined ? [] : [aborted(settle.signal)]), control.shutdownRequested]);
    }
  } finally {
    wake?.();
    settle?.dispose();
    deadline.dispose();
  }
  const concluded = ending;
  if (concluded === undefined) throw new Error('a turn ends with an outcome');
  await conclude(input, live, concluded, cancelling, answerTextOf(answerItems));
};

const aborted = (signal: AbortSignal): Promise<void> =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });

const STOPS: Readonly<Record<string, StopReason | undefined>> = { max_tokens: 'max_tokens', max_turn_requests: 'max_steps', refusal: 'refusal' };

const conclude = async (input: Attend, live: AgentLive, ending: Ending, cancelling: 'cancel' | 'timeout' | undefined, text: string): Promise<void> => {
  const { journal, terminals, session, run, options, sessions, model } = input;
  const finishing = async (): Promise<void> => {
    live.closeTurn();
    sessions.recheck(session.id);
  };
  const cancelRun = async (): Promise<void> => {
    if (options.store.getRun(run.id)?.status === 'RUNNING') {
      const requested = await options.store.transition(input.claim, ['RUNNING'], 'CANCELLING');
      if (requested.kind === 'lease_lost') input.control.lost();
    }
    await terminals.cancel();
  };
  if (ending.kind === 'exited' || ending.kind === 'refused') {
    closeOpenCalls(journal);
    await finishing();
    if (cancelling === 'timeout') {
      await terminals.finish('STOPPED', { stopReason: 'timeout' });
      return;
    }
    if (cancelling === 'cancel') {
      await cancelRun();
      return;
    }
    const message = ending.kind === 'exited' ? ending.message : ending.error.message;
    await input.failedWith(AGENT_FAILURE_CODE, message);
    return;
  }
  const { usage, stopReason } = ending;
  const stop = STOPS[stopReason];
  closeOpenCalls(journal);
  const before = journal.state.usage;
  const incomplete = stop !== undefined || stopReason === 'cancelled';
  journal.append([
    {
      type: 'model.responded',
      step: STEP,
      attempt: ATTEMPT,
      response: {
        status: incomplete ? 'incomplete' : 'completed',
        ...(stopReason === 'max_tokens' ? { incompleteReason: 'max_output_tokens' } : stopReason === 'refusal' ? { incompleteReason: 'content_filter' } : stopReason === 'cancelled' ? { incompleteReason: 'cancelled' } : {}),
        output: text === '' ? [] : [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
        usage: {
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
          total_tokens: usage.totalTokens,
          input_tokens_details: { cached_tokens: usage.cachedReadTokens },
          output_tokens_details: { reasoning_tokens: usage.thoughtTokens },
        },
        momonga: { unpriced: { code: 'plan', reason: UNPRICED_CODE_TEXT.plan } },
      },
      target: model,
    },
    { type: 'usage.updated', inputTokens: before.inputTokens + usage.inputTokens, outputTokens: before.outputTokens + usage.outputTokens, totalTokens: before.totalTokens + usage.totalTokens },
  ]);
  options.store.recordAgentSessionEvent(session.id, { type: 'agent.session', profile: input.target.profile, agentSessionId: live.agentSessionId, throughRunId: run.id });
  await finishing();
  if (stopReason === 'cancelled' || cancelling !== undefined) {
    if (cancelling === 'timeout') await terminals.finish('STOPPED', { stopReason: 'timeout' });
    else await cancelRun();
    return;
  }
  if (stop !== undefined) {
    await terminals.finish('STOPPED', { stopReason: stop });
    return;
  }
  await terminals.finish('COMPLETED');
};
