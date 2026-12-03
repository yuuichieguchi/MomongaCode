import type { ContentBlock, Implementation } from '@agentclientprotocol/sdk';
import { ABORT_SETTLE_LIMIT_MS, Deadline, UNTRUSTED_MESSAGE_MAX_BYTES, findProgramOnPath, isRecord, limitEndOf, limitEndText, operationLimit, settledOrAborted } from '@momonga/foundation';
import type { FileSystem, LimitTiming, Timing } from '@momonga/foundation';
import type { PlanProfileAcpAgent } from '@momonga/config';
import type { AgentSessionEventPayload } from '@momonga/store';
import { SESSION_NOT_FOUND_CODE, SIGNED_OUT_CODE, bodyEndOf, createAnswerBook, endText } from './calls.ts';
import type { BodyEnd } from './calls.ts';
import { AgentProtocolFailure, agentProgramLink, openAgentConnection } from './connection.ts';
import type { AgentAnswer, AgentCallStart, AgentConnection, AgentConnectionEnd, AgentEvent, AgentFacts, AgentNotified } from './connection.ts';
import { openedFactsOf } from './facts.ts';
import { startAgentProgram } from './process.ts';
import type { AgentProgram, AgentProgramHost } from './process.ts';
import { failureText, openAgentScope } from './scope.ts';
import type { Acquired, AgentScope, ScopeOutcome } from './scope.ts';
import { mapAgentUpdate } from './updates.ts';
import type { AgentUpdateEffect } from './updates.ts';

export type AgentOpenRequest = {
  readonly sessionId: string;
  readonly profile: string;
  readonly program: PlanProfileAcpAgent;
  readonly cwd: string;
  readonly agentSessionId: string | undefined;
};

export type TurnEvent =
  | { readonly kind: 'update'; readonly params: unknown; readonly phase: 'live' | 'replay' }
  | { readonly kind: 'answer'; readonly call: number; readonly answer: AgentAnswer<unknown> }
  | Extract<AgentEvent, { readonly kind: 'permission' | 'elicitation' | 'notice' }>
  | { readonly kind: 'ended'; readonly end: BodyEnd; readonly cause: string };

export type AgentTurnInbox = {
  take(): TurnEvent | undefined;
  size(): number;
  bytes(): number;
  changed(): Promise<void>;
  poke(): void;
};

export type AgentTurn = {
  readonly runId: string;
  readonly inbox: AgentTurnInbox;
  readonly pending: Map<string, AgentPendingRequest>;
  readonly prompts: number[];
  attached: boolean;
};

export type AgentPendingRequest = Extract<AgentEvent, { readonly kind: 'permission' | 'elicitation' }> & { readonly approvalId: string; readonly generation: number };

export type AgentSessionOpening = 'new' | 'loaded' | 'reopened' | 'reused';

export type AgentLive = {
  readonly generation: number;
  readonly sessionId: string;
  readonly profile: string;
  readonly agentSessionId: string;
  readonly facts: AgentFacts;
  readonly opened: unknown;
  readonly opening: AgentSessionOpening;
  turn(): AgentTurn | undefined;
  openTurn(runId: string): AgentTurn;
  closeTurn(): void;
  prompt(blocks: readonly ContentBlock[]): AgentCallStart;
  cancel(): Promise<AgentNotified>;
  call(start: AgentCallStart): Promise<AgentAnswer<unknown>>;
  setConfigOption(configId: string, value: string): Promise<AgentAnswer<unknown>>;
  setMode(modeId: string): Promise<AgentAnswer<unknown>>;
  ended(): BodyEnd | undefined;
  endText(end: AgentConnectionEnd): string;
  registerPending(pending: AgentPendingRequest): void;
  clearPending(approvalId: string): void;
  closeSession(): Promise<void>;
  stop(): Promise<void>;
};

export type AgentOpened =
  | { readonly kind: 'live'; readonly live: AgentLive; readonly opening: AgentSessionOpening }
  | { readonly kind: 'missing' }
  | { readonly kind: 'signedOut' }
  | { readonly kind: 'failed'; readonly message: string };

