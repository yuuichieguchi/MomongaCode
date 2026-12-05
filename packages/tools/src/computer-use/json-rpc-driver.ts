import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import {
  CONTROL_PLANE_LAUNCH,
  hostProcessGroupPort,
  isRecord,
  keptStderrTail,
  launchGroupLeader,
  parseBoundedJson,
  systemTiming,
  terminateGroup,
  untrustedLineSplitter,
} from '@momonga/foundation';
import type { ChildProtection, GroupLaunch, ProcessGroupPort, Timing } from '@momonga/foundation';
import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionView,
} from '@momonga/protocol';
import { ToolExecutionError } from '../types.ts';
import {
  COMPUTER_USE_CALL_TIMEOUT_MS,
  COMPUTER_USE_INIT_TIMEOUT_MS,
  COMPUTER_USE_SHUTDOWN_GRACE_MS,
} from './constants.ts';
import type {
  ComputerUseActDriverResult,
  ComputerUseActInput,
  ComputerUseDriver,
  ComputerUseDriverEvent,
  ComputerUseObserveDriverResult,
  ComputerUseTransport,
  ComputerUseTransportSession,
  ComputerUseWindowInfo,
} from './types.ts';

export type ComputerUseLaunch = {
  protection: ChildProtection;
  commandOf(argv: readonly string[]): { file: string; args: string[] };
};

export type JsonRpcComputerUseDriverOptions = {
  executable: () => Promise<string>;
  launch?: ComputerUseLaunch;
  transport?: ComputerUseTransport;
  port?: ProcessGroupPort;
  timing?: Timing;
  platform: string;
};

type PendingRequest = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<Timing['setTimeout']>;
  cleanupAbort: () => void;
};

export const createUnsupportedComputerUseDriver = (platform: string, reason: string): ComputerUseDriver => {
  const unsupportedError = (): Error => new ToolExecutionError(reason);
  const doctorView = (): ComputerUseDoctorView => ({
    supported: false,
    platform,
    helperAvailable: false,
    accessibility: 'unsupported',
    screenRecording: 'unsupported',
    reason,
    guidance: 'Desktop Computer Use is currently supported on macOS, Windows, and Linux.',
  });
  return {
    supported: false,
    doctor: async () => doctorView(),
    listWindows: async () => {
      throw unsupportedError();
    },
    observe: async () => {
      throw unsupportedError();
    },
    act: async () => {
      throw unsupportedError();
    },
    previewAction: async () => undefined,
    clearPreview: async () => undefined,
    updateSession: async () => undefined,
    openViewer: async () => {
      throw unsupportedError();
    },
    closeViewer: async () => undefined,
    focusWindow: async () => {
      throw unsupportedError();
    },
    onEvent: () => () => undefined,
    dispose: async () => undefined,
  };
};

