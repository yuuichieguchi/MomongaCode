import { describe, expect, it, vi } from 'vitest';
import type { BoundedCommandRunner } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { FAKE_EXECUTOR, NOT_USED, failureOf, mxcProbeOnceOf, mxcRefusalText, windowsHost } from './windows-sandbox-host.ts';
import type { MxcProbeOnceInput } from './windows-sandbox-host.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const NO_ANSWER = 'the Windows sandbox did not answer within 5 seconds';

const signal = (): AbortSignal => new AbortController().signal;

const timingOut = (): { run: BoundedCommandRunner; runs: string[] } => {
  const runs: string[] = [];
  const run: BoundedCommandRunner = async (file, _args, options) => {
    runs.push(file);
    return { timedOut: true, timeoutMs: options.timeoutMs, stdout: '', stderr: '' };
  };
  return { run, runs };
};

const inputOf = (run: BoundedCommandRunner): MxcProbeOnceInput => ({ executable: async () => () => FAKE_EXECUTOR, signal: signal(), run } as unknown as MxcProbeOnceInput);

describe('(R2) a probe that does not answer in time', () => {
  it('(R2) explicit mxc refuses the start with the no-answer reason and the settings file, and a second derive does not probe again', async () => {
    const { run, runs } = timingOut();
    const host = await windowsHost({ mxcProbe: await mxcProbeOnceOf(inputOf(run)) });
    const first = await failureOf(host.sandboxOf('mxc', signal(), true));
    const second = await failureOf(host.sandboxOf('mxc', signal(), true));
    expect((first as Error).message).toBe(mxcRefusalText(NO_ANSWER, host.paths.settingsFile));
    expect((second as Error).message).toBe(mxcRefusalText(NO_ANSWER, host.paths.settingsFile));
    expect(runs).toEqual([FAKE_EXECUTOR]);
  });

  it('(R2) unset logs the not-used line with the no-answer reason and the start runs', async () => {
    const { run } = timingOut();
    const host = await windowsHost({ mxcProbe: await mxcProbeOnceOf(inputOf(run)) });
    const parts = await host.sandboxOf('none', signal(), false);
    expect(parts.powershell?.sandbox.kind).toBe('none');
    expect(host.warnings.filter((line) => line.startsWith(NOT_USED))).toEqual([`${NOT_USED}${NO_ANSWER}`]);
  });
});
