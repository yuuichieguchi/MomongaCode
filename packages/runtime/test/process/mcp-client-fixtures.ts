import { PLAN_PROFILES } from '@momonga/config';
import { TEST_HELPER_SELF } from '../../../tools/test/writer-launch.ts';
import fs from 'node:fs';
import net from 'node:net';
import { closeMarkerDescriptor, DEFAULT_STOP_VALUES, FIRST_GENERATION, createMemoryCredentialStore, fixedRolePort, mcpPoolCloseBoundMs, operationLimit } from '@momonga/foundation';
import { createMcpPool, systemResolver } from '@momonga/mcp';
import type { McpAuthorizingPool, McpPoolOptions } from '@momonga/mcp';
import * as runtime from '@momonga/runtime';
import type { McpAdmin, ToolRuntime } from '@momonga/runtime';
import type { Sandbox, SandboxCommand, SandboxPolicy } from '@momonga/sandbox';
import type { RuntimeStore, Session } from '@momonga/store';
import { FAKE_LEASE, driveFakeTime, testKernelLock, testLocks, TEST_STDIO_LAUNCH, TEST_UNPROTECTED_LAUNCH, unconfiguredDerivedNetworkOf } from '@momonga/testkit';
import { nodeShellHost } from '@momonga/tools';
import { fixedSandboxBindings } from '@momonga/runtime';
import { attach } from '../../../store/test/client-fixtures.ts';
import { startHttpFixture } from '../../../mcp/test/remote-harness.ts';
import { SUCCESSFUL_HELPER_STDOUT, startGate } from '../../../mcp/test/headers-helper-fakes.ts';
import type { Gate } from '../../../mcp/test/headers-helper-fakes.ts';
import { makeCache, makeLogger, makeReporter, makeTempHome, onCleanup, openStore, recordingReapTiming, signalNever, writeUserSettings } from './helpers.ts';
import type { RecordingLogger, StoreFixture, TempHome } from './helpers.ts';

export { HELPER_AUTHORIZATION, HELPER_COMMAND, HELPER_TOKEN, SUCCESSFUL_HELPER_STDOUT } from '../../../mcp/test/headers-helper-fakes.ts';

export const SERVER = 'host';
export const SESSION_PATH = '/usr/bin:/bin';

export type HelperStep = { stdout?: string; code?: number | null; signal?: string | null; reach?: readonly string[] } | { throws: string };

const PROXY_ANSWER_BOUND_MS = 5_000;

const proxyAuthorizationOf = (env: Readonly<Record<string, string>>): string => {
  const proxy = new URL(env['HTTPS_PROXY'] ?? '');
  return `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`;
};

