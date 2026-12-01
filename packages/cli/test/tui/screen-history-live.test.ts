import { describe, expect, it } from 'vitest';
import { SWITCH_CHUNK_ROWS } from '../../src/tui/screen/constants.ts';
import { createHistoryFeed } from '../../src/tui/screen/history-feed.ts';
import type { HistoryFeed } from '../../src/tui/screen/history-feed.ts';
import { createRowCache, rowRenderersOf } from '../../src/tui/screen/row-cache.ts';
import type { RowCache } from '../../src/tui/screen/row-cache.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { TranscriptStore } from '../../src/tui/screen/store.ts';
import { sourceOf } from '../../src/tui/screen/viewport.ts';
import type { ViewSource } from '../../src/tui/screen/viewport.ts';
import type { Row } from '../../src/tui/screen/wrap.ts';
import { appendEntry, foldEvent, foldSessionRecord } from '../../src/tui/transcript.ts';
import type { SessionRecordEvent } from '../../src/tui/transcript.ts';
import { eventOf, manualSchedule, ROW_FACTS } from './screen-fakes.ts';

const WIDTH = 40;
const HAND_TURNS = 50;

const delta = (itemId: string, text: string) => eventOf({ type: 'agent.message.delta', attempt: 0, itemId, text });
const thoughtDelta = (itemId: string, text: string) => eventOf({ type: 'agent.thought.delta', attempt: 0, itemId, text });
const runEnded = eventOf({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' });
const restarted = (itemIds: string[]) => eventOf({ type: 'model.stream.restarted', step: 1, attempt: 0, itemIds });
const toolCall = eventOf({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Read', kind: 'read', title: 'Read /a', rawInput: {} });
const toolCompleted = eventOf({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'ok' });
const planUpdated = eventOf({ type: 'plan.updated', entries: [{ content: 'step one', status: 'in_progress', priority: 'medium' }] });
const notice = (message: string): SessionRecordEvent => ({ type: 'notice', level: 'warning', message });

const cacheOf = (options?: { keepsFinalRows(): boolean }): RowCache => createRowCache(rowRenderersOf(ROW_FACTS), manualSchedule().schedule, options);

type Conversation = { store: TranscriptStore; source: ViewSource; feed: HistoryFeed; handed: Row[] };

const conversation = (): Conversation => {
  const store = createTranscriptStore();
  return { store, source: sourceOf(store, cacheOf(), WIDTH), feed: createHistoryFeed(), handed: [] };
};

const hand = (talk: Conversation): Row[] => {
  const turn: Row[] = [];
  for (let count = 0; count < HAND_TURNS; count += 1) {
    const chunk = talk.feed.next(talk.source, talk.store.settledAt);
    if (chunk.length === 0) break;
    turn.push(...chunk);
  }
  talk.handed.push(...turn);
  return turn;
};

const closedAnswerRows = (text: string): Row[] => {
  const store = createTranscriptStore();
  appendEntry(store, { kind: 'assistant', itemId: 'a', text, open: false }, 'item:a');
  return structuredClone([...createRowCache(rowRenderersOf(ROW_FACTS), manualSchedule().schedule).rowsOf(store.at(0), WIDTH)]);
};

const rowsAt = (talk: Conversation, key: string): Row[] => {
  const stored = talk.store.byKey(key);
  if (stored === undefined) throw new Error(`no entry ${key}`);
  return [...talk.source.rowsOf(stored)];
};

const piecesOf = (text: string, size: number): string[] => Array.from({ length: Math.ceil(text.length / size) }, (_, index) => text.slice(index * size, (index + 1) * size));

const texts = (rows: readonly Row[]): string[] => rows.map((row) => row.text);

const conversationRows = (talk: Conversation): Row[] => Array.from({ length: talk.store.count() }, (_, index) => [...talk.source.rowsOf(talk.store.at(index))]).flat();

const plannedRows = (talk: Conversation): Row[] => talk.feed.plan(talk.source, talk.store.settledAt).flatMap(({ index, from, to }) => talk.source.rowsOf(talk.store.at(index)).slice(from, to));

const sortedJson = (rows: readonly Row[]): string[] => rows.map((row) => JSON.stringify(row)).sort();

const wholeOnce = (talk: Conversation, where: string): string[] => {
  const parts = [...talk.handed, ...plannedRows(talk), ...talk.feed.live(talk.source, talk.store.settledAt)];
  return JSON.stringify(sortedJson(parts)) === JSON.stringify(sortedJson(conversationRows(talk))) ? [] : [`${where}: handed, due and live rows are not the rows of the conversation each once`];
};

const timesHanded = (rows: readonly Row[], text: string): number => rows.filter((row) => row.text === text).length;

const MIXED = ['First paragraph with some words.', 'Its second line.', '', '- item one', '- item two', '', '```ts', 'const a = 1;', 'const b = 2;', '```', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', 'Last paragraph.', ''].join('\n');

describe('the rows of an open answer go to the history when they are final (S2.1, S2.5)', () => {
  it('hands the final rows in order, each once, while the answer streams in small pieces, keeps only the rest live, and hands the rest when it closes', () => {
    const talk = conversation();
    const closed = closedAnswerRows(MIXED);
    const wrong: string[] = [];
    for (const [step, piece] of piecesOf(MIXED, 3).entries()) {
      foldEvent(talk.store, delta('a', piece));
      hand(talk);
      if (JSON.stringify(talk.handed) !== JSON.stringify(closed.slice(0, talk.handed.length))) wrong.push(`step ${step}: handed ${JSON.stringify(texts(talk.handed))}`);
      const rest = rowsAt(talk, 'item:a').slice(talk.handed.length);
      if (JSON.stringify(talk.feed.live(talk.source, talk.store.settledAt)) !== JSON.stringify(rest)) wrong.push(`step ${step}: live is not the rest of the answer`);
    }
    expect(wrong).toEqual([]);
    const handedWhileOpen = talk.handed.length;
    expect(handedWhileOpen).toBeGreaterThan(texts(closed).indexOf('└───┴───┘'));
    foldEvent(talk.store, runEnded);
    hand(talk);
    expect(talk.handed).toEqual(closed);
    expect(talk.feed.live(talk.source, talk.store.settledAt)).toEqual([]);
    expect(hand(talk)).toEqual([]);
  });

  it('hands an open answer with more final rows than a chunk in chunks of SWITCH_CHUNK_ROWS, in order', () => {
    const text = Array.from({ length: 250 }, (_, index) => `row ${index}\n\n`).join('');
    const talk = conversation();
    foldEvent(talk.store, delta('a', text));
    const closed = closedAnswerRows(text);
    const first = talk.feed.next(talk.source, talk.store.settledAt);
    const second = talk.feed.next(talk.source, talk.store.settledAt);
    expect(first).toHaveLength(SWITCH_CHUNK_ROWS);
    expect(second).toHaveLength(SWITCH_CHUNK_ROWS);
    expect([...first, ...second]).toEqual(closed.slice(0, 2 * SWITCH_CHUNK_ROWS));
  });
});

describe('a code block and a table are handed only when complete (S2.2)', () => {
  const CODE = ['Intro line.', '', '```ts', 'const a = 1;', 'const b = 2;', '```', '', 'After.', ''].join('\n');
  const TABLE = ['Intro line.', '', '| a | b |', '|---|---|', '| 1 | 2 |', '| 3 | 4 |', '', 'After.', ''].join('\n');

  it('hands no row of an open fenced code block before its fence closes, then hands its coloured rows once', () => {
    const talk = conversation();
    const closed = closedAnswerRows(CODE);
    const early: string[] = [];
    for (const [step, piece] of piecesOf(CODE, 1).entries()) {
      foldEvent(talk.store, delta('a', piece));
      hand(talk);
      const fed = CODE.slice(0, step + 1);
      if (!fed.includes('2;\n```\n') && talk.handed.some((row) => row.text.includes('const'))) early.push(`step ${step}: ${JSON.stringify(fed)}`);
      if (JSON.stringify(talk.handed) !== JSON.stringify(closed.slice(0, talk.handed.length))) early.push(`step ${step}: handed rows differ from the closed answer's`);
    }
    expect(early).toEqual([]);
    const coloured = closed.find((row) => row.text.includes('const a = 1;'));
    expect(coloured?.spans.length).toBeGreaterThan(1);
    expect(talk.handed).toContainEqual(coloured);
    foldEvent(talk.store, runEnded);
    hand(talk);
    expect(talk.handed).toEqual(closed);
    expect(timesHanded(talk.handed, coloured?.text ?? '')).toBe(1);
  });

  it('hands an open code block coloured when the answer closes inside it', () => {
    const text = ['Intro line.', '', '```ts', 'const a = 1;', ''].join('\n');
    const talk = conversation();
    for (const piece of piecesOf(text, 2)) {
      foldEvent(talk.store, delta('a', piece));
      hand(talk);
    }
    expect(talk.handed.some((row) => row.text.includes('const'))).toBe(false);
    expect(talk.handed.length).toBeGreaterThan(0);
    foldEvent(talk.store, runEnded);
    hand(talk);
    expect(talk.handed).toEqual(closedAnswerRows(text));
  });

  it('hands no row of a table before the line after it is complete, then the whole table', () => {
    const talk = conversation();
    const closed = closedAnswerRows(TABLE);
    const early: string[] = [];
    for (const [step, piece] of piecesOf(TABLE, 1).entries()) {
      foldEvent(talk.store, delta('a', piece));
      hand(talk);
      const fed = TABLE.slice(0, step + 1);
      if (!fed.includes('| 4 |\n\n') && talk.handed.some((row) => /[│┌├└]/u.test(row.text))) early.push(`step ${step}: ${JSON.stringify(fed)}`);
    }
    expect(early).toEqual([]);
    expect(texts(talk.handed)).toContain('└───┴───┘');
    expect(talk.handed).toEqual(closed.slice(0, talk.handed.length));
  });
});

describe('one entry at a time (S2.7, S9)', () => {
  it('hands an earlier tool that ends while the answer below it is partly handed only after the answer is handed to its end', () => {
    const talk = conversation();
    foldEvent(talk.store, toolCall);
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\n'));
    hand(talk);
    expect(texts(talk.handed)).toContain('one');
    foldEvent(talk.store, toolCompleted);
    hand(talk);
    foldEvent(talk.store, delta('a', 'three\n\nfour'));
    hand(talk);
    expect(texts(talk.handed).filter((text) => text !== '')).toEqual(['one', 'two', 'three']);
    const toolRows = rowsAt(talk, 'call:c1');
    const answerSoFar = rowsAt(talk, 'item:a');
    expect(talk.feed.live(talk.source, talk.store.settledAt)).toEqual([...answerSoFar.slice(talk.handed.length), ...toolRows]);
    foldEvent(talk.store, runEnded);
    hand(talk);
    expect(talk.handed).toEqual([...rowsAt(talk, 'item:a'), ...toolRows]);
  });

  it('hands a notice added while the answer is partly handed after the answer, which goes on and is handed to its end', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\n'));
    hand(talk);
    foldSessionRecord(talk.store, notice('mid-answer notice'));
    hand(talk);
    foldEvent(talk.store, delta('a', 'three\n\nfour'));
    hand(talk);
    expect(texts(talk.handed)).not.toContain('mid-answer notice');
    expect(texts(talk.handed)).toContain('three');
    const live = texts(talk.feed.live(talk.source, talk.store.settledAt));
    expect(live.at(-1)).toBe('mid-answer notice');
    expect(live).toContain('four');
    foldEvent(talk.store, runEnded);
    hand(talk);
    const handed = texts(talk.handed);
    expect(['one', 'two', 'three', 'four', 'mid-answer notice'].map((text) => timesHanded(talk.handed, text))).toEqual([1, 1, 1, 1, 1]);
    expect(handed.indexOf('four')).toBeLessThan(handed.indexOf('mid-answer notice'));
  });

  it('hands every line of an answer and a notice that arrived between its lines once (the reproduction of S9)', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'line 1\nline 2\n'));
    hand(talk);
    foldSessionRecord(talk.store, notice('a notice'));
    hand(talk);
    foldEvent(talk.store, delta('a', 'line 3\nline 4\n'));
    hand(talk);
    foldEvent(talk.store, runEnded);
    hand(talk);
    expect(['line 1', 'line 2', 'line 3', 'line 4', 'a notice'].map((text) => timesHanded(talk.handed, text))).toEqual([1, 1, 1, 1, 1]);
  });

  it('draws the rest of the partly handed answer first and the plan above it after it (design case 11)', () => {
    const talk = conversation();
    foldEvent(talk.store, planUpdated);
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\nthree'));
    hand(talk);
    expect(texts(talk.handed)).toContain('one');
    const planRows = rowsAt(talk, 'plan');
    const rest = rowsAt(talk, 'item:a').slice(talk.handed.length);
    expect(texts(rest)).toContain('three');
    expect(talk.feed.live(talk.source, talk.store.settledAt)).toEqual([...rest, ...planRows]);
  });

  it('still hands a later settled entry while an earlier answer is open and nothing of it is handed (S6)', () => {
    const talk = conversation();
    appendEntry(talk.store, { kind: 'info', text: 'done' });
    foldEvent(talk.store, delta('a', 'open'));
    hand(talk);
    appendEntry(talk.store, { kind: 'info', text: 'later' });
    expect(hand(talk).map((row) => row.text)).toEqual(['later']);
    foldEvent(talk.store, runEnded);
    expect(hand(talk).map((row) => row.text)).toEqual(['open']);
  });
});

describe('a handed row that is no longer the conversation asks for a reprint (outdated, S2.6, S2.8)', () => {
  it('is outdated after a withdrawal of an answer with handed rows, and not when no row of it was handed', () => {
    const handedTalk = conversation();
    foldEvent(handedTalk.store, delta('a', 'one\n\ntwo\n\n'));
    hand(handedTalk);
    expect(handedTalk.handed.length).toBeGreaterThan(0);
    expect(handedTalk.feed.outdated(handedTalk.source)).toBe(false);
    foldEvent(handedTalk.store, restarted(['a']));
    expect(handedTalk.feed.outdated(handedTalk.source)).toBe(true);

    const unhanded = conversation();
    foldEvent(unhanded.store, delta('a', 'one'));
    hand(unhanded);
    expect(unhanded.handed).toEqual([]);
    foldEvent(unhanded.store, restarted(['a']));
    expect(unhanded.feed.outdated(unhanded.source)).toBe(false);
  });

  it('is outdated after a withdrawal of an attempt whose ended thought was handed', () => {
    const talk = conversation();
    foldEvent(talk.store, thoughtDelta('t1', 'thinking it over'));
    foldEvent(talk.store, delta('a1', 'x'));
    hand(talk);
    expect(talk.handed.length).toBeGreaterThan(0);
    expect(talk.feed.outdated(talk.source)).toBe(false);
    foldEvent(talk.store, restarted(['t1', 'a1']));
    expect(talk.feed.outdated(talk.source)).toBe(true);
  });

  it('is outdated when the row cache is made anew while an answer is partly handed, and not when no entry is partly handed', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\nthree'));
    hand(talk);
    expect(talk.handed.length).toBeGreaterThan(0);
    expect(talk.feed.outdated(talk.source)).toBe(false);
    expect(talk.feed.outdated(sourceOf(talk.store, cacheOf(), WIDTH))).toBe(true);

    const whole = conversation();
    appendEntry(whole.store, { kind: 'info', text: 'settled one' });
    appendEntry(whole.store, { kind: 'info', text: 'settled two' });
    hand(whole);
    expect(whole.feed.outdated(sourceOf(whole.store, cacheOf(), WIDTH))).toBe(false);
  });
});

