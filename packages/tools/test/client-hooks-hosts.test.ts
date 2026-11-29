import fs from 'node:fs';
import net from 'node:net';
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

const refusesConnection = (url: string): Promise<boolean> =>
  new Promise((resolve) => {
    const { hostname, port } = new URL(url);
    const socket = net.connect({ host: hostname, port: Number(port) });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });

describe('§9.2 a hosts item where the sandbox cannot name hosts', () => {
  it('refuses the hook with the tool rule reason when sandboxNetwork is deny, and the command does not run', async () => {
    const { context, executions } = contextFor(stopItem(dumpEnv(), ['example.com']), 'none', 'deny');
    await runStop(context, false);
    expect(fs.existsSync(envDump())).toBe(false);
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({ hookEvent: 'Stop', outcome: 'error' });
    expect(executions[0]?.message).toContain('the sandbox in use (none) ' + UNKEPT_TAIL + ', which the setting sandboxNetwork is deny refuses');
  });

  it.each(['ask', 'allow'] as const)('opens the network when sandboxNetwork is %s and runs the command', async (setting) => {
    const { context, executions } = contextFor(stopItem(dumpEnv(), ['example.com']), 'none', setting);
    await runStop(context, false);
    expect(executions).toMatchObject([{ hookEvent: 'Stop', outcome: 'success', exitCode: 0 }]);
    expect(fs.existsSync(envDump())).toBe(true);
    expect(spawnedPolicies.map((spawned) => spawned.network)).toEqual(['allow']);
  });
});

describe('§9.2 a hosts item where the sandbox can name hosts', () => {
  it('runs with the egress proxy for exactly those hosts and closes it after the command ended', async () => {
    const { context, executions } = contextFor(stopItem(dumpEnv(), ['example.com']), 'seatbelt', 'deny');
    await runStop(context, false);
    expect(executions).toMatchObject([{ outcome: 'success', exitCode: 0 }]);
    const proxy = dumped()['HTTPS_PROXY'];
    expect(proxy).toMatch(/^http:\/\/.+:\d+$/);
    expect(spawnedPolicies).toHaveLength(1);
    expect(spawnedPolicies[0]?.network).toEqual({ loopbackPort: Number(new URL(proxy ?? 'http://x:1').port) });
    expect(await refusesConnection(proxy ?? 'http://127.0.0.1:1')).toBe(true);
  });

});
