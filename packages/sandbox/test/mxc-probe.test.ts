import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommandResult, BoundedCommandRunner } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, waitForFile } from '@momonga/testkit';
import { MXC_PROBE_OUTPUT_MAX_CHARS, MXC_PROBE_TIMEOUT_MS, mxcProbeResultOf, probeMxc } from '../src/mxc-probe.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const READY_BOUND_MS = REAL_PROCESS_TEST_TIMEOUT_MS / 2;

const NO_FEATURE = 'this Windows version does not have the sandbox feature';
const REPORTED = 'the Windows sandbox reported: ';
const NOT_RUN = 'the Windows sandbox program could not be run: ';

const USABLE_ANSWER = JSON.stringify(
  {
    tier: 'base-container',
    needsDaclAugmentation: false,
    warnings: [],
    probes: { baseContainerApiPresent: true, nativeCaptureAvailable: true, baseContainerSupportsDenyPaths: true, uiCapabilities: { canBlockClipboardRead: true } },
  },
  null,
  2,
);

const ABSENT_ANSWER = JSON.stringify({ warnings: [], probes: { baseContainerApiPresent: false }, error: 'Windows ProcessContainer is unavailable: PSEC is not enabled' }, null, 2);

const answered = (exitCode: number, stdout: string, stderr = ''): CommandResult => ({ exitCode, stdout, stderr });

const neverAborted = (): AbortSignal => new AbortController().signal;

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

const scratch = (): string => {
  const directory = fs.realpathSync(createTempDir());
  directories.push(directory);
  return directory;
};

const standIn = (directory: string, body: string): string => {
  const file = path.join(directory, 'wxc-exec');
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
};