describe('a late link reference definition (S2.4)', () => {
  const BEFORE = 'See [x] now.\n\nmore\n\n';
  const DEFINITION = '[x]: https://example.test/x\n\nlater [x] too.\n\n';

  it('leaves the rows that were final as they were, keeps the same parse, and shows the link after them while keepsFinalRows is true', () => {
    const store = createTranscriptStore();
    const cache = cacheOf({ keepsFinalRows: () => true });
    foldEvent(store, delta('a', BEFORE));
    const final = cache.finalRows(store.at(0), WIDTH);
    expect(final).toBeGreaterThan(0);
    const kept = structuredClone(cache.rowsOf(store.at(0), WIDTH).slice(0, final));
    expect(kept[0]?.text).toBe('See [x] now.');
    const parse = cache.parseOf(store.at(0), WIDTH);
    expect(parse).toBeDefined();
    foldEvent(store, delta('a', DEFINITION));
    const rows = cache.rowsOf(store.at(0), WIDTH);
    expect(rows.slice(0, final)).toEqual(kept);
    expect(cache.parseOf(store.at(0), WIDTH)).toBe(parse);
    expect(texts(rows)).toContain('later x (https://example.test/x) too.');
  });

  const reparsed: readonly (readonly [string, RowCache])[] = [
    ['absent', createRowCache(rowRenderersOf(ROW_FACTS), manualSchedule().schedule)],
    ['false', cacheOf({ keepsFinalRows: () => false })],
  ];
  it.each(reparsed)('parses the whole answer again with the option %s, as today', (_, cache) => {
    const store = createTranscriptStore();
    foldEvent(store, delta('a', BEFORE));
    expect(cache.rowsOf(store.at(0), WIDTH)[0]?.text).toBe('See [x] now.');
    foldEvent(store, delta('a', DEFINITION));
    expect(cache.rowsOf(store.at(0), WIDTH)[0]?.text).toBe('See x (https://example.test/x) now.');
  });
});

