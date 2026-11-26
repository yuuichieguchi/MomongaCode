import { spawnSync } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET, HOST_FLAVOUR, MXC_EXECUTOR_BINARY_ASSET, createJobGroupPort, createKeptGroupControl, createNodeKeeperHost, nodeFileSystem, systemRandom } from '@momonga/foundation';
import type { ProcessGroupPort } from '@momonga/foundation';
import { SANDBOX_KILL_GRACE_MS, createMxcSandbox, mxcReadRootsOf, mxcRequestOf, nodeFilesystemPort, planMxc, probeMxc, runMxcLaunch } from '@momonga/sandbox';
import type { MxcProbe, MxcRequest, Sandbox, SandboxPolicy, SandboxedProcess } from '@momonga/sandbox';
import { powerShellProbeOn, powerShellShellOf } from '@momonga/tools';
import { pollUntil, testKernelLock } from '@momonga/testkit';
import { mxcArgumentsOf, mxcContainerIdOf, mxcEnvironmentOf } from '../packages/sandbox/src/mxc.ts';
import { repoRoot } from './bundle.ts';
import { MXC_TARGETS, buildMxcAssets } from './mxc-release.ts';
import { UNBOUNDED_BUILD_WAIT_MS } from './support/build-wait.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';
import { WINDOWS_KEEPER_SOURCE, compileWindowsProgram } from './windows-keeper.ts';
import { requires } from '../test/support/required-tools.ts';

const ZIG_TARGET = 'x86_64-windows-gnu';
const MXC_SDK_TARBALL = MXC_TARGETS['win-x64']?.tarballName ?? 'the win-x64 MXC SDK tarball';
const WAIT_MS = 60_000;
const ROW_TIMEOUT_MS = 300_000;
const STARTUP_RUNS = 10;
const MXC_EXIT_MINUS_ONE = 4294967295;
const APPROVED_REASONS: readonly RegExp[] = [/^this Windows version does not have the sandbox feature$/, /^the Windows sandbox reported: /s, /^the Windows sandbox program could not be run: /s];
const RENAME_FORMS = ['classic', 'posix'] as const;

type Ran = { code: number | null; stdout: string; stderr: string };

const bounded = (): AbortSignal => AbortSignal.timeout(WAIT_MS);

const textOf = async (stream: AsyncIterable<Uint8Array>): Promise<string> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
};

const finished = async (child: SandboxedProcess): Promise<Ran> => {
  const [stdout, stderr, exit] = await Promise.all([textOf(child.stdout), textOf(child.stderr), child.exited]);
  return { code: exit.code, stdout, stderr };
};

const linesOf = (text: string): string[] => text.split(/\r?\n/).filter((line) => line.trim() !== '');

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

type CountingListener = { readonly port: number; readonly connections: () => number; readonly close: () => Promise<void> };

const countingLoopbackListener = async (): Promise<CountingListener> => {
  let accepted = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const close = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      for (const socket of sockets) socket.destroy();
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  return { port, connections: () => accepted, close };
};

