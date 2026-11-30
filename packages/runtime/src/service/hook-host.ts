import { HOOK_FOLDER_ENV } from '@momonga/foundation';
import type { SandboxNetworkSetting } from '@momonga/foundation';
import { HOOK_BLOCKING_EXIT_CODE, UNKNOWN_VALUE, hookTimeoutMs, hookWakeText } from '@momonga/protocol';
import type { HookExecution, HookRunMode, HooksSettings } from '@momonga/protocol';
import { ConfigError } from '@momonga/config';
import type { Sandbox, SandboxPolicy } from '@momonga/sandbox';
import type { DroppedHostRow, HostCommandEnding as StoredEnding, HostRecordTarget, HookApprovalAnswerResult, HostRow, HostRowKind, KnownHostRow, KnownOccurrence, RuntimeStore } from '@momonga/store';
import { callNetworkOf, hookEnvOf, hookEventIdStdinOf, hookExecutionOf, hookStdinOf, permissionRequestAnswerOf } from '@momonga/tools';
import type { ParsedHookOutput } from '@momonga/tools';
import { runHookIdentityOf } from '../worker/client-hooks.ts';
import type { RunHookIdentity } from '../worker/client-hooks.ts';
import { eventShellOf, hostRowsOf } from './host-rows.ts';
import { isTerminalStatus } from './views.ts';

export type HostNetwork = { kind: 'denied' } | { kind: 'hosts'; hosts: readonly string[] } | { kind: 'open' };

export type HostCommandRequest = {
  rowId: string;
  command: string;
  stdin: string;
  env: Readonly<Record<string, string>>;
  cwd: string;
  sandboxPolicy: SandboxPolicy;
  timeoutMs: number;
  signal: AbortSignal;
  network: HostNetwork;
};

export type HostCommandEnding =
  | { kind: 'exited'; exitCode: number; stdout: string; stderr: string; durationMs: number; refusals: readonly string[] }
  | { kind: 'signaled'; signal: string; stdout: string; stderr: string; durationMs: number; refusals: readonly string[] }
  | { kind: 'timed_out'; stdout: string; stderr: string; durationMs: number; refusals: readonly string[] }
  | { kind: 'cancelled'; stderr: string; durationMs: number; refusals: readonly string[] }
  | { kind: 'spawn_error'; error: unknown; message: string; durationMs: number; refusals: readonly string[] };

export type HostToolEnvironment = {
  env: Readonly<Record<string, string>>;
  projectDir: string;
  sandboxPolicy: SandboxPolicy;
  sandboxKind: Sandbox['kind'];
  sandboxNetwork: SandboxNetworkSetting;
};

export type HostExecution = HookExecution & { mode: HookRunMode };

export type HostRecord = { type: 'hook'; target: HostRecordTarget; execution: HostExecution } | { type: 'warning'; target: HostRecordTarget; message: string };

export type WakeInput = { rowId: string; sessionId: string; clientId: string; text: string };

export type WakeAdmission = { kind: 'accepted' } | { kind: 'refused'; message: string } | { kind: 'condition_ended' };

export type HookHostOptions = {
  store: RuntimeStore;
  generation: number;
  hooksOf(sessionId: string): Promise<HooksSettings>;
  toolEnvironmentOf(sessionId: string): Promise<HostToolEnvironment>;
  shellFolderOf(sessionId: string): string;
  runCommand(request: HostCommandRequest): Promise<HostCommandEnding>;
  notLiveGenerations(): Promise<readonly number[]>;
  reapGeneration(generation: number): Promise<void>;
  acceptWake(input: WakeInput): Promise<WakeAdmission>;
  record(entry: HostRecord): void;
  onError(error: unknown): void;
};

export type HookHost = { tick(): Promise<void>; retire(): Promise<void>; stop(): Promise<void> };

export type OccurrenceReachOptions = Pick<HookHostOptions, 'store' | 'hooksOf' | 'shellFolderOf' | 'record' | 'onError'>;

type StopCause = 'condition' | 'retire' | 'stop';

type Execution = { row: KnownHostRow; controller: AbortController; stoppedBy: StopCause | undefined; done: Promise<void> };

type Built = { execution: HostExecution; output: ParsedHookOutput | undefined };

