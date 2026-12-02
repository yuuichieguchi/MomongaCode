import { describe, expect, it, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import type { ExternalEditorPort } from '../../src/tui/external-editor.ts';
import type { TuiMovePort, TuiSurface } from '../../src/tui/handover.ts';
import { FRAME_BOUND_MS, KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { TITLE_ROW, realTuiPort } from './settings-screen-harness.tsx';
import {
  CARD_ROWS_ADDED,
  ALT_ENTER,
  ALT_LEAVE,
  HISTORY_ERASE,
  KITTY_ESCAPE,
  SMALL,
  ask,
  begin,
  clearSequence,
  clearsIn,
  countsOf,
  delta,
  emit,
  expectOnceInOrder,
  finish,
  firstViolations,
  inBuffer,
  indexesOf,
  label,
  labels,
  lineIndexes,
  onScreen,
  reprintWaitMs,
  shown,
  streamRows,
  writtenAfter,
} from './scrollback-live-region-support.tsx';
import type { Started } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const NARROW = { columns: 30, rows: 12 } as const;
const CONVERSATION = [`> ${QUESTION}`, ...labels('answer', 1, 8)];

const answered = async (options: Parameters<typeof begin>[0] = {}): Promise<Started> => {
  const started = await begin(options);
  await ask(started.app, QUESTION);
  await streamRows(started.app, 'm1', 'answer', 1, 8);
  await finish(started.app);
  return started;
};

const waitsSince = (app: ModedTerminalApp, from: number) => app.timersSet().filter((timer) => timer.ms === reprintWaitMs() && timer.setAt >= from);

const expectOneReprintAfterItsWait = (app: ModedTerminalApp, from: number): number => {
  const clears = clearsIn(app, from);
  expect(clears).toHaveLength(1);
  const waits = waitsSince(app, from);
  expect(waits.filter((timer) => !timer.cleared)).toHaveLength(1);
  const fired = waits.find((timer) => timer.firedAt !== undefined && !timer.cleared);
  expect(fired?.firedAt).toBeDefined();
  expect(clears[0] ?? -1).toBeGreaterThanOrEqual(fired?.firedAt ?? Number.MAX_SAFE_INTEGER);
  return clears[0] ?? -1;
};

const expectWholeOnce = (app: ModedTerminalApp, texts: readonly string[]): void => {
  const lines = app.everyLine();
  expectOnceInOrder(lines, texts);
  expect(lineIndexes(lines, 'Ask anything')).toHaveLength(1);
  expect(lineIndexes(lines, '◇ manual')).toHaveLength(1);
  expect(lines.filter((line) => /^─+[╮╯]?$/.test(line))).toEqual([]);
};

const resizedAndSettled = async (app: ModedTerminalApp, columns: number, rows: number): Promise<void> => {
  await app.resize(columns, rows);
  await app.settled();
};

describe('a size change prints the conversation again (cases 20 to 24)', () => {
  it('case 20 at real timing: one width change writes nothing of the conversation during the wait, clears screen and history once after the wait\'s timer fired, and leaves the conversation once at the new width with no fragment of the old one', async () => {
    const { app, watched } = await answered();
    const liveBefore = app.screen().slice(lineIndexes(app.screen(), 'Ask anything')[0] ?? 0);
    expect(CONVERSATION.filter((text) => onScreen(liveBefore, text))).toEqual([]);
    const from = app.bytes().length;
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    const clearAt = expectOneReprintAfterItsWait(app, from);
    const handedDuringWait = CONVERSATION.filter((text) => app.bytes().slice(from, clearAt).includes(text) && !onScreen(liveBefore, text));
    expect(handedDuringWait).toEqual([]);
    expectWholeOnce(app, CONVERSATION);
    expect(firstViolations(watched)).toEqual([]);
  });

  it('case 20: the clear is CLEAR_SCREEN_AND_HISTORY exactly, ESC[2J ESC[3J ESC[H', () => {
    expect(clearSequence()).toBe('\u001b[2J\u001b[3J\u001b[H');
    expect(reprintWaitMs()).toBe(120);
  });

  it('case 21: several size changes within the wait make one reprint at the last size, with the wait not restarted; another change after it makes another', async () => {
    const { app } = await answered();
    const hold = app.holdTimers(reprintWaitMs());
    const from = app.bytes().length;
    await app.resize(36, 12);
    await app.resize(32, 11);
    await app.resize(30, 12);
    await pollUntil(async () => hold.held() >= 1, { description: 'the wait ran out and is held', boundMs: FRAME_BOUND_MS });
    expect(clearsIn(app, from)).toEqual([]);
    expect(waitsSince(app, from)).toHaveLength(1);
    hold.release();
    await app.settled();
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, CONVERSATION);
    const again = app.bytes().length;
    await resizedAndSettled(app, 40, 12);
    expect(clearsIn(app, again)).toHaveLength(1);
    expectWholeOnce(app, CONVERSATION);
  });

  it('case 22: a width that changes and changes back within the wait is reprinted all the same', async () => {
    const { app } = await answered();
    const hold = app.holdTimers(reprintWaitMs());
    const from = app.bytes().length;
    await app.resize(NARROW.columns, NARROW.rows);
    await app.resize(SMALL.columns, SMALL.rows);
    await pollUntil(async () => hold.held() >= 1, { description: 'the wait ran out and is held', boundMs: FRAME_BOUND_MS });
    expect(clearsIn(app, from)).toEqual([]);
    hold.release();
    await app.settled();
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, CONVERSATION);
  });

  for (const [name, rows] of [['rows lost', 9], ['rows gained', 16]] as const) {
    it(`case 23: a height-only change (${name}) is reprinted after the wait and leaves no row of the old region`, async () => {
      const { app } = await answered();
      const from = app.bytes().length;
      await resizedAndSettled(app, SMALL.columns, rows);
      expectOneReprintAfterItsWait(app, from);
      expectWholeOnce(app, CONVERSATION);
    });
  }

  it('case 23 / S2.4: a height-only reprint resolves late link reference definitions in earlier printed rows', async () => {
    const { app } = await begin();
    await ask(app, QUESTION);
    await delta(app, 'm1', 'see [x] answer row 01\n\n');
    await inBuffer(app, 'answer row 01');
    await delta(app, 'm1', '[x]: https://e.x/x\n\nanswer row 02\n\n');
    await inBuffer(app, 'answer row 02');
    await finish(app);
    expect(app.everyLine().filter((line) => line.includes('answer row 01'))).toEqual(['see [x] answer row 01']);
    const from = app.bytes().length;
    await resizedAndSettled(app, SMALL.columns, SMALL.rows + 4);
    expectOneReprintAfterItsWait(app, from);
    expect(app.everyLine().filter((line) => line.includes('answer row 01'))).toEqual(['see x (https://e.x/x) answer row 01']);
  });

  it('case 24: a width change while an answer streams reprints the handed rows at the new width with the rest, each once, and the stream goes on', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 10);
    const from = app.bytes().length;
    await app.resize(NARROW.columns, NARROW.rows);
    await pollUntil(async () => clearsIn(app, from).length > 0, { description: 'the reprint started', boundMs: FRAME_BOUND_MS });
    await streamRows(app, 'm1', 'answer', 11, 14);
    await finish(app);
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, [`> ${QUESTION}`, ...labels('answer', 1, 14)]);
    expect(firstViolations(watched)).toEqual([]);
  });
});