describe('an unbroken history (unbroken, S8)', () => {
  it('is not unbroken while an answer is partly handed, nor while a plan is not handed and a later entry is', () => {
    const streaming = conversation();
    expect(streaming.feed.unbroken()).toBe(true);
    foldEvent(streaming.store, delta('a', 'one\n\ntwo'));
    hand(streaming);
    expect(streaming.handed.length).toBeGreaterThan(0);
    expect(streaming.feed.unbroken()).toBe(false);

    const planned = conversation();
    appendEntry(planned.store, { kind: 'info', text: 'before' });
    foldEvent(planned.store, planUpdated);
    appendEntry(planned.store, { kind: 'info', text: 'after the plan' });
    hand(planned);
    expect(texts(planned.handed)).toEqual(['before', 'after the plan']);
    expect(planned.feed.unbroken()).toBe(false);
  });

  it('is unbroken when everything handed is a run of whole entries from the first', () => {
    const talk = conversation();
    appendEntry(talk.store, { kind: 'info', text: 'one' });
    appendEntry(talk.store, { kind: 'info', text: 'two' });
    hand(talk);
    expect(talk.feed.handed()).toBe(2);
    expect(talk.feed.unbroken()).toBe(true);
  });

  type Step = (store: TranscriptStore) => void;
  const scripts: readonly (readonly [string, readonly Step[]])[] = [
    [
      'a plan with entries after it',
      [
        (store) => appendEntry(store, { kind: 'info', text: 'before' }),
        (store) => foldEvent(store, planUpdated),
        (store) => appendEntry(store, { kind: 'info', text: 'first answer' }),
        (store) => appendEntry(store, { kind: 'info', text: 'second answer' }),
        (store) => foldEvent(store, runEnded),
      ],
    ],
    [
      'an answer streaming with a notice in the middle',
      [
        (store) => foldEvent(store, delta('a', 'alpha\n\nbeta\n\n')),
        (store) => foldSessionRecord(store, notice('between')),
        (store) => foldEvent(store, delta('a', 'gamma\n\ndelta')),
        (store) => foldEvent(store, runEnded),
      ],
    ],
    [
      'a tool above a streaming answer',
      [
        (store) => foldEvent(store, toolCall),
        (store) => foldEvent(store, delta('a', 'alpha\n\nbeta\n\n')),
        (store) => foldEvent(store, toolCompleted),
        (store) => foldEvent(store, delta('a', 'gamma\n\n')),
        (store) => foldEvent(store, runEnded),
      ],
    ],
  ];

  it.each(scripts)('starts a second feed from handed() that repeats no row whenever unbroken() is true: %s', (_, steps) => {
    const talk = conversation();
    const repeated: string[] = [];
    for (const [index, step] of steps.entries()) {
      step(talk.store);
      hand(talk);
      if (!talk.feed.unbroken()) continue;
      const second: Conversation = { store: talk.store, source: talk.source, feed: createHistoryFeed(talk.feed.handed()), handed: [] };
      hand(second);
      const already = new Set(texts(talk.handed).filter((text) => text !== ''));
      for (const text of texts(second.handed)) if (already.has(text)) repeated.push(`after step ${index}: ${text}`);
    }
    expect(repeated).toEqual([]);
    expect(talk.feed.unbroken()).toBe(true);
  });
});

