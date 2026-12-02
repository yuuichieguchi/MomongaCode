import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { runView } from '../fake-backend.ts';
import { FRAME_BOUND_MS, KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { inputRowsCap } from '../../src/tui/screen/layout.ts';
import { SWITCH_CHUNK_ROWS } from '../../src/tui/screen/constants.ts';
import type { ModedTerminalApp } from './terminal-app.tsx';
import {
  CARD_ROWS_ADDED,
  SMALL,
  EARLIER,
  KITTY_ESCAPE,
  ask,
  begin,
  countsOf,
  delta,
  emit,
  expectOnceInOrder,
  finish,
  firstViolations,
  historyOf,
  inBuffer,
  label,
  labels,
  lineIndexes,
  onScreen,
  paragraphs,
  repeatedLabels,
  shown,
  streamRows,
  writtenAfter,
} from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const TALL = { columns: 40, rows: 24 } as const;
const ALLOW = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
const REJECT = { optionId: 'o3', name: 'Reject once', kind: 'reject_once' };

const expectNoViolation = (watched: Awaited<ReturnType<typeof begin>>['watched']): void => {
  expect(firstViolations(watched)).toEqual([]);
};

const toolCall = (app: ModedTerminalApp, callId: string, title: string): Promise<void> =>
  emit(app, { type: 'tool.call', callId, providerCallId: callId, name: 'Bash', kind: 'execute', title, rawInput: { command: title } });

const toolStarted = (app: ModedTerminalApp, callId: string): Promise<void> => emit(app, { type: 'tool.started', callId, idemKey: `k-${callId}` });

const toolCompleted = (app: ModedTerminalApp, callId: string, output: string): Promise<void> => emit(app, { type: 'tool.completed', callId, status: 'completed', output });

const planOf = (count: number): Record<string, unknown> => ({ type: 'plan.updated', entries: labels('plan', 1, count).map((content) => ({ content, priority: 'medium', status: 'pending' })) });

describe('the frame watcher', () => {
  const box = ['╭──────╮', '│ >    │', '╰──────╯', 'mode: manual'];

  it('reports a tool row printed twice even with the waiting row naming it', () => {
    const lines = ['· tool row 01 write', '· tool row 01 write', '⠋ running tool row 01 write 3s', ...box];
    expect(repeatedLabels(lines)).toEqual([['tool row 01', 2]]);
  });

  it('does not count the waiting row above the input box, spinner or static mark', () => {
    expect(repeatedLabels(['answer row 09', '· tool row 01 write', '⠋ running tool row 01 write 3s…', ...box])).toEqual([]);
    expect(repeatedLabels(['⠋ tool row 08 · 0s', '• running tool row 08 +7 2s · …', ...box])).toEqual([]);
  });

  it('does not count the bordered lines of a panel at the bottom that names the tool', () => {
    const panel = ['╭──────╮', '│ Permission requested: tool row 01 │', '│ write │', '│ › 1. Allow once │', 'mode: manual'];
    expect(repeatedLabels(['answer row 11 open', '! tool row 01 write', ...panel])).toEqual([]);
    expect(repeatedLabels(['! tool row 01 write', '! tool row 01 write', ...panel])).toEqual([['tool row 01', 2]]);
  });

  it('counts a row above the input box that is not a waiting row', () => {
    expect(repeatedLabels(['answer row 09', 'answer row 09', ...box])).toEqual([['answer row 09', 2]]);
    expect(repeatedLabels(['tool row 02', '⠋ tool row 02 · 0s', 'answer row 01', ...box])).toEqual([['tool row 02', 2]]);
  });
});

describe('an answer that streams in scrollback mode (cases 1, 2, 3)', () => {
  it('case 1 (guard, passes today): an answer that fits the screen is in the buffer once, in order, and the redrawn region never reaches the cursor line', async () => {
    const { app, watched } = await begin({ size: TALL });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 2);
    await finish(app);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 2)]);
    expectNoViolation(watched);
  });

  it('case 2: while a plain-text answer longer than the screen streams, its final rows are in the history once each, the unfinished end is drawn at the bottom, and no frame is taller than rows − 1', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 14);
    await delta(app, 'm1', 'answer row 15 is still');
    await shown(app, 'answer row 15 is still');
    const lines = app.everyLine();
    expectOnceInOrder(lines, [`> ${QUESTION}`, ...labels('answer', 1, 14)]);
    expect(lineIndexes(historyOf(app), label('answer', 1))).toHaveLength(1);
    const screen = app.screen();
    const unfinished = lineIndexes(screen, 'answer row 15 is still')[0] ?? -1;
    const input = lineIndexes(screen, 'Ask anything')[0] ?? -1;
    expect(unfinished).toBeGreaterThanOrEqual(0);
    expect(input).toBeGreaterThan(unfinished);
    expect(screen.slice(unfinished, input).some((line) => line.includes('esc to cancel'))).toBe(true);
    expectNoViolation(watched);
  });

  it('case 3: when that answer ends, only its last rows are written; no row already in the history is written again', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 14);
    await delta(app, 'm1', 'answer row 15');
    await inBuffer(app, 'answer row 15');
    const endAt = app.bytes().length;
    await finish(app);
    expect(writtenAfter(app, endAt, labels('answer', 1, 13))).toEqual([]);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 15)]);
    expectNoViolation(watched);
  });
});

