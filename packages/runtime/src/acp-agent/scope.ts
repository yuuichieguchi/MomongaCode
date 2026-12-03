import { agentProgramsStepBoundMs, settledOrAborted, settledWithin } from '@momonga/foundation';
import type { Timing } from '@momonga/foundation';

export const failureText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type Acquired<T> = { readonly value: T; release(): Promise<void> };

export type AgentScope = {
  within<T>(work: () => Promise<T>): Promise<T>;
  acquire<T>(what: string, work: () => Promise<T>, release: (acquired: T) => Promise<void>): Promise<Acquired<T>>;
  isEnd(error: unknown): boolean;
};

export type ScopeOutcome<T> = { readonly kind: 'done'; readonly value: T } | { readonly kind: 'failed'; readonly error: unknown };

export const openAgentScope = (label: string, bound: AbortSignal, timing: Timing, onWarning: (message: string) => void) => {
  const releaseFailure = `releasing what an ${label} acquired failed`;
  const releases: { readonly what: string; release: () => Promise<void> }[] = [];
  const failures: unknown[] = [];
  let waiting = true;
  const releaseFailed = (what: string, failure: unknown): void => {
    if (waiting) failures.push(failure);
    else onWarning(`releasing the ${what} of an ${label} failed after its release bound: ${failureText(failure)}`);
  };
  const isEnd = (error: unknown): boolean => bound.aborted && error === bound.reason;
  const within = <T>(work: () => Promise<T>): Promise<T> => (bound.aborted ? Promise.reject(bound.reason) : settledOrAborted(work(), bound));
  const scope: AgentScope = {
    within,
    acquire: async (what, work, release) => {
      if (bound.aborted) throw bound.reason;
      const pending = work();
      try {
        const acquired = await settledOrAborted(pending, bound);
        const entry = { what, release: () => release(acquired) };
        releases.push(entry);
        return {
          value: acquired,
          release: () => {
            const released = entry.release().then(
              () => undefined,
              (failure: unknown) => releaseFailed(what, failure),
            );
            entry.release = () => released;
            return released;
          },
        };
      } catch (error) {
        if (isEnd(error)) {
          releases.push({
            what,
            release: () =>
              pending.then(release, (failure: unknown) => {
                onWarning(`the ${what} of an ${label} failed after its bound ended: ${failureText(failure)}`);
              }),
          });
        }
        throw error;
      }
    },
    isEnd,
  };
  const close = async <T>(outcome: ScopeOutcome<T>): Promise<T> => {
    const left = new Set<string>(releases.map((entry) => entry.what));
    const released = (async () => {
      for (const entry of releases.reverse()) {
        await entry.release().then(
          () => undefined,
          (failure: unknown) => releaseFailed(entry.what, failure),
        );
        left.delete(entry.what);
      }
    })();
    await settledWithin(released, agentProgramsStepBoundMs(), timing);
    waiting = false;
    if (left.size > 0) onWarning(`an ${label} was not released within ${agentProgramsStepBoundMs()} ms: ${[...left].join(', ')} still held; it is released when it ends`);
    if (outcome.kind === 'failed') throw failures.length === 0 ? outcome.error : new AggregateError([outcome.error, ...failures], releaseFailure);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, releaseFailure);
    return outcome.value;
  };
  return { scope, close };
};