describe('a due row is never drawn live, and the hand-out keeps to its plan (section 4 item 7)', () => {
  type Step = (store: TranscriptStore) => void;
  const scripts: readonly (readonly [string, readonly Step[]])[] = [
    [
      'settled entries, a plan and a streaming answer with a notice',
      [
        (store) => appendEntry(store, { kind: 'info', text: 'before' }),
        (store) => foldEvent(store, planUpdated),
        (store) => foldEvent(store, delta('a', 'alpha\n\nbeta\n\n')),
        (store) => foldSessionRecord(store, notice('between')),
        (store) => foldEvent(store, delta('a', '```ts\nconst a = 1;\n```\n\ngamma')),
        (store) => foldEvent(store, runEnded),
      ],
    ],
    [
      'a tool above a streaming answer',
      [
        (store) => foldEvent(store, toolCall),
        (store) => foldEvent(store, delta('a', 'alpha\n\nbeta\n\n')),
        (store) => foldEvent(store, toolCompleted),
        (store) => foldEvent(store, delta('a', '| a | b |\n|---|---|\n| 1 | 2 |\n\ndelta')),
        (store) => foldEvent(store, runEnded),
      ],
    ],
  ];

  it.each(scripts)('keeps handed, due and live rows the rows of the conversation, each once, before and after every next: %s', (_, steps) => {
    const talk = conversation();
    const broken: string[] = [];
    for (const [index, step] of steps.entries()) {
      step(talk.store);
      broken.push(...wholeOnce(talk, `after step ${index}`));
      for (let turn = 0; turn < HAND_TURNS; turn += 1) {
        const chunk = talk.feed.next(talk.source, talk.store.settledAt);
        talk.handed.push(...chunk);
        broken.push(...wholeOnce(talk, `after step ${index}, next ${turn}`));
        if (chunk.length === 0) break;
      }
    }
    expect(broken).toEqual([]);
    expect(talk.feed.pending(talk.source, talk.store.settledAt)).toBe(false);
    expect(talk.feed.live(talk.source, talk.store.settledAt)).toEqual([]);
  });

  it('does not draw a settled entry that is not handed yet', () => {
    const talk = conversation();
    appendEntry(talk.store, { kind: 'info', text: 'waiting to be handed' });
    expect(talk.feed.pending(talk.source, talk.store.settledAt)).toBe(true);
    expect(texts(talk.feed.live(talk.source, talk.store.settledAt))).not.toContain('waiting to be handed');
  });

  it('does not draw the final rows of an open answer that are not handed yet, only its unfinished end', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\nthr'));
    const live = texts(talk.feed.live(talk.source, talk.store.settledAt));
    expect(live).not.toContain('one');
    expect(live).not.toContain('two');
    expect(live).toContain('thr');
  });

  it('plans every due row in hand-out order without the chunk limit', () => {
    const talk = conversation();
    for (let index = 0; index < 450; index += 1) appendEntry(talk.store, { kind: 'info', text: `line ${index}` });
    const plan = talk.feed.plan(talk.source, talk.store.settledAt);
    expect(plan.map(({ index }) => index)).toEqual(Array.from({ length: 450 }, (_, index) => index));
    expect(plan.reduce((sum, { from, to }) => sum + to - from, 0)).toBe(450);
    expect(texts(plannedRows(talk)).at(-1)).toBe('line 449');
  });

  it('hands from an old plan only the rows of that plan, although more rows became final since', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\nthr'));
    const plan = talk.feed.plan(talk.source, talk.store.settledAt);
    const planned = plannedRows(talk);
    expect(texts(planned)).toContain('two');
    foldEvent(talk.store, delta('a', 'ee\n\nfour\n\n'));
    expect(talk.feed.next(talk.source, talk.store.settledAt, plan)).toEqual(planned);
    expect(talk.feed.next(talk.source, talk.store.settledAt, plan)).toEqual([]);
    expect(texts(talk.feed.next(talk.source, talk.store.settledAt))).toContain('three');
  });

  it('hands nothing from a plan of an answer that was withdrawn since the plan was taken', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\n'));
    const plan = talk.feed.plan(talk.source, talk.store.settledAt);
    expect(plan.length).toBeGreaterThan(0);
    foldEvent(talk.store, restarted(['a']));
    expect(talk.feed.next(talk.source, talk.store.settledAt, plan)).toEqual([]);
  });

  it('is pending while final rows of an open answer are not handed, and not once they are or when it has none', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one'));
    expect(talk.feed.pending(talk.source, talk.store.settledAt)).toBe(false);
    foldEvent(talk.store, delta('a', '\n\ntwo'));
    expect(talk.feed.pending(talk.source, talk.store.settledAt)).toBe(true);
    hand(talk);
    expect(texts(talk.handed)).toContain('one');
    expect(talk.feed.pending(talk.source, talk.store.settledAt)).toBe(false);
  });

  it('outdated returns true without throwing when source has fewer entries than partial or withRows after a store reset', () => {
    const talk = conversation();
    foldEvent(talk.store, delta('a', 'one\n\ntwo\n\nthr'));
    hand(talk);
    expect(talk.feed.partlyHanded()).toBe(0);
    talk.store.reset();
    expect(talk.feed.outdated(talk.source)).toBe(true);
  });
});