describe('what is held at the bottom until it is complete (cases 4, 5, 6)', () => {
  it('case 4: a code block longer than the screen shows `… N earlier lines` and its last rows, none of it is in the history before the fence closes, and it is printed whole, once, when it closes', async () => {
    const { app, watched } = await begin({ size: { columns: SMALL.columns, rows: SMALL.rows + CARD_ROWS_ADDED } });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 2);
    const code = labels('code', 1, 30).map((text) => `const ${text.replaceAll(' ', '_')} = 1;`);
    await delta(app, 'm1', `\`\`\`ts\n${code.join('\n')}\n`);
    const open = await shown(app, 'code_row_30');
    expect(open.some((line) => EARLIER.test(line))).toBe(true);
    expect(countsOf(app.everyLine(), ['code_row_01', 'code_row_05'])).toEqual([0, 0]);
    expect(countsOf(historyOf(app), labels('answer', 1, 2))).toEqual([1, 1]);
    const closeAt = app.bytes().length;
    await delta(app, 'm1', '```\n\nanswer row 03 after\n\n');
    await inBuffer(app, 'answer row 03 after');
    await finish(app);
    expect(app.bytes().split('code_row_05').length - 1).toBe(1);
    expect(app.bytes().slice(closeAt).includes('code_row_05')).toBe(true);
    expectOnceInOrder(app.everyLine(), [...labels('answer', 1, 2), ...code.map((line) => line.slice(6, 17)), 'answer row 03 after']);
    expectNoViolation(watched);
  });

  it('case 5: a table longer than the screen shows `… N earlier lines` and its last rows, and is printed whole, once, when the line after it is complete', async () => {
    const { app, watched } = await begin({ size: { columns: SMALL.columns, rows: SMALL.rows + CARD_ROWS_ADDED } });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 2);
    const cells = labels('cell', 1, 30);
    await delta(app, 'm1', `| name | value |\n|---|---|\n${cells.map((text) => `| ${text} | x |`).join('\n')}\n`);
    const open = await shown(app, 'cell row 30');
    expect(open.some((line) => EARLIER.test(line))).toBe(true);
    expect(countsOf(app.everyLine(), ['cell row 01', 'cell row 05'])).toEqual([0, 0]);
    await delta(app, 'm1', '\nanswer row 03 after\n\n');
    await inBuffer(app, 'answer row 03 after');
    await finish(app);
    expect(app.bytes().split('cell row 05').length - 1).toBe(1);
    expectOnceInOrder(app.everyLine(), [...labels('answer', 1, 2), ...cells, 'answer row 03 after']);
    expectNoViolation(watched);
  });

  it('case 6: a paragraph with no line break longer than the screen shows `… N earlier lines` and its last rows, and is printed whole when its line is complete', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    const words = labels('word', 1, 60);
    await delta(app, 'm1', words.join(' '));
    const open = await shown(app, 'word row 60');
    expect(open.some((line) => EARLIER.test(line))).toBe(true);
    expect(countsOf(app.everyLine(), ['word row 01'])).toEqual([0]);
    await delta(app, 'm1', '\n\nanswer row 01 after\n\n');
    await inBuffer(app, 'answer row 01 after');
    await finish(app);
    expectOnceInOrder(app.everyLine(), [...words, 'answer row 01 after']);
    expectNoViolation(watched);
  });
});