describe('a withdrawn answer (cases 8, 9)', () => {
  it('case 8: an answer withdrawn after rows of it were printed blanks the bottom, waits, clears once and prints the conversation without its rows; the new answer streams', async () => {
    const { app } = await begin();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 10);
    const hold = app.holdTimers(reprintWaitMs());
    const from = app.bytes().length;
    await emit(app, { type: 'model.stream.restarted', attempt: 0, itemIds: ['m1'] });
    await pollUntil(async () => hold.held() >= 1, { description: 'the wait ran out and is held', boundMs: FRAME_BOUND_MS });
    expect(clearsIn(app, from)).toEqual([]);
    hold.release();
    await pollUntil(async () => clearsIn(app, from).length > 0, { description: 'the reprint started', boundMs: FRAME_BOUND_MS });
    await streamRows(app, 'm2', 'retry', 1, 3);
    await finish(app);
    expect(clearsIn(app, from)).toHaveLength(1);
    expect(countsOf(app.everyLine(), labels('answer', 1, 10))).toEqual(labels('answer', 1, 10).map(() => 0));
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('retry', 1, 3)]);
  });

  it('case 9: an attempt withdrawn with only an ended thought of it printed is reprinted without the thought', async () => {
    const { app } = await begin({ size: { columns: 40, rows: 24 } });
    await ask(app, QUESTION);
    await emit(app, { type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'thought row 01 pondering' });
    await delta(app, 'm1', 'answer row 01 open');
    await inBuffer(app, 'Thought');
    const from = app.bytes().length;
    await emit(app, { type: 'model.stream.restarted', attempt: 0, itemIds: ['t1', 'm1'] });
    await pollUntil(async () => clearsIn(app, from).length > 0, { description: 'the reprint started', boundMs: FRAME_BOUND_MS });
    await streamRows(app, 'm2', 'retry', 1, 2);
    await finish(app);
    expect(clearsIn(app, from)).toHaveLength(1);
    expect(app.everyLine().filter((line) => line.includes('Thought') || line.includes('answer row 01'))).toEqual([]);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('retry', 1, 2)]);
  });

  it('case 8 (guard): a withdrawal with no row of it printed writes no clear', async () => {
    const { app } = await begin({ size: { columns: 40, rows: 24 } });
    await ask(app, QUESTION);
    await delta(app, 'm1', 'answer row 01 open');
    await inBuffer(app, 'answer row 01 open');
    const from = app.bytes().length;
    await emit(app, { type: 'model.stream.restarted', attempt: 0, itemIds: ['m1'] });
    await streamRows(app, 'm2', 'retry', 1, 2);
    await finish(app);
    expect(app.bytes().slice(from).includes(HISTORY_ERASE)).toBe(false);
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('retry', 1, 2)]);
  });
});

