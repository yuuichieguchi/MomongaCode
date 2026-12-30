import { createElement, useEffect, useEffectEvent, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import { DetailView, detailCapacity, detailPanelRows } from '../select.tsx';
import type { SelectFrame, TextRow } from '../select.tsx';
import type { KeyContext, KeyTable } from '../keys/table.ts';
import type { KeyEvent, TerminalEvent } from '../terminal/events.ts';
import { tickRunningTools, toggleNewestThought, toolOf } from '../transcript.ts';
import type { StoredResult, ToolEntry } from '../transcript.ts';
import type { ToolResultPage } from '@momonga/protocol';
import { SPINNER_FRAMES, STATIC_MARK } from '../terminal/marks.ts';
import type { A11y } from './a11y.ts';
import { WHEEL_ROWS } from './constants.ts';
import { fileLinksIn, NO_FILE_LINKS } from './file-links.ts';
import type { FileLinks } from './file-links.ts';
import { BLOCK_INDENT, DIFF_PREVIEW_ROWS, diffHeader, diffLines, diffRowCount, omittedText } from './diff.ts';
import type { ViewLine } from './diff.ts';
import type { ScreenTerminal } from './input.ts';
import { regionAt } from './layout.ts';
import type { RowAllocation } from './layout.ts';
import { MARKDOWN_UNIT_BYTES } from './markdown.ts';
import { byteLengthOf, ELLIPSIS, endWithinBytes } from './output-tail.ts';
import type { OutputTail } from './output-tail.ts';
import type { TranscriptStore } from './store.ts';
import { every } from './timers.ts';
import type { ScreenTimers } from './timers.ts';
import type { FillName } from './theme.ts';
import { styleOf } from './tokens.ts';
import type { StyleToken } from './tokens.ts';
import type { ViewWindow } from './viewport.ts';
import { cutToWidth, displayWidth, inertText, wrapLine } from './wrap.ts';
import type { Row } from './wrap.ts';

export const VIEWER_UNIT_BYTES = MARKDOWN_UNIT_BYTES;
export const TOOL_TICK_MS = 1000;

export type RowFacts = { readonly keys: KeyTable; readonly a11y: A11y; readonly bannerFigure?: boolean; readonly filled?: boolean; readonly hideBannerChrome?: boolean; readonly codeCopyButton?: boolean };

const VIEWER_CONTEXTS: readonly KeyContext[] = ['viewer'];
const CHAT_CONTEXTS: readonly KeyContext[] = ['chat'];

export const expandRowText = (hidden: number, keys: KeyTable): string => {
  const key = keys.keyHint('transcript.detail');
  return `${ELLIPSIS} +${hidden} lines${key === '' ? '' : ` (${key} to expand)`}`;
};

const inertLine = (line: string): string => inertText(line.endsWith('\r') ? line.slice(0, -1) : line);

const cutRow = (line: ViewLine, width: number): Row => {
  const text = cutToWidth(`${line.prefix}${inertLine(line.text)}`, width);
  return { text, spans: line.token === undefined ? [] : [[0, text.length, line.token]], wrapped: false, prefixCols: Math.min(width, displayWidth(line.prefix)) };
};

const linkedRow = (row: Row, files: FileLinks): Row => {
  const links = fileLinksIn(row.text, files, [], []);
  return links.length === 0 ? row : { ...row, links };
};

export const TOOL_TREE_FIRST = '  ⎿ ';
export const TOOL_TREE_REST = '    ';

const dimLine = (text: string, prefix: string = BLOCK_INDENT): ViewLine => ({ prefix, text, token: 'dim' });

const tailRows = (tail: OutputTail, width: number, keys: KeyTable, screenReader: boolean): Row[] => {
  const lines = [...(tail.hidden > 0 ? [expandRowText(tail.hidden, keys)] : []), ...tail.lines];
  if (screenReader) return lines.map((text) => cutRow(dimLine(text), width));
  return lines.map((text, index) => cutRow(dimLine(text, index === 0 ? TOOL_TREE_FIRST : TOOL_TREE_REST), width));
};

const DIFF_FILLS: Readonly<Partial<Record<StyleToken, FillName>>> = { 'diff.added': 'fill.added', 'diff.removed': 'fill.removed' };

const treeDiffLineRow = (line: ViewLine, width: number, filled: boolean): Row => {
  const prefix = `${TOOL_TREE_REST}${line.prefix.slice(BLOCK_INDENT.length)}`;
  const cut = cutRow({ ...line, prefix }, width);
  if (line.token !== 'diff.added' && line.token !== 'diff.removed') return cut;
  const fill = filled && width > TOOL_TREE_REST.length ? DIFF_FILLS[line.token] : undefined;
  return {
    ...cut,
    spans: cut.text.length > TOOL_TREE_REST.length ? [[TOOL_TREE_REST.length, cut.text.length, line.token]] : [],
    ...(fill === undefined ? {} : { fills: [{ surface: fill, from: TOOL_TREE_REST.length, to: width }] }),
  };
};

const diffRows = (diff: NonNullable<ToolEntry['diff']>, width: number, keys: KeyTable, screenReader: boolean, filled: boolean): Row[] => {
  const headerPrefix = screenReader ? '' : TOOL_TREE_FIRST;
  const headerCut = cutRow({ prefix: headerPrefix, text: diffHeader(diff) }, width);
  const header: Row =
    screenReader || headerCut.text.length === 0
      ? headerCut
      : { ...headerCut, spans: [[0, Math.min(headerCut.text.length, TOOL_TREE_FIRST.length), 'dim']] };
  if (diff.hunks === undefined) return [header];
  const rows = [header];
  const lines = diffLines(diff.hunks);
  for (let drawn = 0; drawn < DIFF_PREVIEW_ROWS; drawn += 1) {
    const next = lines.next();
    if (next.done === true) break;
    rows.push(screenReader ? cutRow(next.value, width) : treeDiffLineRow(next.value, width, filled));
  }
  const indent = screenReader ? BLOCK_INDENT : TOOL_TREE_REST;
  const hidden = diffRowCount(diff.hunks) - DIFF_PREVIEW_ROWS;
  if (hidden > 0) rows.push(cutRow(dimLine(expandRowText(hidden, keys), indent), width));
  if (diff.omitted !== undefined) rows.push(cutRow(dimLine(omittedText(diff.omitted), indent), width));
  return rows;
};

const POST_DIFF_PREVIEW_ROWS = 4;

export const postDiffNotesOf = (output: string | undefined): readonly string[] => {
  if (output === undefined || output === '') return [];
  const blastIdx = output.indexOf('\n\nBlast radius (');
  const lspIdx = output.indexOf('\n\nLSP diagnostics');
  const candidates = [blastIdx, lspIdx].filter((idx) => idx >= 0);
  if (candidates.length === 0) return [];
  const start = Math.min(...candidates) + 2;
  return output
    .slice(start)
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line.trim() !== '');
};

