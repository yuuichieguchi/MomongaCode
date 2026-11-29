import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import type { HookExecution, HooksSettings } from '@momonga/protocol';
import { createUnsandboxed } from '@momonga/sandbox';
import type { Sandbox, SandboxPolicy } from '@momonga/sandbox';
import { hostBashShell, nodeShellHost, runStop } from '@momonga/tools';
import type { HookDeferral, HookEventFacts, HookRunContext } from '@momonga/tools';
import { createTempDir, REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED, UNCONFIGURED_NETWORK, testProcessInspector } from '@momonga/testkit';

const HOST_BASH = await hostBashShell(nodeShellHost(), process.env);

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const UNKEPT_TAIL = 'cannot hold a command to that; nothing wider is granted in its place. This sandbox accepts network "open"';

let dir = '';

beforeEach(() => {
  dir = createTempDir();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const policy = (): SandboxPolicy => ({
  writableRoots: [dir],
  writeDenied: [],
  writeDeniedLiterals: [],
  readDenied: [],
  network: 'deny',
  fileRules: EMPTY_FILE_RULES,
  protectedSet: EMPTY_PROTECTED_SET,
});

const spawnedPolicies: SandboxPolicy[] = [];

const sandboxOfKind = (kind: Sandbox['kind']): Sandbox => {
  const real = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  return {
    ...real,
    kind,
    spawn: (command, spawnPolicy, signal, descriptors) => {
      spawnedPolicies.push(spawnPolicy);
      return real.spawn(command, spawnPolicy, signal, descriptors);
    },
  };
};

const stopItem = (command: string, hosts?: string[]): HooksSettings => ({ Stop: [{ hooks: [{ type: 'command', command, ...(hosts === undefined ? {} : { hosts }) }] }] });

const contextFor = (hooks: HooksSettings, kind: Sandbox['kind'], sandboxNetwork: 'ask' | 'allow' | 'deny') => {
  const markerDir = path.join(dir, 'markers');
  fs.mkdirSync(markerDir, { recursive: true });
  const executions: HookExecution[] = [];
  const deferrals: HookDeferral[] = [];
  spawnedPolicies.length = 0;
  const context = {
    inspector: testProcessInspector(),
    hooks,
    sandbox: sandboxOfKind(kind),
    sandboxPolicy: policy(),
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
    outboundNetwork: UNCONFIGURED_NETWORK,
    sandboxNetwork,
    started: () => undefined,
    report: (execution: HookExecution) => executions.push(execution),
    eventFacts: (): HookEventFacts => ({ stdin: {}, values: {}, eventId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' }),
    defer: async (deferral: HookDeferral) => {
      deferrals.push(deferral);
    },
  } as HookRunContext;
  return { context, executions, deferrals };
};

const envDump = (): string => path.join(dir, 'env.txt');
const dumpEnv = (): string => `env > '${envDump()}'`;
const dumped = (): Record<string, string> =>
  Object.fromEntries(
    fs
      .readFileSync(envDump(), 'utf8')
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  );

describe('§9.2 an item without hosts, as main', () => {
  it('keeps the network denied for an item without hosts', async () => {
    const { context, executions } = contextFor(stopItem(dumpEnv()), 'seatbelt', 'allow');
    await runStop(context, false);
    expect(executions).toMatchObject([{ outcome: 'success', exitCode: 0 }]);
    expect(dumped()).not.toHaveProperty('HTTPS_PROXY');
    expect(spawnedPolicies.map((spawned) => spawned.network)).toEqual(['deny']);
  });
});
