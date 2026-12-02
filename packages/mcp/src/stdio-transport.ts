import type { ChildProcessByStdio } from 'node:child_process';
import path from 'node:path';
import type { Readable, Stream, Writable } from 'node:stream';
import { deserializeMessage, serializeMessage, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/client/stdio';
import type { McpStdioServerConfig } from '@momonga/config';
import { SHUTDOWN_SETTING_LIMITS, TOOL_ENVIRONMENT_MARKER_ENV, hostProcessGroupPort, launchMarkedGroup, recordLaunchedGroup, settledWithin, stopMarkedGroup, systemTiming, type GroupLaunchHost, type MarkedGroupLaunch, type MarkedGroupTerminate, type ProcessGroupPort, type Timing } from '@momonga/foundation';
import type { ChildProtection, FileSystem, ProcessInspector } from '@momonga/foundation';

export type StdioLaunch = { protection: ChildProtection; commandOf(argv: readonly string[]): { file: string; args: string[] } };

const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const STDERR_TAIL_BYTES = 64 * 1024;
const NEWLINE = 0x0a;
const MCP_GROUP_NAMES = { marker: 'MCP marker', group: 'MCP server group' };

export type CloseGrace = number | (() => number);

export const closeGraceOf = (grace: CloseGrace | undefined): number => (typeof grace === 'function' ? grace() : (grace ?? SHUTDOWN_SETTING_LIMITS.mcpCloseGraceMs.default));

export type McpMarkerOptions = { dir: string; inspector: ProcessInspector; onWarning(message: string): void };

export interface StdioTransportOptions extends GroupLaunchHost {
  name: string;
  config: McpStdioServerConfig;
  projectDir: string;
  baseEnv: Record<string, string>;
  files: FileSystem;
  launch: StdioLaunch;
  closeGraceMs?: CloseGrace;
  markers?: McpMarkerOptions;
  terminate?: MarkedGroupTerminate;
  timing?: Timing;
}

export interface StdioTransportExit {
  code: number | null;
  signal: string | null;
}

export interface StdioTransportDiagnostics {
  stderrTail: string;
  exit: StdioTransportExit | null;
}

export interface StdioTransport extends Transport {
  readonly pgid: number | undefined;
  close(graceMs?: number): Promise<void>;
  diagnostics(): StdioTransportDiagnostics;
}

type ServerProcess = ChildProcessByStdio<Writable, Readable, Readable>;

export function inheritedEnvOf(baseEnv: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...DEFAULT_INHERITED_ENV_VARS, TOOL_ENVIRONMENT_MARKER_ENV]) {
    const value = baseEnv[key];
    if (value !== undefined && !value.startsWith('()')) env[key] = value;
  }
  return env;
}

function composeEnv(baseEnv: Record<string, string>, overlay: Record<string, string> | undefined): Record<string, string> {
  return { ...inheritedEnvOf(baseEnv), ...overlay };
}

const isProbeMiss = (error: unknown): boolean => error instanceof Error && 'code' in error && typeof error.code === 'string';

async function isExecutableFile(files: FileSystem, candidate: string): Promise<boolean> {
  try {
    if (!(await files.stat(candidate)).isFile()) return false;
    await files.access(candidate, 'execute');
    return true;
  } catch (error) {
    if (isProbeMiss(error)) return false;
    throw error;
  }
}

async function resolveCommand(files: FileSystem, command: string, cwd: string, searchPath: string): Promise<string> {
  if (command.includes('/')) {
    const resolved = path.resolve(cwd, command);
    if (!(await isExecutableFile(files, resolved))) throw new Error(`MCP server command "${command}" is not an executable file (resolved to ${resolved})`);
    return resolved;
  }
  for (const directory of searchPath.split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.resolve(cwd, directory, command);
    if (await isExecutableFile(files, candidate)) return candidate;
  }
  throw new Error(`MCP server command "${command}" not found in PATH: ${searchPath}`);
}

class StdioTransportImpl implements StdioTransport {
  onclose?: (() => void) | undefined;
  onerror?: ((error: Error) => void) | undefined;
  onmessage?: (<T extends JSONRPCMessage>(message: T) => void) | undefined;

  private child: ServerProcess | undefined;
  private exit: StdioTransportExit | null = null;
  private exited: Promise<void> = Promise.resolve();
  private stdoutEnded: Promise<void> = Promise.resolve();
  private stderrTail: Buffer = Buffer.alloc(0);
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private closing: Promise<void> | undefined;
  private closed = false;
  private deliveryStopped = false;
  private markerPath: string | undefined;
  private group: number | undefined;

  private readonly options: StdioTransportOptions;
  private readonly timing: Timing;
  private readonly groupPort: ProcessGroupPort;

  constructor(options: StdioTransportOptions) {
    this.options = options;
    this.groupPort = options.port ?? hostProcessGroupPort();
    const timing = options.timing ?? systemTiming;
    this.timing = timing;
  }

