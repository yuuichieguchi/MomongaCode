import type { RecoveryResult } from './placeholder-journal.ts';
import type { Awaitable, CommandSyntax, FileRuleSet, NetworkScopeKind, ProtectedSet } from '@momonga/foundation';

export type SandboxNetwork = 'deny' | 'allow' | { readonly loopbackPort: number };

export interface SandboxPolicy {
  writableRoots: readonly string[];
  writeDenied: readonly string[];
  writeDeniedLiterals: readonly string[];
  readDenied: readonly string[];
  readAllowed?: readonly string[];
  network: SandboxNetwork;
  unixSocketAllow?: readonly string[];
  fileRules: FileRuleSet;
  protectedSet: ProtectedSet;
}

export interface SandboxCommand {
  argv: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  markerFile?: string;
  tmpDir?: string;
  stdin?: string;
}

export interface SandboxDescriptors {
  markerFd?: number;
}

export type StopOutcome = 'confirmed' | 'not_confirmed';

export const STOP_NOT_CONFIRMED_NOTE = 'A process of the command could not be confirmed stopped; its marker is kept';

export interface SandboxExit {
  code: number | null;
  signal: string | null;
  killedBy?: 'abort' | 'grace-kill';
  stop: StopOutcome;
}

export interface SandboxedProcess {
  pid: number;
  pgid: number;
  stdout: AsyncIterable<Uint8Array>;
  stderr: AsyncIterable<Uint8Array>;
  exited: Promise<SandboxExit>;
  rebind(signal: AbortSignal): void;
  launchFailureOf?(exit: SandboxExit, stderrTail: string): Error | undefined;
}

export type CommandShell = {
  readonly description: string;
  argvOf(script: string, env: Readonly<Record<string, string | undefined>>, positional?: readonly string[]): Awaitable<readonly string[]>;
  envOf(env: Readonly<Record<string, string>>): Record<string, string>;
  readonly builtins: ReadonlySet<string>;
  readonly syntax?: CommandSyntax;
};

export interface Sandbox {
  kind: 'seatbelt' | 'bubblewrap' | 'mxc' | 'none';
  sweep?(): Promise<void>;
  recover?(): Promise<RecoveryResult>;
  spawn(command: SandboxCommand, policy: SandboxPolicy, signal: AbortSignal, descriptors?: SandboxDescriptors): SandboxedProcess | Promise<SandboxedProcess>;
}

export const SANDBOX_NETWORK_SCOPES: Readonly<Record<Sandbox['kind'], readonly NetworkScopeKind[]>> = {
  seatbelt: ['none', 'hosts', 'open'],
  bubblewrap: ['none', 'hosts', 'open'],
  mxc: ['none', 'open'],
  none: ['open'],
};
