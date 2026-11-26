import { describe, expect, it } from 'vitest';
import type { BoundedCommandRunner } from '@momonga/foundation';
import * as probeModule from '../src/mxc-probe.ts';
import { probeMxc } from '../src/mxc-probe.ts';

type BoundedCommandOptions = Parameters<BoundedCommandRunner>[2];

const boundOf = (): number => (probeModule as unknown as { MXC_PROBE_TIMEOUT_MS: number }).MXC_PROBE_TIMEOUT_MS;

const timingOut = (): { run: BoundedCommandRunner; asked: BoundedCommandOptions[] } => {
  const asked: BoundedCommandOptions[] = [];
  const run: BoundedCommandRunner = async (_file, _args, options) => {
    asked.push(options);
    return { timedOut: true, timeoutMs: options.timeoutMs, stdout: '', stderr: '' };
  };
  return { run, asked };
};

describe('(R2) the MXC probe has a time bound', () => {
  it('(R2) the bound is 5 seconds', () => {
    expect(boundOf()).toBe(5000);
  });

  it('(R2) the probe runs with the bound and a probe that does not answer within it is not usable, naming the seconds', async () => {
    const { run, asked } = timingOut();
    const probe = await probeMxc('C:\\wxc-exec.exe', { signal: new AbortController().signal, run } as unknown as Parameters<typeof probeMxc>[1]);
    expect(probe).toStrictEqual({ usable: false, reason: 'the Windows sandbox did not answer within 5 seconds' });
    expect(asked.map((options) => options.timeoutMs)).toEqual([boundOf()]);
  });

  it('(R2) an abort during the bounded probe still rejects with the abort reason', async () => {
    const controller = new AbortController();
    const reason = new Error('runtime stopped');
    const run: BoundedCommandRunner = async () => {
      controller.abort(reason);
      throw new Error('the child was stopped');
    };
    await expect(probeMxc('C:\\wxc-exec.exe', { signal: controller.signal, run } as unknown as Parameters<typeof probeMxc>[1])).rejects.toBe(reason);
  });
});