  get pgid(): number | undefined {
    return this.group;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  get stderr(): Stream | null {
    return null;
  }

  diagnostics(): StdioTransportDiagnostics {
    return { stderrTail: this.stderrTail.toString('utf8'), exit: this.exit };
  }

  async start(): Promise<void> {
    if (this.child !== undefined) throw new Error(`MCP server "${this.options.name}" transport already started`);
    const { config, projectDir, baseEnv } = this.options;
    const cwd = path.resolve(projectDir, config.cwd ?? '.');
    const env = composeEnv(baseEnv, config.env);
    const launch = await this.spawnServer(config, cwd, env);
    const child = launch.launched.child as ServerProcess;
    this.child = child;
    this.group = launch.pgid;
    this.markerPath = launch.marker;
    await recordLaunchedGroup(launch, this.groupPort);
    const { launched } = launch;
    this.exited = new Promise<void>((resolve) => {
      const ended = (exit: StdioTransportExit): void => {
        this.exit = exit;
        resolve();
        void this.drainThenClose();
      };
      launched.onExit(ended, (error) => {
        this.reportError(error);
        ended({ code: null, signal: null });
      });
    });
    this.stdoutEnded = new Promise<void>((resolve) => {
      child.stdout.once('close', resolve);
    });
    child.once('error', (error) => this.reportError(error));
    child.stdin.on('error', (error) => this.reportError(error));
    child.stdout.on('data', (chunk: Buffer) => this.onStdout(chunk));
    child.stderr.on('data', (chunk: Buffer) => this.onStderr(chunk));
  }

  private async spawnServer(config: McpStdioServerConfig, cwd: string, env: Record<string, string>): Promise<MarkedGroupLaunch> {
    const resolved = await resolveCommand(this.options.files, config.command, cwd, env['PATH'] ?? '');
    const { protection } = this.options.launch;
    const { file, args } = this.options.launch.commandOf([resolved, ...(config.args ?? [])]);
    return launchMarkedGroup({
      file,
      args,
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      protection,
      port: this.groupPort,
      markerDir: this.options.markers?.dir,
      files: this.options.files,
      ...(this.options.spawnProcess === undefined ? {} : { spawnProcess: this.options.spawnProcess }),
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const child = this.child;
    if (child === undefined || this.closed || this.closing !== undefined || this.exit !== null) {
      return Promise.reject(new Error(`MCP server "${this.options.name}" transport is not connected`));
    }
    return new Promise<void>((resolve, reject) => {
      child.stdin.write(serializeMessage(message), (error) => (error === null || error === undefined ? resolve() : reject(error)));
    });
  }

  close(graceMs: number = closeGraceOf(this.options.closeGraceMs)): Promise<void> {
    this.deliveryStopped = true;
    return this.beginClose(false, graceMs);
  }

  private beginClose(internal: boolean, graceMs: number): Promise<void> {
    if (this.closing === undefined) {
      const closing = this.shutdown(graceMs);
      this.closing = closing;
      if (internal) closing.catch((error: unknown) => this.reportError(error instanceof Error ? error : new Error(String(error))));
    }
    return this.closing;
  }

  private async drainThenClose(): Promise<void> {
    if (this.closing !== undefined) return;
    await settledWithin(this.stdoutEnded, closeGraceOf(this.options.closeGraceMs), this.timing);
    this.closeReportingErrors();
  }

  private closeReportingErrors(): void {
    void this.beginClose(true, closeGraceOf(this.options.closeGraceMs));
  }

  private async shutdown(graceMs: number): Promise<void> {
    try {
      const child = this.child;
      const group = this.group;
      if (child !== undefined && group !== undefined) {
        child.stdin.end();
        const { markerPath } = this;
        const { markers, terminate } = this.options;
        await stopMarkedGroup({
          group,
          exited: this.exited,
          graceMs,
          port: this.groupPort,
          timing: this.timing,
          names: MCP_GROUP_NAMES,
          sweep: markerPath === undefined || markers === undefined ? undefined : { marker: markerPath, label: 'mcp', inspector: markers.inspector, onWarning: markers.onWarning },
          settle: () => settledWithin(this.stdoutEnded, graceMs, this.timing),
          ...(terminate === undefined ? {} : { terminate }),
        });
      }
    } finally {
      const child = this.child;
      if (child !== undefined) {
        child.stdout.removeAllListeners('data');
        child.stderr.removeAllListeners('data');
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
      }
      this.pendingChunks = [];
      this.pendingBytes = 0;
      this.closed = true;
      this.onclose?.();
    }
  }

  private reportError(error: Error): void {
    this.onerror?.(error);
  }

  private onStderr(chunk: Buffer): void {
    const combined = Buffer.concat([this.stderrTail, chunk]);
    this.stderrTail = combined.length > STDERR_TAIL_BYTES ? Buffer.from(combined.subarray(combined.length - STDERR_TAIL_BYTES)) : combined;
  }

  private onStdout(chunk: Buffer): void {
    if (this.deliveryStopped) return;
    let rest = chunk;
    for (;;) {
      const index = rest.indexOf(NEWLINE);
      const lineBytes = this.pendingBytes + (index === -1 ? rest.length : index);
      if (lineBytes > MAX_MESSAGE_BYTES) {
        this.reportError(new Error(`MCP server "${this.options.name}" sent a message over ${MAX_MESSAGE_BYTES} bytes`));
        this.deliveryStopped = true;
        this.pendingChunks = [];
        this.pendingBytes = 0;
        this.closeReportingErrors();
        return;
      }
      if (index === -1) {
        this.pendingChunks.push(rest);
        this.pendingBytes += rest.length;
        return;
      }
      const line = Buffer.concat([...this.pendingChunks, rest.subarray(0, index)]);
      this.pendingChunks = [];
      this.pendingBytes = 0;
      this.deliver(line.toString('utf8').replace(/\r$/, ''));
      rest = rest.subarray(index + 1);
    }
  }

  private deliver(line: string): void {
    if (line === '') return;
    let message: JSONRPCMessage;
    try {
      message = deserializeMessage(line);
    } catch (error) {
      this.reportError(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.onmessage?.(message);
  }
}

export function createStdioTransport(options: StdioTransportOptions): StdioTransport {
  return new StdioTransportImpl(options);
}
