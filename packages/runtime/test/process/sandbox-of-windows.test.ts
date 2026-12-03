import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConfigError, createPinnedDerivation, derivedInputsOf } from '@momonga/config';
import type { ResolvedSettings, UserSettingsCache } from '@momonga/config';
import { ruleEnforcementOf } from '@momonga/foundation';
import { MxcExecutorDistributionError } from '@momonga/foundation';
import type { SandboxPolicy } from '@momonga/sandbox';
import { SandboxPolicyError, nodeFilesystemPort, planMxc, mxcRequestOf } from '@momonga/sandbox';
import { NEVER_CANCELLED, REAL_PROCESS_TEST_TIMEOUT_MS, pollUntil, testKernelLock } from '@momonga/testkit';
import type { SandboxBindings } from '../../src/ports.ts';
import { createSettingsComposition } from '../../src/process/settings-port.ts';
import { createRun, createSession, makeRuntimeFixture, signalNever } from './helpers.ts';
import { RECORDING_BODY, WINDOWS_NEEDS, mxcWorld } from '../../../sandbox/test/mxc-stand-ins.ts';
import { run as runChild } from '../../../sandbox/test/helpers.ts';
import {
  ABSENT_ANSWER,
  FAKE_EXECUTOR,
  NONE_BASH_ONLY,
  NONE_BOTH,
  NOT_USED,
  NO_FEATURE,
  NO_PROGRAM,
  POWERSHELL_ENV,
  PROGRAM_FILES_PWSH,
  STORE_PWSH,
  USABLE_ANSWER,
  absentProbe,
  driveRoots,
  failureOf,
  mxcProbeOnceOf,
  mxcRefusalText,
  noDrives,
  powerShellFilesWith,
  recordingRunner,
  usableProbe,
  windowsHost,
} from './windows-sandbox-host.ts';
import type { BindingParts, MxcAvailability } from './windows-sandbox-host.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const signal = (): AbortSignal => new AbortController().signal;

const kinds = (parts: BindingParts): { bound: string; powershell: string | undefined } => ({ bound: parts.sandbox.kind, powershell: parts.powershell?.sandbox.kind });

const reasonProbe = async (reason: string) => ({ probe: async (): Promise<MxcAvailability> => ({ usable: false, reason }) });

describe('the five Windows rows of the table: the setting and the probe decide the bound slot, the powershell slot and the warn lines (⑩A ⑳A ㉑A ㉒A, WindowsSandbox.tla RuntimeStarted/RuntimeSandbox)', () => {
  it('unset, usable: bound none, powershell slot mxc, the bound none line and the unprotected reason as today (⑩A)', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const parts = await host.sandboxOf('none', signal(), false);
    expect(kinds(parts)).toEqual({ bound: 'none', powershell: 'mxc' });
    expect(host.warnings).toEqual([NONE_BASH_ONLY, host.unprotectedReason]);
    expect(runs.map(({ file, args }) => ({ file, args }))).toEqual([{ file: FAKE_EXECUTOR, args: ['--probe'] }]);
  });

  it('unset, not usable: bound none, powershell slot none, the both-ask line, the not-used line with the reason, then the unprotected reason; the start runs (⑳A ㉒A)', async () => {
    const { probe } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const parts = await host.sandboxOf('none', signal(), false);
    expect(kinds(parts)).toEqual({ bound: 'none', powershell: 'none' });
    expect(host.warnings).toEqual([NONE_BOTH, `${NOT_USED}${NO_FEATURE}`, host.unprotectedReason]);
  });

  it('explicit none: bound none, powershell slot none, the both-ask line and the unprotected reason, and the probe is not asked (⑳A)', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const parts = await host.sandboxOf('none', signal(), true);
    expect(kinds(parts)).toEqual({ bound: 'none', powershell: 'none' });
    expect(host.warnings).toEqual([NONE_BOTH, host.unprotectedReason]);
    expect(runs).toEqual([]);
  });

  it('explicit mxc, usable: bound none, powershell slot mxc, the warn lines of unset and usable (⑩A)', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const parts = await host.sandboxOf('mxc', signal(), true);
    expect(kinds(parts)).toEqual({ bound: 'none', powershell: 'mxc' });
    expect(host.warnings).toEqual([NONE_BASH_ONLY, host.unprotectedReason]);
    expect(runs).toHaveLength(1);
  });

  it('explicit mxc, not usable: no start, a ConfigError with the probe reason and the settings file, and no warn line (㉑A)', async () => {
    const { probe } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const error = await failureOf(host.sandboxOf('mxc', signal(), true));
    expect(error instanceof ConfigError).toBe(true);
    expect((error as Error).message).toBe(mxcRefusalText(NO_FEATURE, host.paths.settingsFile));
    expect(host.warnings).toEqual([]);
  });

  it('keeps the failed access of a missing launcher as the cause of its ConfigError', async () => {
    const host = await windowsHost({ ...(await reasonProbe(NO_FEATURE)), sandboxExecPath: '/nonexistent/sandbox-exec' });
    const error = await failureOf(host.sandboxOf('seatbelt', signal(), true));
    expect(error instanceof ConfigError).toBe(true);
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(((error as Error).cause as NodeJS.ErrnoException).code).toBe('ENOENT');
  });

  it('(unchanged) seatbelt on Windows whose launcher is missing: today\'s ConfigError naming the launchers looked for', async () => {
    const host = await windowsHost({ ...(await reasonProbe(NO_FEATURE)), sandboxExecPath: '/nonexistent/sandbox-exec' });
    const error = await failureOf(host.sandboxOf('seatbelt', signal(), true));
    expect(error instanceof ConfigError).toBe(true);
    expect((error as Error).message).toBe(
      `sandbox-exec is not available at /nonexistent/sandbox-exec; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap); set "sandbox": "none" in ${host.paths.settingsFile} to run without a sandbox (Bash will then ask before every command)`,
    );
  });
});

