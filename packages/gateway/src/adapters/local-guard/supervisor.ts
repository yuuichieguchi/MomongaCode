import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { systemTiming } from '@momonga/foundation';
import type { Timing } from '@momonga/foundation';
import type { ChoiceVerdict } from '@momonga/protocol';
import { spawnLocalGuardWorker } from '../../process-ports.ts';
import { parseExternalJson } from '../shared/json.ts';
import { inspectGuardModel } from './store.ts';
import type { GuardWorkerReply, GuardWorkerRequest } from './worker.ts';

export const DEFAULT_LOCAL_GUARD_IDLE_MS = 5 * 60 * 1000;
export const DEFAULT_LOCAL_GUARD_START_TIMEOUT_MS = 30_000;
export const DEFAULT_LOCAL_GUARD_REQUEST_TIMEOUT_MS = 15_000;
const SHUTDOWN_GRACE_MS = 1_000;
const MAX_STDERR_CHARS = 4_096;

export type LocalGuardErrorCode = 'not_installed' | 'unsupported' | 'context_length_exceeded' | 'worker_failed';

export class LocalGuardError extends Error {
  readonly code: LocalGuardErrorCode;

  constructor(code: LocalGuardErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'LocalGuardError';
    this.code = code;
  }
}

export type LocalGuardSupervisorOptions = {
  readonly guardRoot: string;
  readonly modelId: string;
  readonly idleTimeoutMs?: number;
  readonly startTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly platform: NodeJS.Platform;
  readonly arch?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timers?: Pick<Timing, 'setTimeout' | 'clearTimeout'>;
  readonly spawn?: typeof spawnLocalGuardWorker;
  readonly commandFor?: (runtimeDir: string, modelDir: string) => readonly string[];
};

export type GuardClassifyResult = {
  readonly verdict: ChoiceVerdict['verdict'];
  readonly confidence: ChoiceVerdict['confidence'];
  readonly pSafe: number;
  readonly inputTokens: number;
};

