import * as runtime from '@momonga/runtime';
import { vi } from 'vitest';
import { inboxFullMessage } from '@momonga/protocol';
import type { HooksSettings } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import type { Sandbox } from '@momonga/sandbox';
import { afterMicrotasks } from '@momonga/testkit';
import type { FakeClock } from '@momonga/testkit';
import { harness, mustClaim } from '../../../store/test/helpers.ts';
import { pollFor } from './helpers.ts';

export { attach, row } from '../../../store/test/client-fixtures.ts';
export { STARTED_AT } from '../../../store/test/client-fixtures.ts';
export { cancelToEnd, enqueue, mustClaim, newSession, openStoreAt } from '../../../store/test/helpers.ts';

export const WAKE_TERMS = { timeoutMs: 60_000, limits: { maxSteps: 10 }, pins: {} };

export type HostCommandEnding =
  | { kind: 'exited'; exitCode: number; stdout: string; stderr: string; durationMs: number; refusals: string[] }
  | { kind: 'signaled'; signal: string; stdout: string; stderr: string; durationMs: number; refusals: string[] }
  | { kind: 'timed_out'; stdout: string; stderr: string; durationMs: number; refusals: string[] }
  | { kind: 'cancelled'; stderr: string; durationMs: number; refusals: string[] }
  | { kind: 'spawn_error'; error: unknown; message: string; durationMs: number; refusals: string[] };

export type HostCommandRequest = {
  rowId: string;
  command: string;
  stdin: string;
  env: Readonly<Record<string, string>>;
  cwd: string;
  sandboxPolicy: unknown;
  timeoutMs: number;
  signal: AbortSignal;
  network: { kind: 'denied' } | { kind: 'hosts'; hosts: readonly string[] } | { kind: 'open' };
};

export type ToolEnvironment = {
  env: Readonly<Record<string, string>>;
  projectDir: string;
  sandboxPolicy: unknown;
  sandboxKind: Sandbox['kind'];
  sandboxNetwork: 'ask' | 'allow' | 'deny';
};

export type HostExecution = { hookEvent: string; command: string; mode: 'awaited' | 'async' | 'rewake'; outcome: string; exitCode?: number; message?: string; systemMessage?: string };

export type HostRecord =
  | { type: 'hook'; target: { runId: string } | { sessionId: string }; execution: HostExecution }
  | { type: 'warning'; target: { runId: string } | { sessionId: string }; message: string };

export type WakeInput = { rowId: string; sessionId: string; clientId: string; text: string };
export type WakeAdmission = { kind: 'accepted' } | { kind: 'refused'; message: string } | { kind: 'condition_ended' };

export type HookHost = { tick(): Promise<void>; retire(): Promise<void>; stop(): Promise<void> };

export type HookHostOptions = {
  store: RuntimeStore;
  generation: number;
  clock: FakeClock;
  hooksOf(sessionId: string): Promise<HooksSettings>;
  toolEnvironmentOf(sessionId: string): Promise<ToolEnvironment>;
  shellFolderOf(sessionId: string): string;
  runCommand(request: HostCommandRequest): Promise<HostCommandEnding>;
  notLiveGenerations(): Promise<readonly number[]>;
  reapGeneration(generation: number): Promise<void>;
  acceptWake(input: WakeInput): Promise<WakeAdmission>;
  record(entry: HostRecord): void;
  onError(error: unknown): void;
};

export const startHookHost = (options: HookHostOptions): HookHost => {
  const start = (runtime as Record<string, unknown>)['startHookHost'];
  if (typeof start !== 'function') throw new Error('@momonga/runtime does not export startHookHost');
  return start(options) as HookHost;
};

export const requireHookHost = (): void => {
  if (typeof (runtime as Record<string, unknown>)['startHookHost'] !== 'function') throw new Error('@momonga/runtime does not export startHookHost');
};

export type Started = {
  request: HostCommandRequest;
  stopped(): boolean;
  exit(exitCode: number, output?: { stdout?: string; stderr?: string; refusals?: string[] }): void;
  signal(name: string): void;
  timeOut(): void;
  notStarted(message: string): void;
  endByStop(): void;
};