describe('an answer that closes early (case 7)', () => {
  it('case 7: stopped with Esc mid-answer, what was printed stays, the rest is printed once, an open code block too, then the run ends', async () => {
    const { app, watched } = await begin({ size: { columns: SMALL.columns, rows: SMALL.rows + CARD_ROWS_ADDED } });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 12);
    await delta(app, 'm1', '```\nconst code_row_01 = 1;\nconst code_row_02 = 2;\n');
    await inBuffer(app, 'code_row_02');
    const stopAt = app.bytes().length;
    await app.type(KITTY_ESCAPE, () => true, 'Esc is pressed');
    await pollUntil(async () => app.backend.calls.includes('cancel:run-1'), { description: 'the run is cancelled', boundMs: FRAME_BOUND_MS });
    await finish(app, runView({ status: 'CANCELLED' }));
    expect(writtenAfter(app, stopAt, labels('answer', 1, 10))).toEqual([]);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 12), 'code_row_01', 'code_row_02']);
    expectNoViolation(watched);
  });

  it('case 7: a run that fails mid-answer leaves what was printed and prints the rest once', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 12);
    await delta(app, 'm1', 'answer row 13 cut');
    await inBuffer(app, 'answer row 13 cut');
    const failAt = app.bytes().length;
    await finish(app, runView({ status: 'FAILED', error: { code: 'model_error', message: 'the model failed' } as never }));
    expect(writtenAfter(app, failAt, labels('answer', 1, 10))).toEqual([]);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 12), 'answer row 13 cut']);
    expectNoViolation(watched);
  });
});

describe('a late link reference definition (case 10)', () => {
  it('case 10: rows printed before the definition keep `[x]` as printed, rows after it show the link, and nothing is cleared', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    for (let index = 1; index <= 12; index += 1) {
      await delta(app, 'm1', `see [x] ${label('answer', index)}\n\n`);
      await inBuffer(app, label('answer', index));
    }
    const definedAt = app.bytes().length;
    await delta(app, 'm1', '[x]: https://e.x/x\n\n[x] answer row 13\n\n');
    await inBuffer(app, 'answer row 13');
    await finish(app);
    const lines = app.everyLine();
    expect(lines.filter((line) => line.includes('answer row 01'))).toEqual(['see [x] answer row 01']);
    expect(lines.filter((line) => line.includes('answer row 12'))).toEqual(['see [x] answer row 12']);
    expect(lines.filter((line) => line.includes('answer row 13'))).toEqual(['x (https://e.x/x) answer row 13']);
    expect(app.bytes().slice(definedAt).includes('https://e.x/x')).toBe(true);
    expect(app.bytes().includes('\u001b[3J')).toBe(false);
    expectNoViolation(watched);
  });
});

