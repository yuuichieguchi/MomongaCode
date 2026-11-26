import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createFakeClock, createFakeTimers } from '@momonga/testkit';
import { MxcFailureError, mxcFailureOf } from '@momonga/sandbox';
import type { SandboxExit } from '@momonga/sandbox';
import * as capture from '../src/capture.ts';

const IDLE_MS = 1000;

const TAIL_BYTES = 64 * 1024;

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

const SENTENCE = 'the Windows sandbox (MXC) failed with policy_validation: the request names a path that is not absolute, so the command was not started';

const envelope = (code: string, message: string): string => JSON.stringify({ error: { code, message } });

const POLICY_ENVELOPE = envelope('policy_validation', 'the request names a path that is not absolute');

const EXIT_ONE: SandboxExit = { code: 1, signal: null, stop: 'confirmed' };

const mxcLaunchFailureOf = (exit: SandboxExit, stderrTail: string): Error | undefined => {
  const failure = mxcFailureOf(exit, stderrTail);
  return failure === undefined ? undefined : new MxcFailureError(failure);
};

const pumped = () => {
  const timers = createFakeTimers(createFakeClock(0));
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const received: { index: number; text: string }[] = [];
  let onArrival: (() => void) | undefined;
  const pump = capture.pumpOutput(
    [stdout, stderr],
    (index, chunk) => {
      received.push({ index, text: chunk.toString('utf8') });
      onArrival?.();
    },
    timers,
  );
  const writeAndRead = (stream: PassThrough, text: string): Promise<void> =>
    new Promise<void>((resolve) => {
      const count = received.length + 1;
      onArrival = () => {
        if (received.length >= count) resolve();
      };
      stream.write(text);
    });
  const ended = async (): Promise<void> => {
    stdout.end();
    stderr.end();
    expect(await pump.drainAfterExit(IDLE_MS, new AbortController().signal)).toEqual({ complete: true });
  };
  return { stdout, stderr, pump, received, ended, writeAndRead };
};

const tailOf = (pump: unknown): string => (pump as { stderrTail(): string }).stderrTail();

const judged = (process: object, exit: SandboxExit, drained: capture.Drained, tail: string): Error | undefined =>
  (capture as unknown as { launchFailureAfterDrain(process: object, exit: SandboxExit, drained: capture.Drained, output: { stderrTail(): string }): Error | undefined }).launchFailureAfterDrain(process, exit, drained, { stderrTail: () => tail });

describe('the one output reader keeps a bounded tail of stderr (plan: 隔離内でコマンドを起動できなかった)', () => {
  it('LAUNCH_FAILURE_TAIL_BYTES is 64 KiB and is registered as a stated bound of the tools beside DRAIN_RESIDUE_MAX_BYTES (plan: 隔離内でコマンドを起動できなかった)', () => {
    expect((capture as unknown as Record<string, unknown>)['LAUNCH_FAILURE_TAIL_BYTES']).toBe(TAIL_BYTES);
    const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'specs', 'host-bounds', 'registry.json'), 'utf8')) as { constants: { name: string; file: string }[] };
    expect(registry.constants.filter((entry) => entry.name === 'LAUNCH_FAILURE_TAIL_BYTES' && entry.file === 'packages/tools/src/capture.ts')).toEqual([{ name: 'LAUNCH_FAILURE_TAIL_BYTES', file: 'packages/tools/src/capture.ts', kind: 'stated', owner: 'tools', row: 'context.md' }]);
  });

  it('keeps the bytes of stream 1 only: stdout never enters the tail, and every chunk still reaches the callback in order (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const { stdout, stderr, pump, received, ended, writeAndRead } = pumped();
    await writeAndRead(stdout, 'out-1\n');
    await writeAndRead(stderr, 'err-1\n');
    await writeAndRead(stdout, 'out-2\n');
    await writeAndRead(stderr, 'err-2\n');
    await ended();
    expect(received).toEqual([
      { index: 0, text: 'out-1\n' },
      { index: 1, text: 'err-1\n' },
      { index: 0, text: 'out-2\n' },
      { index: 1, text: 'err-2\n' },
    ]);
    expect(tailOf(pump)).toBe('err-1\nerr-2\n');
  });

  it('is empty when nothing was written to stderr (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const { stdout, pump, ended } = pumped();
    stdout.write('only stdout\n');
    await ended();
    expect(tailOf(pump)).toBe('');
  });

  it('keeps exactly the last 64 KiB of stderr (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const { stderr, pump, ended } = pumped();
    stderr.write('b'.repeat(10));
    stderr.write('a'.repeat(TAIL_BYTES));
    stderr.write('last\n');
    await ended();
    expect(tailOf(pump)).toBe(`${'a'.repeat(TAIL_BYTES - 5)}last\n`);
  });

  it('still ends with the envelope as its last line after more than 64 KiB of warning lines, so the MXC failure is judged (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const { stderr, pump, ended } = pumped();
    const warning = 'WARNING: a warning line from MXC\n';
    for (let count = 0; count * warning.length <= 2 * TAIL_BYTES; count += 1) stderr.write(warning);
    stderr.write(`${POLICY_ENVELOPE}\n`);
    await ended();
    const tail = tailOf(pump);
    expect(Buffer.byteLength(tail)).toBe(TAIL_BYTES);
    expect(tail.endsWith(`\n${POLICY_ENVELOPE}\n`)).toBe(true);
    expect(judged({ launchFailureOf: mxcLaunchFailureOf }, EXIT_ONE, { complete: true }, tail)?.message).toBe(SENTENCE);
  });

  it('does not judge an envelope longer than the tail, whose start was cut away (plan: 隔離内でコマンドを起動できなかった)', async () => {
    const { stderr, pump, ended } = pumped();
    const long = envelope('policy_validation', 'x'.repeat(TAIL_BYTES + 100));
    stderr.write(`${long}\n`);
    await ended();
    const tail = tailOf(pump);
    expect(tail).toBe(`${long}\n`.slice(-TAIL_BYTES));
    expect(judged({ launchFailureOf: mxcLaunchFailureOf }, EXIT_ONE, { complete: true }, tail)).toBeUndefined();
  });
});