describe('the probe runs once per runtime (plan §1 問い合わせは実行時の起動につき 1 回)', () => {
  it('a live change from unset to explicit mxc and back runs the probe once', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    expect(kinds(await host.sandboxOf('none', signal(), false))).toEqual({ bound: 'none', powershell: 'mxc' });
    expect(kinds(await host.sandboxOf('mxc', signal(), true))).toEqual({ bound: 'none', powershell: 'mxc' });
    expect(kinds(await host.sandboxOf('none', signal(), false))).toEqual({ bound: 'none', powershell: 'mxc' });
    expect(runs).toHaveLength(1);
  });

  it('a not-usable answer is kept too: explicit mxc refused twice runs the probe once, with the same text', async () => {
    const { probe, runs } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const first = await failureOf(host.sandboxOf('mxc', signal(), true));
    const second = await failureOf(host.sandboxOf('mxc', signal(), true));
    expect((first as Error).message).toBe(mxcRefusalText(NO_FEATURE, host.paths.settingsFile));
    expect((second as Error).message).toBe(mxcRefusalText(NO_FEATURE, host.paths.settingsFile));
    expect(runs).toHaveLength(1);
  });

  it('explicit none, derived again and again, never runs it and never takes the executable', async () => {
    let taken = 0;
    const { run, runs } = recordingRunner(() => USABLE_ANSWER);
    const probe = await mxcProbeOnceOf({ executable: async () => ((taken += 1), () => FAKE_EXECUTOR), signal: signal(), run });
    const host = await windowsHost({ mxcProbe: probe });
    expect(kinds(await host.sandboxOf('none', signal(), true))).toEqual({ bound: 'none', powershell: 'none' });
    expect(kinds(await host.sandboxOf('none', signal(), true))).toEqual({ bound: 'none', powershell: 'none' });
    expect(runs).toEqual([]);
    expect(taken).toBe(0);
  });
});

describe('the live-change rows of the table (T13)', () => {
  it('explicit none then unset: the first probe happens at the change, once, and the slot and lines follow the probe', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    expect(kinds(await host.sandboxOf('none', signal(), true))).toEqual({ bound: 'none', powershell: 'none' });
    expect(runs).toEqual([]);
    host.warnings.splice(0);
    expect(kinds(await host.sandboxOf('none', signal(), false))).toEqual({ bound: 'none', powershell: 'mxc' });
    expect(host.warnings).toEqual([NONE_BASH_ONLY, host.unprotectedReason]);
    expect(runs).toHaveLength(1);
  });

  it('explicit none then unset on a machine that cannot use it: the both-ask line, the not-used line and the unprotected reason', async () => {
    const { probe, runs } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    await host.sandboxOf('none', signal(), true);
    host.warnings.splice(0);
    expect(kinds(await host.sandboxOf('none', signal(), false))).toEqual({ bound: 'none', powershell: 'none' });
    expect(host.warnings).toEqual([NONE_BOTH, `${NOT_USED}${NO_FEATURE}`, host.unprotectedReason]);
    expect(runs).toHaveLength(1);
  });

  it('unset then explicit mxc on a machine that cannot use it: the change is refused with the one kept reason, and the probe is not run again', async () => {
    const { probe, runs } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    expect(kinds(await host.sandboxOf('none', signal(), false))).toEqual({ bound: 'none', powershell: 'none' });
    host.warnings.splice(0);
    const error = await failureOf(host.sandboxOf('mxc', signal(), true));
    expect(error instanceof ConfigError).toBe(true);
    expect((error as Error).message).toBe(mxcRefusalText(NO_FEATURE, host.paths.settingsFile));
    expect(host.warnings).toEqual([]);
    expect(runs).toHaveLength(1);
  });
});