export const toolBlockRows = (entry: ToolEntry, width: number, keys: KeyTable, options: { screenReader?: boolean; filled?: boolean } = {}): Row[] => {
  if (entry.denial !== undefined) return [];
  const screenReader = options.screenReader === true;
  const filled = options.filled === true;
  if (entry.diff !== undefined) {
    const [header, ...rest] = diffRows(entry.diff, width, keys, screenReader, filled);
    const out = header === undefined ? rest : [linkedRow(header, entry.fileLinks ?? NO_FILE_LINKS), ...rest];
    const notes = postDiffNotesOf(entry.output);
    if (notes.length > 0) {
      const indent = screenReader ? BLOCK_INDENT : TOOL_TREE_REST;
      for (const line of notes.slice(0, POST_DIFF_PREVIEW_ROWS)) {
        out.push(cutRow({ prefix: indent, text: line }, width));
      }
      const hidden = notes.length - POST_DIFF_PREVIEW_ROWS;
      if (hidden > 0) out.push(cutRow(dimLine(expandRowText(hidden, keys), indent), width));
    }
    return out;
  }
  return entry.tail === undefined ? [] : tailRows(entry.tail, width, keys, screenReader);
};

export const elapsedSecondsOf = (entry: ToolEntry): number => Math.max(0, Math.floor((entry.shownAt - (entry.startedAt ?? entry.calledAt)) / 1000));

export const runningToolMark = (entry: ToolEntry, a11y: A11y): string => {
  const seconds = elapsedSecondsOf(entry);
  return a11y.reducedMotion ? STATIC_MARK : (SPINNER_FRAMES[seconds % SPINNER_FRAMES.length] ?? STATIC_MARK);
};