const MODE_OF_KIND: Readonly<Record<HostRowKind, HookRunMode>> = { queue: 'async', event: 'awaited', permission: 'awaited', wake: 'rewake' };

const storedEndingOf = (ending: Exclude<HostCommandEnding, { kind: 'cancelled' }>): StoredEnding => {
  switch (ending.kind) {
    case 'exited':
      return { kind: 'exited', code: ending.exitCode };
    case 'timed_out':
      return { kind: 'timed_out' };
    case 'signaled':
      return { kind: 'signaled', signal: ending.signal };
    case 'spawn_error':
      return { kind: 'spawn_error' };
  }
};

export const hostRecordTargetOf = (store: RuntimeStore, row: Pick<HostRow, 'runId' | 'sessionId'>): HostRecordTarget => {
  if (row.runId === null) return { sessionId: row.sessionId };
  const run = store.getRun(row.runId);
  if (run === undefined) throw new Error(`the hook row of session ${row.sessionId} names the run ${row.runId}, which does not exist`);
  return isTerminalStatus(run.status) ? { sessionId: row.sessionId } : { runId: row.runId };
};

export const recordDroppedRows = (options: Pick<HookHostOptions, 'store' | 'record'>, dropped: readonly DroppedHostRow[]): void => {
  for (const { row, warning } of dropped) {
    if (warning !== null) options.record({ type: 'warning', target: hostRecordTargetOf(options.store, row), message: warning });
  }
};

const settingsOf = async (options: OccurrenceReachOptions, occurrence: KnownOccurrence, settings: Map<string, HooksSettings>): Promise<HooksSettings | ConfigError> => {
  const read = settings.get(occurrence.sessionId);
  if (read !== undefined) return read;
  const hooks = await options.hooksOf(occurrence.sessionId).catch((error: unknown) => {
    if (error instanceof ConfigError) return error;
    throw error;
  });
  if (!(hooks instanceof ConfigError)) settings.set(occurrence.sessionId, hooks);
  return hooks;
};

const reachOccurrence = async (options: OccurrenceReachOptions, occurrence: KnownOccurrence, settings: Map<string, HooksSettings>): Promise<void> => {
  const hooks = await settingsOf(options, occurrence, settings);
  if (hooks instanceof ConfigError) {
    options.store.hookHost.reach(occurrence.id, []);
    options.onError(hooks);
    return;
  }
  const subject = options.store.getRun(occurrence.subjectRunId);
  if (subject === undefined) throw new Error(`the ${occurrence.event} occurrence ${occurrence.id} is about the run ${occurrence.subjectRunId}, which does not exist`);
  const shell = eventShellOf(options.store, options.shellFolderOf, subject.sessionId);
  const reached = options.store.hookHost.reach(occurrence.id, hostRowsOf(hooks, occurrence.event, occurrence.payload, { runId: occurrence.runId, clientId: occurrence.clientId, ...shell }));
  recordDroppedRows(options, reached.dropped);
};

export const reachHookOccurrences = async (options: OccurrenceReachOptions, proceed: () => boolean): Promise<void> => {
  const settings = new Map<string, HooksSettings>();
  const unreachedSessions = new Set<string>();
  for (const occurrence of options.store.hookHost.unreached()) {
    if (!proceed()) return;
    if (unreachedSessions.has(occurrence.sessionId)) continue;
    await reachOccurrence(options, occurrence, settings).catch((error: unknown) => {
      unreachedSessions.add(occurrence.sessionId);
      options.onError(error);
    });
  }
};

const executionOf = (row: KnownHostRow, ending: Exclude<HostCommandEnding, { kind: 'cancelled' }>, timeoutMs: number): Built => {
  const mode = MODE_OF_KIND[row.kind];
  const { execution, output } = hookExecutionOf({ event: row.event, command: row.command, mode, ending, timeoutMs, exitTwoBlocks: false, notices: ending.refusals, durationMs: ending.durationMs });
  if (row.kind === 'permission' && ending.kind === 'exited' && execution.outcome === 'success') {
    const answer = permissionRequestAnswerOf(ending.stdout);
    if (answer !== undefined && 'invalid' in answer) {
      const { decision: _decision, message: _message, halted: _halted, stopReason: _stopReason, ...base } = execution;
      return { execution: { ...base, mode, outcome: 'error', message: answer.invalid }, output: undefined };
    }
  }
  return { execution: { ...execution, mode }, output };
};

