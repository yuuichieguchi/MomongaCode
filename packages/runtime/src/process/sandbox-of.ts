import path from 'node:path';
import { ConfigError, SANDBOX_LAUNCHERS_LOOKED_FOR } from '@momonga/config';
import type { ResolvedSettings } from '@momonga/config';
import { helperCommandLine, nodeFileSystem, ruleEnforcementOf, settledOrAborted } from '@momonga/foundation';
import type { ChildProtection, BoundedCommandRunner, FileSystem, HelperSelf, KernelLockMechanism, MomongaPaths } from '@momonga/foundation';
import {
  DEFAULT_BWRAP_PATH,
  DEFAULT_SANDBOX_EXEC_PATH,
  NETWORK_RELAY_HELPER,
  SANDBOX_KILL_GRACE_MS,
  createBubblewrapSandbox,
  createMxcSandbox,
  createPlaceholderJournal,
  createSeatbeltSandbox,
  createUnsandboxed,
  heldMountPoints,
  mxcNotRunReason,
  mxcReadRootsOf,
  nodeFilesystemPort,
  probeBubblewrap,
  probeMxc,
} from '@momonga/sandbox';
import type { CommandShell, MxcFilesystemPort, Sandbox } from '@momonga/sandbox';
import { ShellNotFoundError, hostBashShell, powerShellProbeOn, powerShellShellOf, resolveBashPath } from '@momonga/tools';
import type { PowerShellPlace, ShellHost } from '@momonga/tools';
import type { SandboxBinding, SandboxSlot } from '../ports.ts';
import { hasPowerShellSlot } from './powershell-slot-platforms.ts';
import type { SandboxKind } from './sandbox-kind.ts';

const PLACEHOLDER_JOURNAL_DIRECTORY = 'placeholders';

const MXC_UNAVAILABLE_REASON = 'this build has no Windows sandbox program';

const NONE_BASH_ONLY = 'sandbox is none: Bash asks before every command';

const NONE_BOTH = 'sandbox is none: Bash and PowerShell ask before every command';

const notUsedLine = (reason: string): string => `the Windows sandbox is not used: ${reason}`;

const mxcRefusal = (reason: string, settingsFile: string): ConfigError => new ConfigError(`"sandbox": "mxc" cannot be used on this machine: ${reason}. Set "sandbox": "none" in ${settingsFile} to approve each command yourself.`);

export type MxcAvailability = { usable: true; executable: () => string } | { usable: false; reason: string };

export type MxcProbeOnceInput = { executable?: () => Promise<() => string>; signal: AbortSignal; run?: BoundedCommandRunner };

const mxcAvailabilityOf = async ({ executable, signal, run }: MxcProbeOnceInput): Promise<MxcAvailability> => {
  if (executable === undefined) return { usable: false, reason: MXC_UNAVAILABLE_REASON };
  let checked: () => string;
  let file: string;
  try {
    checked = await settledOrAborted(Promise.resolve().then(executable), signal);
    file = checked();
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    return { usable: false, reason: mxcNotRunReason(error) };
  }
  const probe = await probeMxc(file, { signal, ...(run === undefined ? {} : { run }) });
  return probe.usable ? { usable: true, executable: checked } : probe;
};

export const mxcProbeOnce = (input: MxcProbeOnceInput): (() => Promise<MxcAvailability>) => {
  let answer: Promise<MxcAvailability> | undefined;
  return () => (answer ??= mxcAvailabilityOf(input));
};

export const placeholderJournalDirectoryOf = (paths: Pick<MomongaPaths, 'state'>): string => path.join(paths.state, PLACEHOLDER_JOURNAL_DIRECTORY);

export type SandboxOfHost = {
  platform: NodeJS.Platform;
  paths: MomongaPaths;
  env: Readonly<Record<string, string | undefined>>;
  shellHost: ShellHost;
  kernelLock: KernelLockMechanism;
  journalDirectory: string;
  noneProtection: ChildProtection;
  warn(text: string): void;
  sandboxExecPath?: string;
  socketGuard?: () => Promise<string>;
  helperSelf?: HelperSelf;
  mxcProbe?: () => Promise<MxcAvailability>;
  powerShellFiles?: Pick<FileSystem, 'lstat' | 'realpath' | 'stat'>;
  mxcFilesystem?: MxcFilesystemPort;
};

export type BoundSandbox = { readonly sandbox: Sandbox; shellOf(env: Readonly<Record<string, string | undefined>>): Promise<CommandShell>; readonly powershell?: SandboxSlot };

type PowerShellFiles = Pick<FileSystem, 'lstat' | 'realpath' | 'stat'>;

const powerShellSlotOf = (files: PowerShellFiles, sandbox: Sandbox, place: PowerShellPlace): SandboxSlot => ({
  sandbox,
  shellOf: (env) => powerShellShellOf({ probe: powerShellProbeOn(files), env }, place),
});

const mxcSlotOf = (host: SandboxOfHost, files: PowerShellFiles, executable: () => string): SandboxSlot =>
  powerShellSlotOf(
    files,
    createMxcSandbox({
      executable,
      tmpRoot: host.paths.tmp.spawn,
      lock: host.kernelLock,
      killGraceMs: SANDBOX_KILL_GRACE_MS,
      readRoots: mxcReadRootsOf(host.mxcFilesystem ?? nodeFilesystemPort(host.kernelLock)),
      protectedAreas: [host.paths.executables],
    }),
    'sandboxed',
  );