describe('an answer streaming beside other live entries (cases 11, 12, 13, 14, 15)', () => {
  it('case 11: with a plan shown, the answer\'s final rows go to the history and the screen shows its unfinished end, the plan, the waiting row and the input box in that order; nothing jumps when it ends', async () => {
    const { app, watched } = await begin({ size: { columns: 40, rows: 16 } });
    await ask(app, QUESTION);
    await emit(app, planOf(2));
    await inBuffer(app, 'plan row 02');
    await streamRows(app, 'm1', 'answer', 1, 10);
    await delta(app, 'm1', 'answer row 11 open');
    const screen = await shown(app, 'answer row 11 open');
    const order = ['answer row 11 open', 'plan row 01', 'plan row 02', 'esc to cancel', 'Ask anything'].map((text) => lineIndexes(screen, text)[0] ?? -1);
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    const settledRows = labels('answer', 1, 10);
    const buffer = app.everyLine();
    const onTheScreen = app.screen();
    const history = historyOf(app);
    expect(countsOf(buffer, settledRows)).toEqual(settledRows.map(() => 1));
    const openAt = lineIndexes(buffer, 'answer row 11 open')[0] ?? -1;
    expect(settledRows.filter((text) => (lineIndexes(buffer, text)[0] ?? Infinity) >= openAt)).toEqual([]);
    const aboveTheScreen = settledRows.filter((text) => !onScreen(onTheScreen, text));
    expect(aboveTheScreen.length).toBeGreaterThan(0);
    expect(countsOf(history, aboveTheScreen)).toEqual(aboveTheScreen.map(() => 1));
    const endAt = app.bytes().length;
    await delta(app, 'm1', '\n\n');
    await finish(app);
    expect(writtenAfter(app, endAt, settledRows)).toEqual([]);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 10), 'answer row 11 open', 'plan row 01', 'plan row 02']);
    expectNoViolation(watched);
  });

  it('case 12: an earlier tool that ends while the answer below it is partly in the history is printed after the answer, and the answer\'s rows are not split', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await toolCall(app, 'c1', 'tool row 01 ls');
    await toolStarted(app, 'c1');
    await streamRows(app, 'm1', 'answer', 1, 8);
    await toolCompleted(app, 'c1', 'alpha.ts');
    await streamRows(app, 'm1', 'answer', 9, 12);
    expect(countsOf(historyOf(app), ['tool row 01 ls'])).toEqual([0]);
    await finish(app);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 12), 'tool row 01 ls']);
    expectNoViolation(watched);
  });

  it('case 13: a plan longer than the screen shows `… N earlier lines` and its last entries, and is printed whole once the run ends', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await emit(app, planOf(20));
    const screen = await shown(app, 'plan row 20');
    expect(screen.some((line) => EARLIER.test(line))).toBe(true);
    await finish(app);
    expectOnceInOrder(app.everyLine(), labels('plan', 1, 20));
    expectNoViolation(watched);
  });

  it('case 14: more running tools than fit show `… N earlier lines` and the newest tools, and each is printed once when it ends', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    for (let index = 1; index <= 8; index += 1) {
      await toolCall(app, `c${index}`, label('tool', index));
      await toolStarted(app, `c${index}`);
    }
    const screen = await shown(app, 'tool row 08');
    expect(screen.some((line) => EARLIER.test(line))).toBe(true);
    for (let index = 1; index <= 8; index += 1) await toolCompleted(app, `c${index}`, `out ${index}`);
    await finish(app);
    expectOnceInOrder(app.everyLine(), labels('tool', 1, 8));
    expectNoViolation(watched);
  });

  it('case 15: a settled entry longer than the screen is not drawn in the redrawn region before it is printed (no cut view), is never on the screen twice, and is printed whole once', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    const from = app.bytes().length;
    await emit(app, { type: 'notice', level: 'warning', message: labels('note', 1, 30).join('\n') });
    await inBuffer(app, 'note row 30');
    expect(/… \d+ earlier lines/.test(app.bytes().slice(from))).toBe(false);
    await finish(app);
    expectOnceInOrder(app.everyLine(), labels('note', 1, 30));
    expectNoViolation(watched);
  });
});

describe('more than one chunk through the real renderer (section 4 item 7)', () => {
  it('a notice of more than two chunks of rows is printed whole, each row once and in order, no write holding more than one chunk', async () => {
    const writes: string[] = [];
    const { app, watched } = await begin({ ports: { onWrite: (text) => void writes.push(text) } });
    const total = 2 * SWITCH_CHUNK_ROWS + 50;
    const longRow = (index: number): string => `long ${String(index).padStart(3, '0')}`;
    const rows = Array.from({ length: total }, (_, offset) => longRow(offset + 1));
    await ask(app, QUESTION);
    const from = writes.length;
    await emit(app, { type: 'notice', level: 'warning', message: rows.join('\n') });
    await inBuffer(app, longRow(total));
    await finish(app);
    expectOnceInOrder(app.everyLine(), rows);
    const perWrite = writes.slice(from).map((text) => stripVTControlCharacters(text).match(/long \d{3}/g)?.length ?? 0).filter((count) => count > 0);
    expect(perWrite.length).toBeGreaterThanOrEqual(Math.ceil(total / SWITCH_CHUNK_ROWS));
    expect(perWrite.filter((count) => count > SWITCH_CHUNK_ROWS)).toEqual([]);
    expect(perWrite.reduce((sum, count) => sum + count, 0)).toBe(total);
    expectNoViolation(watched);
  });
});

describe('the other regions keep fullscreen mode\'s limits (cases 17, 18)', () => {
  it('case 17: a draft longer than the input box\'s limit scrolls inside a box of fullscreen mode\'s height and is never in the history', async () => {
    const { app, watched } = await begin();
    await app.type(labels('draft', 1, 12).join(KEYS.shiftEnter), (lines) => onScreen(lines, 'draft row 12'), 'the draft is typed');
    await app.settled();
    const screen = app.screen();
    const boxRows = screen.filter((line) => line.includes('draft row')).length;
    expect(boxRows).toBeLessThanOrEqual(inputRowsCap(screen.length - 1));
    expect(countsOf(app.everyLine(), ['draft row 01'])).toEqual([0]);
    expectNoViolation(watched);
  });

  it('case 18: a permission question shown while live rows exist is limited, at least one live row stays above it, answering it works, and nothing is printed twice', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 10);
    await delta(app, 'm1', 'answer row 11 open');
    await inBuffer(app, 'answer row 11 open');
    await toolCall(app, 'c1', 'tool row 01 write');
    await emit(app, { type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'commands require approval', options: [ALLOW, REJECT], shown: { title: 'approval', input: {} } });
    const screen = await shown(app, 'Allow once');
    expect(onScreen(screen, 'answer row 11 open')).toBe(true);
    await app.type('1', () => true, 'the question is answered');
    await pollUntil(async () => app.backend.calls.some((call) => call.startsWith('approve:')), { description: 'the approval is sent', boundMs: FRAME_BOUND_MS });
    await finish(app);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 10), 'answer row 11 open']);
    expectNoViolation(watched);
  });
});