const openSettings = async (app: ModedTerminalApp): Promise<void> => {
  await app.type('/config', (lines) => onScreen(lines, '/config'), 'the command is typed');
  await app.type(KEYS.enter, (lines) => onScreen(lines, TITLE_ROW), 'the settings screen opened');
  await app.settled();
};

const closeSettings = async (app: ModedTerminalApp): Promise<void> => {
  await app.type(KITTY_ESCAPE, (lines) => !onScreen(lines, TITLE_ROW) && onScreen(lines, '◇ manual'), 'the settings screen closed');
  await app.settled();
};

describe('a size change while the normal screen is not the product\'s (cases 25, 26)', () => {
  it('case 25: with /config open in scrollback mode nothing is written to the normal screen; after it closes the conversation is printed again once', async () => {
    const { app } = await answered();
    await openSettings(app);
    const from = app.bytes().length;
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    expect(onScreen(app.screen(), TITLE_ROW)).toBe(true);
    expect(clearsIn(app, from)).toEqual([]);
    await closeSettings(app);
    const written = app.bytes();
    const clears = clearsIn(app, from);
    expect(clears).toHaveLength(1);
    expect(clears[0] ?? -1).toBeGreaterThan(written.lastIndexOf(ALT_LEAVE));
    expectWholeOnce(app, CONVERSATION);
  });

  const lendingEditor = () => {
    let target: ModedTerminalApp | undefined;
    const back = Promise.withResolvers<void>();
    const lentNow = Promise.withResolvers<ReturnType<ModedTerminalApp['lend']>>();
    const port: ExternalEditorPort = {
      edit: async (draft) => {
        if (target === undefined) throw new Error('the editor port has no app');
        const lent = target.lend('');
        lentNow.resolve(lent);
        await back.promise;
        await lent.giveBack();
        return { kind: 'edited', text: draft };
      },
      open: async () => ({ kind: 'opened' }),
    };
    return { port, bind: (app: ModedTerminalApp) => void (target = app), lent: lentNow.promise, giveBack: () => back.resolve() };
  };

  it('case 26: while the terminal is lent to the editor from the chat (Ctrl+G) and the width changes, nothing is written; when it is back the conversation is printed again once', async () => {
    const editor = lendingEditor();
    const { app } = await answered({ ports: { externalEditor: editor.port } });
    editor.bind(app);
    await app.type(KEYS.ctrlG, () => true, 'Ctrl+G is pressed');
    const lent = await editor.lent;
    await app.settled();
    const from = app.bytes().length;
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    expect(lent.writtenWhileLent()).toBe('');
    editor.giveBack();
    await app.type('', (lines) => onScreen(lines, '◇ manual'), 'the chat is drawn again');
    await app.settled();
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, CONVERSATION);
  });

  it('case 26: while the terminal is lent from /config and the width changes, nothing is written; after the return and the close the conversation is printed again once', async () => {
    const { app } = await answered();
    await openSettings(app);
    const lent = app.lend('');
    await app.settled();
    const from = app.bytes().length;
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    expect(lent.writtenWhileLent()).toBe('');
    await lent.giveBack();
    await app.type('', (lines) => onScreen(lines, TITLE_ROW), 'the settings screen is drawn again');
    await app.settled();
    expect(clearsIn(app, from)).toEqual([]);
    await closeSettings(app);
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, CONVERSATION);
  });

  it('case 26: while the product is stopped (Ctrl+Z: Ink held and the modes left, as the terminal layer does) and the width changes, nothing is written; after it continues the conversation is printed again once', async () => {
    const { app } = await answered();
    const stopped = app.lend('');
    await app.settled();
    const from = app.bytes().length;
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    expect(stopped.writtenWhileLent()).toBe('');
    await stopped.giveBack();
    await app.type('', (lines) => onScreen(lines, '◇ manual'), 'the chat is drawn again');
    await app.settled();
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, CONVERSATION);
  });

  const answerEndsWhileAway = async (app: ModedTerminalApp, away: () => Promise<{ writtenWhileLent(): string; back(): Promise<void> }>): Promise<void> => {
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 4);
    await delta(app, 'm1', 'answer row 05 open');
    await inBuffer(app, 'answer row 05 open');
    const gone = await away();
    app.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: ' and final\n\nanswer row 06 last\n\n' }));
    await finish(app);
    expect(gone.writtenWhileLent()).toBe('');
    await gone.back();
    await inBuffer(app, 'answer row 06 last');
    await app.settled();
    expectOnceInOrder(app.everyLine(), [`> ${QUESTION}`, ...labels('answer', 1, 4), 'answer row 05 open and final', 'answer row 06 last']);
  };

  it('case 26, section 4 item 7: rows that become final and an answer that ends while the editor from the chat (Ctrl+G) has the terminal are printed once each, in order, after it is back', async () => {
    const editor = lendingEditor();
    const { app } = await begin({ ports: { externalEditor: editor.port } });
    editor.bind(app);
    await answerEndsWhileAway(app, async () => {
      await app.type(KEYS.ctrlG, () => true, 'Ctrl+G is pressed');
      const lent = await editor.lent;
      return {
        writtenWhileLent: () => lent.writtenWhileLent(),
        back: async () => {
          editor.giveBack();
          await app.type('', (lines) => onScreen(lines, '◇ manual'), 'the chat is drawn again');
        },
      };
    });
  });

  it('case 26, section 4 item 7: rows that become final and an answer that ends while the terminal is lent from /config are printed once each, in order, after the return and the close', async () => {
    const { app } = await begin();
    await answerEndsWhileAway(app, async () => {
      await app.type('/config', (lines) => onScreen(lines, '/config'), 'the command is typed');
      await app.type(KEYS.enter, (lines) => onScreen(lines, TITLE_ROW), 'the settings screen opened');
      const lent = app.lend('');
      return {
        writtenWhileLent: () => lent.writtenWhileLent(),
        back: async () => {
          await lent.giveBack();
          await app.type('', (lines) => onScreen(lines, TITLE_ROW), 'the settings screen is drawn again');
          await closeSettings(app);
        },
      };
    });
  });

  it('case 26, section 4 item 7: rows that become final and an answer that ends while the product is stopped are printed once each, in order, after it continues', async () => {
    const { app } = await begin();
    await answerEndsWhileAway(app, async () => {
      const stopped = app.lend('');
      return {
        writtenWhileLent: () => stopped.writtenWhileLent(),
        back: async () => {
          await stopped.giveBack();
          await app.type('', (lines) => onScreen(lines, '◇ manual'), 'the chat is drawn again');
        },
      };
    });
  });

  it('case 26 (guard): lent and given back with no size change writes no clear', async () => {
    const { app } = await answered();
    const from = app.bytes().length;
    const lent = app.lend('');
    await app.settled();
    await lent.giveBack();
    await app.type('', (lines) => onScreen(lines, '◇ manual'), 'the chat is drawn again');
    await app.settled();
    expect(app.bytes().slice(from).includes(HISTORY_ERASE)).toBe(false);
  });
});