describe('the live-change row explicit mxc on a machine that cannot use it, through the pinned derivation (T13)', () => {
  it('the last applied binding stays, the one settings warn line names the ConfigError, new runs are refused with the suffix, and the running run keeps its binding', async () => {
    const sandboxBindingOf = await sandboxBindingOfModule();
    const { probe, runs } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    let current: Record<string, unknown> = { sandbox: 'none', sandboxWritten: false };
    const cache = { loadOrKeep: async () => ({ settings: current as unknown as ResolvedSettings, user: { warnings: [] } }) } as unknown as Pick<UserSettingsCache, 'loadOrKeep'>;
    const settingsWarnings: string[] = [];
    const sandboxes = createPinnedDerivation({
      cache,
      signal: signal(),
      inputsOf: derivedInputsOf('D3'),
      derive: sandboxBindingOf(host.sandboxOf as unknown as (...args: unknown[]) => Promise<BindingParts>) as never,
      retire: () => undefined,
      onWarning: (text) => settingsWarnings.push(text),
    });
    const composition = createSettingsComposition({ planProfiles: PLAN_PROFILES, home: host.home, platform: 'win32', cache: cache as UserSettingsCache, store: {} as never, lock: testKernelLock() });
    const running = await sandboxes.acquire(signal());
    const applied = running.value as Record<string, unknown>;
    expect((applied['sandbox'] as { kind: string }).kind).toBe('none');
    host.warnings.splice(0);
    current = { sandbox: 'mxc', sandboxWritten: true };
    const refusal = mxcRefusalText(NO_FEATURE, host.paths.settingsFile);
    const kept = await sandboxes.acquire(signal());
    expect(kept.value).toBe(applied);
    expect(settingsWarnings).toEqual([`the settings could not be applied: ${refusal}; the last applied settings stay in use`]);
    const refused = await failureOf(composition.admitted(async () => (await sandboxes.admit(signal())).release()));
    expect(refused instanceof ConfigError).toBe(true);
    expect((refused as Error).message).toBe(`${refusal}; new runs are refused until the file is fixed, running runs continue`);
    expect(running.value).toBe(applied);
    expect(sandboxes.current()).toBe(applied);
    expect(host.warnings).toEqual([]);
    expect(runs).toHaveLength(1);
    kept.release();
    running.release();
  });
});