describe('an entry added while an answer streams (case 33)', () => {
  it('case 33: a notice that arrives mid-answer is drawn under the unfinished end at once, the answer goes on, and all its rows and the notice are in the buffer once, the answer not split', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 8);
    await delta(app, 'm1', 'answer row 09 open');
    await inBuffer(app, 'answer row 09 open');
    await emit(app, { type: 'notice', level: 'info', message: 'note row 01 arrived' });
    const screen = await shown(app, 'note row 01 arrived');
    expect(lineIndexes(screen, 'note row 01 arrived')[0] ?? -1).toBeGreaterThan(lineIndexes(screen, 'answer row 09 open')[0] ?? 99);
    await delta(app, 'm1', ' and done\n\n');
    await streamRows(app, 'm1', 'answer', 10, 12);
    await finish(app);
    expectOnceInOrder(app.everyLine(), [...labels('answer', 1, 8), 'answer row 09 open and done', ...labels('answer', 10, 12), 'note row 01 arrived']);
    expectNoViolation(watched);
  });

  it('case 33: a slash command that prints a line mid-answer does not end the answer; its later rows reach the history and the line follows them', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 8);
    await app.type('/tui scrollback', (lines) => onScreen(lines, '/tui scrollback'), 'the command is typed');
    await app.type(KEYS.enter, () => true, 'the command is run');
    await inBuffer(app, 'screen: scrollback');
    await streamRows(app, 'm1', 'answer', 9, 12);
    await finish(app);
    expectOnceInOrder(app.everyLine(), [...labels('answer', 1, 12), 'screen: scrollback']);
    expectNoViolation(watched);
  });

  it('case 33: a message the person sends mid-answer does not end the answer; its later rows reach the history and the message follows them', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 8);
    await emit(app, { type: 'user.message', text: 'note row 01 steer', source: 'steer' });
    await inBuffer(app, 'note row 01 steer');
    await streamRows(app, 'm1', 'answer', 9, 12);
    await finish(app);
    expectOnceInOrder(app.everyLine(), [...labels('answer', 1, 12), 'note row 01 steer']);
    expectNoViolation(watched);
  });

  it('case 33: when no row of the answer was printed yet, the notice is printed first and the whole answer after it, once', async () => {
    const { app, watched } = await begin({ size: TALL });
    await ask(app, QUESTION);
    await delta(app, 'm1', 'answer row 01 open');
    await inBuffer(app, 'answer row 01 open');
    await emit(app, { type: 'notice', level: 'info', message: 'note row 01 arrived' });
    await inBuffer(app, 'note row 01 arrived');
    await delta(app, 'm1', '\n\n');
    await streamRows(app, 'm1', 'answer', 2, 4);
    await finish(app);
    expectOnceInOrder(app.everyLine(), ['note row 01 arrived', 'answer row 01 open', ...labels('answer', 2, 4)]);
    expectNoViolation(watched);
  });
});

describe('start and the open thought (cases 19, 34)', () => {
  it('case 19 (guard): an open thought in scrollback mode keeps its own window with `… N earlier lines` while the answer has not started', async () => {
    const { app } = await begin();
    await ask(app, QUESTION);
    await emit(app, { type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: labels('thought', 1, 20).join('\n') });
    const screen = await shown(app, 'thought row 20');
    expect(screen.some((line) => EARLIER.test(line))).toBe(true);
    expect(countsOf(app.everyLine(), ['thought row 01'])).toEqual([0]);
  });

  it('case 34 (guard): the launch writes no clear of the terminal\'s history and prints the start screen once', async () => {
    const { app } = await begin({ size: TALL });
    expect(app.bytes().includes('\u001b[3J')).toBe(false);
    expect(countsOf(app.everyLine(), ['MomongaCode v1.2.3'])).toEqual([1]);
  });
});
