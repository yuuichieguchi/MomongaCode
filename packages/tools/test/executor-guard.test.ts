import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { call, makeTool, toolSetOf } from './harness.ts';
import { keyFor } from './helpers.ts';
import { LEAVER_PGID, markerOf, resultOf, runOne, world, writer } from './guard-world.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

const SETTLED_PREFIX = (name: string) => `Not run: a process started by an earlier command (marker ${name}) may still be running and could not be stopped. `;
const REMEDY = (name: string) => `Ask the person to stop the process group ${LEAVER_PGID}, or, if it can stay running, to run /markers ignore ${name} in an interactive session.`;
const COULD_NOT_CHECK = (name: string, reason: string) =>
  `Note: MomongaCode could not check whether a process started by an earlier command (marker ${name}) is still running (${reason}). The command ran. It will check again before the next command that runs a process or changes files in this session.`;
const FINAL_NOTICE = (name: string) =>
  `Note: a process started by an earlier command (marker ${name}) may still be running. MomongaCode has used its four retries and will not try again. Ask the person to stop the process that holds it, or, if it can stay running, to run /markers ignore ${name} in an interactive session.`;

describe('T8 the guard, by the sideEffect field', () => {
  it('a write call after a command left a held marker is refused with the settled-call text, and a read-only call passes', async () => {
    const h = world('held');
    expect(resultOf(await runOne(h, 'Leaver', 'first')).status).toBe('completed');
    const name = keyFor('run-1', 1, 'first');
    expect(fs.existsSync(markerOf(h, 'first'))).toBe(true);
    const refused = resultOf(await runOne(h, 'Writer', 'second'));
    expect(refused.status).toBe('failed');
    expect(refused.output.startsWith(SETTLED_PREFIX(name))).toBe(true);
    expect(refused.output).toContain('MomongaCode will try to stop it again at: ');
    expect(refused.output.endsWith(`${REMEDY(name)} Then retry.`)).toBe(true);
    expect(resultOf(await runOne(h, 'Reader', 'third'))).toMatchObject({ status: 'completed', output: 'read' });
  });

  it('an exec call is refused the same way, and runs once the holder is gone and the marker is removed', async () => {
    const h = world('held');
    await runOne(h, 'Leaver', 'first');
    expect(resultOf(await runOne(h, 'Leaver', 'second')).status).toBe('failed');
    h.states.set(keyFor('run-1', 1, 'first'), 'free');
    expect(resultOf(await runOne(h, 'Leaver', 'third')).status).toBe('completed');
    expect(fs.existsSync(markerOf(h, 'first'))).toBe(false);
  });

  it('the guard spends its retry once: the record reads r10000 and a second guard signals nothing more', async () => {
    const h = world('held');
    await runOne(h, 'Leaver', 'first');
    await runOne(h, 'Writer', 'second');
    expect(fs.readFileSync(markerOf(h, 'first'), 'utf8')).toBe(`r10000\ng${String(LEAVER_PGID).padStart(10, '0')}\n`);
    const listedAfterFirst = h.listed.length;
    await runOne(h, 'Writer', 'third');
    expect(h.listed.length).toBe(listedAfterFirst);
    expect(h.sent).toEqual([]);
  });

  it('(T16 f) a marker whose state cannot be read and that has no ledger row does not refuse: the command runs with the could-not-check note, the marker is kept and nothing is signalled', async () => {
    const h = world('unknown');
    const name = 'a'.repeat(64);
    fs.writeFileSync(path.join(h.harness.markerDir, name), 'r00000\n');
    expect(resultOf(await runOne(h, 'Writer', 'second'))).toEqual({ status: 'completed', output: `wrote\n${COULD_NOT_CHECK(name, 'the marker state could not be read')}` });
    expect(fs.existsSync(path.join(h.harness.markerDir, name))).toBe(true);
    expect(h.sent).toEqual([]);
  });

  it('(T17 f) a held marker with no ledger row records no process group, so it does not refuse: the command runs with the could-not-check note and the marker is kept', async () => {
    const h = world('held');
    const name = 'b'.repeat(64);
    fs.writeFileSync(path.join(h.harness.markerDir, name), 'r00000\n');
    expect(resultOf(await runOne(h, 'Writer', 'second'))).toEqual({ status: 'completed', output: `wrote\n${COULD_NOT_CHECK(name, 'no process group is recorded for the marker')}` });
    expect(fs.existsSync(path.join(h.harness.markerDir, name))).toBe(true);
    expect(h.sent).toEqual([]);
  });

  it('(T17 a, f) with all four retries spent on a held marker with no ledger row the command runs with the final notice, and nothing is listed or signalled', async () => {
    const h = world('held');
    const name = 'c'.repeat(64);
    fs.writeFileSync(path.join(h.harness.markerDir, name), 'r11110\n');
    expect(resultOf(await runOne(h, 'Writer', 'second'))).toEqual({ status: 'completed', output: `wrote\n${FINAL_NOTICE(name)}` });
    expect(fs.existsSync(path.join(h.harness.markerDir, name))).toBe(true);
    expect(h.listed).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('(T17 d) the guard neither reads, reaps nor refuses on an ignored key', async () => {
    const h = world('held');
    fs.writeFileSync(path.join(h.harness.markerDir, 'd'.repeat(64)), 'r00001\n');
    expect(resultOf(await runOne(h, 'Writer', 'second'))).toMatchObject({ status: 'completed', output: 'wrote' });
    expect(h.listed).toEqual([]);
    expect(fs.readFileSync(path.join(h.harness.markerDir, 'd'.repeat(64)), 'utf8')).toBe('r00001\n');
  });
});

describe('T17 (g) decision 50 A: the recovery reap is the first attempt of an interrupted call', () => {
  it('recovery reaps once without spending a retry, and the guard still has its own retry afterwards', async () => {
    const h = world('held');
    const key = keyFor('run-1', 1, 'first');
    fs.writeFileSync(markerOf(h, 'first'), 'r00000\n');
    h.harness.idempotency.seed(key, 'PENDING', { tool: 'Leaver' });
    const recoverable = makeTool('Leaver', { kind: 'execute', sideEffect: 'exec', subjectKind: 'none', reconcile: async () => ({ outcome: 'unknown', output: 'unknown' }) });
    await h.harness.executor.runBatch(await h.harness.input(await toolSetOf(recoverable, writer), [call('first', 'Leaver', {}, 'allow_once')])).catch(() => undefined);
    expect(h.listed.length).toBeGreaterThan(0);
    expect(fs.existsSync(markerOf(h, 'first'))).toBe(true);
    expect(fs.readFileSync(markerOf(h, 'first'), 'utf8')).toBe('r00000\n');
    await runOne(h, 'Writer', 'second');
    expect(fs.readFileSync(markerOf(h, 'first'), 'utf8')).toBe('r10000\n');
  });
});

describe('T8 restart: the unsettled set is rebuilt from the marker files and the ledger', () => {
  it('a new executor over the same marker directory and ledger refuses the next write call with the settled-call text', async () => {
    const before = world('held');
    await runOne(before, 'Leaver', 'first');
    const name = keyFor('run-1', 1, 'first');
    const after = world('held', { processMarkerDir: before.harness.markerDir, idempotency: before.harness.idempotency.port });
    const refused = resultOf(await runOne(after, 'Writer', 'second'));
    expect(refused.status).toBe('failed');
    expect(refused.output.startsWith(SETTLED_PREFIX(name))).toBe(true);
  });
});

describe('T17 (b) two sessions guard the same marker at once', () => {
  it('exactly one guard reaps: the record reads r10000 and the listings are those of one reap', async () => {
    const single = world('held');
    await runOne(single, 'Leaver', 'first');
    const singleBefore = single.listed.length;
    await runOne(single, 'Writer', 'second');
    const oneReap = single.listed.length - singleBefore;

    const h = world('held');
    await runOne(h, 'Leaver', 'first');
    const before = h.listed.length;
    const sessionOf = (id: string) => ({ cwd: h.harness.layout.project, workingDirectory: h.harness.layout.project, readLedger: new Map(), id });
    const [a, b] = await Promise.all([
      runOne(h, 'Writer', 'second', [], { session: sessionOf('s-a') as never }),
      runOne(h, 'Writer', 'third', [], { session: sessionOf('s-b') as never }),
    ]);
    expect([resultOf(a).status, resultOf(b).status]).toEqual(['failed', 'failed']);
    expect(fs.readFileSync(markerOf(h, 'first'), 'utf8')).toBe(`r10000\ng${String(LEAVER_PGID).padStart(10, '0')}\n`);
    expect(oneReap).toBeGreaterThan(0);
    expect(h.listed.length - before).toBe(oneReap);
  });
});

describe('T14 the ledger row carries the marker state, written once by scope.complete', () => {
  it('a held-not-identified call is completed with the real status, meta.markerState held and meta.markerMode listed', async () => {
    const h = world('held');
    await runOne(h, 'Leaver', 'first');
    const key = keyFor('run-1', 1, 'first');
    expect(h.completes.filter((entry) => entry.key === key)).toEqual([{ key, meta: { markerState: 'held', markerMode: 'listed' } }]);
    expect(h.harness.idempotency.stateOf(key)).toBe('COMPLETED');
  });

  it('settleMarker writes nothing to the ledger after the row', async () => {
    const h = world('free');
    await runOne(h, 'Leaver', 'first');
    const key = keyFor('run-1', 1, 'first');
    expect(h.harness.idempotency.log.filter((entry) => entry.key === key && entry.op === 'complete')).toHaveLength(1);
    expect(h.completes.filter((entry) => entry.key === key)).toEqual([{ key, meta: { markerState: 'free', markerMode: 'listed' } }]);
    expect(fs.existsSync(markerOf(h, 'first'))).toBe(false);
  });
});

describe('T8 / T17 one removal source: MarkerSettle.remove', () => {
  it.for(['packages/tools/src/executor.ts', 'packages/tools/src/hooks/run.ts', 'packages/runtime/src/process/job-marker-files.ts', 'packages/tools/src/builtins/bash.ts', 'packages/tools/src/builtins/shell-command.ts', 'packages/runtime/src/process/background-jobs.ts'])('%s removes no marker itself', (relative) => {
    const text = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    expect(text.split('\n').filter((line) => /\b(rmSync|unlinkSync|promises\.rm|promises\.unlink|fs\.rm|fs\.unlink)\b/.test(line) && /marker/i.test(line))).toEqual([]);
  });
});
