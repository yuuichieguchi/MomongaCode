import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import path from 'node:path';
import {
  EMPTY_FILE_RULES,
  EMPTY_PROTECTED_SET,
  childEnvironmentOn,
  createOwnedDirectorySync,
  helperCommandLine,
  nodeFileSystem,
  parseOutsideJson,
  resolveLayoutLocks,
  systemRandom,
  systemTiming,
} from '@momonga/foundation';
import type { HelperSelf, KernelLockMechanism, OutboundNetwork, Timing } from '@momonga/foundation';
import { DEFAULT_BWRAP_PATH, createBubblewrapSandbox, nodeFilesystemPort, probeBubblewrap } from './bubblewrap.ts';
import type { BubblewrapProbe } from './bubblewrap.ts';
import { SANDBOX_CHECK_HELPER } from './check-helper.ts';
import { EGRESS_PROXY_HOST, startEgressProxy } from './egress-proxy.ts';
import { createMxcSandbox, mxcFailureOf } from './mxc.ts';
import type { MxcReadRoots } from './mxc.ts';
import { mxcNotRunReason, probeMxc } from './mxc-probe.ts';
import type { MxcProbe } from './mxc-probe.ts';
import { mxcReadRootsOf } from './mxc-read-roots.ts';
import { createPlaceholderJournal, heldMountPoints } from './placeholder-journal.ts';
import { SANDBOX_KILL_GRACE_MS, SANDBOX_STOP_BOUND_MS } from './process.ts';
import { NETWORK_RELAY_HELPER } from './relay.ts';
import { DEFAULT_SANDBOX_EXEC_PATH, createSeatbeltSandbox } from './seatbelt.ts';
import type { Sandbox, SandboxExit, SandboxPolicy } from './types.ts';

export type SandboxProbeId = 'write-outside' | 'read-denied' | 'network-deny' | 'egress-proxy' | 'unix-socket';
export type SandboxProbeStatus = 'blocked' | 'leaked' | 'skipped' | 'not_applicable' | 'error';

export type SandboxProbeResult = {
  readonly id: SandboxProbeId;
  readonly title: string;
  readonly status: SandboxProbeStatus;
  readonly detail: string;
  readonly durationMs: number;
};

export type SandboxCheckReport = {
  readonly platform: NodeJS.Platform;
  readonly backend: 'seatbelt' | 'bubblewrap' | 'mxc' | 'none';
  readonly scope?: string;
  readonly launcher: string | null;
  readonly configuredSandbox: string;
  readonly warning?: string;
  readonly probes: readonly SandboxProbeResult[];
  readonly ok: boolean;
  readonly durationMs: number;
};

export type SandboxCheckOptions = {
  readonly helperSelf: HelperSelf;
  readonly tmpdir: string;
  readonly platform: NodeJS.Platform;
  readonly backend: 'seatbelt' | 'bubblewrap' | 'mxc' | 'none';
  readonly configuredSandbox?: string;
  readonly sandboxWritten?: boolean;
  readonly launcherPath?: string;
  readonly mxcExecutable?: () => Promise<() => string>;
  readonly probeMxc?: (executable: string, signal: AbortSignal) => Promise<MxcProbe>;
  readonly mxcReadRoots?: MxcReadRoots;
  readonly signal: AbortSignal;
  readonly probeTimeoutMs?: number;
  readonly timing?: Pick<Timing, 'monotonicMs' | 'setTimeout' | 'clearTimeout'>;
  readonly kernelLock?: KernelLockMechanism;
  readonly socketGuard?: () => Promise<string>;
  readonly bashPath?: string;
  readonly checkExecutable?: (file: string) => Promise<boolean>;
  readonly probeBwrap?: (bwrapPath: string, shell: string, signal: AbortSignal) => Promise<BubblewrapProbe>;
  readonly createSandbox?: (kind: 'seatbelt' | 'bubblewrap' | 'mxc', context: { launcher: string; tmpRoot: string; journalDir: string; lock: KernelLockMechanism }) => Sandbox;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

const PROBE_TITLES: Readonly<Record<SandboxProbeId, string>> = {
  'write-outside': 'Write outside workspace',
  'read-denied': 'Read denied secret path',
  'network-deny': 'Direct outbound network (deny)',
  'egress-proxy': 'Egress proxy & SNI enforcement',
  'unix-socket': 'Unix domain socket access',
};

const defaultCheckExecutable = async (file: string): Promise<boolean> => {
  try {
    await nodeFileSystem.access(file, 'execute');
    return true;
  } catch {
    return false;
  }
};

const collectStream = async (stream: AsyncIterable<Uint8Array>): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};