export const fakeRunner = (log: string[] = [], options: { endOnStop?: boolean } = {}) => {
  const started: Started[] = [];
  const runCommand = (request: HostCommandRequest): Promise<HostCommandEnding> => {
    log.push(`start ${request.command}`);
    return new Promise<HostCommandEnding>((resolve) => {
      const entry: Started = {
        request,
        stopped: () => request.signal.aborted,
        exit: (exitCode, output = {}) => resolve({ kind: 'exited', exitCode, stdout: output.stdout ?? '', stderr: output.stderr ?? '', durationMs: 1, refusals: output.refusals ?? [] }),
        signal: (name) => resolve({ kind: 'signaled', signal: name, stdout: '', stderr: '', durationMs: 1, refusals: [] }),
        timeOut: () => resolve({ kind: 'timed_out', stdout: '', stderr: '', durationMs: request.timeoutMs, refusals: [] }),
        notStarted: (message) => resolve({ kind: 'spawn_error', error: new Error(message), message, durationMs: 0, refusals: [] }),
        endByStop: () => resolve({ kind: 'cancelled', stderr: '', durationMs: 1, refusals: [] }),
      };
      if (options.endOnStop !== false) request.signal.addEventListener('abort', () => entry.endByStop(), { once: true });
      started.push(entry);
    });
  };
  const of = (command: string): Started => {
    const found = started.filter((entry) => entry.request.command === command);
    const last = found[found.length - 1];
    if (last === undefined) throw new Error(`no command ${command} was started; started: ${started.map((entry) => entry.request.command).join(', ')}`);
    return last;
  };
  return { started, runCommand, of, commands: () => started.map((entry) => entry.request.command) };
};

export const shellFolderOfSession = (store: RuntimeStore) => (sessionId: string): string => {
  const session = store.getSession(sessionId);
  if (session === undefined) throw new Error(`session ${sessionId} does not exist`);
  return session.cwd;
};

export const TOOL_ENVIRONMENT: ToolEnvironment = {
  env: { PATH: '/usr/bin', MOMONGACODE: '1', SURFACE_ID: 'from-session-env' },
  projectDir: '/work/a',
  sandboxPolicy: { kind: 'test-policy' },
  sandboxKind: 'seatbelt',
  sandboxNetwork: 'deny',
};

const trackedStoreCalls: Array<{ mock: { results: Array<{ value: unknown }> } }> = [];
const awaitedResults = new WeakSet<object>();

const unawaitedStoreCalls = (): Promise<unknown>[] =>
  trackedStoreCalls.flatMap((spy) =>
    spy.mock.results.flatMap((result) => {
      const value = result.value;
      if (!(value instanceof Promise) || awaitedResults.has(value)) return [];
      awaitedResults.add(value);
      return [value.catch(() => undefined)];
    }),
  );

export const settle = async (): Promise<void> => {
  for (let round = 0; round < 20; round += 1) {
    for (let turn = 0; turn < 10; turn += 1) await afterMicrotasks();
    const pending = unawaitedStoreCalls();
    if (pending.length === 0) return;
    await Promise.all(pending);
  }
};

export type HostSetup = {
  generation?: number;
  hooks?: HooksSettings;
  toolEnvironment?: ToolEnvironment;
  toolEnvironmentOf?: (sessionId: string) => Promise<ToolEnvironment>;
  shellFolderOf?: (sessionId: string) => string;
  notLive?: number[];
  wake?: (input: WakeInput) => WakeAdmission | Promise<WakeAdmission>;
  endOnStop?: boolean;
  hooksOf?: (sessionId: string, settings: HooksSettings) => Promise<HooksSettings>;
  reapGeneration?: (generation: number) => Promise<void>;
  runCommand?: (request: HostCommandRequest, run: (request: HostCommandRequest) => Promise<HostCommandEnding>) => Promise<HostCommandEnding>;
  store?: RuntimeStore;
  clock?: FakeClock;
};

const runCommandOf = (given: HostSetup['runCommand'], run: (request: HostCommandRequest) => Promise<HostCommandEnding>) => (given === undefined ? run : (request: HostCommandRequest) => given(request, run));

