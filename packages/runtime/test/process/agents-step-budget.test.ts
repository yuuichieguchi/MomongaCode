import { describe, expect, it, vi } from 'vitest';
import { ABANDON_KILL_GRACE_MS, markerReapClockBoundMs } from '@momonga/foundation';
import type { ReapMarkerDirectoryOptions } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createFakeClock, createFakeTimers } from '@momonga/testkit';
import { START_MS } from './helpers.ts';
import { fireDuringTeardownStep, launchRuntime, prepareGeneration, prepareStack, stepsLogged } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const control = vi.hoisted(() => ({ sweeps: [] as string[] }));

vi.mock('@momonga/foundation', async (importOriginal) => {
  const original = await importOriginal<typeof import('@momonga/foundation')>();
  return {
    ...original,
    reapMarkerDirectory: async (options: ReapMarkerDirectoryOptions) => {
      if (options.occasion !== 'shutdown' || !options.dir.endsWith('/agents')) return original.reapMarkerDirectory(options);
      control.sweeps.push(options.dir);
      await new Promise<void>((resolve) => options.signal.addEventListener('abort', () => resolve(), { once: true }));
      return { reaped: 0, kept: 0, unreaped: [] };
    },
  };
});

describe('the stop sweep of agents markers has its own bound inside the teardown budget', () => {
  it('a sweep that uses its whole bound ends at that bound and every later teardown step still runs', async () => {
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const clock = createFakeClock(START_MS);
    const timers = createFakeTimers(clock);
    const launched = await launchRuntime(stack.temp, { clock, fakeTimers: timers });
    const closing = launched.handle.close();
    await fireDuringTeardownStep(launched.logger, timers, 'agents-markers', markerReapClockBoundMs(ABANDON_KILL_GRACE_MS));
    const result = await closing;
    expect(control.sweeps).toHaveLength(1);
    expect(result.abandoned).toEqual([]);
    const steps = stepsLogged(launched.logger, 'teardown.step');
    expect(steps.slice(steps.indexOf('agents-markers'))).toEqual(['agents-markers', 'background-jobs', 'tool-markers', 'gateway-client', 'telemetry', 'trace-store', 'store', 'sandbox', 'lock']);
  });
});