describe('a display setting changed in /config (case 27)', () => {
  const toggleReducedMotion = async (app: ModedTerminalApp): Promise<void> => {
    await openSettings(app);
    await app.type('Reduced motion', (lines) => onScreen(lines, 'Reduced motion'), 'the search finds the row');
    await app.type(KEYS.down, (lines) => lines.some((line) => /› Reduced motion/.test(line)), 'the row is selected');
    const valueOf = (lines: readonly string[]): string => lines.map((line) => /Reduced motion\s{2,}(on|off)$/.exec(line)?.[1]).find((value) => value !== undefined) ?? '';
    const before = valueOf(app.screen());
    await app.type(before === 'on' ? KEYS.left : KEYS.right, (lines) => valueOf(lines) !== '' && valueOf(lines) !== before, 'the value changed');
    await app.settled();
    await app.type(KITTY_ESCAPE, () => true, 'the search is cleared');
    await closeSettings(app);
  };

  it('case 27: reduced motion changed while an answer is partly printed reprints the conversation once after /config closes', async () => {
    const place = freshPlace();
    const { app } = await begin({ place, ports: { tuiSettings: await realTuiPort(place) } });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 10);
    await delta(app, 'm1', 'answer row 11 open');
    const from = app.bytes().length;
    await toggleReducedMotion(app);
    await streamRows(app, 'm1', 'answer', 12, 13);
    await finish(app);
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, [`> ${QUESTION}`, ...labels('answer', 1, 10), 'answer row 11 open', ...labels('answer', 12, 13)]);
  });

  it('case 27 (guard): reduced motion changed with no entry partly printed writes no clear', async () => {
    const place = freshPlace();
    const { app } = await answered({ place, ports: { tuiSettings: await realTuiPort(place) } });
    const from = app.bytes().length;
    await toggleReducedMotion(app);
    expect(app.bytes().slice(from).includes(HISTORY_ERASE)).toBe(false);
  });
});