const NO_SOURCE: MxcAvailability = { usable: false, reason: MXC_UNAVAILABLE_REASON };

const boundNoneOf = async (host: SandboxOfHost, kind: 'none' | 'mxc', sandboxWritten: boolean): Promise<BoundSandbox> => {
  const windows = hasPowerShellSlot(host.platform);
  const slotFiles = windows ? host.powerShellFiles : undefined;
  if (kind === 'mxc' && !windows) throw mxcRefusal(MXC_UNAVAILABLE_REASON, host.paths.settingsFile);
  const asked = kind === 'mxc' || (!sandboxWritten && slotFiles !== undefined);
  const availability = asked ? await (host.mxcProbe === undefined ? NO_SOURCE : host.mxcProbe()) : undefined;
  if (kind === 'mxc' && availability?.usable === false) throw mxcRefusal(availability.reason, host.paths.settingsFile);
  const unsandboxed = createUnsandboxed({ killGraceMs: SANDBOX_KILL_GRACE_MS, protection: host.noneProtection, platform: host.platform });
  const powershell = slotFiles === undefined ? undefined : availability?.usable === true ? mxcSlotOf(host, slotFiles, availability.executable) : powerShellSlotOf(slotFiles, unsandboxed, 'unsandboxed');
  host.warn(powershell?.sandbox.kind === 'none' ? NONE_BOTH : NONE_BASH_ONLY);
  if (powershell !== undefined && availability?.usable === false) host.warn(notUsedLine(availability.reason));
  if (host.noneProtection.kind === 'unprotected') host.warn(host.noneProtection.reason);
  return { sandbox: unsandboxed, shellOf: (env) => hostBashShell(host.shellHost, env), ...(powershell === undefined ? {} : { powershell }) };
};

export const sandboxBindingOf =
  (sandboxOf: (kind: SandboxKind, deriveSignal: AbortSignal, sandboxWritten: boolean) => Promise<BoundSandbox>) =>
  async (current: Pick<ResolvedSettings, 'sandbox' | 'sandboxWritten'>, _previous: unknown, deriveSignal: AbortSignal): Promise<SandboxBinding> => {
    const { sandbox, shellOf, powershell } = await sandboxOf(current.sandbox, deriveSignal, current.sandboxWritten);
    return { sandbox, ruleEnforcement: ruleEnforcementOf(sandbox.kind), shellOf, ...(powershell === undefined ? {} : { powershell }) };
  };

export const createSandboxOf =
  (host: SandboxOfHost) =>
  async (kind: SandboxKind, deriveSignal: AbortSignal, sandboxWritten = true): Promise<BoundSandbox> => {
    const { paths, helperSelf } = host;
    if (kind === 'none' || kind === 'mxc') return boundNoneOf(host, kind, sandboxWritten);
    const launcherPath = host.sandboxExecPath ?? (kind === 'seatbelt' ? DEFAULT_SANDBOX_EXEC_PATH : DEFAULT_BWRAP_PATH);
    const launcherName = kind === 'seatbelt' ? 'sandbox-exec' : 'bwrap';
    try {
      await nodeFileSystem.access(launcherPath, 'execute');
    } catch (error) {
      throw new ConfigError(
        `${launcherName} is not available at ${launcherPath}; the sandbox launchers looked for are ${SANDBOX_LAUNCHERS_LOOKED_FOR}; set "sandbox": "none" in ${paths.settingsFile} to run without a sandbox (Bash will then ask before every command)`,
        { cause: error },
      );
    }
    if (kind === 'bubblewrap') {
      let shell: string;
      try {
        shell = await resolveBashPath(host.shellHost.platform, { isExecutable: host.shellHost.isExecutable, env: host.env });
      } catch (error) {
        if (!(error instanceof ShellNotFoundError)) throw error;
        throw new ConfigError(error.message, { cause: error });
      }
      const probe = await probeBubblewrap(launcherPath, shell, { signal: deriveSignal });
      if (!probe.ok) {
        throw new ConfigError(
          `bwrap at ${launcherPath} cannot create a sandbox on this host: ${probe.stderr}; set "sandbox": "none" in ${paths.settingsFile} to run without a sandbox (Bash will then ask before every command)`,
        );
      }
      const sandbox = createBubblewrapSandbox({
        bwrapPath: launcherPath,
        tmpRoot: paths.tmp.spawn,
        lock: host.kernelLock,
        killGraceMs: SANDBOX_KILL_GRACE_MS,
        journal: createPlaceholderJournal(host.journalDirectory),
        holders: () => heldMountPoints(),
        ...(host.socketGuard === undefined ? {} : { socketGuard: host.socketGuard }),
        ...(helperSelf === undefined ? {} : { relay: () => helperCommandLine(helperSelf, NETWORK_RELAY_HELPER, []) }),
      });
      return { sandbox, shellOf: (env) => hostBashShell(host.shellHost, env) };
    }
    return { sandbox: createSeatbeltSandbox({ sandboxExecPath: launcherPath, tmpRoot: paths.tmp.spawn, lock: host.kernelLock, killGraceMs: SANDBOX_KILL_GRACE_MS }), shellOf: (env) => hostBashShell(host.shellHost, env) };
  };
