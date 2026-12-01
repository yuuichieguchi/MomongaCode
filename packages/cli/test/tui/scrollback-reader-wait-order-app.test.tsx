import { describe, expect, it, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { FRAME_BOUND_MS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { realTuiPort } from './settings-screen-harness.tsx';
import { ask, begin, clearsIn, delta, emit, finish, inBuffer, label, lineIndexes } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const RESPONDING = 'responding';
const WAITING_FOR_MODEL = 'waiting for the model';
const RUNNING_TOOL = 'running Bash: npm test';
const TOOL_OUTPUT = 'npm test passed';
const NARROW_COLUMNS = 30;

const reading = async () => {
  const place = freshPlace();
  writeSettings(place.userFile, { tui: { screenReader: true } });
  return begin({ place, ports: { tuiSettings: await realTuiPort(place) } });
};

const exactly = (lines: readonly string[], text: string): number[] => lines.flatMap((line, index) => (line.trimEnd() === text ? [index] : []));

const dumpOf = (lines: readonly string[]): string => `buffer:\n${lines.map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n')}`;

const reprinted = async (app: ModedTerminalApp): Promise<void> => {
  const from = app.bytes().length;
  await app.resize(NARROW_COLUMNS, 12);
  await pollUntil(async () => clearsIn(app, from).length > 0, { description: 'the reprint was written', boundMs: FRAME_BOUND_MS });
  await app.settled();
};

const expectWaitLineBefore = (lines: readonly string[], wait: string, firstOfPhase: string, lastOfPhase: string): void => {
  const dump = dumpOf(lines);
  const waits = exactly(lines, wait);
  const first = lineIndexes(lines, firstOfPhase)[0] ?? -1;
  const last = lineIndexes(lines, lastOfPhase).at(-1) ?? -1;
  expect(waits, dump).toHaveLength(1);
  expect(first, dump).toBeGreaterThanOrEqual(0);
  expect(waits[0] ?? Number.POSITIVE_INFINITY, dump).toBeLessThan(first);
  expect(lines.slice(last + 1).filter((line) => line.trimEnd() === wait), dump).toEqual([]);
};

const noWaitLines = (lines: readonly string[]): string[] =>
  lines.map((line) => line.trimEnd()).filter((line) => line === WAITING_FOR_MODEL || line === RESPONDING || /^running \S/.test(line) || /^waiting for subagent /.test(line));

describe('in the screen-reader display the wait line of a phase is printed before the first entry of that phase (S10)', () => {
  it('a first delta that holds a final row: > prompt is above waiting for the model, responding is above the first answer row once, and not below the last answer row when the run ends', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    for (let index = 1; index <= 4; index += 1) await delta(app, 'm1', `${label('answer', index)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', 4));
    await app.settled();
    const lines = app.everyLine();
    expectWaitLineBefore(lines, RESPONDING, label('answer', 1), label('answer', 4));
    const promptAt = lineIndexes(lines, `> ${QUESTION}`)[0] ?? Number.POSITIVE_INFINITY;
    const waiting = exactly(lines, WAITING_FOR_MODEL);
    expect(waiting, dumpOf(lines)).toHaveLength(1);
    expect(promptAt, dumpOf(lines)).toBeLessThan(waiting[0] ?? -1);
    expect(waiting[0] ?? Number.POSITIVE_INFINITY, dumpOf(lines)).toBeLessThan(exactly(lines, RESPONDING)[0] ?? -1);
  });

  it('a first delta without a final row: responding is above the first answer row live, and after a width change transient wait lines are omitted', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    await delta(app, 'm1', 'answer row 01 ');
    await delta(app, 'm1', 'continues\n\n');
    for (let index = 2; index <= 3; index += 1) await delta(app, 'm1', `${label('answer', index)}\n\n`);
    await inBuffer(app, label('answer', 3));
    await app.settled();
    expectWaitLineBefore(app.everyLine(), RESPONDING, label('answer', 1), label('answer', 3));
    await reprinted(app);
    for (let index = 4; index <= 5; index += 1) await delta(app, 'm1', `${label('answer', index)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', 5));
    await app.settled();
    const after = app.everyLine();
    expect(noWaitLines(after), dumpOf(after)).toEqual([]);
    for (let index = 1; index <= 5; index += 1) expect(lineIndexes(after, label('answer', index)), dumpOf(after)).toHaveLength(1);
  });

  it('a tool: running Bash: npm test is above the tool output live, and after a width change no transient wait lines remain', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    await emit(app, { type: 'model.requested', attempt: 0, digest: 'd' });
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'c1', idemKey: 'k' });
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: TOOL_OUTPUT });
    for (let index = 1; index <= 2; index += 1) await delta(app, 'm1', `${label('answer', index)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', 2));
    await app.settled();
    expectWaitLineBefore(app.everyLine(), RUNNING_TOOL, TOOL_OUTPUT, label('answer', 2));
    expectWaitLineBefore(app.everyLine(), RESPONDING, label('answer', 1), label('answer', 2));
    await reprinted(app);
    const after = app.everyLine();
    expect(noWaitLines(after), dumpOf(after)).toEqual([]);
    expect(lineIndexes(after, '✓ Bash: npm test'), dumpOf(after)).toHaveLength(1);
    expect(lineIndexes(after, TOOL_OUTPUT), dumpOf(after)).toHaveLength(1);
    expect(lineIndexes(after, label('answer', 2)), dumpOf(after)).toHaveLength(1);
  });

  it('a tool with permission wait and parallel tools: no spurious wait line after ✓ on live or after size change', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} });
    await emit(app, { type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'asks', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }], shown: { title: 'approval', input: {} } });
    await app.type('', (lines) => lines.some((line) => line.includes('Allow once')), 'approval shown');
    await emit(app, { type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1' });
    await emit(app, { type: 'run.status', from: 'WAITING_HUMAN', to: 'QUEUED' });
    await emit(app, { type: 'run.status', from: 'QUEUED', to: 'RUNNING' });
    await emit(app, { type: 'tool.started', callId: 'c1', idemKey: 'k1' });
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: TOOL_OUTPUT });
    await emit(app, { type: 'tool.call', callId: 'c2', providerCallId: 'p2', name: 'Bash', kind: 'execute', title: 'Bash: second', rawInput: {} });
    await emit(app, { type: 'tool.call', callId: 'c3', providerCallId: 'p3', name: 'Bash', kind: 'execute', title: 'Bash: third', rawInput: {} });
    await emit(app, { type: 'tool.completed', callId: 'c2', status: 'completed', output: 'second out' });
    await emit(app, { type: 'tool.completed', callId: 'c3', status: 'completed', output: 'third out' });
    await delta(app, 'm1', `${label('answer', 1)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', 1));
    await app.settled();
    const live = app.everyLine();
    expect(exactly(live, WAITING_FOR_MODEL), dumpOf(live)).toHaveLength(1);
    expect(exactly(live, RUNNING_TOOL), dumpOf(live)).toHaveLength(2);
    expect(lineIndexes(live, `> ${QUESTION}`)[0] ?? Number.POSITIVE_INFINITY, dumpOf(live)).toBeLessThan(exactly(live, WAITING_FOR_MODEL)[0] ?? -1);
    await reprinted(app);
    const after = app.everyLine();
    expect(noWaitLines(after), dumpOf(after)).toEqual([]);
    expect(lineIndexes(after, '✓ Bash: npm test'), dumpOf(after)).toHaveLength(1);
    expect(lineIndexes(after, '✓ Bash: second'), dumpOf(after)).toHaveLength(1);
    expect(lineIndexes(after, '✓ Bash: third'), dumpOf(after)).toHaveLength(1);
    expect(lineIndexes(after, label('answer', 1)), dumpOf(after)).toHaveLength(1);
  });

  it('a subagent wait waking to QUEUED does not emit a spurious waiting for the model before ✓ sub task', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Agent', kind: 'other', title: 'sub task', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'c1', idemKey: 'k1' });
    await emit(app, { type: 'tool.waiting', callId: 'c1', awaits: { kind: 'run', runId: 'child-1', sessionId: 's2', agent: 'general-purpose' } });
    await emit(app, { type: 'run.status', from: 'RUNNING', to: 'WAITING_TOOL' });
    await emit(app, { type: 'run.status', from: 'WAITING_TOOL', to: 'QUEUED' });
    await emit(app, { type: 'run.status', from: 'QUEUED', to: 'RUNNING' });
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'subagent done' });
    await emit(app, { type: 'model.requested', attempt: 1, digest: 'd2' });
    await delta(app, 'm1', `${label('answer', 1)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', 1));
    await app.settled();
    const live = app.everyLine();
    const waits = exactly(live, WAITING_FOR_MODEL);
    const completedAt = lineIndexes(live, '✓ sub task')[0] ?? -1;
    expect(completedAt, dumpOf(live)).toBeGreaterThanOrEqual(0);
    expect(waits, dumpOf(live)).toHaveLength(2);
    expect(lineIndexes(live, `> ${QUESTION}`)[0] ?? Number.POSITIVE_INFINITY, dumpOf(live)).toBeLessThan(waits[0] ?? -1);
    expect(waits[0] ?? Number.POSITIVE_INFINITY, dumpOf(live)).toBeLessThan(completedAt);
    expect(waits[1] ?? -1, dumpOf(live)).toBeGreaterThan(completedAt);
  });
});
