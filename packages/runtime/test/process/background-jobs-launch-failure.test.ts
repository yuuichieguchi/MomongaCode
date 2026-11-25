import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createUninspectableRegistry, nodeFileSystem, nodeFileSystemSync, systemRandom, BUSY_WAIT_LIMIT_MS } from '@momonga/foundation';
import { MxcFailureError, mxcFailureOf } from '@momonga/sandbox';
import type { SandboxExit, SandboxedProcess } from '@momonga/sandbox';
import { openRuntimeStore } from '@momonga/store';
import type { RuntimeStore } from '@momonga/store';
import { createFakeClock, createFakeTimers, createTempDir, driveFakeTime, sleepDrivenTiming, testKernelLock, testProcessInspector } from '@momonga/testkit';
import { createBackgroundJobs, createNodeJobMarkerFiles } from '@momonga/runtime';
import { pumpOutput } from '@momonga/tools';
import { drainIncompleteNote } from '../../../tools/src/capture.ts';
import type { AdoptedOutput, ToolTimers } from '@momonga/tools';
import { describeJobStatus } from '../../../tools/src/builtins/jobs.ts';
import { jobGenerationOptions } from './job-fixture.ts';
import { UNASKED_COMMANDS } from '../../../store/test/support/unasked.ts';

const START_MS = 1_800_000_000_000;

const envelope = (code: string, message: string): string => JSON.stringify({ error: { code, message } });

const POLICY_ENVELOPE = envelope('policy_validation', 'the request names a path that is not absolute');

const SENTENCE = 'the Windows sandbox (MXC) failed with policy_validation: the request names a path that is not absolute, so the command was not started';

const WARNINGS = 'WARNING: MXC could not read a setting\nWARNING: MXC uses its defaults\n';

const EXIT_ONE: SandboxExit = { code: 1, signal: null, stop: 'confirmed' };

type Judge = (exit: SandboxExit, stderrTail: string) => Error | undefined;

const mxcLaunchFailureOf: Judge = (exit, stderrTail) => {
  const failure = mxcFailureOf(exit, stderrTail);
  return failure === undefined ? undefined : new MxcFailureError(failure);
};

type FakeStream = AsyncIterable<Uint8Array> & { write(text: string): Promise<void>; end(): void };

