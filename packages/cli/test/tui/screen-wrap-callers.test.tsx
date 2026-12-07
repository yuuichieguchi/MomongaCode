import { describe, expect, it } from 'vitest';
import { emptyEditor } from '../../src/tui/editor.ts';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';
import { overlayPanelRows } from '../../src/tui/picker.tsx';
import type { PanelOverlay } from '../../src/tui/picker.tsx';
import { answerRowsFrom, assistantTextRows, plainTextRows, rowsOfEntry } from '../../src/tui/screen/entry-rows.ts';
import { NO_FILE_LINKS } from '../../src/tui/screen/file-links.ts';
import { homeNoticeLines } from '../../src/tui/screen/home.tsx';
import { START_OF_TEXT } from '../../src/tui/screen/markdown.ts';
import { invitationRows } from '../../src/tui/screen/menu.tsx';
import { elicitationFieldsRows } from '../../src/tui/screen/prompt-panel.tsx';
import { layoutQuestionPanel } from '../../src/tui/screen/question-panel.tsx';
import { openThoughtRows, thoughtRows } from '../../src/tui/screen/thought.ts';
import { createPager } from '../../src/tui/screen/tool-view.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import { choiceLines, descriptionLines, selectText } from '../../src/tui/select.tsx';
import { wrappedLines } from '../../src/tui/settings/layout.ts';
import { bannerRows } from '../../src/tui/startup.tsx';
import type { QuestionFlowState } from '../../src/tui/question-flow.ts';
import { fold, ROW_FACTS, storeOf } from './screen-fakes.ts';

const MIXED = 'こんにちは MomongaCode のコードエージェントとしてテストを実行します。';
const NO_REFERENCES = new Map<string, string>();
const ROW_READING = { references: NO_REFERENCES, files: NO_FILE_LINKS, settled: true, unit: false };

const expectFullWrap = (firstLine: string, minCols = 32): void => {
  expect(firstLine).toContain('MomongaCode の');
  expect(displayWidth(firstLine)).toBeGreaterThanOrEqual(minCols);
};