export const runningToolText = (entry: ToolEntry, a11y: A11y): string => `${runningToolMark(entry, a11y)} ${entry.title} · ${elapsedSecondsOf(entry)}s`;


export const hasOutput = (entry: ToolEntry): boolean => entry.denial === undefined && (entry.diff !== undefined || entry.tail !== undefined);

export const isExpandRow = (row: Row): boolean => {
  const hasTreePrefix = row.prefixCols === TOOL_TREE_FIRST.length && (row.text.startsWith(TOOL_TREE_FIRST) || row.text.startsWith(TOOL_TREE_REST));
  const hasPlainPrefix = row.prefixCols === BLOCK_INDENT.length && row.text.startsWith(BLOCK_INDENT);
  return (hasTreePrefix || hasPlainPrefix) && /^… \+\d+ lines/.test(row.text.slice(row.prefixCols));
};

export function* outputViewLines(output: string): Generator<ViewLine> {
  const end = output.endsWith('\n') ? output.length - 1 : output.length;
  if (end === 0) return;
  let from = 0;
  while (from <= end) {
    const found = output.indexOf('\n', from);
    const stop = found === -1 || found > end ? end : found;
    let continued = false;
    do {
      const to = endWithinBytes(output, from, stop, VIEWER_UNIT_BYTES);
      yield { prefix: '', text: output.slice(from, to), ...(continued ? { continued } : {}) };
      continued = true;
      from = to;
    } while (from < stop);
    from = stop + 1;
  }
}

function* diffViewLines(diff: NonNullable<ToolEntry['diff']>, output?: string): Generator<ViewLine> {
  yield { prefix: '', text: diffHeader(diff) };
  if (diff.hunks === undefined) return;
  yield* diffLines(diff.hunks);
  if (diff.omitted !== undefined) yield dimLine(omittedText(diff.omitted));
  const notes = postDiffNotesOf(output);
  if (notes.length > 0) {
    yield { prefix: '', text: '' };
    for (const line of notes) yield { prefix: '', text: line };
  }
}

export const entryViewLines = (entry: ToolEntry): Iterator<ViewLine> => (entry.diff !== undefined ? diffViewLines(entry.diff, entry.output) : outputViewLines(entry.output ?? ''));

export type StoredResultReader = (stored: StoredResult, offset: number) => Promise<ToolResultPage>;

export const storedOutputOf = async (read: StoredResultReader, stored: StoredResult): Promise<string> => {
  const pages: string[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const page: ToolResultPage = await read(stored, offset);
    if (page.next !== null && page.next <= offset) throw new Error(`the stored result of ${stored.callId} did not advance past byte ${offset}`);
    pages.push(page.text);
    offset = page.next;
  }
  return pages.join('');
};

export const fullViewLines = async (entry: ToolEntry, read: StoredResultReader): Promise<Iterator<ViewLine>> =>
  entry.diff !== undefined || entry.stored === undefined ? entryViewLines(entry) : outputViewLines(await storedOutputOf(read, entry.stored));

export type Pager = { readonly rows: readonly Row[]; complete(): boolean; fillUnit(): void; fill(through: number): void };

export const createPager = (lines: Iterator<ViewLine>, width: number): Pager => {
  const rows: Row[] = [];
  let done = false;
  const fillUnit = (): void => {
    for (let taken = 0; !done && taken < VIEWER_UNIT_BYTES; ) {
      const next = lines.next();
      if (next.done === true) {
        done = true;
        return;
      }
      const line = next.value;
      taken += byteLengthOf(line.text) + 1;
      const wrapped = wrapLine(inertLine(line.text), width, { first: line.prefix, rest: ' '.repeat(displayWidth(line.prefix)), links: false, ...(line.token === undefined ? {} : { token: line.token }) });
      wrapped.forEach((row, index) => rows.push(index === 0 && line.continued === true ? { ...row, wrapped: true } : row));
    }
  };
  return {
    rows,
    complete: () => done,
    fillUnit,
    fill: (through) => {
      while (!done && rows.length < through) fillUnit();
    },
  };
};

const textRowOf = (row: Row): TextRow => {
  const style = styleOf(row.spans.map((span) => span[2]));
  return { text: row.text, ...(style.color === undefined ? {} : { color: style.color }), ...(style.dimColor === true ? { dim: true } : {}), ...(style.bold === true ? { bold: true } : {}) };
};

