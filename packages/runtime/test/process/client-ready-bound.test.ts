import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { FIRST_GENERATION, STARTUP_TIMEOUT_MS, generationLayout } from '@momonga/foundation';
import type { StartRuntimeProcessOptions } from '@momonga/runtime';
import { REAL_PROCESS_TEST_TIMEOUT_MS, registerOwned } from '@momonga/testkit';
import type { RuntimeEntryDeps } from '../../src/process/entry.ts';
import { onCleanup, writeUserSettings } from './helpers.ts';
import { RUNTIME_VERSION, captureStream, failureOf, hookLogger, isLockFree, makeRunHome, startRuntimeProcess } from './run-helpers.ts';
import type { CapturedStdout } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const CONFIGURED_STALL_MS = 123_457;
const RETURNED_BOUND_MS = 4_321;

type BoundOfStall = (startupTimeoutMs: number) => Promise<number>;

const homeWith = (settings: Record<string, unknown>) => {
  const temp = makeRunHome();
  fs.mkdirSync(temp.paths.root, { recursive: true, mode: 0o700 });
  writeUserSettings(temp.home, { sandbox: 'none', ...settings });
  return temp;
};

const start = (home: string, clientReadyBoundOfStallMs: BoundOfStall, stdout: CapturedStdout = captureStream()) =>
  registerOwned(onCleanup, () =>
    startRuntimeProcess({ planProfiles: PLAN_PROFILES, generation: FIRST_GENERATION, home, version: RUNTIME_VERSION, logger: hookLogger(() => undefined), stdout, clientReadyBoundOfStallMs }),
  );

const recordingBound = (answer: () => Promise<number>) => {
  const calls: Array<{ startupTimeoutMs: number; startResolved: boolean }> = [];
  let startResolved = false;
  const bound: BoundOfStall = async (startupTimeoutMs) => {
    calls.push({ startupTimeoutMs, startResolved });
    return answer();
  };
  return { calls, bound, markResolved: () => (startResolved = true) };
};

describe('the runtime derives its client-ready bound from the user start-up stall limit', () => {
  it('calls the bound function once with daemon.startupStallMs from the user settings, before it is ready', async () => {
    const temp = homeWith({ daemon: { startupStallMs: CONFIGURED_STALL_MS } });
    const recording = recordingBound(async () => RETURNED_BOUND_MS);
    await start(temp.home, recording.bound);
    recording.markResolved();
    expect(recording.calls).toEqual([{ startupTimeoutMs: CONFIGURED_STALL_MS, startResolved: false }]);
  });

  it('calls the bound function once with the default stall limit when the user settings name none', async () => {
    const temp = homeWith({});
    const recording = recordingBound(async () => RETURNED_BOUND_MS);
    await start(temp.home, recording.bound);
    expect(recording.calls).toEqual([{ startupTimeoutMs: STARTUP_TIMEOUT_MS, startResolved: false }]);
    expect(STARTUP_TIMEOUT_MS).toBe(60_000);
  });

  it('fails the start with the rejection of the bound function, reports no ready line and frees the lock', async () => {
    const temp = homeWith({ daemon: { startupStallMs: CONFIGURED_STALL_MS } });
    const refusal = new Error('the client-ready bound could not be derived');
    const stdout = captureStream();
    const error = await failureOf(start(temp.home, () => Promise.reject(refusal), stdout));
    expect(error).toBe(refusal);
    expect(stdout.chunks).toEqual([]);
    expect(await isLockFree(generationLayout(temp.home, FIRST_GENERATION).locks.runtime)).toBe(true);
  });

  it('requires clientReadyBoundOfStallMs on both option types and no longer accepts clientReadyBoundMs on the entry deps', () => {
    expectTypeOf<Pick<RuntimeEntryDeps, 'clientReadyBoundOfStallMs'>>().toEqualTypeOf<{ clientReadyBoundOfStallMs: BoundOfStall }>();
    expectTypeOf<Pick<StartRuntimeProcessOptions, 'clientReadyBoundOfStallMs'>>().toEqualTypeOf<{ clientReadyBoundOfStallMs: BoundOfStall }>();
    expectTypeOf<RuntimeEntryDeps>().not.toHaveProperty('clientReadyBoundMs');
    expectTypeOf<StartRuntimeProcessOptions>().not.toHaveProperty('clientReadyBoundMs');
  });
});
