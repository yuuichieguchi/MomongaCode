import { describe, expect, it, vi } from 'vitest';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { pollUntil } from '@momonga/testkit';
import { FRAME_BOUND_MS, KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { realTuiPort } from './settings-screen-harness.tsx';
import { CARD_ROWS_ADDED, ask, begin, expectOnceInOrder, finish, historyOf, inBuffer, label, labels, lineIndexes, onScreen, shown, streamRows } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const SIZE = { columns: 60, rows: 12 + CARD_ROWS_ADDED } as const;
const CHILD_TITLE = 'Bash: npm test';
const CHILD_ROW = `reviewer: ${CHILD_TITLE}`;
const SESSION_ID = 'eeeeeeee55555555';
const RUN_ID = 'run-1';
const BEFORE_CALL = 6;
const LAST_ROW = 8;

const childFrame = (event: Record<string, unknown>) => runFrame({ runId: 'child-1', ...event });
const CHILD_CALL = { type: 'tool.call', callId: 'tc1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: CHILD_TITLE, rawInput: {} } as const;
const dumpOf = (lines: readonly string[]): string => lines.map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n');

const subagentCalls = async (app: ModedTerminalApp, runsTool: boolean, reader = false): Promise<void> => {
  const follow = app.backend.following();
  follow.onChildStarted('reviewer', 'child-1', 0, 'scripted-model', undefined);
  follow.onChildEvent(childFrame({ type: 'user.message', text: 'review it' }), 'reviewer');
  follow.onChildEvent(childFrame(CHILD_CALL), 'reviewer');
  if (runsTool) {
    follow.onChildEvent(childFrame({ type: 'tool.started', callId: 'tc1', idemKey: 'k1' }), 'reviewer');
    follow.onChildEvent(childFrame({ type: 'tool.completed', callId: 'tc1', status: 'completed', output: 'tests passed' }), 'reviewer');
  }
  if (reader) await app.type('', () => true, 'the subagent events are folded');
  else await shown(app, CHILD_TITLE);
};

const expectAnswerWholeThenTool = (lines: readonly string[]): void => {
  const dump = dumpOf(lines);
  expect(lineIndexes(lines, CHILD_ROW).length, dump).toBe(1);
  const rows = labels('answer', 1, LAST_ROW);
  expect(rows.map((row) => lineIndexes(lines, row).length), dump).toEqual(rows.map(() => 1));
  expectOnceInOrder(lines, [`> ${QUESTION}`, ...rows]);
  expect(lineIndexes(lines, CHILD_ROW)[0], dump).toBeGreaterThan(lineIndexes(lines, label('answer', LAST_ROW))[0] ?? Infinity);
};

const answerRowInHistory = async (app: ModedTerminalApp): Promise<void> => {
  const inHistory = (): boolean => historyOf(app).some((line) => line.includes(label('answer', 1)));
  await pollUntil(async () => {
    await app.type('', () => true, 'the writes are applied');
    return inHistory();
  }, { description: 'answer row 01 is in the history', boundMs: FRAME_BOUND_MS }).catch(() => undefined);
  expect(inHistory(), dumpOf(app.everyLine())).toBe(true);
};

const midAnswer = async (app: ModedTerminalApp, runsTool: boolean, reader: boolean): Promise<void> => {
  await ask(app, QUESTION);
  await streamRows(app, 'x', 'answer', 1, BEFORE_CALL);
  await subagentCalls(app, runsTool, reader);
  await streamRows(app, 'x', 'answer', BEFORE_CALL + 1, LAST_ROW);
  await finish(app);
};

describe("a subagent's tool call while the main answer streams ends nothing of it (S9)", () => {
  it.each([false, true])('scrollback (the subagent tool also runs: %s): every row of the answer are in the buffer once each and in order, the subagent row below them', async (runsTool) => {
    const { app } = await begin({ size: SIZE });
    await ask(app, QUESTION);
    await streamRows(app, 'x', 'answer', 1, BEFORE_CALL);
    await answerRowInHistory(app);
    await subagentCalls(app, runsTool);
    await streamRows(app, 'x', 'answer', BEFORE_CALL + 1, LAST_ROW);
    await finish(app);
    const lines = app.everyLine();
    expectAnswerWholeThenTool(lines);
    if (runsTool) expect(lines.filter((line) => line.includes(CHILD_ROW)), dumpOf(lines)).toEqual([expect.stringMatching(/^✓ /)]);
  });

  it('fullscreen: the answer shows every row and the subagent row is below it', async () => {
    const { app } = await begin({ size: { columns: 60, rows: 40 }, screen: 'fullscreen' });
    await ask(app, QUESTION);
    await streamRows(app, 'x', 'answer', 1, BEFORE_CALL, 'screen');
    await subagentCalls(app, false);
    await streamRows(app, 'x', 'answer', BEFORE_CALL + 1, LAST_ROW, 'screen');
    const lines = await shown(app, label('answer', LAST_ROW));
    const dump = dumpOf(lines);
    expectOnceInOrder(lines, labels('answer', 1, LAST_ROW));
    expect(lineIndexes(lines, CHILD_ROW)[0], dump).toBeGreaterThan(lineIndexes(lines, label('answer', LAST_ROW))[0] ?? Infinity);
  });

  it('screen reader: every row once and in order, the subagent line below them', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { screenReader: true } });
    const { app } = await begin({ place, size: SIZE, ports: { tuiSettings: await realTuiPort(place) } });
    await midAnswer(app, true, true);
    expectAnswerWholeThenTool(app.everyLine());
  });

  it('a resumed conversation whose run still streams: replayed rows, the subagent backlog, then live rows, all once and in order', async () => {
    const place = freshPlace();
    const events: Record<string, unknown>[] = [
      { type: 'user.message', text: QUESTION },
      ...labels('answer', 1, BEFORE_CALL).map((row) => ({ type: 'agent.message.delta', attempt: 0, itemId: 'x', text: `${row}\n\n` })),
    ];
    const frames: RunEventFrame[] = events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId: RUN_ID, sessionId: SESSION_ID, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));
    const conversation: FakeConversation = { session: { id: SESSION_ID, createdAt: 1 }, firstPrompt: QUESTION, runs: [{ id: RUN_ID, status: 'RUNNING', frames }] };
    const app = await startOnModedTerminal({ ...SIZE, screen: 'scrollback' }, { conversations: [conversation], settingsPlace: { home: place.home, projectDir: place.project } });
    try {
      await app.settled();
      await app.type('/resume eeeeeeee', (lines) => onScreen(lines, '/resume eeeeeeee'), 'the command is typed');
      await app.type(KEYS.enter, () => true, 'the command is sent');
      await inBuffer(app, label('answer', BEFORE_CALL));
      await answerRowInHistory(app);
      await subagentCalls(app, true);
      await streamRows(app, 'x', 'answer', BEFORE_CALL + 1, LAST_ROW);
      await finish(app);
      expectAnswerWholeThenTool(app.everyLine());
    } finally {
      app.close();
    }
  });

  it('a resumed conversation whose replay carries the subagent backlog after row 06: replayed rows, then live rows, all once and in order', async () => {
    const place = freshPlace();
    const events: Record<string, unknown>[] = [
      { type: 'user.message', text: QUESTION },
      ...labels('answer', 1, BEFORE_CALL).map((row) => ({ type: 'agent.message.delta', attempt: 0, itemId: 'x', text: `${row}\n\n` })),
    ];
    const frames: RunEventFrame[] = events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId: RUN_ID, sessionId: SESSION_ID, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));
    const backlog = [
      childFrame({ type: 'user.message', text: 'review it' }),
      childFrame(CHILD_CALL),
      childFrame({ type: 'tool.started', callId: 'tc1', idemKey: 'k1' }),
      childFrame({ type: 'tool.completed', callId: 'tc1', status: 'completed', output: 'tests passed' }),
    ];
    const conversation: FakeConversation = {
      session: { id: SESSION_ID, createdAt: 1 },
      firstPrompt: QUESTION,
      runs: [{ id: RUN_ID, status: 'RUNNING', frames, children: [{ afterFrames: frames.length, agent: 'reviewer', runId: 'child-1', model: 'scripted-model', frames: backlog }] }],
    };
    const app = await startOnModedTerminal({ ...SIZE, screen: 'scrollback' }, { conversations: [conversation], settingsPlace: { home: place.home, projectDir: place.project } });
    try {
      await app.settled();
      await app.type('/resume eeeeeeee', (lines) => onScreen(lines, '/resume eeeeeeee'), 'the command is typed');
      await app.type(KEYS.enter, () => true, 'the command is sent');
      await inBuffer(app, label('answer', BEFORE_CALL));
      await shown(app, CHILD_TITLE);
      await streamRows(app, 'x', 'answer', BEFORE_CALL + 1, LAST_ROW);
      await finish(app);
      expectAnswerWholeThenTool(app.everyLine());
    } finally {
      app.close();
    }
  });
});