export type LocalGuardSupervisor = {
  countTokens(text: string, signal?: AbortSignal): Promise<number>;
  classify(text: string, signal?: AbortSignal): Promise<GuardClassifyResult>;
  isRunning(): boolean;
  close(): Promise<void>;
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type GuardWorkerPayload = DistributiveOmit<GuardWorkerRequest, 'id'>;

const defaultWorkerCommand = (runtimeDir: string, modelDir: string): readonly string[] => [
  process.execPath,
  fileURLToPath(new URL('./worker.ts', import.meta.url)),
  '--runtime-dir',
  runtimeDir,
  '--model-dir',
  modelDir,
];

const withTimeout = async <T>(
  timers: Pick<Timing, 'setTimeout' | 'clearTimeout'>,
  work: Promise<T>,
  ms: number,
  signal: AbortSignal | undefined,
  onTimeout: () => void,
  label: string,
): Promise<T> => {
  signal?.throwIfAborted();
  let timer: unknown;
  let onAbort: (() => void) | undefined;
  const race = new Promise<never>((_resolve, reject) => {
    timer = timers.setTimeout(() => {
      onTimeout();
      reject(new LocalGuardError('worker_failed', `${label} timed out after ${ms} ms`));
    }, ms);
    if (signal !== undefined) {
      onAbort = () => {
        onTimeout();
        reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    return await Promise.race([work, race]);
  } finally {
    if (timer !== undefined) timers.clearTimeout(timer);
    if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  }
};

type ChildHandle = {
  readonly sendRequest: (payload: GuardWorkerPayload, signal?: AbortSignal) => Promise<GuardWorkerReply>;
  readonly shutdownGracefully: () => Promise<void>;
  readonly forceKill: () => void;
  readonly isAlive: () => boolean;
};

export const createLocalGuardSupervisor = (options: LocalGuardSupervisorOptions): LocalGuardSupervisor => {
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_LOCAL_GUARD_IDLE_MS;
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_LOCAL_GUARD_START_TIMEOUT_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_LOCAL_GUARD_REQUEST_TIMEOUT_MS;
  const commandFor = options.commandFor ?? defaultWorkerCommand;
  const timers = options.timers ?? systemTiming;
  const spawnWorkerProcess = options.spawn ?? spawnLocalGuardWorker;

  let closed = false;
  let worker: ChildHandle | undefined;
  let idleTimer: unknown;
  let nextId = 1;
  let queue: Promise<void> = Promise.resolve();

  const clearIdle = (): void => {
    if (idleTimer !== undefined) {
      timers.clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const armIdle = (): void => {
    clearIdle();
    if (closed || worker === undefined || !worker.isAlive()) return;
    idleTimer = timers.setTimeout(() => {
      idleTimer = undefined;
      queue = queue.then(() => stopWorker()).catch(() => undefined);
    }, idleTimeoutMs);
  };

  const spawnWorker = async (signal?: AbortSignal): Promise<ChildHandle> => {
    const inspected = await inspectGuardModel(options.guardRoot, options.modelId, {
      platform: options.platform,
      ...(options.arch === undefined ? {} : { arch: options.arch }),
    });
    if (inspected.status === 'unsupported') throw new LocalGuardError('unsupported', inspected.reason);
    if (inspected.status !== 'installed') {
      const detail = inspected.status === 'corrupt' ? inspected.reason : 'model or runtime files are missing';
      throw new LocalGuardError('not_installed', `local guard model ${options.modelId} is not installed (${detail})`);
    }
    const [file, ...args] = commandFor(inspected.runtimeDir, inspected.modelDir);
    if (file === undefined) throw new LocalGuardError('worker_failed', 'empty local-guard worker command');

    const child = spawnWorkerProcess(file, args, options.env);
    let alive = true;
    let stderrTail = '';
    const pending = new Map<number, { resolve: (reply: GuardWorkerReply) => void; reject: (error: Error) => void }>();
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    let isReady = false;
    const exitPromise = new Promise<void>((resolve) => {
      const failAll = (reason: Error): void => {
        if (!isReady) rejectReady(reason);
        for (const entry of pending.values()) entry.reject(reason);
        pending.clear();
      };
      child.once('error', (error) => {
        alive = false;
        failAll(new LocalGuardError('worker_failed', `local-guard worker error: ${error.message}`, { cause: error }));
        resolve();
      });
      child.once('close', (code, sig) => {
        alive = false;
        const suffix = stderrTail.trim() === '' ? '' : `: ${stderrTail.trim()}`;
        failAll(new LocalGuardError('worker_failed', `local-guard worker exited (code=${code}, signal=${sig})${suffix}`));
        resolve();
      });
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-MAX_STDERR_CHARS);
    });

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (trimmed === '') return;
      let msg: Record<string, unknown>;
      try {
        msg = parseExternalJson(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!isReady && msg['type'] === 'ready') {
        isReady = true;
        resolveReady();
        return;
      }
      const id = typeof msg['id'] === 'number' ? msg['id'] : undefined;
      if (id === undefined) return;
      const waiter = pending.get(id);
      if (waiter === undefined) return;
      pending.delete(id);
      waiter.resolve(msg as unknown as GuardWorkerReply);
    });

    const forceKill = (): void => {
      if (!alive) return;
      child.kill('SIGKILL');
      alive = false;
    };

    try {
      await withTimeout(timers, readyPromise, startTimeoutMs, signal, forceKill, 'local-guard worker startup');
    } catch (error) {
      rl.close();
      forceKill();
      await exitPromise;
      throw error;
    }

    const sendRequest = (payload: GuardWorkerPayload, reqSignal?: AbortSignal): Promise<GuardWorkerReply> => {
      if (!alive) return Promise.reject(new LocalGuardError('worker_failed', 'local-guard worker is not running'));
      const id = nextId;
      nextId += 1;
      const waiterPromise = new Promise<GuardWorkerReply>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        const line = `${JSON.stringify({ ...payload, id })}\n`;
        child.stdin.write(line, (err) => {
          if (err !== null && err !== undefined) {
            const p = pending.get(id);
            if (p !== undefined) {
              pending.delete(id);
              p.reject(new LocalGuardError('worker_failed', `failed to write to local-guard worker: ${err.message}`, { cause: err }));
            }
          }
        });
      });
      return withTimeout(
        timers,
        waiterPromise,
        requestTimeoutMs,
        reqSignal,
        () => {
          pending.delete(id);
          forceKill();
        },
        `local-guard ${payload.op}`,
      );
    };

    const shutdownGracefully = async (): Promise<void> => {
      if (!alive) {
        rl.close();
        return;
      }
      const killTimer = timers.setTimeout(() => {
        if (alive) child.kill('SIGTERM');
      }, SHUTDOWN_GRACE_MS);
      const hardTimer = timers.setTimeout(() => {
        if (alive) child.kill('SIGKILL');
      }, SHUTDOWN_GRACE_MS * 2);
      try {
        try {
          await withTimeout(timers, sendRequest({ op: 'shutdown' }), SHUTDOWN_GRACE_MS, undefined, () => child.kill('SIGTERM'), 'local-guard shutdown');
        } catch {
          if (alive) child.kill('SIGTERM');
        }
        await exitPromise;
      } finally {
        timers.clearTimeout(killTimer);
        timers.clearTimeout(hardTimer);
        rl.close();
      }
    };

    return {
      sendRequest,
      shutdownGracefully,
      forceKill,
      isAlive: () => alive,
    };
  };

  const stopWorker = async (): Promise<void> => {
    clearIdle();
    const active = worker;
    worker = undefined;
    if (active !== undefined) await active.shutdownGracefully();
  };

  const runWithRetry = async (payload: GuardWorkerPayload, signal?: AbortSignal): Promise<GuardWorkerReply> => {
    if (closed) throw new LocalGuardError('worker_failed', 'the local-guard supervisor is closed');
    clearIdle();
    const wasRunning = worker !== undefined && worker.isAlive();
    try {
      if (worker === undefined || !worker.isAlive()) {
        worker = await spawnWorker(signal);
      }
      return await worker.sendRequest(payload, signal);
    } catch (error) {
      if (closed || signal?.aborted === true || !wasRunning || (error instanceof LocalGuardError && error.code !== 'worker_failed')) {
        if (worker !== undefined && !worker.isAlive()) worker = undefined;
        throw error;
      }
      worker?.forceKill();
      worker = await spawnWorker(signal);
      return await worker.sendRequest(payload, signal);
    } finally {
      armIdle();
    }
  };

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.then(() => undefined, () => undefined);
    return run;
  };

  return {
    countTokens: (text, signal) =>
      enqueue(async () => {
        const reply = await runWithRetry({ op: 'count_tokens', text }, signal);
        if (!reply.ok) throw new LocalGuardError('worker_failed', reply.message);
        if (!('inputTokens' in reply)) throw new LocalGuardError('worker_failed', 'missing inputTokens in count_tokens reply');
        return reply.inputTokens;
      }),
    classify: (text, signal) =>
      enqueue(async () => {
        const reply = await runWithRetry({ op: 'classify', text }, signal);
        if (!reply.ok) {
          const code: LocalGuardErrorCode = reply.code === 'context_length_exceeded' ? 'context_length_exceeded' : 'worker_failed';
          throw new LocalGuardError(code, reply.message);
        }
        if (!('verdict' in reply)) throw new LocalGuardError('worker_failed', 'missing verdict in classify reply');
        return { verdict: reply.verdict, confidence: reply.confidence, pSafe: reply.pSafe, inputTokens: reply.inputTokens };
      }),
    isRunning: () => worker !== undefined && worker.isAlive(),
    close: async () => {
      closed = true;
      clearIdle();
      await queue.then(() => stopWorker(), () => stopWorker());
    },
  };
};