describe('a terminal too small (case 28)', () => {
  it('case 28: nothing is handed while the terminal is too small; when it is large enough again the due reprint is done once', async () => {
    const { app } = await answered();
    const from = app.bytes().length;
    await resizedAndSettled(app, 15, 5);
    const smallAt = app.bytes().length;
    await emit(app, { type: 'notice', level: 'info', message: 'note row 01 meanwhile' });
    await app.settled();
    expect(app.bytes().slice(smallAt).includes('note row 01 meanwhile')).toBe(false);
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    expect(clearsIn(app, from)).toHaveLength(1);
    expectWholeOnce(app, [...CONVERSATION, 'note row 01 meanwhile']);
  });
});

describe('the screen-reader display (case 29)', () => {
  const reading = async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { screenReader: true } });
    return begin({ place, ports: { tuiSettings: await realTuiPort(place) } });
  };

  const streamedWhole = async (app: ModedTerminalApp, count: number): Promise<void> => {
    for (let index = 1; index <= count; index += 1) await delta(app, 'm1', `${label('answer', index)}\n\n`);
    await finish(app);
    await inBuffer(app, label('answer', count));
  };

  it('case 29: a long answer is in the buffer once each row when it ends, and no frame is taller than rows − 1 while it streams', async () => {
    const { app, watched } = await reading();
    await ask(app, QUESTION);
    await streamedWhole(app, 14);
    expectOnceInOrder(app.everyLine(), labels('answer', 1, 14));
    expect(firstViolations(watched)).toEqual([]);
  });

  it('case 29: while a long answer streams, its final rows are printed into the history once each, as in case 2', async () => {
    const { app, watched } = await reading();
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 14, 'buffer');
    await delta(app, 'm1', 'answer row 15 open');
    await inBuffer(app, 'answer row 15 open');
    expectOnceInOrder(app.everyLine(), labels('answer', 1, 14));
    expect(firstViolations(watched)).toEqual([]);
  });

  it('case 29: a width change reprints the conversation once after the wait', async () => {
    const { app } = await reading();
    await ask(app, QUESTION);
    await streamedWhole(app, 8);
    const from = app.bytes().length;
    await resizedAndSettled(app, NARROW.columns, NARROW.rows);
    expectOneReprintAfterItsWait(app, from);
    expectOnceInOrder(app.everyLine(), labels('answer', 1, 8));
  });
});

