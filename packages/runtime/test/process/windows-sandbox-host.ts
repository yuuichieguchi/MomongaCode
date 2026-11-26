import fs from 'node:fs';
import { ensureMomongaDirs, momongaLayout, momongaPaths, nodeFileSystem } from '@momonga/foundation';
import type { CommandResult, BoundedCommandRunner, FileSystem, MomongaPaths } from '@momonga/foundation';
import { childProtectionFor, nodeFilesystemPort } from '@momonga/sandbox';
import type { CommandShell, MxcFilesystemPort, Sandbox } from '@momonga/sandbox';
import { createTempDir, removeTempDir, testKernelLock } from '@momonga/testkit';
import { nodeShellHost } from '@momonga/tools';
import { createSandboxOf, placeholderJournalDirectoryOf } from '../../src/process/sandbox-of.ts';
import type { SandboxOfHost } from '../../src/process/sandbox-of.ts';
import { onCleanup } from './helpers.ts';

export const FAKE_EXECUTOR = '/fake/momonga/executables/mxc-executor-0123456789abcdef/wxc-exec.exe';

export const NONE_BASH_ONLY = 'sandbox is none: Bash asks before every command';

export const NONE_BOTH = 'sandbox is none: Bash and PowerShell ask before every command';

export const NOT_USED = 'the Windows sandbox is not used: ';

export const NO_PROGRAM = 'this build has no Windows sandbox program';

export const NO_FEATURE = 'this Windows version does not have the sandbox feature';

export const USABLE_ANSWER: CommandResult = {
  exitCode: 0,
  stdout: JSON.stringify({ tier: 'base-container', warnings: [], probes: { baseContainerApiPresent: true, nativeCaptureAvailable: true } }),
  stderr: '',
};

export const ABSENT_ANSWER: CommandResult = { exitCode: 0, stdout: JSON.stringify({ warnings: [], probes: { baseContainerApiPresent: false }, error: 'Windows ProcessContainer is unavailable' }), stderr: '' };

export type MxcAvailability = { usable: true; executable: () => string } | { usable: false; reason: string };

export type MxcProbeOnce = () => Promise<MxcAvailability>;

export type MxcProbeOnceInput = { executable?: () => Promise<() => string>; signal: AbortSignal; run?: BoundedCommandRunner };

export type SandboxSlotParts = { readonly sandbox: Sandbox; shellOf(env: Readonly<Record<string, string | undefined>>): Promise<CommandShell> | CommandShell };

export type BindingParts = SandboxSlotParts & { readonly powershell?: SandboxSlotParts };

export type WindowsSandboxOf = (kind: 'none' | 'mxc' | 'seatbelt' | 'bubblewrap', deriveSignal: AbortSignal, sandboxWritten?: boolean) => Promise<BindingParts>;

export type RecordedRun = { file: string; args: readonly string[]; signal: AbortSignal | undefined };

export const recordingRunner = (answer: (file: string) => CommandResult | Promise<CommandResult>): { run: BoundedCommandRunner; runs: RecordedRun[] } => {
  const runs: RecordedRun[] = [];
  const run = (async (file: string, args: readonly string[], options?: Parameters<BoundedCommandRunner>[2]) => {
    runs.push({ file, args, signal: options?.signal });
    return answer(file);
  }) as BoundedCommandRunner;
  return { run, runs };
};

export const mxcProbeOnceOf = async (input: MxcProbeOnceInput): Promise<MxcProbeOnce> => {
  const module = (await import('../../src/process/sandbox-of.ts')) as unknown as { mxcProbeOnce?: (given: MxcProbeOnceInput) => MxcProbeOnce };
  if (module.mxcProbeOnce === undefined) throw new Error('sandbox-of.ts does not export mxcProbeOnce');
  return module.mxcProbeOnce(input);
};

export const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

export const driveRoots = (): string[] => DRIVE_LETTERS.map((letter) => `${letter}:\\`);

export type DriveAsking = { port: MxcFilesystemPort; asked: string[] };

export const noDrives = (): DriveAsking => {
  const node = nodeFilesystemPort(testKernelLock());
  const asked: string[] = [];
  const drives = new Set(driveRoots());
  return {
    asked,
    port: {
      kindOf: (target) => {
        if (!drives.has(target)) return node.kindOf(target);
        asked.push(target);
        return undefined;
      },
      children: (directory) => node.children(directory),
      realpath: (target) => node.realpath(target),
      isSymbolicLink: (target) => node.isSymbolicLink(target),
    },
  };
};