describe('the reasons of a probe that says not usable (W2, ㊱l)', () => {
  const reasonOf = async (input: Parameters<typeof mxcProbeOnceOf>[0]): Promise<{ refusal: string; notUsed: string[] }> => {
    const refusing = await windowsHost({ mxcProbe: await mxcProbeOnceOf(input) });
    const refusal = ((await failureOf(refusing.sandboxOf('mxc', signal(), true))) as Error).message.replace(` Set "sandbox": "none" in ${refusing.paths.settingsFile} to approve each command yourself.`, '');
    const defaulted = await windowsHost({ mxcProbe: await mxcProbeOnceOf(input) });
    await defaulted.sandboxOf('none', signal(), false);
    return { refusal, notUsed: defaulted.warnings.filter((line) => line.startsWith(NOT_USED)) };
  };

  const expectReason = async (input: Parameters<typeof mxcProbeOnceOf>[0], reason: string): Promise<void> => {
    expect(await reasonOf(input)).toEqual({ refusal: `"sandbox": "mxc" cannot be used on this machine: ${reason}.`, notUsed: [`${NOT_USED}${reason}`] });
  };

  it('no executable source (a build without the Windows sandbox program): this build has no Windows sandbox program, and nothing is run', async () => {
    const { run, runs } = recordingRunner(() => USABLE_ANSWER);
    await expectReason({ signal: signal(), run }, NO_PROGRAM);
    expect(runs).toEqual([]);
  });

  it('a source that throws (extraction failed): the Windows sandbox program could not be run: <its message>', async () => {
    const { run, runs } = recordingRunner(() => USABLE_ANSWER);
    await expectReason(
      {
        executable: async () => {
          throw new Error('EACCES: permission denied, mkdir \'C:\\Users\\me\\AppData\\Local\\momonga\\executables\'');
        },
        signal: signal(),
        run,
      },
      'the Windows sandbox program could not be run: EACCES: permission denied, mkdir \'C:\\Users\\me\\AppData\\Local\\momonga\\executables\'',
    );
    expect(runs).toEqual([]);
  });

  it('an executable thunk that throws the hash mismatch: the Windows sandbox program could not be run: <file> does not match the embedded MXC executor, so it was not started', async () => {
    const { run, runs } = recordingRunner(() => USABLE_ANSWER);
    const mismatch = `${FAKE_EXECUTOR} does not match the embedded MXC executor, so it was not started`;
    await expectReason(
      {
        executable: async () => () => {
          throw new MxcExecutorDistributionError(mismatch);
        },
        signal: signal(),
        run,
      },
      `the Windows sandbox program could not be run: ${mismatch}`,
    );
    expect(runs).toEqual([]);
  });

  it('the probe answers no sandbox feature: this Windows version does not have the sandbox feature', async () => {
    await expectReason({ executable: async () => () => FAKE_EXECUTOR, signal: signal(), run: recordingRunner(() => ABSENT_ANSWER).run }, NO_FEATURE);
  });

  it('the probe exits 1: the Windows sandbox reported: <its output>', async () => {
    await expectReason({ executable: async () => () => FAKE_EXECUTOR, signal: signal(), run: recordingRunner(() => ({ exitCode: 1, stdout: '', stderr: 'container service stopped\n' })).run }, 'the Windows sandbox reported: container service stopped');
  });

  it('the probe program cannot be started: the Windows sandbox program could not be run: <the OS error>', async () => {
    await expectReason(
      {
        executable: async () => () => FAKE_EXECUTOR,
        signal: signal(),
        run: recordingRunner(() => {
          throw new Error(`spawn ${FAKE_EXECUTOR} ENOENT`);
        }).run,
      },
      `the Windows sandbox program could not be run: spawn ${FAKE_EXECUTOR} ENOENT`,
    );
  });

  it('an abort of the runtime while the probe runs rejects the derive with the abort reason', async () => {
    const lifetime = new AbortController();
    const { run, runs } = recordingRunner(
      () =>
        new Promise((_resolve, reject) => {
          lifetime.signal.addEventListener('abort', () => reject(new Error('the probe child was killed')), { once: true });
        }),
    );
    const host = await windowsHost({ mxcProbe: await mxcProbeOnceOf({ executable: async () => () => FAKE_EXECUTOR, signal: lifetime.signal, run }) });
    const deriving = failureOf(host.sandboxOf('none', lifetime.signal, false));
    const stopping = new Error('the runtime is stopping');
    await pollUntil(() => runs.length === 1, { description: 'the probe to run', boundMs: REAL_PROCESS_TEST_TIMEOUT_MS / 2 });
    expect(runs[0]?.signal).toBe(lifetime.signal);
    lifetime.abort(stopping);
    expect(await deriving).toBe(stopping);
  });

  it('an executable source that never settles, then the probe signal aborts: the probe rejects with that reason and nothing is run (S2)', async () => {
    const lifetime = new AbortController();
    const { run, runs } = recordingRunner(() => USABLE_ANSWER);
    const probe = await mxcProbeOnceOf({ executable: () => new Promise<() => string>(() => undefined), signal: lifetime.signal, run });
    const probing = probe();
    const stopping = new Error('the runtime is stopping before the executable was ready');
    lifetime.abort(stopping);
    expect(await probing.then(() => 'resolved', (error: unknown) => error)).toBe(stopping);
    expect(runs).toEqual([]);
  });
});