const fakeStream = (): FakeStream => {
  const queue: { chunk: Uint8Array; consumed: () => void }[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let pending: (() => void) | undefined;
  const iterate = (): AsyncIterator<Uint8Array> => ({
    next: async () => {
      pending?.();
      pending = undefined;
      while (queue.length === 0) {
        if (ended) return { done: true, value: undefined };
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const item = queue.shift() as (typeof queue)[number];
      pending = item.consumed;
      return { done: false, value: item.chunk };
    },
    return: async () => {
      ended = true;
      pending?.();
      pending = undefined;
      wake?.();
      return { done: true, value: undefined };
    },
  });
  return {
    [Symbol.asyncIterator]: iterate,
    write: (text) =>
      new Promise<void>((resolve) => {
        queue.push({ chunk: Buffer.from(text), consumed: resolve });
        wake?.();
      }),
    end: () => {
      ended = true;
      wake?.();
    },
  };
};

type FakeProcess = SandboxedProcess & { stdoutStream: FakeStream; stderrStream: FakeStream; exit(result: SandboxExit): void; exitLeavingStderr(result: SandboxExit): void; launchFailureOf?: Judge };

const fakeProcess = (pgid: number, judge: Judge | undefined): FakeProcess => {
  const stdoutStream = fakeStream();
  const stderrStream = fakeStream();
  let finish: (exit: SandboxExit) => void = () => undefined;
  const exited = new Promise<SandboxExit>((resolve) => {
    finish = resolve;
  });
  const exit = (result: SandboxExit): void => {
    stdoutStream.end();
    stderrStream.end();
    finish(result);
  };
  const exitLeavingStderr = (result: SandboxExit): void => {
    stdoutStream.end();
    finish(result);
  };
  return { pid: pgid, pgid, stdout: stdoutStream, stderr: stderrStream, exited, rebind: () => undefined, stdoutStream, stderrStream, exit, exitLeavingStderr, ...(judge === undefined ? {} : { launchFailureOf: judge }) };
};

const setup = async () => {
  const root = createTempDir();
  const markerDir = path.join(root, 'markers');
  fs.mkdirSync(markerDir);
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  const store: RuntimeStore = openRuntimeStore({ busyTimeoutMs: BUSY_WAIT_LIMIT_MS, lock: testKernelLock(), fileSystem: nodeFileSystem, fileSystemSync: nodeFileSystemSync, random: systemRandom, unaskedCommands: UNASKED_COMMANDS, path: path.join(root, 'runtime.db'), home: root, clock, leaseMs: 1000, maxAttempts: 5, maxTotalAttempts: 50 });
  const session = store.createSession({ cwd: root, env: {}, permissionMode: 'manual', model: 'fm' });
  const created = await store.createRunAndEnqueue(session.id, { input: 'go', timeoutMs: 3_600_000, limits: {}, pins: {} });
  if (created.kind !== 'created') throw new Error('expected a run');
  const run = created.run;
  const reports: unknown[] = [];
  const jobs = createBackgroundJobs({
    inspector: testProcessInspector(),
    store,
    clock,
    timers,
    markerDir,
    ...jobGenerationOptions(root),
    markerFiles: createNodeJobMarkerFiles(),
    files: nodeFileSystem,
    killGraceMs: 10,
    reapTiming: sleepDrivenTiming({ now: () => clock.now(), sleep: async () => undefined }),
    onWarning: () => undefined,
    report: (error) => reports.push(error),
    uninspectable: createUninspectableRegistry({ isAlive: () => true }),
    probes: {
      findHolders: async () => [],
      markerState: async () => 'free',
      reconcileProcessGroup: async () => ({ outcome: 'unknown', output: '', stopped: false, stoppedHolders: [], leftAlonePids: [], unsignalledPids: [] }),
      reapMarkedProcesses: async () => ({ removed: true }),
    },
    groupPort: { signal: async () => 'sent' as const, alive: async () => false },
  });
  const dispose = (): void => {
    store.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { root, markerDir, timers, store, run, jobs, reports, dispose };
};

type Setup = Awaited<ReturnType<typeof setup>>;

const started = async (t: Setup, callKey: string, judge: Judge | undefined, drainIdleMs = 1000) => {
  let spawned: FakeProcess | undefined;
  const { jobId } = await t.jobs.start({
    runId: t.run.id,
    callKey,
    callId: callKey,
    command: 'Get-ChildItem',
    timeoutMs: 60_000,
    drainIdleMs,
    spawn: () => {
      spawned = fakeProcess(4300, judge);
      return spawned;
    },
  });
  if (spawned === undefined) throw new Error('the job did not spawn');
  return { jobId, process: spawned };
};

const adoptedOutputOf = (process: FakeProcess, timers: ToolTimers, seen: string): AdoptedOutput => {
  let sink: ((chunk: Buffer) => void) | undefined;
  const pump = pumpOutput([process.stdoutStream, process.stderrStream], (_index, chunk) => sink?.(chunk), timers);
  return {
    seen: Buffer.from(seen),
    follow: (next) => {
      sink = next;
    },
    drainAfterExit: pump.drainAfterExit,
    close: pump.close,
    failure: pump.failure,
    stderrTail: () => pump.stderrTail(),
  } as AdoptedOutput;
};

const adopted = async (t: Setup, callKey: string, judge: Judge | undefined, drainIdleMs = 1000) => {
  const process = fakeProcess(4400, judge);
  const marker = path.join(t.markerDir, callKey);
  fs.writeFileSync(marker, '');
  const { jobId } = await t.jobs.adopt({
    runId: t.run.id,
    callKey,
    callId: callKey,
    command: 'Get-ChildItem',
    timeoutMs: 60_000,
    drainIdleMs,
    process,
    marker: { file: marker, mode: 'listed' },
    output: adoptedOutputOf(process, t.timers, 'first\n'),
  });
  return { jobId, process };
};

const endWith = async (t: Setup, jobId: string, process: FakeProcess, stderr: readonly string[], exit: SandboxExit) => {
  for (const chunk of stderr) await process.stderrStream.write(chunk);
  process.exit(exit);
  await t.jobs.finalized(jobId);
  const read = await t.jobs.read(t.run.id, jobId, { call: `read-${jobId}` });
  return { read, text: `Job ${read.job.id}: ${describeJobStatus(read.job)}.\n${read.output}` };
};

const PATHS = [
  ['run_in_background', started, ''],
  ['moved to the background after its timeout', adopted, 'first\n'],
] as const;

describe('a background job that MXC could not start ends with the approved sentence as its end note (plan: 隔離内でコマンドを起動できなかった)', () => {
  for (const [label, begin, seen] of PATHS) {
    it(`${label}: BashOutput reads the exit, the streamed output unchanged and the sentence as the last line (plan: 隔離内でコマンドを起動できなかった)`, async () => {
      const t = await setup();
      try {
        const { jobId, process } = await begin(t, `call-fail-${label.length}`, mxcLaunchFailureOf);
        const { read, text } = await endWith(t, jobId, process, [WARNINGS, `${POLICY_ENVELOPE}\n`], EXIT_ONE);
        expect(read.job).toMatchObject({ status: 'exited', exitCode: 1 });
        expect(text).toBe(`Job ${jobId}: it exited with code 1.\n${seen}${WARNINGS}${POLICY_ENVELOPE}\n\n${SENTENCE}`);
        expect(t.reports).toEqual([]);
      } finally {
        t.dispose();
      }
    });

    it(`${label}: the judgement is asked once with the exit and the kept stderr tail (plan: 隔離内でコマンドを起動できなかった)`, async () => {
      const t = await setup();
      try {
        const asked: { exit: SandboxExit; tail: string }[] = [];
        const { jobId, process } = await begin(t, `call-ask-${label.length}`, (exit, tail) => (asked.push({ exit, tail }), undefined));
        await process.stdoutStream.write('stdout line\n');
        await endWith(t, jobId, process, [WARNINGS], EXIT_ONE);
        expect(asked).toEqual([{ exit: EXIT_ONE, tail: WARNINGS }]);
      } finally {
        t.dispose();
      }
    });

    const passing: readonly (readonly [string, readonly string[]])[] = [
      ['a backend_error envelope', [WARNINGS, `${envelope('backend_error', 'wait failed: 6')}\n`]],
      ['an unknown code', [WARNINGS, `${envelope('container_exploded', 'boom')}\n`]],
      ['an envelope that is not the last line', [`${POLICY_ENVELOPE}\n`, 'WARNING: after the envelope\n']],
      ['warning lines only', [WARNINGS]],
    ];
    for (const [kind, stderr] of passing) {
      it(`${label}, ${kind}: no note is added and the job reads as today (㊱k)`, async () => {
        const t = await setup();
        try {
          const { jobId, process } = await begin(t, `call-pass-${label.length}-${kind.length}`, mxcLaunchFailureOf);
          const { read, text } = await endWith(t, jobId, process, stderr, EXIT_ONE);
          expect(read.job).toMatchObject({ status: 'exited', exitCode: 1 });
          expect(text).toBe(`Job ${jobId}: it exited with code 1.\n${seen}${stderr.join('').replace(/\n+$/, '')}`);
        } finally {
          t.dispose();
        }
      });
    }

    it(`${label}: a job whose stderr stays open past the drain gets the incomplete-drain note and no judgement (plan: 隔離内でコマンドを起動できなかった; incomplete drain is not judged)`, async () => {
      const t = await setup();
      const idleMs = 50;
      let asked = 0;
      const { jobId, process } = await begin(t, `call-open-${label.length}`, () => (asked += 1, new Error('always judged')), idleMs);
      try {
        await process.stderrStream.write(WARNINGS);
        await process.stderrStream.write(`${POLICY_ENVELOPE}\n`);
        process.exitLeavingStderr(EXIT_ONE);
        let settled = false;
        const finalized = t.jobs.finalized(jobId).then(() => {
          settled = true;
        });
        await driveFakeTime(t.timers, { done: () => settled, horizonAt: t.timers.monotonicMs() + idleMs, considered: (timer) => timer.delayMs === idleMs, description: 'the drain stops after its idle gap and the job settles' });
        await finalized;
        const read = await t.jobs.read(t.run.id, jobId, { call: `read-open-${jobId}` });
        expect(read.job).toMatchObject({ status: 'exited', exitCode: 1, outputIncomplete: true });
        expect(read.output).toBe(`${seen}${WARNINGS}${POLICY_ENVELOPE}\n\n${drainIncompleteNote({ kind: 'idle', idleMs })}`);
        expect(asked).toBe(0);
      } finally {
        process.stderrStream.end();
        t.dispose();
      }
    });

    it(`${label}, a child without launchFailureOf printing the same envelope: no note is added (㊱k)`, async () => {
      const t = await setup();
      try {
        const { jobId, process } = await begin(t, `call-plain-${label.length}`, undefined);
        const { text } = await endWith(t, jobId, process, [WARNINGS, `${POLICY_ENVELOPE}\n`], EXIT_ONE);
        expect(text).toBe(`Job ${jobId}: it exited with code 1.\n${seen}${WARNINGS}${POLICY_ENVELOPE}`);
      } finally {
        t.dispose();
      }
    });
  }
});