describe('a subagent\'s conversation shown (case 30)', () => {
  const childFrame = (event: Record<string, unknown>) => runFrame({ runId: 'child-1', ...event });
  const LISTS_TWO_SUBAGENTS = { columns: SMALL.columns, rows: 13 } as const;

  const showingChild = async () => {
    const started = await begin({ size: LISTS_TWO_SUBAGENTS });
    const { app } = started;
    await ask(app, QUESTION);
    await delta(app, 'm1', 'main row 01');
    const follow = app.backend.following();
    follow.onChildStarted('reviewer', 'child-1', 0, 'scripted-model', undefined);
    follow.onChildEvent(childFrame({ type: 'user.message', text: 'review it' }), 'reviewer');
    await shown(app, 'reviewer');
    await app.type(`${KEYS.down}${KEYS.down}`, () => true, 'the list is entered');
    await app.type(KEYS.enter, (lines) => onScreen(lines, '> review it') && onScreen(lines, '· running · model'), 'the subagent is shown');
    const stream = async (from: number, to: number): Promise<void> => {
      for (let index = from; index <= to; index += 1) {
        follow.onChildEvent(childFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: `${label('child', index)}\n\n` }), 'reviewer');
        await inBuffer(app, label('child', index));
      }
    };
    return { ...started, stream };
  };

  it('case 30: a long answer of the shown subagent streams with its final rows in the history once each', async () => {
    const { app, watched, stream } = await showingChild();
    await stream(1, 14);
    expectOnceInOrder(app.everyLine(), labels('child', 1, 13));
    expect(firstViolations(watched)).toEqual([]);
  });

  it('case 30: a width change while the subagent is shown reprints its conversation once after the wait', async () => {
    const { app, stream } = await showingChild();
    await stream(1, 6);
    const from = app.bytes().length;
    await app.resize(NARROW.columns, LISTS_TWO_SUBAGENTS.rows);
    await pollUntil(async () => clearsIn(app, from).length > 0, { description: 'the reprint started', boundMs: FRAME_BOUND_MS });
    await stream(7, 8);
    expect(clearsIn(app, from)).toHaveLength(1);
    expectOnceInOrder(app.everyLine(), labels('child', 1, 7));
  });
});

describe('the update handover waits for an unbroken history (case 31)', () => {
  const moving = () => {
    const surfaces: TuiSurface[] = [];
    const port: TuiMovePort = {
      attach: (surface) => {
        surfaces.push(surface);
        return () => undefined;
      },
      check: () => undefined,
      probe: () => undefined,
    };
    const surface = (): TuiSurface => {
      const found = surfaces.at(-1);
      if (found === undefined) throw new Error('the app attached no surface');
      return found;
    };
    return { port, surface };
  };

  it('case 31: with a plan shown and a later entry printed the surface is not quiet, and it is quiet once the run ended and the plan was printed', async () => {
    const move = moving();
    const { app } = await begin({ ports: { move: move.port } });
    await ask(app, QUESTION);
    await emit(app, { type: 'plan.updated', entries: [{ content: 'plan row 01', priority: 'medium', status: 'pending' }] });
    await inBuffer(app, 'plan row 01');
    await emit(app, { type: 'notice', level: 'info', message: 'note row 01 after the plan' });
    await inBuffer(app, 'note row 01 after the plan');
    expect(move.surface().quiet('live')).toBe(false);
    await finish(app);
    await inBuffer(app, 'plan row 01');
    expect(move.surface().quiet('live')).toBe(true);
  });

  it('case 31: while an answer is partly printed the surface is not quiet, and it is quiet once the answer ended', async () => {
    const move = moving();
    const { app } = await begin({ ports: { move: move.port } });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 10);
    await delta(app, 'm1', 'answer row 11 open');
    await inBuffer(app, 'answer row 11 open');
    expect(move.surface().quiet('live')).toBe(false);
    await finish(app);
    expect(move.surface().quiet('live')).toBe(true);
  });
});