export type AgentSessionsDeps = {
  readonly program: AgentProgramHost;
  readonly searchPath: string | undefined;
  readonly files: Pick<FileSystem, 'stat' | 'access'>;
  readonly clientInfo: Implementation;
  readonly timing: Timing & LimitTiming;
  readonly limit: { readonly limitMs: number; readonly label: string };
  held(sessionId: string): boolean;
  watchSession(sessionId: string, wake: () => void): () => void;
  appendSessionEvent(sessionId: string, payload: AgentSessionEventPayload): void;
  unclaimedEnded(sessionId: string, runId: string, cause: string): Promise<void>;
  runLive(runId: string): boolean;
};

export type AgentSessions = {
  open(request: AgentOpenRequest, signal: AbortSignal): Promise<AgentOpened>;
  live(sessionId: string): AgentLive | undefined;
  turnOf(sessionId: string, runId: string): AgentTurn | undefined;
  recheck(sessionId: string): void;
  stop(sessionId: string): Promise<void>;
  stopped(sessionId: string): Promise<void>;
  ended(): Promise<void>;
};

const bytesOf = (event: TurnEvent): number => Buffer.byteLength(JSON.stringify(event.kind === 'update' ? event.params : event.kind === 'notice' ? event.message : event.kind));

const createInbox = (): AgentTurnInbox & { push(event: TurnEvent): void } => {
  const items: { readonly event: TurnEvent; readonly bytes: number }[] = [];
  let kept = 0;
  const waiters = new Set<() => void>();
  const wake = (): void => {
    for (const waiter of [...waiters]) waiter();
    waiters.clear();
  };
  return {
    push: (event) => {
      const bytes = bytesOf(event);
      items.push({ event, bytes });
      kept += bytes;
      wake();
    },
    take: () => {
      const next = items.shift();
      if (next !== undefined) kept -= next.bytes;
      return next?.event;
    },
    size: () => items.length,
    bytes: () => kept,
    changed: () => (items.length > 0 ? Promise.resolve() : new Promise<void>((resolve) => void waiters.add(resolve))),
    poke: wake,
  };
};

type Entry = {
  readonly generation: number;
  readonly request: AgentOpenRequest;
  state: 'starting' | 'live' | 'stopping';
  readonly life: AbortController;
  opened: Promise<AgentOpened>;
  live?: AgentLive;
  stopped: Promise<void> | undefined;
  abandoning?: Promise<void> | undefined;
  unwatch: (() => void) | undefined;
  onLifetime?: (() => void) | undefined;
};

type Started = { readonly kind: 'started'; readonly live: AgentLive; readonly stopping: () => Promise<void> } | Exclude<AgentOpened, { readonly kind: 'live' }>;