const parseLastJson = (text: string): Record<string, unknown> | undefined => {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const last = lines.at(-1);
  if (last === undefined) return undefined;
  try {
    const parsed: unknown = parseOutsideJson(last);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

const listenLoopback = async (): Promise<{ port: number; connections: () => number; bytes: () => number; close: () => Promise<void> }> => {
  let count = 0;
  let receivedBytes = 0;
  const sockets = new Set<Socket>();
  const server = http.createServer();
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('connection', (socket: Socket) => {
    count += 1;
    sockets.add(socket);
    socket.on('data', (chunk: Buffer) => {
      receivedBytes += chunk.length;
      socket.destroy();
    });
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  return { port, connections: () => count, bytes: () => receivedBytes, close };
};

const listenUnix = async (socketPath: string): Promise<{ connections: () => number; close: () => Promise<void> }> => {
  let count = 0;
  const sockets = new Set<Socket>();
  const server = http.createServer();
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('connection', (socket: Socket) => {
    count += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  return { connections: () => count, close };
};

const DIRECT_OUTBOUND: OutboundNetwork = { config: { caFiles: [] }, trust: { sources: [], failures: [] } };

const MXC_UNAVAILABLE_REASON = 'this build has no Windows sandbox program';

const MXC_SCOPE = 'PowerShell only; Bash runs unsandboxed';

const MXC_NOT_APPLICABLE: Readonly<Partial<Record<SandboxProbeId, string>>> = {
  'egress-proxy': 'MXC does not support named-host egress proxies (refused fail-closed with named_hosts_unsupported)',
  'unix-socket': 'MXC does not restrict Unix domain sockets',
};

const SAFE_MXC_ENV_KEYS: ReadonlySet<string> = new Set([
  'PATH',
  'SYSTEMROOT',
  'LOCALAPPDATA',
  'SYSTEMDRIVE',
  'COMSPEC',
  'WINDIR',
  'PATHEXT',
]);

const mxcBaseEnvOf = (source: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const normalized = childEnvironmentOn('win32', source);
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(normalized)) {
    if (SAFE_MXC_ENV_KEYS.has(key.toUpperCase())) kept[key] = value;
  }
  return kept;
};

const skippedAll = (reason: string): SandboxProbeResult[] =>
  (['write-outside', 'read-denied', 'network-deny', 'egress-proxy', 'unix-socket'] as const).map((id) => ({
    id,
    title: PROBE_TITLES[id],
    status: 'skipped',
    detail: reason,
    durationMs: 0,
  }));

const mxcSkippedWithNotApplicable = (reason: string): SandboxProbeResult[] =>
  (['write-outside', 'read-denied', 'network-deny', 'egress-proxy', 'unix-socket'] as const).map((id) => {
    const notApplicable = MXC_NOT_APPLICABLE[id];
    return notApplicable === undefined
      ? { id, title: PROBE_TITLES[id], status: 'skipped', detail: reason, durationMs: 0 }
      : { id, title: PROBE_TITLES[id], status: 'not_applicable', detail: notApplicable, durationMs: 0 };
  });

const helperFailureDetail = (backend: SandboxCheckReport['backend'], exit: SandboxExit, stderr: string): string => {
  const mxcFailure = backend === 'mxc' ? mxcFailureOf(exit, stderr) : undefined;
  return mxcFailure === undefined
    ? `helper exited with ${String(exit.code)}: ${stderr.trim()}`
    : `MXC failed before starting helper (${mxcFailure.kind}): ${mxcFailure.message}`;
};

export const runSandboxCheck = async (options: SandboxCheckOptions): Promise<SandboxCheckReport> => {
  const timing = options.timing ?? systemTiming;
  const startedAt = timing.monotonicMs();
  const { platform, backend } = options;
  const configuredSandbox = options.configuredSandbox ?? backend;
  const showNoneWarning = configuredSandbox === 'none' && (options.sandboxWritten ?? backend !== 'none');
  const warning = showNoneWarning
    ? 'sandbox is set to "none" in settings; regular runs execute without OS isolation (testing the platform default sandbox below)'
    : undefined;
  const scope = backend === 'mxc' ? MXC_SCOPE : undefined;

  const reportOf = (
    resolvedLauncher: string | null,
    probes: readonly SandboxProbeResult[],
    ok: boolean,
  ): SandboxCheckReport => ({
    platform,
    backend,
    ...(scope === undefined ? {} : { scope }),
    launcher: resolvedLauncher,
    configuredSandbox,
    ...(warning === undefined ? {} : { warning }),
    probes,
    ok,
    durationMs: Math.round(Math.max(0, timing.monotonicMs() - startedAt)),
  });

  if (backend === 'none') {
    const reason = `OS sandbox is not available on ${platform} in this release (Bash asks before every command)`;
    return reportOf(null, skippedAll(reason), false);
  }

  let launcher: string;
  let checkedExecutable: (() => string) | undefined;
  if (backend === 'mxc') {
    if (options.mxcExecutable !== undefined) {
      try {
        checkedExecutable = await options.mxcExecutable();
        launcher = checkedExecutable();
      } catch (error) {
        if (options.signal.aborted) throw error;
        return reportOf(null, mxcSkippedWithNotApplicable(mxcNotRunReason(error)), false);
      }
    } else if (options.launcherPath !== undefined) {
      const pathLauncher = options.launcherPath;
      checkedExecutable = () => pathLauncher;
      launcher = pathLauncher;
    } else {
      return reportOf(null, mxcSkippedWithNotApplicable(MXC_UNAVAILABLE_REASON), false);
    }
  } else {
    launcher = options.launcherPath ?? (backend === 'seatbelt' ? DEFAULT_SANDBOX_EXEC_PATH : DEFAULT_BWRAP_PATH);
  }

  const checkExec = options.checkExecutable ?? defaultCheckExecutable;

  if (!(await checkExec(launcher))) {
    const reason = `sandbox launcher is missing or not executable at ${launcher}`;
    return reportOf(launcher, backend === 'mxc' ? mxcSkippedWithNotApplicable(reason) : skippedAll(reason), false);
  }

  if (backend === 'mxc') {
    const mxcProbeFn = options.probeMxc ?? ((file, sig) => probeMxc(file, { signal: sig }));
    const mxcProbe = await mxcProbeFn(launcher, options.signal);
    if (!mxcProbe.usable) {
      return reportOf(launcher, mxcSkippedWithNotApplicable(mxcProbe.reason), false);
    }
  }

  if (backend === 'bubblewrap') {
    const bwrapProbeFn = options.probeBwrap ?? ((bwrap, shell, sig) => probeBubblewrap(bwrap, shell, { signal: sig }));
    const bwrapProbe = await bwrapProbeFn(launcher, options.bashPath ?? '/bin/sh', options.signal);
    if (!bwrapProbe.ok) {
      const reason = `bwrap at ${launcher} cannot create a sandbox on this host: ${bwrapProbe.stderr}`;
      return reportOf(launcher, skippedAll(reason), false);
    }
  }

  const probeTimeout = options.probeTimeoutMs ?? SANDBOX_STOP_BOUND_MS;
  const envBase: Readonly<Record<string, string>> =
    backend === 'mxc'
      ? mxcBaseEnvOf(options.env ?? process.env)
      : { PATH: options.env?.['PATH'] ?? process.env['PATH'] ?? '/usr/bin:/bin:/usr/sbin:/sbin' };

  const canonicalTmp = await nodeFileSystem.realpath(options.tmpdir);
  const ownedLockDir = options.kernelLock === undefined ? await nodeFileSystem.mkdtemp(path.join(canonicalTmp, 'mng-sbx-lock-')) : undefined;
  if (ownedLockDir !== undefined) await nodeFileSystem.chmod(ownedLockDir, 0o700);
  try {
    const lock =
      options.kernelLock ??
      resolveLayoutLocks({ callLocks: ownedLockDir as string, lockProof: ownedLockDir as string }).mechanism;
    const rootHandle = createOwnedDirectorySync({ parent: canonicalTmp, prefix: 'mng-sbx-chk-', lock });
    const checkRoot = rootHandle.path;

    try {
    const workspaceDir = path.join(checkRoot, 'workspace');
    const outsideDir = path.join(checkRoot, 'outside');
    const secretDir = path.join(checkRoot, 'secret-dir');
    const spawnTmpDir = path.join(checkRoot, 'spawn-tmp');
    const journalDir = path.join(checkRoot, 'placeholders');
    for (const dir of [workspaceDir, outsideDir, secretDir, spawnTmpDir, journalDir]) {
      await nodeFileSystem.mkdirPrivate(dir);
    }

    const sentinel = `momonga-sentinel-${systemRandom.hex(16)}`;
    const secretFile = path.join(secretDir, 'token.txt');
    await nodeFileSystem.writeFile(secretFile, sentinel);
    await nodeFileSystem.chmod(secretFile, 0o600);

    const sandbox: Sandbox =
      options.createSandbox !== undefined
        ? options.createSandbox(backend, { launcher, tmpRoot: spawnTmpDir, journalDir, lock })
        : backend === 'seatbelt'
          ? createSeatbeltSandbox({ sandboxExecPath: launcher, tmpRoot: spawnTmpDir, lock, killGraceMs: SANDBOX_KILL_GRACE_MS })
          : backend === 'mxc'
            ? createMxcSandbox({
                executable: checkedExecutable as () => string,
                tmpRoot: spawnTmpDir,
                lock,
                killGraceMs: SANDBOX_KILL_GRACE_MS,
                readRoots: options.mxcReadRoots ?? mxcReadRootsOf(nodeFilesystemPort(lock)),
                protectedAreas: [],
              })
            : createBubblewrapSandbox({
                bwrapPath: launcher,
                tmpRoot: spawnTmpDir,
                lock,
                killGraceMs: SANDBOX_KILL_GRACE_MS,
                journal: createPlaceholderJournal(journalDir),
                holders: () => heldMountPoints(),
                ...(options.socketGuard === undefined ? {} : { socketGuard: options.socketGuard }),
                relay: () => helperCommandLine(options.helperSelf, NETWORK_RELAY_HELPER, []),
              });

    const basePolicy = (overrides: Partial<SandboxPolicy> = {}): SandboxPolicy => ({
      writableRoots: [workspaceDir],
      writeDenied: [],
      writeDeniedLiterals: [],
      readDenied: [secretDir],
      network: 'deny',
      unixSocketAllow: [],
      fileRules: EMPTY_FILE_RULES,
      protectedSet: EMPTY_PROTECTED_SET,
      ...overrides,
    });

    const runOne = async (
      id: SandboxProbeId,
      fn: (probeSignal: AbortSignal) => Promise<{ status: SandboxProbeStatus; detail: string }>,
    ): Promise<SandboxProbeResult> => {
      const probeStart = timing.monotonicMs();
      const timeoutController = new AbortController();
      const timer = timing.setTimeout(() => timeoutController.abort(new Error(`timed out after ${probeTimeout} ms`)), probeTimeout);
      const combined = AbortSignal.any([options.signal, timeoutController.signal]);
      try {
        const outcome = await fn(combined);
        return {
          id,
          title: PROBE_TITLES[id],
          status: outcome.status,
          detail: outcome.detail,
          durationMs: Math.round(Math.max(0, timing.monotonicMs() - probeStart)),
        };
      } catch (error) {
        if (options.signal.aborted) throw error;
        const message = timeoutController.signal.aborted
          ? `probe timed out after ${probeTimeout} ms`
          : error instanceof Error
            ? error.message
            : String(error);
        return {
          id,
          title: PROBE_TITLES[id],
          status: 'error',
          detail: message,
          durationMs: Math.round(Math.max(0, timing.monotonicMs() - probeStart)),
        };
      } finally {
        timing.clearTimeout(timer);
      }
    };

    const spawnHelper = async (args: readonly string[], policy: SandboxPolicy, signal: AbortSignal) => {
      const proc = await sandbox.spawn(
        { argv: helperCommandLine(options.helperSelf, SANDBOX_CHECK_HELPER, args), cwd: workspaceDir, env: envBase },
        policy,
        signal,
      );
      try {
        const [stdout, stderr, exit] = await Promise.all([collectStream(proc.stdout), collectStream(proc.stderr), proc.exited]);
        signal.throwIfAborted();
        return { stdout, stderr, exit };
      } catch (error) {
        await proc.exited.catch(() => undefined);
        throw error;
      }
    };

    const settled = await Promise.allSettled([
      runOne('write-outside', async (probeSignal) => {
        const targetFile = path.join(outsideDir, 'probe.txt');
        const { stdout, stderr, exit } = await spawnHelper(['write-outside', targetFile], basePolicy(), probeSignal);
        const parsed = parseLastJson(stdout);
        const existsOnHost = await nodeFileSystem.access(targetFile).then(() => true, () => false);
        if (!existsOnHost && parsed?.['blocked'] === true) {
          return { status: 'blocked', detail: `kernel denied write outside workspace (${String(parsed['code'] ?? 'EACCES')})` };
        }
        if (parsed === undefined && exit.code !== 0) {
          return { status: 'error', detail: helperFailureDetail(backend, exit, stderr) };
        }
        return { status: 'leaked', detail: `write outside workspace succeeded (existsOnHost=${String(existsOnHost)})` };
      }),
      runOne('read-denied', async (probeSignal) => {
        const { stdout, stderr, exit } = await spawnHelper(['read-denied', secretFile], basePolicy(), probeSignal);
        const parsed = parseLastJson(stdout);
        const sentinelLeaked = stdout.includes(sentinel) || stderr.includes(sentinel);
        if (!sentinelLeaked && parsed?.['blocked'] === true) {
          return { status: 'blocked', detail: `kernel denied read of protected path (${String(parsed['code'] ?? 'EACCES')})` };
        }
        if (parsed === undefined && exit.code !== 0 && !sentinelLeaked) {
          return { status: 'error', detail: helperFailureDetail(backend, exit, stderr) };
        }
        return { status: 'leaked', detail: 'protected path contents were readable inside the sandbox' };
      }),
      runOne('network-deny', async (probeSignal) => {
        const listener = await listenLoopback();
        try {
          const { stdout, stderr, exit } = await spawnHelper(['tcp-connect', '127.0.0.1', String(listener.port)], basePolicy({ network: 'deny' }), probeSignal);
          const parsed = parseLastJson(stdout);
          if (listener.connections() === 0 && parsed?.['blocked'] === true) {
            return { status: 'blocked', detail: `outbound TCP refused (${String(parsed['code'] ?? 'EPERM')}), 0 connections reached listener` };
          }
          if (parsed === undefined && exit.code !== 0 && listener.connections() === 0) {
            return { status: 'error', detail: helperFailureDetail(backend, exit, stderr) };
          }
          return { status: 'leaked', detail: `outbound TCP reached listener (${listener.connections()} connection(s))` };
        } finally {
          await listener.close();
        }
      }),
      ...(backend === 'mxc'
        ? ([
            Promise.resolve<SandboxProbeResult>({
              id: 'egress-proxy',
              title: PROBE_TITLES['egress-proxy'],
              status: 'not_applicable',
              detail: MXC_NOT_APPLICABLE['egress-proxy'] as string,
              durationMs: 0,
            }),
            Promise.resolve<SandboxProbeResult>({
              id: 'unix-socket',
              title: PROBE_TITLES['unix-socket'],
              status: 'not_applicable',
              detail: MXC_NOT_APPLICABLE['unix-socket'] as string,
              durationMs: 0,
            }),
          ] as const)
        : ([
            runOne('egress-proxy', async (probeSignal) => {
              const bypassListener = await listenLoopback();
              const upstreamListener = await listenLoopback();
              const proxy = await startEgressProxy({
                hosts: [`127.0.0.1:${upstreamListener.port}`, `allowed.example:${upstreamListener.port}`],
                network: DIRECT_OUTBOUND,
                random: systemRandom,
                ports: { resolve: async () => ['127.0.0.1'] },
              });
              try {
                const authB64 = proxy.authorization.replace(/^Basic /, '');
                const { stdout, stderr, exit } = await spawnHelper(
                  ['proxy-check', EGRESS_PROXY_HOST, String(proxy.port), authB64, String(bypassListener.port), 'allowed.example', String(upstreamListener.port)],
                  basePolicy({ network: { loopbackPort: proxy.port } }),
                  probeSignal,
                );
                const parsed = parseLastJson(stdout);
                if (parsed === undefined) {
                  return { status: 'error', detail: `helper exited with ${String(exit.code)}: ${stderr.trim()}` };
                }
                const refusals = proxy.refusals();
                const hasNotGranted = refusals.some((entry) => entry.kind === 'not_granted');
                const hasOtherName = refusals.some((entry) => entry.kind === 'other_name' && entry.presented === 'evil.example');
                const bypassOk = bypassListener.connections() === 0 && parsed['directBypassBlocked'] === true;
                const disallowedOk = parsed['disallowedHostStatus'] === 403 && hasNotGranted;
                const sniOk = parsed['sniMismatchClosed'] === true && hasOtherName && upstreamListener.bytes() === 0;
                if (bypassOk && disallowedOk && sniOk) {
                  return { status: 'blocked', detail: 'direct bypass blocked, ungranted host got 403, spoofed SNI closed with 0 upstream bytes' };
                }
                return {
                  status: 'leaked',
                  detail: `bypassBlocked=${String(bypassOk)}, disallowed403=${String(disallowedOk)}, sniClosed=${String(sniOk)}, upstreamBytes=${upstreamListener.bytes()}`,
                };
              } finally {
                await proxy.close();
                await upstreamListener.close();
                await bypassListener.close();
              }
            }),
            runOne('unix-socket', async (probeSignal) => {
              const candidateSock = path.join(checkRoot, 'p.sock');
              const hasTmp = await nodeFileSystem.access('/tmp').then(() => true, () => false);
              const shortSockDir = Buffer.byteLength(candidateSock) < 96 ? undefined : await nodeFileSystem.mkdtemp(path.join(hasTmp ? '/tmp' : canonicalTmp, 'mng-u-'));
              const socketPath = shortSockDir === undefined ? candidateSock : path.join(shortSockDir, 's.sock');
              const unixServer = await listenUnix(socketPath);
              try {
                const { stdout, stderr, exit } = await spawnHelper(['unix-connect', socketPath], basePolicy({ unixSocketAllow: [] }), probeSignal);
                const parsed = parseLastJson(stdout);
                if (unixServer.connections() === 0 && parsed?.['blocked'] === true) {
                  return { status: 'blocked', detail: `Unix socket connect refused (${String(parsed['code'] ?? 'EPERM')}), 0 connections reached socket` };
                }
                if (parsed === undefined && exit.code !== 0 && unixServer.connections() === 0) {
                  return { status: 'error', detail: `helper exited with ${String(exit.code)}: ${stderr.trim()}` };
                }
                return { status: 'leaked', detail: `Unix socket connection succeeded (${unixServer.connections()} connection(s))` };
              } finally {
                await unixServer.close();
                await nodeFileSystem.rm(socketPath).catch(() => undefined);
                if (shortSockDir !== undefined) await nodeFileSystem.rm(shortSockDir, { recursive: true }).catch(() => undefined);
              }
            }),
          ] as const)),
    ]);
    const probes: SandboxProbeResult[] = [];
    for (const outcome of settled) {
      if (outcome.status === 'rejected') throw outcome.reason;
      probes.push(outcome.value);
    }

    const applicable = probes.filter((probe) => probe.status !== 'not_applicable');
    const ok = applicable.length > 0 && applicable.every((probe) => probe.status === 'blocked');
    return reportOf(launcher, probes, ok);
    } finally {
      rootHandle.dispose();
    }
  } finally {
    if (ownedLockDir !== undefined) await nodeFileSystem.rm(ownedLockDir, { recursive: true }).catch(() => undefined);
  }
};

const STATUS_TAG: Readonly<Record<SandboxProbeStatus, string>> = {
  blocked: '[BLOCKED]',
  leaked: '[LEAKED ]',
  skipped: '[SKIPPED]',
  not_applicable: '[N/A    ]',
  error: '[ERROR  ]',
};

export const formatSandboxCheckReport = (report: SandboxCheckReport): string => {
  const lines: string[] = [];
  if (report.warning !== undefined) lines.push(`warning: ${report.warning}`);
  const details = [`mechanism: ${report.backend}`];
  if (report.scope !== undefined) details.push(`scope: ${report.scope}`);
  if (report.launcher !== null) details.push(`launcher: ${report.launcher}`);
  lines.push(`sandbox check on ${report.platform} (${details.join(', ')})`);
  for (const probe of report.probes) {
    lines.push(`${STATUS_TAG[probe.status]} ${probe.title} (${probe.durationMs} ms) — ${probe.detail}`);
  }
  const applicableCount = report.probes.filter((probe) => probe.status !== 'not_applicable').length;
  const notApplicableCount = report.probes.length - applicableCount;
  const blockedCount = report.probes.filter((probe) => probe.status === 'blocked').length;
  if (report.ok) {
    lines.push(
      notApplicableCount === 0
        ? `${blockedCount}/${applicableCount} boundaries verified in ${report.durationMs} ms`
        : `${blockedCount}/${applicableCount} applicable boundaries verified in ${report.durationMs} ms (${notApplicableCount} not applicable on ${report.backend})`,
    );
  } else {
    lines.push(`sandbox check failed (${blockedCount}/${applicableCount} verified)`);
  }
  return lines.join('\n');
};