describe('the answer of wxc-exec --probe', () => {
  it('(⑩A) is usable when the exit is 0, the answer has no error and probes.baseContainerApiPresent is true', () => {
    expect(mxcProbeResultOf(answered(0, USABLE_ANSWER))).toStrictEqual({ usable: true });
  });

  it('(⑩A) is usable when error is null', () => {
    expect(mxcProbeResultOf(answered(0, JSON.stringify({ probes: { baseContainerApiPresent: true }, error: null })))).toStrictEqual({ usable: true });
  });

  it('(⑩A) says the Windows version has no sandbox feature when the API is absent, before the error it also carries', () => {
    expect(mxcProbeResultOf(answered(0, ABSENT_ANSWER))).toStrictEqual({ usable: false, reason: NO_FEATURE });
  });

  it('(⑩A) says the Windows version has no sandbox feature when the API is absent and there is no error', () => {
    expect(mxcProbeResultOf(answered(0, '{"probes":{"baseContainerApiPresent":false}}'))).toStrictEqual({ usable: false, reason: NO_FEATURE });
  });

  it('(⑩A) quotes the error when the API is present and the answer carries an error', () => {
    expect(mxcProbeResultOf(answered(0, JSON.stringify({ probes: { baseContainerApiPresent: true }, error: 'needs deny-path support' })))).toStrictEqual({
      usable: false,
      reason: `${REPORTED}needs deny-path support`,
    });
  });

  it.each<[string, CommandResult, string]>([
    ['a usable-looking answer with exit 1', answered(1, '{"probes":{"baseContainerApiPresent":true}}'), '{"probes":{"baseContainerApiPresent":true}}'],
    ['text that is not JSON', answered(0, 'not json\n'), 'not json'],
    ['an empty object', answered(0, '{}'), '{}'],
    ['probes without the member', answered(0, '{"probes":{}}'), '{"probes":{}}'],
    ['a member that is not a boolean', answered(0, '{"probes":{"baseContainerApiPresent":"yes"}}'), '{"probes":{"baseContainerApiPresent":"yes"}}'],
    ['a JSON array', answered(0, '[1]'), '[1]'],
    ['a JSON string', answered(0, '"ok"'), '"ok"'],
    ['an error that is neither a string nor null', answered(0, '{"probes":{"baseContainerApiPresent":true},"error":{"code":"x"}}'), '{"probes":{"baseContainerApiPresent":true},"error":{"code":"x"}}'],
    ['output surrounded by blank space', answered(2, '  \n bad answer \n\n'), 'bad answer'],
    ['empty stdout and stderr x', answered(1, '', 'x'), 'x'],
    ['blank stdout and stderr with blank space', answered(1, ' \n', '  unknown flag --probe \n'), 'unknown flag --probe'],
    ['stdout and stderr both present: stdout is quoted', answered(1, 'out', 'err'), 'out'],
  ])('(㊱l) is not understood for %s, and the reason quotes the output', (_name, result, quoted) => {
    expect(mxcProbeResultOf(result)).toStrictEqual({ usable: false, reason: `${REPORTED}${quoted}` });
  });

  it('(㊱l) is not understood when stdout and stderr are both empty: the reason is the bare prefix', () => {
    expect(mxcProbeResultOf(answered(0, '', ''))).toStrictEqual({ usable: false, reason: REPORTED });
  });

  it('(㊱l) cuts quoted output one character over the bound to exactly the bound, and keeps output at the bound whole', () => {
    const atBound = 'a'.repeat(MXC_PROBE_OUTPUT_MAX_CHARS);
    expect(mxcProbeResultOf(answered(1, `${atBound}b`))).toStrictEqual({ usable: false, reason: `${REPORTED}${atBound}` });
    expect(mxcProbeResultOf(answered(1, '', `${atBound}b`))).toStrictEqual({ usable: false, reason: `${REPORTED}${atBound}` });
    expect(mxcProbeResultOf(answered(1, atBound))).toStrictEqual({ usable: false, reason: `${REPORTED}${atBound}` });
  });

  it('(⑩A) cuts the error of the answer one character over the bound to exactly the bound, and keeps an error at the bound whole', () => {
    const atBound = 'e'.repeat(MXC_PROBE_OUTPUT_MAX_CHARS);
    const answer = (error: string): CommandResult => answered(0, JSON.stringify({ probes: { baseContainerApiPresent: true }, error }));
    expect(mxcProbeResultOf(answer(`${atBound}f`))).toStrictEqual({ usable: false, reason: `${REPORTED}${atBound}` });
    expect(mxcProbeResultOf(answer(atBound))).toStrictEqual({ usable: false, reason: `${REPORTED}${atBound}` });
  });

  it('(㊱l) is not understood when the answer nests deeper than the parser allows', () => {
    const deep = `{"probes":{"baseContainerApiPresent":true},"x":${'['.repeat(300)}${']'.repeat(300)}}`;
    expect(mxcProbeResultOf(answered(0, deep))).toStrictEqual({ usable: false, reason: `${REPORTED}${deep}` });
  });
});