describe('the powershell slot (W5, ㊱i, ⑧B ⑰A)', () => {
  it('the none slot is the bound none sandbox itself, and one bound none line is logged (no second warning)', async () => {
    const { probe } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const parts = await host.sandboxOf('none', signal(), false);
    expect(parts.powershell?.sandbox).toBe(parts.sandbox);
    expect(host.warnings.filter((line) => line === host.unprotectedReason)).toHaveLength(1);
  });

  it('the shell of the mxc slot is found lazily at its first use, in the sandboxed place: a Store pwsh is passed over', async () => {
    const { probe } = await usableProbe();
    const files = powerShellFilesWith([STORE_PWSH, PROGRAM_FILES_PWSH]);
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: files });
    const parts = await host.sandboxOf('none', signal(), false);
    expect(files.asked).toEqual([]);
    const shell = await parts.powershell?.shellOf(POWERSHELL_ENV);
    expect(shell?.description).toBe(PROGRAM_FILES_PWSH);
    expect(shell?.syntax).toBe('powershell-core');
  });

  it('the shell of the none slot is found in the unsandboxed place: the Store pwsh first on PATH is taken', async () => {
    const { probe } = await absentProbe();
    const files = powerShellFilesWith([STORE_PWSH, PROGRAM_FILES_PWSH]);
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: files });
    const parts = await host.sandboxOf('none', signal(), true);
    expect(files.asked).toEqual([]);
    expect((await parts.powershell?.shellOf(POWERSHELL_ENV))?.description).toBe(STORE_PWSH);
  });

  it('a missing PowerShell does not stop the start; it surfaces at the first use as PowerShell was not found', async () => {
    const { probe } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: powerShellFilesWith([]) });
    const parts = await host.sandboxOf('none', signal(), false);
    const error = await failureOf(Promise.resolve().then(() => parts.powershell?.shellOf(POWERSHELL_ENV)));
    expect((error as Error).message).toBe('PowerShell was not found: neither pwsh.exe nor powershell.exe is on PATH or in its usual folder');
  });

  it('the mxc slot launches the checked executable with the request planned over tmp.spawn, the drive read roots and the executables folder as the protected area, asking every drive at each launch', async () => {
    const world = mxcWorld();
    try {
      const executable = world.standIn(RECORDING_BODY);
      const { run } = recordingRunner(() => USABLE_ANSWER);
      const drives = noDrives();
      const host = await windowsHost({ mxcProbe: await mxcProbeOnceOf({ executable: async () => () => executable, signal: signal(), run }), mxcFilesystem: drives.port });
      const parts = await host.sandboxOf('none', signal(), false);
      const slot = parts.powershell?.sandbox;
      expect(slot?.kind).toBe('mxc');
      const policy: SandboxPolicy = world.sessionPolicy();
      const command = { argv: [PROGRAM_FILES_PWSH, '-NoProfile', '-Command', 'Get-Location'], cwd: world.work, env: { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS }, tmpDir: world.sessionTmp };
      for (let launch = 1; launch <= 2; launch += 1) {
        const child = await slot!.spawn(command, policy, NEVER_CANCELLED);
        expect((await runChild(child)).code).toBe(0);
        expect([...drives.asked].sort()).toEqual(driveRoots().flatMap((root) => Array.from({ length: launch }, () => root)).sort());
      }
      const args = (world.logged('args') ?? '').split('\n').filter((line) => line !== '');
      expect(path.dirname(path.dirname(args[1] ?? ''))).toBe(fs.realpathSync(host.paths.tmp.spawn));
      const written = JSON.parse(world.logged('request.json') ?? '{}') as { containerId: string };
      const plan = await planMxc(policy, { tmpDir: world.sessionTmp, readRoots: [], protectedAreas: [host.paths.executables] }, NEVER_CANCELLED, nodeFilesystemPort(testKernelLock()), 'posix');
      const env = { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS, TEMP: world.sessionTmp, TMP: world.sessionTmp };
      expect(written).toStrictEqual(JSON.parse(JSON.stringify(mxcRequestOf(plan, { argv: command.argv, cwd: world.work, env }, written.containerId))));
    } finally {
      world.dispose();
    }
  });

  it('the mxc slot keeps the executables folder read-only: a policy that would make it writable is refused with mxc_paths_conflict and nothing is started', async () => {
    const world = mxcWorld();
    try {
      const executable = world.standIn(RECORDING_BODY);
      const { run } = recordingRunner(() => USABLE_ANSWER);
      const host = await windowsHost({ mxcProbe: await mxcProbeOnceOf({ executable: async () => () => executable, signal: signal(), run }), mxcFilesystem: noDrives().port });
      fs.mkdirSync(host.paths.executables, { recursive: true, mode: 0o700 });
      const protectedFolder = fs.realpathSync(host.paths.executables);
      const parts = await host.sandboxOf('none', signal(), false);
      const slot = parts.powershell?.sandbox;
      expect(slot?.kind).toBe('mxc');
      const policy: SandboxPolicy = world.sessionPolicy({ writableRoots: [world.work, world.sessionTmp, protectedFolder] });
      const command = { argv: [PROGRAM_FILES_PWSH, '-NoProfile', '-Command', 'Get-Location'], cwd: world.work, env: { PATH: '/usr/bin:/bin', ...WINDOWS_NEEDS }, tmpDir: world.sessionTmp };
      const refused = await failureOf(Promise.resolve().then(() => slot!.spawn(command, policy, NEVER_CANCELLED)));
      expect(refused instanceof SandboxPolicyError).toBe(true);
      expect((refused as SandboxPolicyError).code).toBe('mxc_paths_conflict');
      expect((refused as Error).message).toBe(`the Windows sandbox (MXC) would not keep the protected folder ${protectedFolder} read-only under this policy, so the command was not started`);
      expect(world.logged('args')).toBe(undefined);
      expect(world.logged('request.json')).toBe(undefined);
    } finally {
      world.dispose();
    }
  });

  it('the mxc slot is built over the checked executable, tmp.spawn, the host kernel lock, the sandbox kill grace, the drive read roots and the executables folder as the protected area (W5)', () => {
    const sandboxOfSource = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'process', 'sandbox-of.ts'), 'utf8');
    expect(spanOf(sandboxOfSource, 'createMxcSandbox({', '\n    }),')).toBe(
      'createMxcSandbox({ executable, tmpRoot: host.paths.tmp.spawn, lock: host.kernelLock, killGraceMs: SANDBOX_KILL_GRACE_MS, readRoots: mxcReadRootsOf(host.mxcFilesystem ?? nodeFilesystemPort(host.kernelLock)), protectedAreas: [host.paths.executables], }),',
    );
  });

  it('the built-in offer then carries PowerShell next to Bash, and the tool set is built without resolving the PowerShell shell (⑧B ⑰A)', async () => {
    const { probe } = await usableProbe();
    const files = powerShellFilesWith([PROGRAM_FILES_PWSH]);
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: files });
    const parts = await host.sandboxOf('none', signal(), false);
    const binding = { ...parts, ruleEnforcement: ruleEnforcementOf(parts.sandbox.kind) };
    const sandboxes = { acquire: async () => ({ value: binding, release: () => undefined }) } as unknown as SandboxBindings;
    const f = await makeRuntimeFixture({ sandboxes });
    const session = createSession(f.store, f.temp.project, { env: { PATH: '/usr/bin:/bin' } });
    const runId = await createRun(f.store, session.id);
    const env = await f.toolRuntime.port.envFor(session, signalNever());
    const toolSet = await f.toolRuntime.port.toolSet(runId, { signal: signalNever(), env });
    expect(toolSet.get('Bash') === undefined).toBe(false);
    expect(toolSet.get('PowerShell') === undefined).toBe(false);
    expect(files.asked).toEqual([]);
  });
});

