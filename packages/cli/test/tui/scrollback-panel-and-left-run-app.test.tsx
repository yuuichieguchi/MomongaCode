import { describe, expect, it, vi } from 'vitest';
import type { RunView } from '../../src/client/views.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { EARLIER, KITTY_ESCAPE, ask, begin, countsOf, delta, emit, expectOnceInOrder, firstViolations, inBuffer, labels, onScreen, shown, streamRows } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const TALL = { columns: 60, rows: 24 } as const;
const CTRL_O = '\u000f';
const FOLLOW_LOST = 'note row 90 the daemon went away';
const HELP_LAST_ROW = 'ctrl+z  suspend';

type Follow = ModedTerminalApp['backend']['follow'];

const followThatCanFail = (app: ModedTerminalApp): ((error: Error) => void) => {
  const original: Follow = app.backend.follow;
  let fail: ((error: Error) => void) | undefined;
  const failing: Follow = (runId, handlers) =>
    new Promise<RunView>((resolve, reject) => {
      fail = reject;
      original(runId, handlers).then(resolve, reject);
    });
  Object.assign(app.backend, { follow: failing });
  return (error) => {
    if (fail === undefined) throw new Error('no run is being followed');
    fail(error);
  };
};

const outputLines = (count: number): string => Array.from({ length: count }, (_, index) => `out ${index}`).join('\n');

const runWithLongToolAndSubagents = async () => {
  const started = await begin({ size: TALL });
  const { app } = started;
  await ask(app, QUESTION);
  await streamRows(app, 'm1', 'answer', 1, 3);
  await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Bash', kind: 'execute', title: 'Bash seq', rawInput: { command: 'seq' } });
  await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: outputLines(60) });
  await shown(app, 'out 59');
  for (const index of [1, 2, 3]) app.backend.following().onChildStarted('helper', `child-${index}`, 0, 'scripted-model', undefined);
  const screen = await shown(app, 'and 2 more');
  expect(onScreen(screen, 'enter: steer after the next tool call')).toBe(true);
  expect(firstViolations(started.watched)).toEqual([]);
  return started;
};

describe('a panel-like view in the input slot in scrollback mode (S1, S4)', () => {
  it('the tool view opened on a long output, with the busy hint as a second footer row and three subagents, is never drawn taller than rows − 1 and no conversation row is in the buffer twice', async () => {
    const { app, watched } = await runWithLongToolAndSubagents();
    await app.type(CTRL_O, (lines) => onScreen(lines, 'esc to return'), 'the tool view is open');
    await app.type('', () => true, 'the tool view is drawn');
    expect(firstViolations(watched)).toEqual([]);
    expect(countsOf(app.everyLine(), labels('answer', 1, 3))).toEqual([1, 1, 1]);
  });

  it('the inspector opened with ctrl+x i in the same state is never drawn taller than rows − 1 and no conversation row is in the buffer twice', async () => {
    const { app, watched } = await runWithLongToolAndSubagents();
    await app.type(KEYS.ctrlX, () => true, 'the chord starts');
    await app.type('i', (lines) => onScreen(lines, 'AGENT INSPECTOR'), 'the inspector is open');
    await app.type('', () => true, 'the inspector is drawn');
    expect(firstViolations(watched)).toEqual([]);
    expect(countsOf(app.everyLine(), labels('answer', 1, 3))).toEqual([1, 1, 1]);
    await app.type(KITTY_ESCAPE, (lines) => !onScreen(lines, 'AGENT INSPECTOR'), 'the inspector is closed');
  });
});

describe('an answer open when following the run fails (S9)', () => {
  it('ends the answer: its unfinished row and the error are printed once each after its rows, and a later slash command\'s output is printed to the history, not held under it', async () => {
    const { app, watched } = await begin();
    const fail = followThatCanFail(app);
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 12);
    await delta(app, 'm1', 'answer row 13 open');
    await inBuffer(app, 'answer row 13 open');
    fail(new Error(FOLLOW_LOST));
    await shown(app, FOLLOW_LOST);
    await app.type('/tui scrollback', (lines) => onScreen(lines, '/tui scrollback'), 'the command is typed');
    await app.type(KEYS.enter, () => true, 'the command is run');
    await inBuffer(app, 'screen: scrollback');
    await app.type('/help', (lines) => onScreen(lines, '/help'), 'the help command is typed');
    await app.type(KEYS.enter, () => true, 'the help command is chosen');
    await app.type(KEYS.enter, () => true, 'the help command is run');
    await shown(app, HELP_LAST_ROW);
    await inBuffer(app, 'answer row 12');
    expect(app.screen().filter((line) => EARLIER.test(line))).toEqual([]);
    await inBuffer(app, FOLLOW_LOST);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 12), 'answer row 13 open', FOLLOW_LOST, 'screen: scrollback', HELP_LAST_ROW]);
    expect(firstViolations(watched)).toEqual([]);
  });
});