describe('launchFailureAfterDrain is the one judgement after the bounded drain (plan: 隔離内でコマンドを起動できなかった)', () => {
  it('gives the approved sentence for an MXC child whose drain completed and whose last stderr line is a policy_validation envelope (plan: 隔離内でコマンドを起動できなかった)', () => {
    const failure = judged({ launchFailureOf: mxcLaunchFailureOf }, EXIT_ONE, { complete: true }, `WARNING: one\n${POLICY_ENVELOPE}\n`);
    expect(failure?.message).toBe(SENTENCE);
    expect(failure?.name).toBe('MxcFailureError');
  });

  it('gives the approved sentence for exit 4294967295 with a backend_unavailable envelope ending in CRLF (plan: 隔離内でコマンドを起動できなかった)', () => {
    const failure = judged({ launchFailureOf: mxcLaunchFailureOf }, { code: 4294967295, signal: null, stop: 'confirmed' }, { complete: true }, `\r\n${envelope('backend_unavailable', 'no container')}\r\n`);
    expect(failure?.message).toBe('the Windows sandbox (MXC) failed with backend_unavailable: no container, so the command was not started');
  });

  it('passes the exit and the whole kept tail to the child, once (plan: 隔離内でコマンドを起動できなかった)', () => {
    const asked: { exit: SandboxExit; tail: string }[] = [];
    const answer = new Error('judged by the child');
    const failure = judged({ launchFailureOf: (exit: SandboxExit, tail: string) => (asked.push({ exit, tail }), answer) }, EXIT_ONE, { complete: true }, 'kept\ntail\n');
    expect(failure).toBe(answer);
    expect(asked).toEqual([{ exit: EXIT_ONE, tail: 'kept\ntail\n' }]);
  });

  it('judges nothing when the drain was incomplete, even for a child that always reports a failure (plan: 隔離内でコマンドを起動できなかった)', () => {
    let asked = 0;
    const always = { launchFailureOf: () => (asked += 1, new Error('always')) };
    expect(judged(always, EXIT_ONE, { complete: false, note: capture.drainIncompleteNote({ kind: 'idle', idleMs: IDLE_MS }) }, `${POLICY_ENVELOPE}\n`)).toBeUndefined();
    expect(asked).toBe(0);
  });

  it('judges nothing for a child without launchFailureOf (plan: 隔離内でコマンドを起動できなかった)', () => {
    expect(judged({ pid: 1 }, EXIT_ONE, { complete: true }, `${POLICY_ENVELOPE}\n`)).toBeUndefined();
  });

  const passing: readonly (readonly [string, SandboxExit, string])[] = [
    ['a backend_error envelope', EXIT_ONE, `${envelope('backend_error', 'wait failed: 6')}\n`],
    ['an unknown code', EXIT_ONE, `${envelope('container_exploded', 'boom')}\n`],
    ['an envelope that is not the last line', EXIT_ONE, `${POLICY_ENVELOPE}\nWARNING: after the envelope\n`],
    ['warning lines only', EXIT_ONE, 'WARNING: one\nWARNING: two\n'],
    ['a killed child', { code: 1, signal: null, killedBy: 'abort', stop: 'confirmed' }, `${POLICY_ENVELOPE}\n`],
  ];
  for (const [label, exit, tail] of passing) {
    it(`judges nothing for ${label} (plan: 隔離内でコマンドを起動できなかった)`, () => {
      expect(judged({ launchFailureOf: mxcLaunchFailureOf }, exit, { complete: true }, tail)).toBeUndefined();
    });
  }
});