describe('a win32 host without powerShellFiles builds no powershell slot (W1, W4)', () => {
  it('unset: no powershell key, the bound none lines, and the probe is not asked', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: null });
    const parts = await host.sandboxOf('none', signal(), false);
    expect(parts.sandbox.kind).toBe('none');
    expect('powershell' in parts).toBe(false);
    expect(host.warnings).toEqual([NONE_BASH_ONLY, host.unprotectedReason]);
    expect(runs).toEqual([]);
  });

  it('explicit none: no powershell key, the bound none lines, and the probe is not asked', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: null });
    const parts = await host.sandboxOf('none', signal(), true);
    expect(parts.sandbox.kind).toBe('none');
    expect('powershell' in parts).toBe(false);
    expect(host.warnings).toEqual([NONE_BASH_ONLY, host.unprotectedReason]);
    expect(runs).toEqual([]);
  });

  it('explicit mxc, usable: the probe is asked once, the bound part is none, no powershell key, the bound none lines', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: null });
    const parts = await host.sandboxOf('mxc', signal(), true);
    expect(parts.sandbox.kind).toBe('none');
    expect('powershell' in parts).toBe(false);
    expect(host.warnings).toEqual([NONE_BASH_ONLY, host.unprotectedReason]);
    expect(runs).toHaveLength(1);
  });

  it('explicit mxc, not usable: a ConfigError with the probe reason and the settings file, and no warn line', async () => {
    const { probe } = await absentProbe();
    const host = await windowsHost({ mxcProbe: probe, powerShellFiles: null });
    const error = await failureOf(host.sandboxOf('mxc', signal(), true));
    expect(error instanceof ConfigError).toBe(true);
    expect((error as Error).message).toBe(mxcRefusalText(NO_FEATURE, host.paths.settingsFile));
    expect(host.warnings).toEqual([]);
  });
});

describe('a call without sandboxWritten reads as an explicit setting (W4)', () => {
  it('a slot-capable win32 host called with none and a signal: the probe is not asked, the slot is the none slot, the both-ask line and the unprotected reason', async () => {
    const { probe, runs } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const parts = await host.sandboxOf('none', signal());
    expect(kinds(parts)).toEqual({ bound: 'none', powershell: 'none' });
    expect(parts.powershell?.sandbox).toBe(parts.sandbox);
    expect(host.warnings).toEqual([NONE_BOTH, host.unprotectedReason]);
    expect(runs).toEqual([]);
  });
});