describe('probeMxc with an injected runner', () => {
  it('(⑩A) runs the program once with exactly --probe under the signal of the caller', async () => {
    const signal = neverAborted();
    const calls: Array<{ file: string; args: readonly string[]; options: Parameters<BoundedCommandRunner>[2] }> = [];
    const run: BoundedCommandRunner = async (file, args, options) => {
      calls.push({ file, args, options });
      return answered(0, USABLE_ANSWER);
    };
    expect(await probeMxc('C:\\cache\\mxc-executor-ab\\wxc-exec.exe', { signal, run })).toStrictEqual({ usable: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.file).toBe('C:\\cache\\mxc-executor-ab\\wxc-exec.exe');
    expect(calls[0]?.args).toStrictEqual(['--probe']);
    expect(calls[0]?.options.signal).toBe(signal);
    expect(calls[0]?.options.timeoutMs).toBe(MXC_PROBE_TIMEOUT_MS);
  });

  it('(R2) is not usable, naming the 5 second bound, when the runner reports that the probe timed out', async () => {
    const run: BoundedCommandRunner = async (_file, _args, options) => ({ timedOut: true, timeoutMs: options.timeoutMs, stdout: '', stderr: '' });
    expect(await probeMxc('/x', { signal: neverAborted(), run })).toStrictEqual({ usable: false, reason: 'the Windows sandbox did not answer within 5 seconds' });
  });

  it('(⑩A) maps the answer of the runner through the probe table', async () => {
    expect(await probeMxc('/x', { signal: neverAborted(), run: async () => answered(0, ABSENT_ANSWER) })).toStrictEqual({ usable: false, reason: NO_FEATURE });
  });

  it('(㊱l) rethrows the reason of the signal when the caller aborts, and gives no result', async () => {
    const controller = new AbortController();
    const reason = new Error('the runtime is stopping');
    const run: BoundedCommandRunner = (_file, _args, options) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        controller.abort(reason);
      });
    await expect(probeMxc('/x', { signal: controller.signal, run })).rejects.toBe(reason);
  });

  it('says the program could not be run, with the message of the error, when the runner fails for another reason', async () => {
    const run: BoundedCommandRunner = async () => {
      throw new Error('spawn C:\\cache\\wxc-exec.exe EACCES');
    };
    expect(await probeMxc('C:\\cache\\wxc-exec.exe', { signal: neverAborted(), run })).toStrictEqual({ usable: false, reason: `${NOT_RUN}spawn C:\\cache\\wxc-exec.exe EACCES` });
  });

  it('cuts the message of the error one character over the bound to exactly the bound, and keeps a message at the bound whole', async () => {
    const atBound = 'm'.repeat(MXC_PROBE_OUTPUT_MAX_CHARS);
    const failing =
      (message: string): BoundedCommandRunner =>
      async () => {
        throw new Error(message);
      };
    expect(await probeMxc('/x', { signal: neverAborted(), run: failing(`${atBound}n`) })).toStrictEqual({ usable: false, reason: `${NOT_RUN}${atBound}` });
    expect(await probeMxc('/x', { signal: neverAborted(), run: failing(atBound) })).toStrictEqual({ usable: false, reason: `${NOT_RUN}${atBound}` });
  });

  it('says the program could not be run when the keeper refuses to start it', async () => {
    const run: BoundedCommandRunner = async () => {
      throw new Error('the command was not started: the keeper refused (Windows error 5)');
    };
    expect(await probeMxc('C:\\x.exe', { signal: neverAborted(), run })).toStrictEqual({ usable: false, reason: `${NOT_RUN}the command was not started: the keeper refused (Windows error 5)` });
  });
});

describe('probeMxc with a stand-in program', () => {
  it('(⑩A) is usable for a stand-in that prints the usable answer', async () => {
    const directory = scratch();
    const answer = path.join(directory, 'answer.json');
    fs.writeFileSync(answer, USABLE_ANSWER);
    const file = standIn(directory, `[ "$*" = "--probe" ] || exit 9\ncat '${answer}'`);
    expect(await probeMxc(file, { signal: neverAborted() })).toStrictEqual({ usable: true });
  });

  it('(㊱l) stops a stand-in that hangs when the caller aborts, and rejects with the reason of the abort', async () => {
    const directory = scratch();
    const ready = path.join(directory, 'ready');
    const file = standIn(directory, `touch '${ready}'\nexec /usr/bin/tail -f /dev/null`);
    const controller = new AbortController();
    const reason = new Error('the runtime is stopping');
    const probing = probeMxc(file, { signal: controller.signal });
    const settled = probing.then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await waitForFile(ready, { description: 'the stand-in to start', boundMs: READY_BOUND_MS });
    controller.abort(reason);
    expect(await settled).toStrictEqual({ error: reason });
  });

  it('says the program could not be run for a file that does not exist', async () => {
    const missing = path.join(scratch(), 'absent', 'wxc-exec');
    const result = await probeMxc(missing, { signal: neverAborted() });
    expect(result.usable).toBe(false);
    expect(result.usable ? '' : result.reason.startsWith(NOT_RUN)).toBe(true);
    expect(result.usable ? '' : result.reason.length).toBeGreaterThan(NOT_RUN.length);
  });
});