export type PowerShellFiles = Pick<FileSystem, 'lstat' | 'realpath'> & { asked: string[] };

export const powerShellFilesWith = (present: readonly string[]): PowerShellFiles => {
  const asked: string[] = [];
  const files = new Set(present);
  return {
    asked,
    lstat: (async (file: string) => {
      asked.push(file);
      if (!files.has(file)) throw Object.assign(new Error(`ENOENT: no such file, lstat '${file}'`), { code: 'ENOENT' });
      return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
    }) as unknown as FileSystem['lstat'],
    realpath: nodeFileSystem.realpath,
  };
};

export const STORE_FOLDER = 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps';

export const STORE_PWSH = `${STORE_FOLDER}\\pwsh.exe`;

export const PROGRAM_FILES_PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';

export const POWERSHELL_ENV = { PATH: STORE_FOLDER, ProgramFiles: 'C:\\Program Files' };

export type WindowsHostOptions = {
  platform?: NodeJS.Platform;
  mxcProbe?: MxcProbeOnce;
  powerShellFiles?: PowerShellFiles | null;
  mxcFilesystem?: MxcFilesystemPort;
  sandboxExecPath?: string;
};

export type WindowsHost = { sandboxOf: WindowsSandboxOf; warnings: string[]; paths: MomongaPaths; home: string; unprotectedReason: string };

export const unprotectedReasonOn = (home: string, platform: NodeJS.Platform): string => {
  const root = momongaLayout(home, platform, {}).root;
  return platform === 'linux'
    ? `With sandbox none, commands can read and change the product's home at ${root} (its sockets, credentials and stores), because bubblewrap is not installed: install bubblewrap (bwrap) to protect it.`
    : `With sandbox none, commands can read and change the product's home at ${root} (its sockets, credentials and stores), because this platform has no sandbox the product can use.`;
};

export const windowsHost = async (options: WindowsHostOptions = {}): Promise<WindowsHost> => {
  const platform = options.platform ?? 'win32';
  const home = fs.realpathSync(createTempDir({ asHome: true }));
  onCleanup(() => removeTempDir(home));
  const paths = momongaPaths(home, process.platform, {});
  await ensureMomongaDirs(paths);
  fs.mkdirSync(paths.tmp.spawn, { recursive: true, mode: 0o700 });
  const warnings: string[] = [];
  const powerShellFiles = options.powerShellFiles === undefined ? powerShellFilesWith([PROGRAM_FILES_PWSH]) : options.powerShellFiles;
  const host = {
    platform,
    paths,
    env: { PATH: '/usr/bin:/bin' },
    shellHost: nodeShellHost(),
    kernelLock: testKernelLock(),
    journalDirectory: placeholderJournalDirectoryOf(paths),
    noneProtection: childProtectionFor({ sandbox: 'none', home, platform, env: {}, bubblewrap: false }),
    warn: (text: string) => warnings.push(text),
    ...(options.mxcProbe === undefined ? {} : { mxcProbe: options.mxcProbe }),
    ...(powerShellFiles === null ? {} : { powerShellFiles }),
    ...(options.mxcFilesystem === undefined ? {} : { mxcFilesystem: options.mxcFilesystem }),
    ...(options.sandboxExecPath === undefined ? {} : { sandboxExecPath: options.sandboxExecPath }),
  } as unknown as SandboxOfHost;
  return { sandboxOf: createSandboxOf(host) as unknown as WindowsSandboxOf, warnings, paths, home, unprotectedReason: unprotectedReasonOn(home, platform) };
};

export const usableProbe = async (): Promise<{ probe: MxcProbeOnce; runs: RecordedRun[] }> => {
  const { run, runs } = recordingRunner(() => USABLE_ANSWER);
  return { probe: await mxcProbeOnceOf({ executable: async () => () => FAKE_EXECUTOR, signal: new AbortController().signal, run }), runs };
};

export const absentProbe = async (): Promise<{ probe: MxcProbeOnce; runs: RecordedRun[] }> => {
  const { run, runs } = recordingRunner(() => ABSENT_ANSWER);
  return { probe: await mxcProbeOnceOf({ executable: async () => () => FAKE_EXECUTOR, signal: new AbortController().signal, run }), runs };
};

export const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

export const mxcRefusalText = (reason: string, settingsFile: string): string => `"sandbox": "mxc" cannot be used on this machine: ${reason}. Set "sandbox": "none" in ${settingsFile} to approve each command yourself.`;