describe('(unchanged) macOS, Linux and every other platform: no powershell slot, no probe, every line as today (T4)', () => {
  const countingProbe = () => {
    const asked: number[] = [];
    return { asked, probe: async (): Promise<MxcAvailability> => (asked.push(1), { usable: true, executable: () => FAKE_EXECUTOR }) };
  };

  for (const platform of ['darwin', 'linux', 'freebsd'] as const) {
    for (const written of [false, true]) {
      it(`(unchanged) ${platform}, none ${written ? 'explicit' : 'unset'}: bound none, no powershell slot, today's warn lines, the probe not asked`, async () => {
        const { asked, probe } = countingProbe();
        const host = await windowsHost({ platform, mxcProbe: probe });
        const parts = await host.sandboxOf('none', signal(), written);
        expect(kinds(parts)).toEqual({ bound: 'none', powershell: undefined });
        expect(host.warnings).toEqual(platform === 'darwin' ? [NONE_BASH_ONLY] : [NONE_BASH_ONLY, host.unprotectedReason]);
        expect(asked).toEqual([]);
      });
    }

    it(`(unchanged) ${platform}, explicit mxc: today's ConfigError with this build has no Windows sandbox program, even with a usable probe, which is not asked`, async () => {
      const { asked, probe } = countingProbe();
      const host = await windowsHost({ platform, mxcProbe: probe });
      const error = await failureOf(host.sandboxOf('mxc', signal(), true));
      expect(error instanceof ConfigError).toBe(true);
      expect((error as Error).message).toBe(mxcRefusalText(NO_PROGRAM, host.paths.settingsFile));
      expect(host.warnings).toEqual([]);
      expect(asked).toEqual([]);
    });
  }
});

const spanOf = (text: string, from: string, to: string): string => {
  const begin = text.indexOf(from);
  if (begin === -1) return `missing ${from}`;
  const end = text.indexOf(to, begin + from.length);
  if (end === -1) return `unterminated ${from}`;
  return text.slice(begin, end + to.length).replace(/\s+/g, ' ');
};

type BindingOf = (sandboxOf: (...args: unknown[]) => Promise<BindingParts>) => (current: { sandbox: string; sandboxWritten: boolean }, previous: unknown, deriveSignal: AbortSignal) => Promise<Record<string, unknown>>;

const sandboxBindingOfModule = async (): Promise<BindingOf> => {
  const module = (await import('../../src/process/sandbox-of.ts')) as unknown as { sandboxBindingOf?: BindingOf };
  if (module.sandboxBindingOf === undefined) throw new Error('sandbox-of.ts does not export sandboxBindingOf');
  return module.sandboxBindingOf;
};

