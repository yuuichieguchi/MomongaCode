import { Worker } from 'node:worker_threads';
import { SOLVER_THREAD_STOP_BOUND_MS } from '@momonga/foundation';
import { isRuleVerdict, isSovereignProofReceipt } from '@momonga/protocol';
import type { ServiceTimers } from '../service/timers.ts';
import type {
  RuleVerification,
  RuleVerifyAbort,
  RuleVerifyJob,
  SovereignVerification,
  SovereignVerifyJob,
} from './rule-verifier-thread.ts';

export type RuleVerifierThreadOptions = { readonly code: string; readonly timers: ServiceTimers; readonly startBoundMs: number; readonly onEntered?: () => void };

export class RuleVerificationFailure extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'RuleVerificationFailure';
  }
}

export class VerificationThreadNotStoppedError extends RuleVerificationFailure {
  constructor() {
    super(`the verification thread did not stop within ${SOLVER_THREAD_STOP_BOUND_MS} ms`);
    this.name = 'VerificationThreadNotStoppedError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isEntered = (reply: unknown): boolean => isRecord(reply) && reply['entered'] === true;

const verificationOfReply = (reply: unknown): RuleVerification => {
  if (isRecord(reply) && reply['ok'] === false && typeof reply['reason'] === 'string') throw new RuleVerificationFailure(`the verification thread failed: ${reply['reason']}`);
  if (isRecord(reply) && reply['ok'] === true && isRuleVerdict(reply['verdict']) && typeof reply['report'] === 'string' && isRecord(reply['findings'])) {
    return { verdict: reply['verdict'], report: reply['report'], findings: reply['findings'] };
  }
  throw new RuleVerificationFailure('the verification thread gave a reply that is not a verdict');
};

const isStringMap = (value: unknown): value is Readonly<Record<string, string>> =>
  isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string');

const sovereignOfReply = (reply: unknown): SovereignVerification => {
  if (isRecord(reply) && reply['ok'] === false && typeof reply['reason'] === 'string') {
    throw new RuleVerificationFailure(`the verification thread failed: ${reply['reason']}`);
  }
  if (
    isRecord(reply) &&
    reply['ok'] === true &&
    typeof reply['outboundPayload'] === 'string' &&
    isStringMap(reply['symbolTable']) &&
    isSovereignProofReceipt(reply['receipt'])
  ) {
    return {
      outboundPayload: reply['outboundPayload'],
      symbolTable: reply['symbolTable'],
      receipt: reply['receipt'],
    };
  }
  throw new RuleVerificationFailure('the verification thread gave a reply that is not a sovereign proof receipt');
};

const liveThreads = new Set<Worker>();

export const runningVerificationThreads = (): number => liveThreads.size;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const runInVerificationThread = <Job, Result>(
  { code, timers, startBoundMs, onEntered }: RuleVerifierThreadOptions,
  job: Job,
  signal: AbortSignal,
  decodeReply: (reply: unknown) => Result,
): Promise<Result> =>
  new Promise<Result>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    let worker: Worker;
    try {
      worker = new Worker(code, { eval: true, workerData: job });
      liveThreads.add(worker);
      worker.once('exit', () => liveThreads.delete(worker));
    } catch (error) {
      reject(new RuleVerificationFailure(`the verification thread could not be started: ${messageOf(error)}`));
      return;
    }
    let ended = false;
    let startBound: unknown = timers.setTimeout(() => end(() => reject(new RuleVerificationFailure(`the verification thread did not start within ${startBoundMs} ms`))), startBoundMs);
    const clearStartBound = (): void => {
      if (startBound === undefined) return;
      timers.clearTimeout(startBound);
      startBound = undefined;
    };
    const end = (settle: () => void): void => {
      if (ended) return;
      ended = true;
      clearStartBound();
      signal.removeEventListener('abort', onAbort);
      const stopBound = timers.setTimeout(() => reject(new VerificationThreadNotStoppedError()), SOLVER_THREAD_STOP_BOUND_MS);
      worker.terminate().then(
        () => {
          timers.clearTimeout(stopBound);
          settle();
        },
        (error: unknown) => {
          timers.clearTimeout(stopBound);
          reject(error);
        },
      );
    };
    const onAbort = (): void => {
      const told: RuleVerifyAbort = { abort: messageOf(signal.reason) };
      worker.postMessage(told);
      end(() => reject(signal.reason));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    worker.on('message', (reply: unknown) => {
      if (isEntered(reply)) {
        clearStartBound();
        onEntered?.();
        return;
      }
      end(() => {
        try {
          resolve(decodeReply(reply));
        } catch (error) {
          reject(error);
        }
      });
    });
    worker.on('error', (error: unknown) => end(() => reject(new RuleVerificationFailure(`the verification thread failed: ${messageOf(error)}`))));
    worker.on('exit', (exitCode: number) => end(() => reject(new RuleVerificationFailure(`the verification thread exited with code ${exitCode} before it gave a verdict`))));
  });

export const verifyInThread = (options: RuleVerifierThreadOptions, job: RuleVerifyJob, signal: AbortSignal): Promise<RuleVerification> =>
  runInVerificationThread(options, job, signal, verificationOfReply);

export const verifySovereignInThread = (
  options: RuleVerifierThreadOptions,
  job: SovereignVerifyJob,
  signal: AbortSignal,
): Promise<SovereignVerification> => runInVerificationThread(options, job, signal, sovereignOfReply);