describe('every screen caller of wrapLine/wrapText wraps mixed Japanese + ASCII without rewinding to the space', () => {
  it('entry-rows: assistant markdown, user plain/bubble, and notice rows', () => {
    const width = 44;
    const assistant = assistantTextRows(MIXED, width, ROW_FACTS, NO_FILE_LINKS);
    expectFullWrap(assistant[0]!.text);

    const streaming = answerRowsFrom(MIXED, START_OF_TEXT, width, ROW_READING, ROW_FACTS);
    expectFullWrap(streaming.rows[0]!.text);

    const userPlain = rowsOfEntry({ kind: 'user', text: MIXED }, width, ROW_FACTS);
    expectFullWrap(userPlain[0]!.text);

    const userBubble = rowsOfEntry({ kind: 'user', text: MIXED }, 70, { ...ROW_FACTS, filled: true });
    expectFullWrap(userBubble[1]!.text);

    const notice = rowsOfEntry({ kind: 'notice', level: 'info', text: MIXED }, width, ROW_FACTS);
    expectFullWrap(notice[0]!.text);

    const err = rowsOfEntry({ kind: 'error', text: MIXED }, width, ROW_FACTS);
    expectFullWrap(err[0]!.text);

    const plain = plainTextRows(MIXED, width);
    expectFullWrap(plain[0]!.text);

    const plan = rowsOfEntry({ kind: 'plan', entries: [{ content: MIXED, priority: 'medium', status: 'in_progress' }] }, width, ROW_FACTS);
    expectFullWrap(plan[0]!.text);

    const infoOut = rowsOfEntry({ kind: 'info', tone: 'output', text: `status: ${MIXED}` }, width, ROW_FACTS);
    expect(infoOut[0]!.text).toContain('MomongaCode の');
    expect(infoOut[0]!.spans.length).toBeGreaterThan(0);

    const toolStore = storeOf([{ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Read', kind: 'read', title: `Read ${MIXED}`, rawInput: {} }]);
    const tool = rowsOfEntry(toolStore.at(0).entry, width, ROW_FACTS);
    expectFullWrap(tool[0]!.text);
    expect(tool[0]!.spans.length).toBeGreaterThan(0);

    const peer = rowsOfEntry({ kind: 'user', peer: true, text: MIXED, attachments: [MIXED] }, width, ROW_FACTS);
    expectFullWrap(peer[0]!.text);

    const wait = rowsOfEntry({ kind: 'wait', text: MIXED }, width, ROW_FACTS);
    expectFullWrap(wait[0]!.text);

    const bannerA11y = rowsOfEntry({ kind: 'banner', banner: { config: { version: '0.7.0', home: '/h' }, model: { kind: 'connected', name: 'q' }, cwd: '/h', notices: [MIXED], figure: false } }, width, { ...ROW_FACTS, a11y: { screenReader: true, reducedMotion: false } });
    expect(bannerA11y.some((row) => row.text.includes('MomongaCode の'))).toBe(true);
  });

  it('markdown: headings, list items, blockquotes, and grid/record tables', () => {
    const width = 44;
    const heading = assistantTextRows(`# ${MIXED}`, width, ROW_FACTS, NO_FILE_LINKS);
    expectFullWrap(heading[0]!.text);

    const list = assistantTextRows(`- ${MIXED}`, width, ROW_FACTS, NO_FILE_LINKS);
    expectFullWrap(list[0]!.text);

    const quote = assistantTextRows(`> ${MIXED}`, width, ROW_FACTS, NO_FILE_LINKS);
    expectFullWrap(quote[0]!.text);

    const tableMd = `| col |\n| --- |\n| ${MIXED} |`;
    const grid = assistantTextRows(tableMd, 48, ROW_FACTS, NO_FILE_LINKS);
    expect(grid.some((row) => row.text.includes('MomongaCode の'))).toBe(true);

    const records = assistantTextRows(tableMd, 44, { ...ROW_FACTS, a11y: { screenReader: true, reducedMotion: false } }, NO_FILE_LINKS);
    expectFullWrap(records[0]!.text);
  });

  it('thought: folded expanded thoughts and open streaming thoughts', () => {
    const width = 44;
    const expanded = thoughtRows({ kind: 'thought', itemId: 't1', text: MIXED, startedAt: 0, endedAt: 1000, window: 5, expanded: true }, width);
    expectFullWrap(expanded[1]!.text);

    const open = openThoughtRows({ kind: 'thought', itemId: 't2', text: MIXED, startedAt: 0, window: 5, expanded: false }, width, undefined);
    expectFullWrap(open.rows[1]!.text);
  });

  it('tool-view: createPager wraps viewer lines using CJK rules', () => {
    const pager = createPager([{ text: MIXED, prefix: '  ' }].values(), 44);
    pager.fillUnit();
    expectFullWrap(pager.rows[0]!.text);
  });

  it('startup: bannerRows wraps notices without rewinding after ASCII words', () => {
    const rows = bannerRows({ config: { version: '0.7.0', home: '/home/u' }, model: { kind: 'connected', name: 'qwen' }, cwd: '/home/u/p', notices: [MIXED], figure: false }, 50);
    const noticeRow = rows.find((row) => row.text.includes('こんにちは'));
    expect(noticeRow).toBeDefined();
    expectFullWrap(noticeRow!.text);
  });

  it('home: homeNoticeLines wraps notices without rewinding after ASCII words', () => {
    const lines = homeNoticeLines([MIXED], 44);
    expectFullWrap(lines[0]!);
  });

  it('select: selectText, descriptionLines, and choiceLines wrap mixed Japanese + ASCII prose', () => {
    const textRows = selectText({ title: MIXED, rows: [{ label: 'a' }], initial: 0, decideOn: 'enter', escape: 0, interrupt: 'exit', filter: false }, { width: 44, rows: 10, border: false });
    expectFullWrap(textRows[0]!.text);

    const desc = descriptionLines(MIXED, '› ', 44);
    expectFullWrap(desc[0]!);

    const choice = choiceLines({ key: 'k', kept: MIXED }, '› ', 44, true);
    expectFullWrap(choice[1]!);
  });

  it('picker: overlayPanelRows matches wrapped line count (2 lines, not 3)', () => {
    const overlay: PanelOverlay = { kind: 'capture', request: { title: MIXED, problemOf: () => undefined }, resolve: () => undefined };
    expect(overlayPanelRows(overlay, emptyEditor(), DEFAULT_KEY_TABLE, { columns: 44, rows: 20 })).toBe(2);
  });

  it('settings/layout: wrappedLines wraps mixed Japanese + ASCII prose', () => {
    const lines = wrappedLines(MIXED, 44);
    expectFullWrap(lines[0]!);
    expect(lines).toHaveLength(2);
  });

  it('question-panel: layoutQuestionPanel wraps question text without premature break', () => {
    const state: QuestionFlowState = {
      questions: [{ key: 'q1', question: MIXED, meta: { header: 'Q', options: [{ label: 'OK' }], multiSelect: false } }],
      index: 0,
      cursor: 0,
      checked: [],
      mode: 'choose',
      otherText: '',
      answers: {},
      error: undefined,
      complete: false,
    };
    const layout = layoutQuestionPanel({ state, columns: 48, waiting: 1, keys: DEFAULT_KEY_TABLE, submitted: false, screenReader: false });
    expectFullWrap(layout.questionLines[0]!);
  });

  it('prompt-panel: elicitationFieldsRows uses full width for Japanese + ASCII prompt messages', () => {
    const events = [
      { type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'mcp__s__ask', kind: 'other', title: 'ask', rawInput: {} },
      {
        type: 'tool.elicitation.requested',
        inputId: 'i1',
        callId: 'c1',
        server: 's',
        requests: [{ key: 'k1', mode: 'form', message: MIXED, requestedSchema: { type: 'object', properties: { a: { type: 'string' } } } }],
      },
    ];
    const elicitation = fold(events).elicitation!;
    const editor = emptyEditor();
    const rows = elicitationFieldsRows({ elicitation, title: 'ask', editor, columns: 48, waiting: 1, keys: DEFAULT_KEY_TABLE, screenReader: false });
    // Message fits in 2 lines at inner=44 (total lines for message=2 rather than 3 with premature wrap)
    const shortEvents = [
      events[0]!,
      {
        ...events[1]!,
        requests: [{ key: 'k1', mode: 'form', message: 'こんにちは', requestedSchema: { type: 'object', properties: { a: { type: 'string' } } } }],
      },
    ];
    const shortRows = elicitationFieldsRows({ elicitation: fold(shortEvents).elicitation!, title: 'ask', editor, columns: 48, waiting: 1, keys: DEFAULT_KEY_TABLE, screenReader: false });
    expect(rows - shortRows).toBe(1);
  });

  it('menu: invitationRows wraps mixed Japanese + ASCII invitation titles', () => {
    const rows = invitationRows({ profile: 'p', title: MIXED }, DEFAULT_KEY_TABLE, 44);
    expectFullWrap(rows[0]!);
  });
});
