import type { Awaitable } from '@momonga/foundation';

export type Step = () => Awaitable<void>;

export const attemptAll = async (steps: readonly Step[]): Promise<unknown[]> => {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
};

export function throwAll(failures: readonly [unknown, ...unknown[]]): never;
export function throwAll(failures: readonly unknown[]): void;
export function throwAll(failures: readonly unknown[]): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, failures.map((failure) => (failure as Error).message).join('; '));
}