export type ToolViewHost = {
  store: TranscriptStore;
  terminal: ScreenTerminal;
  now(): number;
  timers: ScreenTimers;
  keys: KeyTable;
  a11y: A11y;
  frame: SelectFrame;
  yielded: boolean;
  window: ViewWindow | undefined;
  opening: ToolViewOpening;
  allocation: RowAllocation;
  paneRows: number;
  readStoredResult: StoredResultReader;
  reportError(error: unknown): void;
};

export type ToolView = { shown: boolean; view: ReactNode; showNewest(): void; key(event: KeyEvent, keys: KeyTable): boolean; expandsAt(screenRow: number): boolean };

type Opened = { callId: string; index: number; width: number; lines: () => Iterator<ViewLine>; pager: Pager; top: number };

export type ToolViewOpening = { current: Opened | undefined };

export const useToolViewOpening = (): ToolViewOpening => useRef<Opened | undefined>(undefined);

export const toolViewShown = (opening: ToolViewOpening, store: TranscriptStore, width: number, yielded: boolean): boolean => {
  const shown = opening.current;
  if (shown === undefined || yielded) return false;
  return shown.width === width || toolOf(store, shown.callId) !== undefined;
};

const shownOpened = (opening: ToolViewOpening, store: TranscriptStore, frame: SelectFrame, yielded: boolean): Opened | undefined => {
  const shown = opening.current;
  if (shown === undefined || yielded) return undefined;
  if (shown.width === frame.width) return shown;
  if (toolOf(store, shown.callId) === undefined) return undefined;
  const rewrapped: Opened = { ...shown, width: frame.width, pager: createPager(shown.lines(), frame.width), top: 0 };
  rewrapped.pager.fill(detailCapacity(frame) + 1);
  opening.current = rewrapped;
  return rewrapped;
};

export type ToolViewWindow = { readonly text: readonly TextRow[]; readonly rows: number };

export const toolViewWindow = (opening: ToolViewOpening, store: TranscriptStore, frame: SelectFrame, yielded: boolean): ToolViewWindow | undefined => {
  const opened = shownOpened(opening, store, frame, yielded);
  if (opened === undefined) return undefined;
  const text = opened.pager.rows.slice(opened.top, opened.top + detailCapacity(frame)).map(textRowOf);
  return { text, rows: detailPanelRows(text, frame, 0) };
};

const toolAt = (store: TranscriptStore, index: number): ToolEntry | undefined => {
  const { entry } = store.at(index);
  return entry.kind === 'tool' ? entry : undefined;
};

const findTool = (store: TranscriptStore, from: number, step: 1 | -1, wanted: (entry: ToolEntry) => boolean): { index: number; entry: ToolEntry } | undefined => {
  for (let index = from; index >= 0 && index < store.count(); index += step) {
    const entry = toolAt(store, index);
    if (entry !== undefined && wanted(entry)) return { index, entry };
  }
  return undefined;
};