const contextOf = (output: ParsedHookOutput | undefined): string | undefined => output?.additionalContext ?? output?.plainText;

const networkOf = (row: KnownHostRow, environment: HostToolEnvironment): HostNetwork | { kind: 'refused'; reason: string } => {
  if (row.hosts === undefined) return { kind: 'denied' };
  const requested = { kind: 'hosts', hosts: row.hosts } as const;
  const admission = callNetworkOf({ requested, granted: requested, sandbox: environment.sandboxKind, unkeptHosts: environment.sandboxNetwork });
  if (admission.kind === 'refused') return admission;
  const { scope } = admission;
  if (scope.kind === 'open') return { kind: 'open' };
  if (scope.kind === 'hosts') return { kind: 'hosts', hosts: scope.hosts };
  return { kind: 'denied' };
};

const identityOf = (store: RuntimeStore, row: KnownHostRow): RunHookIdentity | undefined => {
  if (row.runId === null) return undefined;
  const run = store.getRun(row.runId);
  if (run === undefined) throw new Error(`the hook row ${row.id} names the run ${row.runId}, which does not exist`);
  return runHookIdentityOf(store, run);
};

const stdinOf = (store: RuntimeStore, row: KnownHostRow, environment: HostToolEnvironment): string => {
  const { permissionMode } = row;
  const identity = identityOf(store, row);
  return JSON.stringify(
    hookStdinOf({ sessionId: row.sessionId, cwd: row.cwd, projectDir: environment.projectDir, permissionMode, ...(identity?.agent === undefined ? {} : { agent: identity.agent }) }, row.event, {
      ...(identity === undefined ? {} : { run_id: identity.root.runId }),
      ...(row.clientId === null || row.clientPid === null || row.clientStartedAt === null ? {} : { client_id: row.clientId, client_pid: row.clientPid, client_started_at: row.clientStartedAt }),
      ...hookEventIdStdinOf(row.eventId),
      ...row.payload,
    }),
  );
};

type PreparedCommand = Omit<HostCommandRequest, 'rowId' | 'command' | 'timeoutMs' | 'signal'>;

type Preparation = { kind: 'prepared'; command: PreparedCommand } | { kind: 'network_refused'; reason: string } | { kind: 'failed'; ending: Extract<HostCommandEnding, { kind: 'spawn_error' }> };

const prepare = async (options: HookHostOptions, row: KnownHostRow): Promise<Exclude<Preparation, { kind: 'failed' }>> => {
  const { store } = options;
  const environment = await options.toolEnvironmentOf(row.sessionId);
  const network = networkOf(row, environment);
  if (network.kind === 'refused') return { kind: 'network_refused', reason: network.reason };
  const values = store.hookHost.valuesOf(row.id);
  return {
    kind: 'prepared',
    command: {
      stdin: stdinOf(store, row, environment),
      env: { ...hookEnvOf(environment.env, row.keepEnv, values ?? undefined), [HOOK_FOLDER_ENV]: environment.projectDir },
      cwd: row.cwd,
      sandboxPolicy: environment.sandboxPolicy,
      network,
    },
  };
};

const preparationOf = (options: HookHostOptions, row: KnownHostRow): Promise<Preparation> =>
  prepare(options, row).then(
    (prepared): Preparation => prepared,
    (error: unknown): Preparation => ({ kind: 'failed', ending: { kind: 'spawn_error', error, message: error instanceof Error ? error.message : String(error), durationMs: 0, refusals: [] } }),
  );