const reachThroughProxy = (network: SandboxPolicy['network'], env: Readonly<Record<string, string>>, host: string): Promise<void> =>
  new Promise<void>((resolve) => {
    if (typeof network !== 'object') {
      resolve();
      return;
    }
    const limit = operationLimit(signalNever(), PROXY_ANSWER_BOUND_MS, 'the answer of the proxy');
    const socket = net.connect({ port: network.loopbackPort, host: '127.0.0.1', signal: limit.signal });
    socket.on('connect', () => socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: ${proxyAuthorizationOf(env)}\r\n\r\n`));
    socket.on('data', () => socket.destroy());
    socket.on('error', () => undefined);
    socket.on('close', () => {
      limit.dispose();
      resolve();
    });
  });

export type Spawned = { command: SandboxCommand; policy: SandboxPolicy; tmpDirExisted: boolean };

const chunksOf = async function* (text: string): AsyncGenerator<Uint8Array> {
  if (text !== '') yield Buffer.from(text, 'utf8');
};

export const recordingSandbox = (script: HelperStep[], kind: Sandbox['kind'] = 'seatbelt'): Sandbox & { spawned: Spawned[] } => {
  const spawned: Spawned[] = [];
  return {
    kind,
    spawned,
    spawn: (command, policy, _signal, descriptors) => {
      if (descriptors?.markerFd !== undefined) closeMarkerDescriptor(descriptors.markerFd);
      spawned.push({ command, policy, tmpDirExisted: command.tmpDir !== undefined && fs.existsSync(command.tmpDir) });
      const step = script[Math.min(spawned.length, script.length) - 1] ?? { stdout: SUCCESSFUL_HELPER_STDOUT };
      if ('throws' in step) throw Object.assign(new Error(step.throws), { code: 'ENOENT' });
      return {
        pid: 999_989,
        pgid: 999_989,
        stdout: chunksOf(step.stdout ?? ''),
        stderr: chunksOf(''),
        exited: (async () => {
          for (const host of step.reach ?? []) await reachThroughProxy(policy.network, command.env, host);
          return { code: step.signal ? null : (step.code ?? 0), signal: step.signal ?? null, stop: 'confirmed' as const };
        })(),
        rebind: () => undefined,
      };
    },
  };
};

export type ClientFixture = StoreFixture & {
  temp: TempHome;
  toolRuntime: ToolRuntime;
  admin: McpAdmin;
  sandbox: ReturnType<typeof recordingSandbox>;
  logger: RecordingLogger;
  runPools: McpPoolOptions[];
  adminPools: McpPoolOptions[];
  settings: ReturnType<typeof runtime.createSettingsComposition>;
};

export const clientFixture = async (setup: { user: unknown | ((temp: TempHome) => unknown); script?: HelperStep[]; temp?: TempHome; generation?: number; sandboxKind?: Sandbox['kind'] }): Promise<ClientFixture> => {
  const temp = setup.temp ?? (await makeTempHome());
  if (setup.temp === undefined) writeUserSettings(temp.home, typeof setup.user === 'function' ? (setup.user as (temp: TempHome) => unknown)(temp) : setup.user);
  const fixture = openStore(temp);
  const cache = makeCache(temp.home);
  await cache.load(signalNever());
  const logger = makeLogger();
  const reporter = makeReporter();
  const sandbox = recordingSandbox(setup.script ?? [], setup.sandboxKind);
  const runPools: McpPoolOptions[] = [];
  const adminPools: McpPoolOptions[] = [];
  const composition = runtime.createSettingsComposition({ planProfiles: PLAN_PROFILES, lock: testKernelLock(), home: temp.home, platform: process.platform, cache, store: fixture.store });
  fs.mkdirSync(temp.paths.jobs, { recursive: true, mode: 0o700 });
  const toolRuntime = runtime.createToolRuntime({
    helperSelf: TEST_HELPER_SELF,
    mcpLaunch: TEST_STDIO_LAUNCH,
    childLaunch: TEST_UNPROTECTED_LAUNCH,
    hostParallelism: 8,
    kernelLock: testKernelLock(),
    lockCapability: testLocks().capability,
    version: '0.0.0-client-fixture',
    network: unconfiguredDerivedNetworkOf,
    paths: temp.paths,
    sharedPaths: temp.paths,
    generation: setup.generation ?? FIRST_GENERATION,
    role: fixedRolePort('serving'),
    home: temp.home,
    store: fixture.store,
    notifier: fixture.notifier,
    clock: fixture.clock,
    timers: fixture.timers,
    logger,
    report: reporter.report,
    sandboxes: fixedSandboxBindings(sandbox),
    shellHost: nodeShellHost(),
    settings: composition,
    reapTiming: recordingReapTiming(fixture.clock, fixture.timers),
    ...FAKE_LEASE,
    mcpRemote: {
      credentials: createMemoryCredentialStore(),
      randomToken: () => 'random-token',
      openAuthorizationUrl: () => Promise.reject(new Error('no browser in this test')),
      resolver: systemResolver,
    },
    createPool: (options) => {
      runPools.push(options);
      return createMcpPool(options);
    },
    createAdminPool: (options): McpAuthorizingPool => {
      adminPools.push(options);
      return createMcpPool(options);
    },
  });
  onCleanup(async () => {
    const graceMs = DEFAULT_STOP_VALUES.mcpCloseGraceMs;
    let closed = false;
    const closing = Promise.all([toolRuntime.mcpPools.closeAll(graceMs), toolRuntime.mcpAdmin.close(graceMs)]).finally(() => {
      closed = true;
    });
    await driveFakeTime(fixture.timers, { done: () => closed, horizonAt: fixture.timers.now() + mcpPoolCloseBoundMs(graceMs), description: 'the MCP pools to close at cleanup' });
    await closing;
  });
  return { ...fixture, temp, toolRuntime, admin: toolRuntime.mcpAdmin, sandbox, logger, runPools, adminPools, settings: composition };
};

export const gatedServer = async (): Promise<Gate> => startGate((await startHttpFixture({ era: 'legacy' })).url);

export const gatedFixture = async () => {
  const fixture = await startHttpFixture({ era: 'legacy' });
  return { fixture, gate: await startGate(fixture.url) };
};

export const callContext = (signal: AbortSignal) => ({ signal, checkpoint: () => undefined, reportProgress: () => undefined });

export const callTool = async (set: { get(name: string): unknown }, name: string, input: Record<string, unknown>, signal: AbortSignal = signalNever()): Promise<unknown> => {
  const tool = set.get(name) as { execute(input: unknown, ctx: unknown): Promise<unknown> } | undefined;
  if (tool === undefined) throw new Error(`the tool set has no ${name}`);
  return tool.execute(input, callContext(signal));
};

export const helperServer = (gate: Pick<Gate, 'url'>, extra: Record<string, unknown> = {}) => ({
  mcpServers: { [SERVER]: { type: 'http', url: gate.url, headersHelper: '/opt/host/bin/headers', keepEnv: ['SURFACE_ID'], headers: { 'X-Surface': '${SURFACE_ID:-none}' }, ...extra } },
});

export const sessionOf = (store: RuntimeStore, cwd: string, extra: { additionalDirectories?: readonly string[] } = {}): Session =>
  store.createSession({ cwd, env: { PATH: SESSION_PATH, SURFACE_ID: 'from-session-env' }, permissionMode: 'manual', model: 'default', ...extra });

export const clientOf = (store: RuntimeStore, sessionId: string | undefined, values: Record<string, string>, overrides: Record<string, unknown> = {}): string =>
  attach(store, sessionId, { values, ...overrides }).clientId;

export const runOf = async (store: RuntimeStore, sessionId: string, clientId?: string): Promise<string> => {
  const result = (await store.createRunAndEnqueue(sessionId, { input: 'hello', timeoutMs: 3_600_000, limits: {}, pins: {}, ...(clientId === undefined ? {} : { clientId }) } as never)) as { run?: { id: string } };
  const id = result.run?.id;
  if (id === undefined) throw new Error(`run was not created: ${JSON.stringify(result)}`);
  return id;
};

export const toolSetOf = async (f: ClientFixture, session: Session, runId: string, listing: { runStart?: true } = {}) => {
  const env = await f.toolRuntime.port.envFor(session, signalNever());
  return f.toolRuntime.port.toolSet(runId, { signal: signalNever(), env, ...listing });
};

export type ClientAdmin = {
  servers(sessionId: string, signal: AbortSignal, clientId?: string): ReturnType<McpAdmin['servers']>;
  folderServers(folder: { cwd: string; env: Readonly<Record<string, string>> }, signal: AbortSignal, clientId?: string): ReturnType<McpAdmin['folderServers']>;
  startAuthorization(sessionId: string, name: string, signal: AbortSignal, clientId?: string): ReturnType<McpAdmin['startAuthorization']>;
  authorization: McpAdmin['authorization'];
};

export const clientAdmin = (f: ClientFixture): ClientAdmin => f.admin as unknown as ClientAdmin;

export const helperEnvs = (f: ClientFixture): Array<Readonly<Record<string, string>>> => f.sandbox.spawned.map((entry) => entry.command.env);
