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
  ComputerUseWindowInfo,
} from './types.ts';

export type ComputerUseLaunch = {
  protection: ChildProtection;
  commandOf(argv: readonly string[]): { file: string; args: string[] };
};

export type JsonRpcComputerUseDriverOptions = {
  executable: () => Promise<string>;
  launch?: ComputerUseLaunch;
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
    guidance: 'Desktop Computer Use is currently supported only on macOS.',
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

  let child: GroupLaunch | undefined;
  let helperProc: HelperProcess | undefined;
  let starting: Promise<GroupLaunch> | undefined;
  let nextId = 1;
  let stderrTail: Buffer = Buffer.alloc(0);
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

  const ensureStarted = async (signal: AbortSignal): Promise<GroupLaunch> => {
    if (disposed) throw new ToolExecutionError('Computer Use helper has been shut down');
    if (child !== undefined) return child;
    if (starting !== undefined) return starting;
    starting = (async () => {
      const binaryPath = await options.executable();
      const command = options.launch === undefined ? { file: binaryPath, args: [] as string[] } : options.launch.commandOf([binaryPath]);
      const launched = await launchGroupLeader({
        file: command.file,
        args: command.args,
        stdio: ['pipe', 'pipe', 'pipe'],
        protection: options.launch?.protection ?? CONTROL_PLANE_LAUNCH,
        port,
      });
      const proc = launched.child as HelperProcess;
      stderrTail = Buffer.alloc(0);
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
      launched.onExit(
        (ending) => {
          if (child === launched) {
            child = undefined;
            helperProc = undefined;
          }
          const tail = stderrTail.toString('utf8').trim();
          const detail = tail === '' ? '' : ` (${tail})`;
          const message = `Computer Use helper exited unexpectedly (code=${String(ending.code)}, signal=${String(ending.signal)})${detail}. Run /computer-use doctor to diagnose.`;
          failAllPending(message);
          emit({ type: 'exit', message });
        },
        (error) => {
          if (child === launched) {
            child = undefined;
            helperProc = undefined;
          }
          const message = `Computer Use helper failed (${error instanceof Error ? error.message : String(error)}). Run /computer-use doctor to diagnose.`;
          failAllPending(message);
          emit({ type: 'exit', message });
        },
      );
      child = launched;
      helperProc = proc;
      return launched;
    })();
    try {
      const launched = await starting;
      await requestInternal(launched, 'doctor', {}, COMPUTER_USE_INIT_TIMEOUT_MS, signal);
      return launched;
    } catch (error) {
      starting = undefined;
      await stopCurrentChild();
      throw error;
    } finally {
      starting = undefined;
    }
  };

  const stopCurrentChild = async (): Promise<void> => {
    if (child === undefined) return;
    const current = child;
    child = undefined;
    helperProc = undefined;
    if (current.pgid !== undefined) {
      const stopSignal = new AbortController().signal;
      await terminateGroup(current.pgid, { graceMs: COMPUTER_USE_SHUTDOWN_GRACE_MS, signal: stopSignal, timing, port }).catch(() => undefined);
    } else {
      current.child.kill('SIGTERM');
    }
  };

  const requestInternal = async (
    _launched: GroupLaunch,
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<unknown> => {
    if (signal.aborted) throw new ToolExecutionError(`Computer Use ${method} was cancelled`);
    const stdin = helperProc?.stdin;
    if (stdin === undefined || stdin.destroyed) {
      throw new ToolExecutionError('Computer Use helper stdin is closed. Run /computer-use doctor to diagnose.');
    }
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
      stdin.write(payload, (error: Error | null | undefined) => {
        if (error !== null && error !== undefined) {
          const entry = pending.get(id);
          if (entry === undefined) return;
          pending.delete(id);
          timing.clearTimeout(entry.timer);
          entry.cleanupAbort();
          reject(new ToolExecutionError(`Failed to send ${method} to Computer Use helper: ${error.message}`));
        }
      });
    });
  };

  const request = async <T>(method: string, params: Record<string, unknown>, signal: AbortSignal): Promise<T> => {
    const launched = await ensureStarted(signal);
    return (await requestInternal(launched, method, params, COMPUTER_USE_CALL_TIMEOUT_MS, signal)) as T;
  };

  return {
    supported: true,
    doctor: async (signal) => {
      try {
        const hadRunningChild = child !== undefined;
        let view = await request<ComputerUseDoctorView>('doctor', {}, signal);
        if (hadRunningChild && pending.size === 0 && (view.accessibility === 'denied' || view.screenRecording === 'denied')) {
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
          guidance: 'Run /computer-use doctor after checking macOS Accessibility and Screen Recording permissions.',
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
      if (child === undefined) return;
      await request<void>('viewer.clearPreview', { sessionKey }, signal);
    },
    updateSession: async (session: ComputerUseSessionView, signal: AbortSignal) => {
      if (child === undefined) return;
      await request<void>('viewer.updateSession', session as unknown as Record<string, unknown>, signal);
    },
    openViewer: (signal) => request<void>('viewer.open', {}, signal),
    closeViewer: async (signal) => {
      if (child === undefined) return;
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