export const useToolView = (host: ToolViewHost): ToolView => {
  const { store, terminal, timers, now } = host;
  const opened = host.opening;
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const running = store.state().runningTools.length > 0 && !host.a11y.screenReader;
  const tickTools = useEffectEvent((): void => tickRunningTools(store, now()));

  useEffect(() => (running ? every(timers, TOOL_TICK_MS, () => tickTools()) : undefined), [running, timers]);

  const capacity = (): number => detailCapacity(host.frame);

  const place = (target: Opened, top: number): void => {
    target.pager.fill(Math.max(0, top) + capacity() + 1);
    target.top = Math.max(0, Math.min(top, target.pager.rows.length - capacity()));
    redraw();
  };

  const open = (index: number, entry: ToolEntry): void => {
    const lines = (): Iterator<ViewLine> => entryViewLines(entry);
    const next: Opened = { callId: entry.callId, index, width: host.frame.width, lines, pager: createPager(lines(), host.frame.width), top: 0 };
    opened.current = next;
    place(next, 0);
    if (entry.diff !== undefined || entry.stored === undefined) return;
    storedOutputOf(host.readStoredResult, entry.stored)
      .then((full) => {
        const shown = opened.current;
        if (shown?.callId !== entry.callId || shown.index !== index) return;
        const fullLines = (): Iterator<ViewLine> => outputViewLines(full);
        const loaded: Opened = { ...shown, lines: fullLines, pager: createPager(fullLines(), shown.width) };
        opened.current = loaded;
        place(loaded, shown.top);
      })
      .catch(host.reportError);
  };

  const close = (): void => {
    opened.current = undefined;
    redraw();
  };

  const current = (): Opened | undefined => shownOpened(opened, store, host.frame, host.yielded);

  const toEnd = async (target: Opened): Promise<void> => {
    while (!target.pager.complete()) {
      target.pager.fillUnit();
      await new Promise<void>((resolve) => {
        timers.setTimeout(resolve, 0);
      });
      if (opened.current !== target) return;
    }
    place(target, target.pager.rows.length);
  };

  const step = (target: Opened, direction: 1 | -1): void => {
    const found = findTool(store, target.index + direction, direction, hasOutput);
    if (found !== undefined) open(found.index, found.entry);
  };

  const showNewest = (): void => {
    const { newestThought, newestExpandableTool } = store.state();
    const newest = newestExpandableTool === undefined ? undefined : store.byKey(newestExpandableTool);
    const index = newest === undefined ? undefined : store.indexOfId(newest.id);
    const tool = index === undefined || newest?.entry.kind !== 'tool' ? undefined : { index, entry: newest.entry };
    const thought = newestThought === undefined ? undefined : store.byKey(newestThought);
    if (tool !== undefined && (thought === undefined || store.at(tool.index).id > thought.id)) open(tool.index, tool.entry);
    else if (thought !== undefined) toggleNewestThought(store);
  };

  const key = (event: KeyEvent, keys: KeyTable): boolean => {
    const shown = current();
    if (shown === undefined) return false;
    const action = keys.actionOf(VIEWER_CONTEXTS, event, 'plain');
    if (action === undefined) return keys.actionOf(CHAT_CONTEXTS, event) !== 'prompt.interrupt';
    if (action === 'viewer.close') close();
    else if (action === 'viewer.older') step(shown, -1);
    else if (action === 'viewer.newer') step(shown, 1);
    else if (action === 'viewer.up') place(shown, shown.top - 1);
    else if (action === 'viewer.down') place(shown, shown.top + 1);
    else if (action === 'viewer.pageUp') place(shown, shown.top - capacity());
    else if (action === 'viewer.pageDown') place(shown, shown.top + capacity());
    else if (action === 'viewer.first') place(shown, 0);
    else if (action === 'viewer.last') toEnd(shown).catch(host.reportError);
    return true;
  };

  const expandAt = (screenRow: number): { index: number; entry: ToolEntry } | undefined => {
    if (host.window === undefined || host.yielded || current() !== undefined) return undefined;
    const hit = regionAt(host.allocation, screenRow, host.paneRows);
    const visible = hit?.region === 'viewport' ? host.window.rows[hit.row] : undefined;
    const index = visible === undefined ? undefined : store.indexOfId(visible.entryId);
    const entry = index === undefined ? undefined : toolAt(store, index);
    return visible !== undefined && index !== undefined && entry !== undefined && isExpandRow(visible.row) ? { index, entry } : undefined;
  };

  const onEvent = useEffectEvent((event: TerminalEvent): boolean => {
    if (event.type !== 'mouse') return false;
    const shown = current();
    if (shown !== undefined) {
      if (event.button === 'wheel-up') place(shown, shown.top - WHEEL_ROWS);
      else if (event.button === 'wheel-down') place(shown, shown.top + WHEEL_ROWS);
      return true;
    }
    if (event.kind !== 'release' || event.button !== 'left') return false;
    const expand = expandAt(event.row);
    if (expand !== undefined) open(expand.index, expand.entry);
    return false;
  });

  useEffect(() => terminal.input.claim('tool-view', (event) => onEvent(event)), [terminal]);

  const drawn = toolViewWindow(opened, store, host.frame, host.yielded);
  return {
    shown: drawn !== undefined,
    view: drawn === undefined ? null : createElement(DetailView, { text: drawn.text, frame: host.frame, top: 0, keys: host.keys }),
    showNewest,
    key,
    expandsAt: (screenRow) => expandAt(screenRow) !== undefined,
  };
};
