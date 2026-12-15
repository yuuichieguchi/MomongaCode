import type { WorkspaceFiles, WorkspaceProbe } from '@momonga/eval';
import type { ChildLaunch, FileSystem, HostExec, OpenUrl, ProcessPort, SecretStore, Timing, EndpointScope, MomongaPaths } from '@momonga/foundation';
import type { PermissionMode } from '@momonga/protocol';
import type { PlanProfiles } from '@momonga/config';
import type { TerminalHostClient, TerminalHostTarget } from '@momonga/terminal';
import type { HandoverHost } from './handover/host.ts';

export const POLICY_FILE_FORMATS = ['auto', 'settings-json', 'opencode-json'] as const;
export type PolicyFileFormat = (typeof POLICY_FILE_FORMATS)[number];
export type ResolvedPolicyFileFormat = Exclude<PolicyFileFormat, 'auto'>;

export type VerifyPolicyFilesRequest = {
  readonly files: readonly string[];
  readonly format: PolicyFileFormat;
  readonly home: string;
  readonly cwd: string;
  readonly secrets?: readonly string[];
  readonly modeOverride?: PermissionMode;
  readonly signal: AbortSignal;
};

export type VerifyPolicyFilesOutcome = {
  readonly format: ResolvedPolicyFileFormat;
  readonly files: readonly string[];
  readonly report: Readonly<Record<string, unknown>>;
  readonly text: string;
  readonly exitCode: 0 | 1;
};

export type SandboxCheckOutcome = {
  readonly report: Readonly<Record<string, unknown>>;
  readonly text: string;
  readonly ok: boolean;
};

export type CliClock = {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
};

export type DetachedExit = { code: number | null; signal: NodeJS.Signals | null };

export type DetachedSpawn = {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  lifeline?: boolean;
};

export type DetachedChild = { exit: Promise<DetachedExit>; releaseLifeline?: () => void };

export type SpawnDetached = (spec: DetachedSpawn) => DetachedChild;

export type SelfExecutable =
  | { kind: 'single-binary'; execPath: string }
  | { kind: 'script'; execPath: string; script: string };

export type CliProcess = ProcessPort & { chdir(folder: string): void };

export type Sink = { write(text: string): void };

export type AcpInput = { take(): Uint8Array | undefined; arrival(): Promise<'bytes' | 'end'>; pause(): void; resume(): void; release(): void };

export type AcpStdio = { input: AcpInput; output: WritableStream<Uint8Array> };

export type Terminal = { stdin: NodeJS.ReadStream; stdout: NodeJS.WriteStream; colourOff(): void };

export type CliTimers = Pick<Timing, 'setTimeout' | 'clearTimeout' | 'monotonicMs'>;

export type StandardInput = { isTerminal: boolean; bytes(): AsyncIterable<Uint8Array> };

export type CliFiles = Pick<FileSystem, 'readFile' | 'readTextFile' | 'stat' | 'lstat' | 'mkdir' | 'mkdirPrivate' | 'mkdtemp' | 'rm' | 'rename'> & WorkspaceFiles & {
  copyTreeVerbatim(from: string, to: string): Promise<void>;
  readText(file: string): Promise<string>;
  readRegularFileHead(file: string, maxBytes: number): Promise<Uint8Array | undefined>;
  writeText(file: string, text: string): Promise<void>;
  listFiles(directory: string): Promise<string[]>;
  readTextIfPresent(file: string): Promise<string | undefined>;
  appendText(file: string, text: string, modes: { directory: number; file: number }): Promise<void>;
  exists(file: string): Promise<boolean>;
  writeTextAtomically(file: string, text: string, mode: number): Promise<void>;
};

export type HostLaunch = (input: { home: string; platform: NodeJS.Platform; env: Readonly<Record<string, string | undefined>> }, signal: AbortSignal) => Promise<ChildLaunch>;

export type WebUiHostPort = {
  lanAddresses(): readonly string[];
  randomHex(bytes: number): string;
};

export type CliPorts = {
  planProfiles: PlanProfiles;
  version: string;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  cwd: string;
  home: string;
  interrupt: AbortSignal;
  stdout: Sink;
  stderr: Sink;
  stdin: StandardInput;
  clock: CliClock;
  timers: CliTimers;
  random: () => number;
  uuid: () => string;
  process: CliProcess;
  tmpdir: string;
  self: SelfExecutable;
  spawnDetached: SpawnDetached;
  terminal: Terminal | undefined;
  files: CliFiles;
  exec: HostExec;
  hostLaunch: HostLaunch;
  probe(this: Pick<CliPorts, 'cwd'>, env: Readonly<Record<string, string>>): WorkspaceProbe;
  openUrl: OpenUrl;
  secretStore(): SecretStore;
  personCapability(home: string): Promise<string>;
  terminalHost: { connect(target: TerminalHostTarget, signal: AbortSignal): Promise<TerminalHostClient> };
  endpointScope(paths: Pick<MomongaPaths, 'run'>): Promise<EndpointScope>;
  verifyPolicyFiles(options: VerifyPolicyFilesRequest): Promise<VerifyPolicyFilesOutcome>;
  sandboxCheck(this: Pick<CliPorts, 'cwd'>, options: { signal: AbortSignal }): Promise<SandboxCheckOutcome>;
  acpStdio?: () => AcpStdio;
  handover: HandoverHost;
  webuiHost?: WebUiHostPort;
};