export const startHookHost = (options: HookHostOptions): HookHost => {
  const { store, generation } = options;
  const executions = new Map<string, Execution>();
  const reaped = new Set<number>();
  let leftByPredecessor: readonly string[] | undefined;
  let phase: 'serving' | 'retiring' | 'stopped' = 'serving';
  let ticking: Promise<void> = Promise.resolve();

  const serving = (): boolean => phase === 'serving';

  const clientOf = (row: KnownHostRow): string => {
    if (row.clientId === null) throw new Error(`the ${row.kind} row ${row.id} of ${row.event} names no client`);
    return row.clientId;
  };

  const record = (row: KnownHostRow, execution: HostExecution): void => {
    options.record({ type: 'hook', target: hostRecordTargetOf(store, row), execution });
  };

  const wake = async (row: KnownHostRow, ending: Extract<HostCommandEnding, { kind: 'exited' }>, execution: HostExecution): Promise<void> => {
    const admission = await options.acceptWake({ rowId: row.id, sessionId: row.sessionId, clientId: clientOf(row), text: hookWakeText({ command: row.command, stdout: ending.stdout, stderr: ending.stderr }) });
    switch (admission.kind) {
      case 'condition_ended':
        return;
      case 'accepted':
        record(row, { hookEvent: row.event, command: row.command, mode: 'rewake', outcome: 'success', exitCode: ending.exitCode, ...(execution.systemMessage === undefined ? {} : { systemMessage: execution.systemMessage }), durationMs: execution.durationMs });
        return;
      case 'refused':
        record(row, { hookEvent: row.event, command: row.command, mode: 'rewake', outcome: 'error', exitCode: ending.exitCode, message: admission.message, ...(execution.systemMessage === undefined ? {} : { systemMessage: execution.systemMessage }), durationMs: execution.durationMs });
        return;
    }
  };

  const answer = async (row: KnownHostRow, ending: Exclude<HostCommandEnding, { kind: 'cancelled' }>): Promise<HookApprovalAnswerResult['kind'] | 'none'> => {
    if (ending.kind !== 'exited' || ending.exitCode !== 0) return 'none';
    const given = permissionRequestAnswerOf(ending.stdout);
    if (given === undefined || 'invalid' in given) return 'none';
    const answered = given.answer === 'reject_once' && given.message !== undefined ? await store.answerApprovalFromHook(row.id, given.answer, { message: given.message }) : await store.answerApprovalFromHook(row.id, given.answer);
    return answered.kind;
  };

  const conclude = async (row: KnownHostRow, ending: Exclude<HostCommandEnding, { kind: 'cancelled' }>, built: Built): Promise<void> => {
    if (row.kind === 'wake' && ending.kind === 'exited' && ending.exitCode === HOOK_BLOCKING_EXIT_CODE) {
      await wake(row, ending, built.execution);
      return;
    }
    if (row.kind === 'permission') {
      const answered = await answer(row, ending);
      const finished = store.hookHost.finish(row.id, generation, storedEndingOf(ending));
      if (answered === 'applied' || (answered !== 'condition_ended' && finished.kind === 'recorded')) record(row, built.execution);
      return;
    }
    const finished = store.hookHost.finish(row.id, generation, storedEndingOf(ending));
    if (finished.kind === 'condition_ended') return;
    const context = built.execution.outcome === 'success' ? contextOf(built.output) : undefined;
    if (row.kind === 'event' && row.event === 'SessionStart') {
      const halt = built.execution.outcome === 'success' ? built.output?.halt : undefined;
      store.sessionFacts.holdStartOutcome(row.sessionId, clientOf(row), {
        execution: built.execution,
        ...(context === undefined ? {} : { context }),
        ...(halt === undefined ? {} : { halt: { reason: halt.reason ?? '' } }),
      });
      return;
    }
    if (row.kind === 'queue' && context !== undefined) store.sessionFacts.addPendingContext(row.sessionId, { event: row.event, text: context });
    record(row, built.execution);
  };

  type Ended = HostCommandEnding | { kind: 'none' };

  const endedByStop = (entry: Execution, ended: Ended): ended is Extract<HostCommandEnding, { kind: 'cancelled' }> | { kind: 'none' } => ended.kind === 'cancelled' || (ended.kind === 'none' && entry.stoppedBy !== undefined);

  const leaveStopped = (entry: Execution): void => {
    if (entry.stoppedBy !== 'stop') store.hookHost.release(entry.row.id, generation);
  };

  const endFailed = (entry: Execution, ended: Ended, error: unknown): void => {
    options.onError(error);
    const status = store.hookHost.get(entry.row.id)?.status;
    if (status === UNKNOWN_VALUE || status !== 'running') return;
    if (endedByStop(entry, ended)) leaveStopped(entry);
    else store.hookHost.finish(entry.row.id, generation, { kind: 'spawn_error' });
  };

  const run = async (entry: Execution, reached: (ending: HostCommandEnding) => void): Promise<void> => {
    const { row } = entry;
    const timeoutMs = hookTimeoutMs(row.event, row);
    const preparation = await preparationOf(options, row);
    if (preparation.kind === 'failed') {
      reached(preparation.ending);
      await conclude(row, preparation.ending, executionOf(row, preparation.ending, timeoutMs));
      return;
    }
    if (preparation.kind === 'network_refused') {
      const refused = { kind: 'spawn_error', error: new Error(preparation.reason), message: preparation.reason, durationMs: 0, refusals: [] } as const;
      reached(refused);
      const finished = store.hookHost.finish(row.id, generation, storedEndingOf(refused));
      if (finished.kind === 'recorded') record(row, { hookEvent: row.event, command: row.command, mode: MODE_OF_KIND[row.kind], outcome: 'error', message: preparation.reason, durationMs: 0 });
      return;
    }
    const ending = await options.runCommand({ ...preparation.command, rowId: row.id, command: row.command, timeoutMs, signal: entry.controller.signal });
    reached(ending);
    if (endedByStop(entry, ending)) {
      if (entry.stoppedBy === undefined) throw new Error(`the hook command of row ${row.id} reported a stop that the host did not ask for`);
      leaveStopped(entry);
      return;
    }
    await conclude(row, ending, executionOf(row, ending, timeoutMs));
  };

  const execute = async (entry: Execution): Promise<void> => {
    let ended: Ended = { kind: 'none' };
    try {
      await run(entry, (ending) => {
        ended = ending;
      });
    } catch (error) {
      endFailed(entry, ended, error);
    }
  };

  const tick = (): Promise<void> => {
    ticking = ticking.then(tickOnce).catch(options.onError);
    return ticking;
  };

  const launch = (row: KnownHostRow): void => {
    const entry: Execution = { row, controller: new AbortController(), stoppedBy: undefined, done: Promise.resolve() };
    executions.set(row.id, entry);
    entry.done = execute(entry)
      .catch(options.onError)
      .finally(() => {
        executions.delete(row.id);
        void tick();
      });
  };

  const stopEntry = (entry: Execution, cause: StopCause): void => {
    if (entry.stoppedBy !== undefined) return;
    entry.stoppedBy = cause;
    entry.controller.abort();
  };

  const reapGeneration = async (gone: number): Promise<void> => {
    await options.reapGeneration(gone);
    store.hookHost.generationGone(gone);
    reaped.add(gone);
  };

  const reapGone = async (): Promise<void> => {
    for (const gone of await options.notLiveGenerations()) {
      if (gone === generation || reaped.has(gone)) continue;
      await reapGeneration(gone).catch(options.onError);
    }
  };

  const settleLeftByPredecessor = async (left: readonly string[]): Promise<void> => {
    if (left.length === 0) return;
    await options.reapGeneration(generation);
    store.hookHost.generationGone(generation, left);
    leftByPredecessor = [];
  };

  const stopEndedConditions = (): void => {
    for (const entry of executions.values()) {
      if ((entry.row.kind === 'permission' || entry.row.kind === 'wake') && !store.hookHost.conditionHolds(entry.row.id)) stopEntry(entry, 'condition');
    }
  };

  const startRows = (): void => {
    for (const candidate of store.hookHost.startable(generation)) {
      if (!serving()) return;
      const started = store.hookHost.start(candidate.id, generation);
      if (started.kind === 'started') launch(started.row);
    }
  };

  const tickOnce = async (): Promise<void> => {
    if (!serving()) return;
    leftByPredecessor ??= store.hookHost.runningBy(generation);
    await reapGone().catch(options.onError);
    await settleLeftByPredecessor(leftByPredecessor).catch(options.onError);
    await reachHookOccurrences(options, serving);
    if (!serving()) return;
    stopEndedConditions();
    startRows();
  };

  const settled = (): Promise<unknown> => Promise.all([...executions.values()].map((entry) => entry.done));

  return {
    tick,
    retire: async () => {
      if (phase === 'serving') phase = 'retiring';
      await ticking;
      for (const entry of executions.values()) if (entry.row.kind === 'permission' || entry.row.kind === 'wake') stopEntry(entry, 'retire');
      await settled();
    },
    stop: async () => {
      phase = 'stopped';
      await ticking;
      for (const entry of executions.values()) stopEntry(entry, 'stop');
      await settled();
    },
  };
};