export const hostHarness = (setup: HostSetup = {}) => {
  requireHookHost();
  const base = setup.store === undefined || setup.clock === undefined ? harness({ generation: setup.generation ?? 1 }) : undefined;
  const store = setup.store ?? base!.store;
  const clock = setup.clock ?? base!.clock;
  const log: string[] = [];
  const runner = fakeRunner(log, setup.endOnStop === undefined ? {} : { endOnStop: setup.endOnStop });
  const records: HostRecord[] = [];
  const wakes: WakeInput[] = [];
  const errors: unknown[] = [];
  const reaped: number[] = [];
  const notLive = setup.notLive ?? [];
  const settings: { value: HooksSettings } = { value: setup.hooks ?? {} };
  const hooksAsked: string[] = [];
  const generation = setup.generation ?? 1;
  const finished = vi.spyOn(store.hookHost, 'finish');
  const released = vi.spyOn(store.hookHost, 'release');
  const held = vi.spyOn(store.sessionFacts, 'holdStartOutcome');
  for (const spy of [vi.spyOn(store.hookHost, 'wake'), vi.spyOn(store, 'resolveApproval'), vi.spyOn(store, 'answerApprovalFromHook'), vi.spyOn(store.sessionFacts, 'addPendingContext'), finished, held]) if (!trackedStoreCalls.includes(spy)) trackedStoreCalls.push(spy);
  const storeWake = async (input: WakeInput): Promise<WakeAdmission> => {
    const woke = await store.hookHost.wake(input.rowId, generation, { text: input.text, run: WAKE_TERMS });
    if (woke.kind === 'refused') return { kind: 'refused', message: inboxFullMessage() };
    return woke.kind === 'accepted' ? { kind: 'accepted' } : { kind: 'condition_ended' };
  };
  const host = startHookHost({
    store,
    generation,
    clock,
    hooksOf: async (sessionId) => {
      hooksAsked.push(sessionId);
      return setup.hooksOf === undefined ? settings.value : setup.hooksOf(sessionId, settings.value);
    },
    toolEnvironmentOf: setup.toolEnvironmentOf ?? (async () => setup.toolEnvironment ?? TOOL_ENVIRONMENT),
    shellFolderOf: setup.shellFolderOf ?? shellFolderOfSession(store),
    runCommand: runCommandOf(setup.runCommand, runner.runCommand),
    notLiveGenerations: async () => notLive,
    reapGeneration: async (generation) => {
      log.push(`reap ${generation}`);
      if (setup.reapGeneration !== undefined) await setup.reapGeneration(generation);
      reaped.push(generation);
    },
    acceptWake: async (input) => {
      wakes.push(input);
      return setup.wake === undefined ? storeWake(input) : setup.wake(input);
    },
    record: (entry) => records.push(entry),
    onError: (error) => errors.push(error),
  });
  const tick = async (): Promise<void> => {
    await host.tick();
    await settle();
  };
  const setHooks = (hooks: HooksSettings): void => {
    settings.value = hooks;
  };
  const finishesOf = (rowId: string) => finished.mock.calls.filter((call) => call[0] === rowId).map((call) => ({ generation: call[1], ending: call[2] }));
  return { store, clock, host, tick, runner, records, wakes, errors, reaped, log, dbPath: base?.dbPath, setHooks, hooksAsked, finished, released, held, finishesOf };
};

export const PERMISSION_OPTIONS = [
  { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' as const },
  { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' as const },
];

export const pendingApproval = async (store: RuntimeStore, sessionId: string, clientId: string | undefined) => {
  const created = await store.createRunAndEnqueue(sessionId, { input: 'x', timeoutMs: 60_000, limits: { maxSteps: 1 }, pins: {}, ...(clientId === undefined ? {} : { clientId }) });
  if (created.kind !== 'created') throw new Error(`expected a run, got ${created.kind}`);
  const claim = mustClaim(store, 'w1');
  store.append(claim, [{ type: 'tool.call', callId: 'call_1', providerCallId: 'call_1', name: 'Write', kind: 'edit', title: 'Write', rawInput: {} }]);
  const requested = await store.requestApproval(claim, { callId: 'call_1', options: PERMISSION_OPTIONS, event: { subjectDigest: 'a'.repeat(64), reason: 'edits', shown: { title: 'approval', input: {} } } });
  if (requested.kind !== 'ok') throw new Error(`expected an approval, got ${requested.kind}`);
  return { run: created.run, approval: requested.approval, claim };
};

export const hookRecords = (records: readonly HostRecord[]) => records.filter((entry): entry is Extract<HostRecord, { type: 'hook' }> => entry.type === 'hook');

export const permissionHooksEnded = (store: RuntimeStore, runId: string) =>
  (store.readRunEvents(runId, 0, 1000) as ReadonlyArray<{ type: string }>).filter((event) => event.type === 'tool.permission.hooks_ended').map((event) => ({ approvalId: (event as unknown as { approvalId: string }).approvalId }));

export const until = (condition: () => boolean, description: string): Promise<void> => pollFor(condition, 5_000, description);