export const createAgentSessions = (deps: AgentSessionsDeps, lifetime: AbortSignal): AgentSessions => {
  const entries = new Map<string, Entry>();
  const generations = new Map<string, number>();
  const settling = new Set<Promise<void>>();
  let closing = false;

  const tracked = (work: Promise<void>): Promise<void> => {
    const settled = work.then(
      () => undefined,
      (failure: unknown) => deps.program.markers.onWarning(`stopping the agent of a session failed: ${failureText(failure)}`),
    );
    settling.add(settled);
    void settled.finally(() => settling.delete(settled));
    return settled;
  };

  const sessionSink = (sessionId: string, effects: readonly AgentUpdateEffect[]): void => {
    for (const effect of effects) {
      if (effect.kind === 'session') deps.appendSessionEvent(sessionId, effect.payload);
      else if (effect.kind === 'notice') deps.appendSessionEvent(sessionId, { type: 'notice', level: 'warning', message: effect.message });
    }
  };

  const stopEntry = (entry: Entry, options: { readonly closeSession: boolean }): Promise<void> => {
    if (entry.stopped !== undefined) return entry.stopped;
    entry.state = 'stopping';
    entry.unwatch?.();
    entry.onLifetime?.();
    entry.onLifetime = undefined;
    const { live } = entry;
    entry.stopped = tracked(
      (async () => {
        if (options.closeSession && live !== undefined && live.ended() === undefined) {
          const closing = live.closeSession();
          await closing;
        }
        await live?.stop();
        entry.life.abort(new Error('the agent program of the session was stopped'));
      })().finally(() => {
        if (entries.get(entry.request.sessionId) === entry) entries.delete(entry.request.sessionId);
      }),
    );
    return entry.stopped;
  };

  const recheck = (sessionId: string): void => {
    const entry = entries.get(sessionId);
    if (entry === undefined || entry.state !== 'live' || entry.live === undefined) return;
    const turn = entry.live.turn();
    if (turn !== undefined) {
      if (!turn.attached && !deps.runLive(turn.runId)) void abandonTurn(entry, entry.live, turn);
      return;
    }
    if (deps.held(sessionId)) return;
    void stopEntry(entry, { closeSession: true });
  };

  const waitTurnSettled = async (turn: AgentTurn, live: AgentLive): Promise<'settled' | 'timed_out'> => {
    const remaining = new Set(turn.prompts);
    const settle = Deadline.after(ABORT_SETTLE_LIMIT_MS, deps.timing);
    const untilTimeout = new Promise<void>((resolve) => {
      if (settle.signal.aborted) resolve();
      else settle.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    try {
      for (;;) {
        for (let event = turn.inbox.take(); event !== undefined; event = turn.inbox.take()) {
          if (event.kind === 'ended') return 'settled';
          if (event.kind === 'answer') remaining.delete(event.call);
        }
        if (remaining.size === 0 || live.ended() !== undefined) return 'settled';
        if (settle.signal.aborted) return 'timed_out';
        await Promise.race([turn.inbox.changed(), untilTimeout]);
      }
    } finally {
      settle.dispose();
    }
  };

  const abandonTurn = (entry: Entry, live: AgentLive, turn: AgentTurn): Promise<void> => {
    if (entry.abandoning !== undefined) return entry.abandoning;
    entry.abandoning = tracked(
      (async () => {
        await live.cancel();
        const settled = await waitTurnSettled(turn, live);
        live.closeTurn();
        if (settled === 'timed_out') await stopEntry(entry, { closeSession: false });
        else recheck(entry.request.sessionId);
      })().finally(() => {
        entry.abandoning = undefined;
      }),
    );
    return entry.abandoning;
  };

  const startEntry = async (entry: Entry, request: AgentOpenRequest): Promise<AgentOpened> => {
    const { life } = entry;
    const { scope, close } = openAgentScope('agent session', life.signal, deps.timing, deps.program.markers.onWarning);
    const book = createAnswerBook();
    let inbox = createInbox();
    let turn: AgentTurn | undefined;
    let phase: 'live' | 'replay' = 'live';
    let end: BodyEnd | undefined;
    let facts: AgentFacts | undefined;
    let ownedProgram: AgentProgram | undefined;
    let link: ReturnType<typeof agentProgramLink> | undefined;
    const command = request.program.command;

    const ended = (over: BodyEnd): void => {
      if (end !== undefined) return;
      end = over;
      if (turn !== undefined) {
        inbox.push({ kind: 'ended', end: over, cause: endCause(over) });
        if (!closing && !turn.attached && turn.pending.size > 0) void deps.unclaimedEnded(request.sessionId, turn.runId, endCause(over));
      }
      if (entry.state === 'live') void stopEntry(entry, { closeSession: false });
    };

    const dispatch = (event: AgentEvent): void => {
      if (event.kind === 'ended') {
        if (event.end.kind !== 'closed') ended(event.end);
        return;
      }
      if (event.kind === 'answer') {
        if (event.method === 'session/prompt') {
          if (event.answer.kind === 'ended') {
            if (event.answer.end.kind !== 'closed') ended(event.answer.end);
          } else inbox.push({ kind: 'answer', call: event.call, answer: event.answer });
          return;
        }
        if (event.method === 'initialize' && event.answer.kind === 'answered') facts = event.answer.result;
        if (event.method === 'session/load') phase = 'live';
        book.settle(event.call, event.answer);
        return;
      }
      if (turn === undefined) {
        idle(event);
        return;
      }
      if (event.kind === 'update') inbox.push({ kind: 'update', params: event.params, phase });
      else inbox.push(event);
      if (!turn.attached && inbox.bytes() > UNTRUSTED_MESSAGE_MAX_BYTES) throw new AgentProtocolFailure(`the agent sent over ${UNTRUSTED_MESSAGE_MAX_BYTES} bytes of updates while no worker held its turn`);
    };

    const endCause = (over: BodyEnd): string => (link === undefined || ownedProgram === undefined ? 'the agent ended' : endText(command, over, link, ownedProgram));

    const idle = (event: AgentEvent): void => {
      if (event.kind === 'update') sessionSink(request.sessionId, mapAgentUpdate(event.params, { phase, position: { step: 0, attempt: 0 }, stageOf: () => undefined }));
      else if (event.kind === 'notice') deps.appendSessionEvent(request.sessionId, { type: 'notice', level: 'warning', message: event.message });
      else if (event.kind === 'permission' || event.kind === 'elicitation') event.refuse({ code: -32_601, message: 'Method not found' });
    };

    const bounded = async <T>(work: Promise<T>): Promise<T> => {
      const limit = operationLimit(life.signal, deps.limit.limitMs, deps.limit.label, deps.timing);
      try {
        return await settledOrAborted(work, limit.signal);
      } finally {
        limit.dispose();
      }
    };

    const answerOf = async (connection: AgentConnection, start: AgentCallStart): Promise<AgentAnswer<unknown>> => {
      try {
        return await bounded(book.answered(connection, scope, start));
      } catch (error) {
        const limited = limitEndOf(error);
        if (limited === undefined) throw error;
        return { kind: 'ended', end: { kind: 'failed', error: new Error(limitEndText(limited, command)) } };
      }
    };

    const failedAnswer = (answer: AgentAnswer<unknown>): Exclude<Started, { kind: 'started' }> | undefined => {
      if (answer.kind === 'answered') return undefined;
      if (answer.kind === 'refused') return answer.error.code === SIGNED_OUT_CODE ? { kind: 'signedOut' } : { kind: 'failed', message: answer.error.message };
      const over = bodyEndOf(answer.end);
      return { kind: 'failed', message: link === undefined || ownedProgram === undefined ? failureText(over.kind === 'failed' ? over.error : over.exit) : endText(command, over, link, ownedProgram) };
    };

    const run = async (): Promise<Started> => {
      const file = deps.searchPath === undefined ? undefined : await scope.within(() => findProgramOnPath(command, { PATH: deps.searchPath }, deps.files));
      if (file === undefined) return { kind: 'missing' };
      const generation = entry.generation;
      const started = await scope
        .acquire('program', () => startAgentProgram(deps.program, { file, args: request.program.args, cwd: request.cwd }), (running) => running.stop())
        .then(
          (running: Acquired<AgentProgram>) => ({ kind: 'started', running }) as const,
          (error: unknown) => {
            if (scope.isEnd(error)) throw error;
            return { kind: 'refused', message: failureText(error) } as const;
          },
        );
      if (started.kind === 'refused') return { kind: 'failed', message: started.message };
      ownedProgram = started.running.value;
      const programLink = agentProgramLink(ownedProgram);
      link = programLink;
      const { value: connection } = await scope.acquire(
        'connection',
        async () => openAgentConnection(programLink, { clientInfo: deps.clientInfo, timing: deps.timing, receive: dispatch }),
        async (opened) => opened.close(),
      );
      const initialized = await answerOf(connection, connection.initialize());
      const initializeFailure = failedAnswer(initialized);
      if (initializeFailure !== undefined) return initializeFailure;
      if (facts === undefined) throw new Error('the connection delivered an initialize answer without the facts of the agent');
      const opening = await openSession(connection, request, facts);
      if (opening.kind !== 'opened') return opening;
      const live = liveOf(connection, facts, opening, generation);
      return { kind: 'started', live, stopping: () => Promise.resolve() };
    };

    const openSession = async (
      connection: AgentConnection,
      asked: AgentOpenRequest,
      facts: AgentFacts,
    ): Promise<{ readonly kind: 'opened'; readonly agentSessionId: string; readonly result: unknown; readonly opening: AgentSessionOpening } | Exclude<Started, { kind: 'started' }>> => {
      if (asked.agentSessionId !== undefined && facts.loadSession) {
        phase = 'replay';
        const loaded = await answerOf(connection, connection.loadSession({ sessionId: asked.agentSessionId, cwd: asked.cwd }));
        phase = 'live';
        if (loaded.kind === 'answered') return { kind: 'opened', agentSessionId: asked.agentSessionId, result: loaded.result, opening: 'loaded' };
        if (loaded.kind === 'refused' && loaded.error.code === SESSION_NOT_FOUND_CODE) {
          const created = await answerOf(connection, connection.newSession({ cwd: asked.cwd }));
          return newSessionOf(created, 'reopened');
        }
        const refusedLoad = failedAnswer(loaded);
        if (refusedLoad === undefined) throw new Error('an answer of session/load that is neither answered nor refused was not read as a failure');
        return refusedLoad;
      }
      const created = await answerOf(connection, connection.newSession({ cwd: asked.cwd }));
      return newSessionOf(created, 'new');
    };

    const newSessionOf = (
      answer: AgentAnswer<unknown>,
      opening: AgentSessionOpening,
    ): { readonly kind: 'opened'; readonly agentSessionId: string; readonly result: unknown; readonly opening: AgentSessionOpening } | Exclude<Started, { kind: 'started' }> => {
      const failure = failedAnswer(answer);
      if (failure !== undefined) return failure;
      const result = answer.kind === 'answered' ? answer.result : undefined;
      const sessionId = isRecord(result) ? result['sessionId'] : undefined;
      if (typeof sessionId !== 'string') return { kind: 'failed', message: `the session/new answer of the agent holds a sessionId that is not one: ${JSON.stringify(sessionId)}` };
      return { kind: 'opened', agentSessionId: sessionId, result, opening };
    };

    const pendingCleanups = new Map<string, () => void>();
    const releasePending = (approvalId: string): void => {
      const cleanup = pendingCleanups.get(approvalId);
      if (cleanup === undefined) return;
      pendingCleanups.delete(approvalId);
      cleanup();
    };
    const clearAllPending = (): void => {
      for (const cleanup of pendingCleanups.values()) cleanup();
      pendingCleanups.clear();
    };

    const liveOf = (
      connection: AgentConnection,
      facts: AgentFacts,
      opening: { readonly agentSessionId: string; readonly result: unknown; readonly opening: AgentSessionOpening },
      generation: number,
    ): AgentLive => ({
      generation,
      sessionId: request.sessionId,
      profile: request.profile,
      agentSessionId: opening.agentSessionId,
      facts,
      opened: opening.result,
      opening: opening.opening,
      turn: () => turn,
      openTurn: (runId) => {
        if (turn !== undefined) throw new Error(`session ${request.sessionId} already has the open turn of run ${turn.runId}; a second turn would send a second prompt while one is in flight`);
        clearAllPending();
        inbox = createInbox();
        const opened: AgentTurn = { runId, inbox, pending: new Map(), prompts: [], attached: true };
        turn = opened;
        return opened;
      },
      closeTurn: () => {
        clearAllPending();
        turn = undefined;
      },
      prompt: (blocks) => connection.prompt(opening.agentSessionId, blocks),
      cancel: () => connection.cancel(opening.agentSessionId),
      call: (start) => answerOf(connection, start),
      setConfigOption: (configId, value) => answerOf(connection, connection.setConfigOption(opening.agentSessionId, configId, value)),
      setMode: (modeId) => answerOf(connection, connection.setMode(opening.agentSessionId, modeId)),
      ended: () => end,
      endText: (over) => endCause(bodyEndOf(over)),
      registerPending: (pending) => {
        const open = turn;
        if (open === undefined) throw new Error('a request of the agent was registered while no turn is open');
        releasePending(pending.approvalId);
        open.pending.set(pending.approvalId, pending);
        const onAbort = (): void => {
          pendingCleanups.delete(pending.approvalId);
          if (closing || end !== undefined || connection.ending()) return;
          if (!open.attached) void deps.unclaimedEnded(request.sessionId, open.runId, 'the agent withdrew its request');
          else open.inbox.poke();
        };
        pending.signal.addEventListener('abort', onAbort, { once: true });
        pendingCleanups.set(pending.approvalId, () => pending.signal.removeEventListener('abort', onAbort));
      },
      clearPending: (approvalId) => {
        releasePending(approvalId);
        turn?.pending.delete(approvalId);
      },
      stop: async () => {
        life.abort(new Error('the agent program of the session was stopped'));
        await close({ kind: 'done', value: undefined } satisfies ScopeOutcome<undefined>);
      },
      closeSession: async () => {
        const closing = connection.closeSession(opening.agentSessionId);
        if (closing.kind === 'notOffered') return;
        await answerOf(connection, closing).catch(() => undefined);
      },
    });

    const finish = async (result: Started | { readonly kind: 'error'; readonly error: unknown }): Promise<AgentOpened> => {
      if (result.kind === 'started') {
        entry.live = result.live;
        return { kind: 'live', live: result.live, opening: result.live.opening };
      }
      const outcome: ScopeOutcome<undefined> = result.kind === 'error' && !scope.isEnd(result.error) ? { kind: 'failed', error: result.error } : { kind: 'done', value: undefined };
      life.abort(new Error('the agent program of the session failed to start'));
      const closed = await close(outcome).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      if (result.kind === 'error') {
        if (scope.isEnd(result.error)) return { kind: 'failed', message: 'the agent of the session was stopped while it started' };
        return { kind: 'failed', message: failureText(result.error) };
      }
      if (closed !== undefined) deps.program.markers.onWarning(`releasing the agent of a session that failed to start failed: ${failureText(closed)}`);
      return result;
    };

    return finish(await run().catch((error: unknown) => ({ kind: 'error', error }) as const));
  };

  const open = async (request: AgentOpenRequest, signal: AbortSignal): Promise<AgentOpened> => {
    for (;;) {
      const entry = entries.get(request.sessionId);
      if (entry === undefined) break;
      if (entry.state === 'stopping') {
        await settledOrAborted(entry.stopped ?? Promise.resolve(), signal);
        continue;
      }
      if (entry.state === 'starting') {
        await settledOrAborted(entry.opened.then(() => undefined), signal);
        continue;
      }
      if (entry.abandoning !== undefined) {
        await settledOrAborted(entry.abandoning, signal);
        continue;
      }
      if (entry.live !== undefined && entry.request.profile === request.profile && entry.request.cwd === request.cwd) return { kind: 'live', live: entry.live, opening: 'reused' };
      await settledOrAborted(stopEntry(entry, { closeSession: true }), signal);
    }
    const generation = (generations.get(request.sessionId) ?? 0) + 1;
    generations.set(request.sessionId, generation);
    const life = new AbortController();
    const onLifetime = (): void => life.abort(lifetime.reason);
    let removeLifetime: (() => void) | undefined;
    if (lifetime.aborted) onLifetime();
    else {
      lifetime.addEventListener('abort', onLifetime, { once: true });
      removeLifetime = () => lifetime.removeEventListener('abort', onLifetime);
    }
    const entry: Entry = {
      generation,
      request,
      state: 'starting',
      life,
      opened: Promise.resolve({ kind: 'failed', message: 'not started' }),
      stopped: undefined,
      unwatch: undefined,
      ...(removeLifetime === undefined ? {} : { onLifetime: removeLifetime }),
    };
    entries.set(request.sessionId, entry);
    const openRun = (async (): Promise<AgentOpened> => {
      const opened = await startEntry(entry, request);
      if (opened.kind !== 'live') {
        entry.onLifetime?.();
        entry.onLifetime = undefined;
        if (entries.get(request.sessionId) === entry) entries.delete(request.sessionId);
        return opened;
      }
      const gone = opened.live.ended();
      if (gone !== undefined || closing) {
        entry.state = 'live';
        await stopEntry(entry, { closeSession: !closing && gone === undefined });
        return { kind: 'failed', message: closing ? 'the agent of the session was stopped while it started' : 'the agent ended as soon as it was opened' };
      }
      entry.state = 'live';
      entry.unwatch = deps.watchSession(request.sessionId, () => recheck(request.sessionId));
      for (const fact of openedFactsOf(opened.live.opened)) deps.appendSessionEvent(request.sessionId, { type: 'agent.state', ...fact });
      return opened;
    })();
    entry.opened = openRun;
    try {
      return await settledOrAborted(openRun, signal);
    } catch (error) {
      void openRun.then(
        () => recheck(request.sessionId),
        () => undefined,
      );
      throw error;
    }
  };

  return {
    open,
    live: (sessionId) => {
      const entry = entries.get(sessionId);
      return entry?.state === 'live' ? entry.live : undefined;
    },
    turnOf: (sessionId, runId) => {
      const turn = entries.get(sessionId)?.live?.turn();
      return turn?.runId === runId ? turn : undefined;
    },
    recheck,
    stopped: async (sessionId) => {
      for (let entry = entries.get(sessionId); entry?.stopped !== undefined; entry = entries.get(sessionId)) await entry.stopped;
    },
    stop: async (sessionId) => {
      const entry = entries.get(sessionId);
      if (entry !== undefined) await stopEntry(entry, { closeSession: false });
    },
    ended: async () => {
      closing = true;
      for (;;) {
        const pending = [...entries.values()];
        if (pending.length === 0 && settling.size === 0) break;
        for (const entry of pending) {
          if (entry.state === 'live') void stopEntry(entry, { closeSession: false });
          else if (entry.state === 'starting') {
            entry.life.abort(new Error('the agent of the session was stopped while it started'));
            await entry.opened;
          } else {
            await entry.stopped;
          }
        }
        if (settling.size > 0) await Promise.all([...settling]);
      }
    },
  };
};
