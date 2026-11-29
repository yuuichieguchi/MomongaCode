import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SANDBOX_NETWORK, EMPTY_FILE_RULES, EMPTY_PROTECTED_SET, POLL_INTERVAL_MS, systemWaitTiming, waitUntil as foundationWaitUntil } from '@momonga/foundation';
import type { HookExecution, HooksSettings } from '@momonga/protocol';
import { createUnsandboxed } from '@momonga/sandbox';
import type { Sandbox } from '@momonga/sandbox';
import { createToolHooks, hostBashShell, nodeShellHost } from '@momonga/tools';
import type { HookDeferral, HookEventFacts, HookRunContext } from '@momonga/tools';
import { createTempDir, killGroupsForCleanup, TEST_CHILD_UNPROTECTED, testProcessInspector, UNCONFIGURED_NETWORK } from '@momonga/testkit';

const HOST_BASH = await hostBashShell(nodeShellHost(), process.env);

const TEST_BOUND_MS = 15_000;
const CONDITION_BOUND_MS = 3_000;

let dir = '';
let spawnedGroups: number[] = [];
let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};

beforeEach(() => {
  dir = createTempDir();
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(async () => {
  process.off('unhandledRejection', onUnhandled);
  await killGroupsForCleanup(spawnedGroups.splice(0));
  fs.rmSync(dir, { recursive: true, force: true });
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitUntil = async (condition: () => boolean): Promise<boolean> =>
  (await foundationWaitUntil(systemWaitTiming, async () => (condition() ? true : undefined), { intervalMs: POLL_INTERVAL_MS, deadline: systemWaitTiming.monotonicMs() + CONDITION_BOUND_MS })).kind === 'found';

type Settled = { kind: 'rejected'; error: unknown } | { kind: 'resolved' };

const settledWithin = async (promise: Promise<unknown>): Promise<Settled | { kind: 'hung' }> => {
  let settled: Settled | undefined;
  void promise.then(
    () => {
      settled = { kind: 'resolved' };
    },
    (error: unknown) => {
      settled = { kind: 'rejected', error };
    },
  );
  const outcome = await foundationWaitUntil(systemWaitTiming, async () => settled, { intervalMs: POLL_INTERVAL_MS, deadline: systemWaitTiming.monotonicMs() + CONDITION_BOUND_MS });
  return outcome.kind === 'found' ? outcome.value : { kind: 'hung' };
};

const recordingSandbox = (inner: Sandbox): Sandbox => ({
  kind: inner.kind,
  spawn: async (command, policy, signal, descriptors) => {
    const child = await inner.spawn(command, policy, signal, descriptors);
    spawnedGroups.push(child.pgid);
    return child;
  },
});

const LOOPING = 'while true; do sleep 0.05; done';

const contextFor = (hooks: HooksSettings, ports: { eventFacts: () => HookEventFacts; defer: (deferral: HookDeferral) => Promise<void> }) => {
  const markerDir = path.join(dir, 'markers');
  fs.mkdirSync(markerDir, { recursive: true });
  const executions: HookExecution[] = [];
  const context: HookRunContext = {
    hooks,
    sandbox: recordingSandbox(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 })),
    sandboxPolicy: { writableRoots: [dir], writeDenied: [], writeDeniedLiterals: [], readDenied: [], network: 'deny', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET },
    env: { PATH: '/usr/bin:/bin' },
    shell: HOST_BASH,
    shellHost: nodeShellHost(),
    cwd: dir,
    projectDir: dir,
    markerDir,
    runId: 'run-1',
    session: { id: 's1', permissionMode: 'manual' },
    clock: { now: () => Date.now() },
    signal: new AbortController().signal,
    deadlineAt: Date.now() + 60_000,
    drainIdleMs: 1000,
    started: () => undefined,
    report: (execution: HookExecution) => void executions.push(execution),
    inspector: testProcessInspector(),
    eventFacts: ports.eventFacts,
    defer: ports.defer,
    sandboxNetwork: DEFAULT_SANDBOX_NETWORK,
    outboundNetwork: UNCONFIGURED_NETWORK,
  };
  return { context, executions, markerDir };
};

const heldMarkers = (markerDir: string): string[] => fs.readdirSync(markerDir).filter((name) => name.startsWith('hook-'));

describe.runIf(process.platform === 'darwin' || process.platform === 'linux')('an error of the eventFacts or defer port of a hook run', () => {
  it('an eventFacts that throws rejects the run with that error promptly and starts no hook', async () => {
    const storeError = new Error('the store could not be read');
    const hooks: HooksSettings = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: LOOPING }, { type: 'command', command: 'exit 0', async: true }] }] };
    const deferrals: HookDeferral[] = [];
    const { context, markerDir } = contextFor(hooks, {
      eventFacts: () => {
        throw storeError;
      },
      defer: async (deferral) => {
        deferrals.push(deferral);
      },
    });
    const settled = await settledWithin(createToolHooks(context).preToolUse({ callId: 'c1', toolName: 'Bash', input: { command: 'ls' } }));
    expect(settled).toEqual({ kind: 'rejected', error: storeError });
    expect(spawnedGroups).toEqual([]);
    expect(deferrals).toEqual([]);
    expect(heldMarkers(markerDir)).toEqual([]);
    expect(unhandled).toEqual([]);
  }, TEST_BOUND_MS);

  it('reads the facts once per event: both commands of the event get the same stdin fields and kept values', async () => {
    const factsOfCall: HookEventFacts[] = [
      { stdin: { client_name: 'first-client', run_id: 'run-first' }, values: { KEPT_VALUE: 'first-value' }, eventId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' },
      { stdin: { client_name: 'second-client', run_id: 'run-second' }, values: { KEPT_VALUE: 'second-value' }, eventId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c' },
    ];
    let asked = 0;
    const capture = (name: string): string => `cat > '${path.join(dir, `${name}.stdin`)}'; printf '%s' "$KEPT_VALUE" > '${path.join(dir, `${name}.env`)}'`;
    const hooks: HooksSettings = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: capture('one'), keepEnv: ['KEPT_VALUE'] }, { type: 'command', command: capture('two'), keepEnv: ['KEPT_VALUE'] }] }] };
    const { context } = contextFor(hooks, {
      eventFacts: () => factsOfCall[Math.min(asked++, 1)] as HookEventFacts,
      defer: async () => undefined,
    });
    const settled = await settledWithin(createToolHooks(context).preToolUse({ callId: 'c1', toolName: 'Bash', input: { command: 'ls' } }));
    expect(settled).toEqual({ kind: 'resolved' });
    expect(asked).toBe(1);
    const stdinOf = (name: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(dir, `${name}.stdin`), 'utf8')) as Record<string, unknown>;
    expect(stdinOf('one')).toMatchObject({ client_name: 'first-client', run_id: 'run-first', event_id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' });
    expect(stdinOf('two')).toMatchObject({ client_name: 'first-client', run_id: 'run-first', event_id: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' });
    expect(fs.readFileSync(path.join(dir, 'one.env'), 'utf8')).toBe('first-value');
    expect(fs.readFileSync(path.join(dir, 'two.env'), 'utf8')).toBe('first-value');
    expect(unhandled).toEqual([]);
  }, TEST_BOUND_MS);

  it('a defer that rejects rejects the run with that error promptly and the awaited item does not stay running', async () => {
    const deferError = new Error('the deferral could not be stored');
    const deferrals: HookDeferral[] = [];
    const hooks: HooksSettings = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: LOOPING }, { type: 'command', command: 'exit 0', async: true }] }] };
    const { context, markerDir } = contextFor(hooks, {
      eventFacts: () => ({ stdin: {}, values: {}, eventId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' }),
      defer: async (deferral) => {
        deferrals.push(deferral);
        throw deferError;
      },
    });
    const settled = await settledWithin(createToolHooks(context).preToolUse({ callId: 'c1', toolName: 'Bash', input: { command: 'ls' } }));
    expect(settled).toEqual({ kind: 'rejected', error: deferError });
    expect(deferrals.map((deferral) => deferral.commands.map((command) => command.command))).toEqual([['exit 0']]);
    await waitUntil(() => spawnedGroups.length > 0);
    expect(await waitUntil(() => spawnedGroups.every((pgid) => !isAlive(pgid)))).toBe(true);
    expect(await waitUntil(() => heldMarkers(markerDir).length === 0)).toBe(true);
    expect(unhandled).toEqual([]);
  }, TEST_BOUND_MS);
});