describe('what stays as today (cases 32, 34, 35)', () => {
  it('case 32 (guard): /tui fullscreen and back to scrollback mid-conversation writes no clear of the history and leaves the conversation in the normal screen', async () => {
    const { app } = await answered();
    const from = app.bytes().length;
    await app.type('/tui fullscreen', (lines) => onScreen(lines, '/tui fullscreen'), 'the command is typed');
    await app.type(KEYS.enter, (lines) => onScreen(lines, 'screen: fullscreen'), 'fullscreen is shown');
    await app.settled();
    await app.type('/tui scrollback', (lines) => onScreen(lines, '/tui scrollback'), 'the command is typed');
    await app.type(KEYS.enter, () => true, 'scrollback is asked for');
    await inBuffer(app, 'screen: scrollback');
    await app.settled();
    expect(app.bytes().slice(from).includes(HISTORY_ERASE)).toBe(false);
    expect(indexesOf(app.bytes(), ALT_ENTER, from)).toHaveLength(1);
    expect(countsOf(app.everyLine(), ['answer row 08']).every((count) => count >= 1)).toBe(true);
  });

  const fullscreenAnswer = async (size: { columns: number; rows: number } = { columns: SMALL.columns, rows: SMALL.rows + CARD_ROWS_ADDED + 2 }) => {
    const started = await begin({ screen: 'fullscreen', size });
    await ask(started.app, QUESTION);
    return started;
  };

  it('case 35 (guard): in fullscreen mode a long answer, a size change and the end of the run never write ESC[3J', async () => {
    const { app } = await fullscreenAnswer();
    await streamRows(app, 'm1', 'answer', 1, 14);
    await app.resize(NARROW.columns, NARROW.rows + CARD_ROWS_ADDED + 2);
    await streamRows(app, 'm1', 'answer', 15, 16);
    await finish(app);
    await resizedAndSettled(app, SMALL.columns, 9 + CARD_ROWS_ADDED);
    expect(app.bytes().includes(HISTORY_ERASE)).toBe(false);
    expect(onScreen(app.screen(), 'answer row 16')).toBe(true);
  });

  it('case 35: in fullscreen mode a notice mid-answer is drawn after the answer and the answer keeps growing above it', async () => {
    const { app } = await fullscreenAnswer();
    await streamRows(app, 'm1', 'answer', 1, 2);
    await emit(app, { type: 'notice', level: 'info', message: 'note row 01 arrived' });
    await shown(app, 'note row 01 arrived');
    await streamRows(app, 'm1', 'answer', 3, 4);
    const screen = app.screen();
    expect(lineIndexes(screen, 'answer row 04')[0] ?? 99).toBeLessThan(lineIndexes(screen, 'note row 01 arrived')[0] ?? -1);
    expect(app.bytes().includes(HISTORY_ERASE)).toBe(false);
  });

  it('case 35 (guard): in fullscreen mode the plan stays above the streaming answer, as today', async () => {
    const { app } = await fullscreenAnswer({ columns: SMALL.columns, rows: SMALL.rows + CARD_ROWS_ADDED + 4 });
    await emit(app, { type: 'plan.updated', entries: [{ content: 'plan row 01', priority: 'medium', status: 'pending' }] });
    await shown(app, 'plan row 01');
    await streamRows(app, 'm1', 'answer', 1, 2);
    const screen = app.screen();
    expect(lineIndexes(screen, 'plan row 01')[0] ?? 99).toBeLessThan(lineIndexes(screen, 'answer row 01')[0] ?? -1);
  });
});