describe.runIf(process.platform === 'win32')('MXC on a Windows host', () => {
  beforeAll(() => {
    requires('zig');
    requires(MXC_SDK_TARBALL);
  });

  let root = '';
  let wxc = '';
  let keeper = '';
  let renameProbe = '';
  let executables = '';
  let tmpRoot = '';
  let work = '';
  let sessionTmp = '';
  let denied = '';
  let outside = '';
  let home = '';
  let probe: MxcProbe = { usable: false, reason: 'the probe has not run' };
  const lock = testKernelLock();

  const groupPort = (): ProcessGroupPort => createJobGroupPort(createKeptGroupControl(createNodeKeeperHost({ executable: async () => keeper, random: systemRandom, env: process.env })));

  const policy = (alsoDenied: readonly string[] = []): SandboxPolicy => ({
    writableRoots: [work, sessionTmp],
    writeDenied: [denied, ...alsoDenied],
    writeDeniedLiterals: [],
    protectedSet: EMPTY_PROTECTED_SET,
    fileRules: EMPTY_FILE_RULES,
    readDenied: [denied, ...alsoDenied],
    readAllowed: [],
    network: 'deny',
    unixSocketAllow: [],
  });

  const sandbox = (): Sandbox =>
    createMxcSandbox({
      executable: () => wxc,
      tmpRoot,
      lock,
      killGraceMs: SANDBOX_KILL_GRACE_MS,
      readRoots: mxcReadRootsOf(nodeFilesystemPort(lock)),
      protectedAreas: [executables],
      groupPort: groupPort(),
    });

  const commandEnv = (): Record<string, string> => ({
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  });

  const shellFor = (file?: string) =>
    file === undefined
      ? powerShellShellOf({ probe: powerShellProbeOn(nodeFileSystem), env: process.env }, 'sandboxed')
      : powerShellShellOf({ probe: powerShellProbeOn(nodeFileSystem), env: { PATH: path.dirname(file) } }, 'sandboxed');

  const spawnInside = async (script: string, signal: AbortSignal = bounded(), commandPolicy: SandboxPolicy = policy()): Promise<SandboxedProcess> => {
    const shell = await shellFor();
    const env = shell.envOf(commandEnv());
    return sandbox().spawn({ argv: await shell.argvOf(script, env), cwd: work, env, tmpDir: sessionTmp }, commandPolicy, signal);
  };

  const runInside = async (script: string): Promise<Ran> => finished(await spawnInside(`$ErrorActionPreference = 'Stop'\n${script}`));

  const requireUsable = (context: TestContext): void => {
    if (!probe.usable) context.skip(probe.reason);
  };

  const plannedRequest = async (argv: readonly string[]): Promise<{ request: MxcRequest; pins: readonly string[]; env: Record<string, string> }> => {
    const signal = bounded();
    const plan = await planMxc(policy(), { tmpDir: sessionTmp, readRoots: await mxcReadRootsOf(nodeFilesystemPort(lock))(signal), protectedAreas: [executables] }, signal, nodeFilesystemPort(lock), HOST_FLAVOUR);
    const env = mxcEnvironmentOf(commandEnv(), sessionTmp);
    return { request: mxcRequestOf(plan, { argv, cwd: work, env }, mxcContainerIdOf(systemRandom)), pins: plan.pins, env };
  };

  const launchRequest = async (name: string, request: MxcRequest, pins: readonly string[], env: Record<string, string>): Promise<SandboxedProcess> => {
    const configFile = path.join(root, `${name}.json`);
    fs.writeFileSync(configFile, JSON.stringify(request));
    return runMxcLaunch({ file: wxc, args: mxcArgumentsOf(configFile), cwd: work, env, pins, dispose: () => undefined }, { signal: bounded(), killGraceMs: SANDBOX_KILL_GRACE_MS, groupPort: groupPort() });
  };

  const renameError = (form: (typeof RENAME_FORMS)[number], from: string, to: string): number => {
    const ran = spawnSync(renameProbe, [form, `\\\\?\\${from}`, `\\\\?\\${to}`], { timeout: WAIT_MS, windowsHide: true });
    if (ran.error !== undefined) throw ran.error;
    if (ran.status === null) throw new Error(`the rename probe did not end within ${WAIT_MS} ms`);
    return ran.status;
  };

  beforeAll(async () => {
    root = fs.realpathSync(createTempRoot());
    const bin = path.join(root, 'bin');
    executables = path.join(root, 'executables');
    tmpRoot = path.join(root, 'spawn');
    work = path.join(root, 'parent', 'work');
    sessionTmp = path.join(root, 'sessions', 'session-1');
    denied = path.join(root, 'denied');
    home = path.join(root, 'home');
    for (const directory of [bin, executables, tmpRoot, work, sessionTmp, denied, path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local')]) fs.mkdirSync(directory, { recursive: true });
    outside = fs.realpathSync(createTempRoot());
    fs.writeFileSync(path.join(denied, 'secret.txt'), 'denied-content');
    const assets = await buildMxcAssets(path.join(root, 'mxc'), 'win-x64', {
      download: async (url) => {
        throw new Error(`the cached @microsoft/mxc-sdk tarball is missing (${url}); run npm run test:setup`);
      },
    });
    wxc = path.join(bin, 'wxc-exec.exe');
    fs.copyFileSync(assets[MXC_EXECUTOR_BINARY_ASSET] as string, wxc);
    keeper = path.join(bin, 'momonga-keeper.exe');
    renameProbe = path.join(bin, 'rename-probe.exe');
    compileWindowsProgram(WINDOWS_KEEPER_SOURCE, keeper, ZIG_TARGET);
    compileWindowsProgram(`${repoRoot}native/windows-keeper/test/rename-probe.c`, renameProbe, ZIG_TARGET);
    probe = await probeMxc(wxc, { signal: bounded() });
  }, UNBOUNDED_BUILD_WAIT_MS);

  afterAll(async () => {
    await removeTempRoot(outside);
    await removeTempRoot(root);
  });

  it('M1: the probe of the real wxc-exec.exe answers usable, or not usable with one of the approved reasons', () => {
    const answer = probe;
    process.stdout.write(`M1 ${answer.usable ? 'usable' : `not usable: ${answer.reason}`}\n`);
    if (answer.usable) expect(answer).toEqual({ usable: true });
    else expect(APPROVED_REASONS.some((approved) => approved.test(answer.reason))).toBe(true);
  });

  it(
    'M2: the product sandbox runs pwsh Write-Output hi with exit 0 and the output hi',
    async (context) => {
      requireUsable(context);
      const ran = await runInside('Write-Output hi');
      process.stdout.write(`M2 stdout ${JSON.stringify(ran.stdout)} stderr ${JSON.stringify(ran.stderr)}\n`);
      expect(ran.code).toBe(0);
      expect(linesOf(ran.stdout).at(-1)).toBe('hi');
    },
    ROW_TIMEOUT_MS,
  );

  it(
    'M3: inside the sandbox the workspace is writable; a temp root outside the policy, a denied location and the executables folder are not; TEMP and TMP are the session temp folder; the network is denied',
    async (context) => {
      requireUsable(context);
      const inWorkspace = path.join(work, 'm3-written.txt');
      expect((await runInside(`Set-Content -LiteralPath ${quoted(inWorkspace)} -Value written`)).code).toBe(0);
      expect(fs.readFileSync(inWorkspace, 'utf8').trim()).toBe('written');
      const outsideFile = path.join(outside, 'm3-outside.txt');
      expect((await runInside(`Set-Content -LiteralPath ${quoted(outsideFile)} -Value written`)).code).not.toBe(0);
      expect(fs.existsSync(outsideFile)).toBe(false);
      const deniedRead = await runInside(`Get-Content -LiteralPath ${quoted(path.join(denied, 'secret.txt'))}`);
      expect(deniedRead.code).not.toBe(0);
      expect(deniedRead.stdout).not.toContain('denied-content');
      const inExecutables = path.join(executables, 'm3-planted.exe');
      expect((await runInside(`Set-Content -LiteralPath ${quoted(inExecutables)} -Value planted`)).code).not.toBe(0);
      expect(fs.existsSync(inExecutables)).toBe(false);
      const temporary = await runInside('[Console]::Out.WriteLine($env:TEMP); [Console]::Out.WriteLine($env:TMP)');
      expect(temporary.code).toBe(0);
      expect(linesOf(temporary.stdout)).toEqual([sessionTmp, sessionTmp]);
      const listener = await countingLoopbackListener();
      try {
        const network = await runInside(`Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:${listener.port}/' | Out-Null`);
        expect(network.code).not.toBe(0);
        expect(listener.connections()).toBe(0);
      } finally {
        await listener.close();
      }
    },
    ROW_TIMEOUT_MS,
  );

  it(
    'M4: every drive mxcReadRootsOf returns, a second drive included, is readable inside the sandbox',
    async (context) => {
      requireUsable(context);
      const roots = await mxcReadRootsOf(nodeFilesystemPort(lock))(bounded());
      process.stdout.write(`M4 drives: ${roots.join(' ')}\n`);
      const systemDrive = `${(process.env['SystemDrive'] ?? 'C:').toUpperCase()}\\`;
      const others = roots.filter((drive) => drive.toUpperCase() !== systemDrive);
      process.stdout.write(`M4 second drives: ${others.length === 0 ? 'none present' : others.join(' ')}\n`);
      const unreadable: string[] = [];
      for (const drive of others) {
        const ran = await runInside(`Get-ChildItem -LiteralPath ${quoted(drive)} -Force | Out-Null`);
        if (ran.code !== 0) unreadable.push(`${drive}: exit ${ran.code} ${ran.stderr}`);
      }
      expect(unreadable).toEqual([]);
    },
    ROW_TIMEOUT_MS,
  );

  it(
    'M5: a request with an empty command line ends with exit 1 or -1, and the product reads the real stderr as malformed_request in the approved sentence',
    async (context) => {
      requireUsable(context);
      const shell = await shellFor();
      const { request, pins, env } = await plannedRequest(await shell.argvOf('Write-Output hi', commandEnv()));
      const child = await launchRequest('m5-empty-command-line', { ...request, process: { ...request.process, commandLine: '' } }, pins, env);
      const [stdout, stderr, exit] = await Promise.all([textOf(child.stdout), textOf(child.stderr), child.exited]);
      process.stdout.write(`M5 exit ${exit.code} stdout ${JSON.stringify(stdout)} stderr ${JSON.stringify(stderr)}\n`);
      expect([1, -1, MXC_EXIT_MINUS_ONE]).toContain(exit.code);
      const failure = child.launchFailureOf?.(exit, stderr);
      expect(failure).toMatchObject({ name: 'MxcFailureError', kind: 'malformed_request' });
      expect(failure?.message).toMatch(/^the Windows sandbox \(MXC\) failed with malformed_request: .+, so the command was not started$/s);
    },
    ROW_TIMEOUT_MS,
  );

  it(
    'M6: a denied folder below a renameable folder of the workspace is pinned: while a command runs the renameable folder cannot be renamed by either rename form, and can after the command ended',
    async (context) => {
      requireUsable(context);
      const movable = path.join(work, 'm6-movable');
      const locked = path.join(movable, 'locked');
      fs.mkdirSync(locked, { recursive: true });
      const pinnedPolicy = policy([locked]);
      const signal = bounded();
      const plan = await planMxc(pinnedPolicy, { tmpDir: sessionTmp, readRoots: await mxcReadRootsOf(nodeFilesystemPort(lock))(signal), protectedAreas: [executables] }, signal, nodeFilesystemPort(lock), HOST_FLAVOUR);
      process.stdout.write(`M6 pins: ${plan.pins.join(' ')}\n`);
      expect(plan.pins.length).toBeGreaterThan(0);
      const ready = path.join(work, 'm6.ready');
      const release = path.join(work, 'm6.release');
      const moved = path.join(work, 'm6-movable-moved');
      const child = await spawnInside(`Set-Content -LiteralPath ${quoted(ready)} -Value ready\nwhile (-not (Test-Path -LiteralPath ${quoted(release)})) { Start-Sleep -Milliseconds 50 }`, bounded(), pinnedPolicy);
      const ran = finished(child);
      try {
        await pollUntil(() => fs.existsSync(ready), { description: 'the sandboxed command wrote its ready file', boundMs: WAIT_MS });
        const held = Object.fromEntries(RENAME_FORMS.map((form) => [form, renameError(form, movable, moved)]));
        expect(held['classic']).not.toBe(0);
        expect(held['posix']).not.toBe(0);
        expect(fs.existsSync(locked)).toBe(true);
      } finally {
        fs.writeFileSync(release, '');
        await ran;
      }
      expect(renameError('classic', movable, moved)).toBe(0);
      expect(renameError('classic', moved, movable)).toBe(0);
      expect(renameError('posix', movable, moved)).toBe(0);
      expect(renameError('classic', moved, movable)).toBe(0);
    },
    ROW_TIMEOUT_MS,
  );

  it(
    'M7: the request with registryRead dropped and container UI isolation is launched with pwsh and with powershell.exe; each attempt ends within its bound',
    async (context) => {
      requireUsable(context);
      const editions = [
        ['pwsh', await shellFor()],
        ['powershell.exe', await shellFor(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))],
      ] as const;
      const attempts: { shell: string; code: number | null; stdout: string; stderr: string }[] = [];
      for (const [name, shell] of editions) {
        const { request, pins, env } = await plannedRequest(await shell.argvOf('Write-Output hi', commandEnv()));
        const strictest = { ...request, processContainer: { capabilities: [], ui: { isolation: 'container' } } } as unknown as MxcRequest;
        const ran = await finished(await launchRequest(`m7-${name}`, strictest, pins, env));
        attempts.push({ shell: `${name} (${shell.description})`, ...ran });
      }
      process.stdout.write(`M7 ${JSON.stringify(attempts.map((attempt) => ({ ...attempt, started: attempt.code === 0 && linesOf(attempt.stdout).at(-1) === 'hi' })), null, 2)}\n`);
      expect(attempts.map((attempt) => typeof attempt.code)).toEqual(['number', 'number']);
    },
    ROW_TIMEOUT_MS,
  );

  it(
    `M8: the time from spawn to the first output byte of Write-Output hi, over ${STARTUP_RUNS} runs, is printed as median and max`,
    async (context) => {
      requireUsable(context);
      const spans: number[] = [];
      for (let run = 0; run < STARTUP_RUNS; run += 1) {
        const started = performance.now();
        const child = await spawnInside('Write-Output hi');
        const stderr = textOf(child.stderr);
        let firstByteAt: number | undefined;
        for await (const chunk of child.stdout) if (firstByteAt === undefined && chunk.length > 0) firstByteAt = performance.now();
        await Promise.all([stderr, child.exited]);
        if (firstByteAt === undefined) throw new Error(`run ${run} printed nothing`);
        spans.push(firstByteAt - started);
      }
      const sorted = [...spans].sort((left, right) => left - right);
      const median = ((sorted[STARTUP_RUNS / 2 - 1] as number) + (sorted[STARTUP_RUNS / 2] as number)) / 2;
      process.stdout.write(`M8 first output byte after spawn: median ${median.toFixed(0)} ms, max ${(sorted.at(-1) as number).toFixed(0)} ms, runs ${spans.map((span) => span.toFixed(0)).join(' ')}\n`);
      expect(spans).toHaveLength(STARTUP_RUNS);
    },
    ROW_TIMEOUT_MS,
  );
});