export const createJsonRpcComputerUseDriver = (options: JsonRpcComputerUseDriverOptions): ComputerUseDriver => {
  const timing = options.timing ?? systemTiming;
  const port = options.port ?? hostProcessGroupPort();
  const listeners = new Set<(event: ComputerUseDriverEvent) => void>();
  const pending = new Map<number, PendingRequest>();

  type HelperProcess = ChildProcessByStdio<Writable, Readable, Readable>;

  type ActiveConnection = {
    send(line: string): Promise<void>;
    stop(): Promise<void>;
  };

  let active: ActiveConnection | undefined;
  let starting: Promise<ActiveConnection> | undefined;
  let nextId = 1;
  let disposed = false;

  const emit = (event: ComputerUseDriverEvent): void => {
    for (const listener of listeners) listener(event);
  };

  const failAllPending = (message: string): void => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      timing.clearTimeout(entry.timer);
      entry.cleanupAbort();
      entry.reject(new ToolExecutionError(message));
    }
  };

  const handleLine = (line: string): void => {
    const trimmed = line.trim();
    if (trimmed === '') return;
    const parsed = parseBoundedJson(trimmed);
    if (parsed.kind !== 'value' || !isRecord(parsed.value)) return;
    const message = parsed.value;
    const id = message['id'];
    if (typeof id === 'number') {
      const entry = pending.get(id);
      if (entry === undefined) return;
      pending.delete(id);
      timing.clearTimeout(entry.timer);
      entry.cleanupAbort();
      if (isRecord(message['error'])) {
        const errorMessage = typeof message['error']['message'] === 'string' ? message['error']['message'] : 'Computer Use helper error';
        entry.reject(new ToolExecutionError(errorMessage));
      } else {
        entry.resolve(message['result']);
      }
      return;
    }
    const method = message['method'];
    const params = isRecord(message['params']) ? message['params'] : {};
    if (method === 'viewer.takeover') {
      emit({ type: 'takeover', ...(typeof params['sessionKey'] === 'string' ? { sessionKey: params['sessionKey'] } : {}) });
    } else if (method === 'viewer.resume') {
      emit({ type: 'resume', ...(typeof params['sessionKey'] === 'string' ? { sessionKey: params['sessionKey'] } : {}) });
    } else if (method === 'viewer.stopAll') {
      emit({ type: 'stop_all' });
    } else if (method === 'viewer.closed') {
      emit({ type: 'viewer_closed' });
    }
  };

  const handleHelperExit = (conn: ActiveConnection, detailText: string): void => {
    if (active === conn) {
      active = undefined;
    }
    const trimmed = detailText.trim();
    const detail = trimmed === '' ? '' : ` (${trimmed})`;
    const message = `Computer Use helper exited unexpectedly${detail}. Run /computer-use doctor to diagnose.`;
    failAllPending(message);
    emit({ type: 'exit', message });
  };

  const startWithTransport = async (
    transport: ComputerUseTransport,
    binaryPath: string,
    signal: AbortSignal,
  ): Promise<ActiveConnection> => {
    const session: ComputerUseTransportSession = await transport.start(binaryPath, signal);
    const conn: ActiveConnection = {
      send: (line) => session.send(line),
      stop: () => session.stop(),
    };
    session.onLine((line) => handleLine(line));
    session.onExit((info) => {
      const tail = (info.stderr ?? '').trim();
      const statusPart = `code=${String(info.code)}, signal=${String(info.signal)}${tail === '' ? '' : `, ${tail}`}`;
      handleHelperExit(conn, statusPart);
    });
    return conn;
  };

  const startStdioGroup = async (binaryPath: string): Promise<ActiveConnection> => {
    const command = options.launch === undefined ? { file: binaryPath, args: [] as string[] } : options.launch.commandOf([binaryPath]);
    const launched = await launchGroupLeader({
      file: command.file,
      args: command.args,
      stdio: ['pipe', 'pipe', 'pipe'],
      protection: options.launch?.protection ?? CONTROL_PLANE_LAUNCH,
      port,
    });
    const proc = launched.child as HelperProcess;
    let stderrTail: Buffer = Buffer.alloc(0);
    const splitter = untrustedLineSplitter();
    proc.stdout.on('data', (chunk: Buffer) => {
      const lines = splitter.push(chunk);
      if ('lines' in lines) {
        for (const line of lines.lines) handleLine(line);
      }
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      stderrTail = keptStderrTail(stderrTail, chunk);
    });
    const conn: ActiveConnection = {
      send: (line) =>
        new Promise<void>((resolve, reject) => {
          const stdin = proc.stdin;
          if (stdin === undefined || stdin.destroyed) {
            reject(new ToolExecutionError('Computer Use helper stdin is closed. Run /computer-use doctor to diagnose.'));
            return;
          }
          stdin.write(line, (error: Error | null | undefined) => {
            if (error !== null && error !== undefined) reject(error);
            else resolve();
          });
        }),
      stop: async () => {
        if (launched.pgid !== undefined) {
          const stopSignal = new AbortController().signal;
          await terminateGroup(launched.pgid, { graceMs: COMPUTER_USE_SHUTDOWN_GRACE_MS, signal: stopSignal, timing, port }).catch(() => undefined);
        } else {
          launched.child.kill('SIGTERM');
        }
      },
    };
    launched.onExit(
      (ending) => {
        const tail = stderrTail.toString('utf8').trim();
        const detail = `code=${String(ending.code)}, signal=${String(ending.signal)}${tail === '' ? '' : `, ${tail}`}`;
        handleHelperExit(conn, detail);
      },
      (error) => {
        handleHelperExit(conn, error instanceof Error ? error.message : String(error));
      },
    );
    return conn;
  };

  const ensureStarted = async (signal: AbortSignal): Promise<ActiveConnection> => {
    if (disposed) throw new ToolExecutionError('Computer Use helper has been shut down');
    if (active !== undefined) return active;
    if (starting !== undefined) return starting;
    starting = (async () => {
      const binaryPath = await options.executable();
      const conn = options.transport !== undefined ? await startWithTransport(options.transport, binaryPath, signal) : await startStdioGroup(binaryPath);
      active = conn;
      return conn;
    })();
    try {
      const conn = await starting;
      await requestInternal(conn, 'doctor', {}, COMPUTER_USE_INIT_TIMEOUT_MS, signal);
      return conn;
    } catch (error) {
      starting = undefined;
      await stopCurrentChild();
      throw error;
    } finally {
      starting = undefined;
    }
  };

  const stopCurrentChild = async (): Promise<void> => {
    if (active === undefined) return;
    const current = active;
    active = undefined;
    await current.stop().catch(() => undefined);
  };

  const requestInternal = async (
    conn: ActiveConnection,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<unknown> => {
    if (signal.aborted) throw new ToolExecutionError(`Computer Use ${method} was cancelled`);
    const id = nextId;
    nextId += 1;
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const entry = pending.get(id);
        if (entry === undefined) return;
        pending.delete(id);
        timing.clearTimeout(entry.timer);
        reject(new ToolExecutionError(`Computer Use ${method} was cancelled`));
      };
      const timer = timing.setTimeout(() => {
        const entry = pending.get(id);
        if (entry === undefined) return;
        pending.delete(id);
        entry.cleanupAbort();
        reject(new ToolExecutionError(`Computer Use ${method} timed out after ${timeoutMs}ms. Run /computer-use doctor to diagnose.`));
      }, timeoutMs);
      pending.set(id, {
        method,
        resolve,
        reject,
        timer,
        cleanupAbort: () => signal.removeEventListener('abort', onAbort),
      });
      signal.addEventListener('abort', onAbort, { once: true });
      const payload = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
      void conn.send(payload).catch((error: unknown) => {
        const entry = pending.get(id);
        if (entry === undefined) return;
        pending.delete(id);
        timing.clearTimeout(entry.timer);
        entry.cleanupAbort();
        reject(new ToolExecutionError(`Failed to send ${method} to Computer Use helper: ${error instanceof Error ? error.message : String(error)}`));
      });
    });
  };

  const request = async <T>(method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<T> => {
    const conn = await ensureStarted(signal);
    return (await requestInternal(conn, method, params, COMPUTER_USE_CALL_TIMEOUT_MS, signal)) as T;
  };

  return {
    supported: true,
    doctor: async (signal, doctorOptions) => {
      try {
        const prompt = doctorOptions?.prompt === true;
        const hadRunningChild = active !== undefined;
        let view = await request<ComputerUseDoctorView>('doctor', prompt ? { prompt: true } : {}, signal);
        if (!prompt && hadRunningChild && pending.size === 0 && (view.accessibility === 'denied' || view.screenRecording === 'denied')) {
          // macOS caches CGPreflightScreenCaptureAccess per process; respawn an idle helper so newly granted TCC permissions take effect.
          await stopCurrentChild();
          view = await request<ComputerUseDoctorView>('doctor', {}, signal);
        }
        return { ...view, platform: options.platform };
      } catch (error) {
        return {
          supported: true,
          platform: options.platform,
          helperAvailable: false,
          accessibility: 'unknown',
          screenRecording: 'unknown',
          reason: error instanceof Error ? error.message : String(error),
          guidance:
            options.platform === 'win32'
              ? 'Run /computer-use doctor inside an interactive Windows desktop session.'
              : options.platform === 'linux'
                ? 'Run /computer-use doctor inside a Wayland or X11 Linux desktop session.'
                : 'Run /computer-use doctor after checking macOS Accessibility and Screen Recording permissions.',
        };
      }
    },
    listWindows: (signal) => request<ComputerUseWindowInfo[]>('windows.list', {}, signal),
    observe: (req, signal) => request<ComputerUseObserveDriverResult>('observe', req, signal),
    act: (req, signal) => request<ComputerUseActDriverResult>('act', req, signal),
    previewAction: async (preview: ComputerUseActionPreview, signal: AbortSignal) => {
      await request<void>('viewer.preview', preview as unknown as Record<string, unknown>, signal);
    },
    clearPreview: async (sessionKey: string, signal: AbortSignal) => {
      if (active === undefined) return;
      await request<void>('viewer.clearPreview', { sessionKey }, signal);
    },
    updateSession: async (session: ComputerUseSessionView, signal: AbortSignal) => {
      if (active === undefined) return;
      await request<void>('viewer.updateSession', session as unknown as Record<string, unknown>, signal);
    },
    openViewer: (signal) => request<void>('viewer.open', {}, signal),
    closeViewer: async (signal) => {
      if (active === undefined) return;
      await request<void>('viewer.close', {}, signal);
    },
    focusWindow: (windowId, signal) => request<void>('window.focus', { windowId }, signal),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: async () => {
      disposed = true;
      failAllPending('Computer Use helper shut down');
      await stopCurrentChild();
    },
  };
};
