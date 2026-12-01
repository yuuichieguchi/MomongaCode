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

describe('in the screen-reader display the wait line of a phase is printed before the first entry of that phase', () => {
  it('a first delta that holds a final row: responding is above the first answer row, once, and not below the last answer row when the run ends', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    for (let index = 1; index <= 4; index += 1) await delta(app, 'm1', `${label('answer', index)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', 4));
    await app.settled();
    const lines = app.everyLine();
    expectWaitLineBefore(lines, RESPONDING, label('answer', 1), label('answer', 4));
    const waiting = exactly(lines, WAITING_FOR_MODEL);
    expect(waiting, dumpOf(lines)).toHaveLength(1);
    expect(waiting[0] ?? Number.POSITIVE_INFINITY, dumpOf(lines)).toBeLessThan(exactly(lines, RESPONDING)[0] ?? -1);
  });

  it('a first delta without a final row: responding is above the first answer row before and after a width change, once, and not below the last answer row', async () => {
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
    expectWaitLineBefore(app.everyLine(), RESPONDING, label('answer', 1), label('answer', 5));
  });

  it('a tool: running Bash: npm test is above the tool output and the answer, once, at first print and after a width change', async () => {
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
    expectWaitLineBefore(app.everyLine(), RUNNING_TOOL, TOOL_OUTPUT, label('answer', 2));
    expectWaitLineBefore(app.everyLine(), RESPONDING, label('answer', 1), label('answer', 2));
  });
});