describe('the binding the pinned derivation derives (W4)', () => {
  const noneSandbox = { kind: 'none', spawn: () => Promise.reject(new Error('unused')) } as unknown as BindingParts['sandbox'];
  const mxcSandbox = { kind: 'mxc', spawn: () => Promise.reject(new Error('unused')) } as unknown as BindingParts['sandbox'];
  const shellOf = () => ({ description: 'bound', argvOf: () => [], envOf: (env: Record<string, string>) => env, builtins: new Set<string>() });

  it('calls sandboxOf once with the setting, the derive signal and sandboxWritten', async () => {
    const sandboxBindingOf = await sandboxBindingOfModule();
    const calls: unknown[][] = [];
    const deriveSignal = signal();
    const previous = { sandbox: 'mxc', sandboxWritten: true };
    await sandboxBindingOf(async (...args) => (calls.push(args), { sandbox: noneSandbox, shellOf }))({ sandbox: 'none', sandboxWritten: false }, previous, deriveSignal);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[0]).toBe('none');
    expect(calls[0]?.[1]).toBe(deriveSignal);
    expect(calls[0]?.[2]).toBe(false);
    expect(calls[0]?.includes(previous)).toBe(false);
  });

  it('passes the powershell slot into the binding with the rule enforcement of the bound kind', async () => {
    const sandboxBindingOf = await sandboxBindingOfModule();
    const powershell = { sandbox: mxcSandbox, shellOf };
    const binding = await sandboxBindingOf(async () => ({ sandbox: noneSandbox, shellOf, powershell }))({ sandbox: 'mxc', sandboxWritten: true }, { sandbox: 'none', sandboxWritten: false }, signal());
    expect(Object.keys(binding).sort()).toEqual(['powershell', 'ruleEnforcement', 'sandbox', 'shellOf']);
    expect(binding['sandbox']).toBe(noneSandbox);
    expect(binding['shellOf']).toBe(shellOf);
    expect(binding['powershell']).toBe(powershell);
    expect(binding['ruleEnforcement']).toBe(ruleEnforcementOf('none'));
  });

  it('(㉞A) on a host that can use the sandbox, the bound sandbox the health reports stays none beside the mxc slot, so the sign-in still says The sandbox is off', async () => {
    const sandboxBindingOf = await sandboxBindingOfModule();
    const { probe } = await usableProbe();
    const host = await windowsHost({ mxcProbe: probe });
    const binding = await sandboxBindingOf((...args) => host.sandboxOf(...(args as Parameters<typeof host.sandboxOf>)))({ sandbox: 'none', sandboxWritten: false }, { sandbox: 'none', sandboxWritten: false }, signal());
    expect((binding['sandbox'] as BindingParts['sandbox']).kind).toBe('none');
    expect((binding['powershell'] as BindingParts['powershell'])?.sandbox.kind).toBe('mxc');
  });

  it('has no powershell key when sandboxOf returns no slot', async () => {
    const sandboxBindingOf = await sandboxBindingOfModule();
    const binding = await sandboxBindingOf(async () => ({ sandbox: noneSandbox, shellOf }))({ sandbox: 'none', sandboxWritten: true }, { sandbox: 'mxc', sandboxWritten: true }, signal());
    expect(Object.keys(binding).sort()).toEqual(['ruleEnforcement', 'sandbox', 'shellOf']);
  });
});

describe('start-runtime-process.ts wires the binding and the grammar (W4, W7)', () => {
  const start = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'process', 'start-runtime-process.ts'), 'utf8');

  it('the pinned derivation derives with sandboxBindingOf(sandboxOf)', () => {
    expect(start.includes('derive: sandboxBindingOf(sandboxOf),')).toBe(true);
  });

  it('installPowerShellGrammarAtStart is awaited before the sandbox step', () => {
    const grammar = start.indexOf('await installPowerShellGrammarAtStart(');
    expect(grammar).toBeGreaterThan(-1);
    expect(grammar < start.indexOf("step('sandbox'")).toBe(true);
  });

  it('the sandboxOf host probes once over the MXC executable built from the runtime paths and locks, with the lifetime signal (W2, W3)', () => {
    expect(spanOf(start, 'mxcProbe: mxcProbeOnce({', '\n      }),')).toBe(
      'mxcProbe: mxcProbeOnce({ ...(mxcExecutor === undefined ? {} : { executable: () => mxcExecutor(paths, options.locks) }), signal: lifetime.signal, ...(options.mxcProbeRunner === undefined ? {} : { run: options.mxcProbeRunner }), }),',
    );
  });

  it('the mxcExecutor of the probe is the one given in the start options', () => {
    expect(start.includes('const { helperSelf, mxcExecutor } = options;')).toBe(true);
  });

  it('the sandboxOf host is given the runtime file system as powerShellFiles (W5)', () => {
    expect(spanOf(start, 'const sandboxOf = createSandboxOf({', '\n    });').includes(' powerShellFiles: fileSystem, ')).toBe(true);
  });

  it('the grammar start gets the grammar source of the start options, the warn channel and the start signal of its neighbouring start waits (W7, S1)', () => {
    expect(spanOf(start, 'await installPowerShellGrammarAtStart({', '});')).toBe(
      'await installPowerShellGrammarAtStart({ platform, ...(options.powerShellGrammar === undefined ? {} : { grammar: options.powerShellGrammar }), warn: onWarning, signal: startDeadlineSignal(signal) });',
    );
  });
});

describe('entry.ts forwards the MXC executable source and the grammar source to the runtime start (W3, W7)', () => {
  const entry = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'process', 'entry.ts'), 'utf8');
  const forwarded = spanOf(entry, 'const handle = await startRuntimeProcess({', '});');

  it('mxcExecutor is forwarded from the entry deps', () => {
    expect(forwarded.includes(' ...(deps.mxcExecutor === undefined ? {} : { mxcExecutor: deps.mxcExecutor }), ')).toBe(true);
  });

  it('powerShellGrammar is forwarded from the entry deps', () => {
    expect(forwarded.includes(' ...(deps.powerShellGrammar === undefined ? {} : { powerShellGrammar: deps.powerShellGrammar }), ')).toBe(true);
  });
});
