import { escapeTerminalBlock } from '@momonga/protocol';
import { displayWidth, withoutTabs, wrapLine } from '../screen/wrap.ts';
import { selectedText } from '../select.tsx';
import { SETTINGS_TITLE } from '../settings-screen.tsx';
import type { ListedItem, SettingsEntry, SettingsTab } from './entries.ts';
import { rowLines } from './row-lines.ts';

export type Focus = 'tabs' | 'list';

export type ScreenView = { readonly tab: SettingsTab; readonly focus: Focus; readonly search: string; readonly selected: string | undefined; readonly top: number; readonly scrolled: boolean };

export const INITIAL_VIEW: ScreenView = { tab: 'general', focus: 'list', search: '', selected: undefined, top: 0, scrolled: false };

export const TAB_NAMES: Readonly<Record<SettingsTab, string>> = { general: 'General', advanced: 'Advanced' };
export const TITLE_GAP = '   ';
export const SEARCH_PLACEHOLDER = 'Search settings…';
export const NO_MATCH = 'no match';

const SEARCH_BOX_ROWS = 3;
const TITLE_ROWS = 1;
const GAP_ROWS = 1;
const OPENS_MARK = ' ›';
const SELECTED_PREFIX = '› ';
const PLAIN_PREFIX = '  ';

export const wrappedLines = (text: string, width: number): string[] =>
  escapeTerminalBlock(text.replaceAll('\r\n', '\n'))
    .split('\n')
    .flatMap((part) => wrapLine(withoutTabs(part), Math.max(1, width), { links: false }).map((row) => row.text));

export const entriesOf = (items: readonly ListedItem[]): SettingsEntry[] => items.flatMap((item) => (item.kind === 'row' ? [item.entry] : []));

export const selectedEntry = (items: readonly ListedItem[], view: ScreenView): SettingsEntry | undefined => {
  const rows = entriesOf(items);
  return rows.find((entry) => entry.id === view.selected) ?? rows[0];
};

const shownLabel = (entry: SettingsEntry): string => (entry.value === '' && entry.opens ? `${entry.label}${OPENS_MARK}` : entry.label);

const shownValue = (entry: SettingsEntry): string => (entry.value === '' ? '' : `${entry.value}${entry.opens ? OPENS_MARK : ''}`);

export const rowTextOf = (entry: SettingsEntry): string => [shownLabel(entry), shownValue(entry)].filter((part) => part !== '').join('  ');

export type ShownLine = { readonly text: string; readonly kind: 'heading' | 'row' | 'selected' | 'empty'; readonly entry?: string };

const itemLines = (item: ListedItem, number: number, selected: boolean, valueColumn: number, width: number, screenReader: boolean): ShownLine[] => {
  if (item.kind === 'heading') return [{ text: item.label, kind: 'heading' }];
  if (screenReader) return [{ text: `${number}. ${rowTextOf(item.entry)}`, kind: 'row', entry: item.entry.id }];
  const prefix = selected ? SELECTED_PREFIX : PLAIN_PREFIX;
  const room = Math.max(1, width - displayWidth(prefix));
  const kind = selected ? 'selected' : 'row';
  return rowLines(shownLabel(item.entry), shownValue(item.entry), valueColumn, room).map((line, index) => ({ text: `${index === 0 ? prefix : ' '.repeat(displayWidth(prefix))}${line}`, kind, entry: item.entry.id }));
};

export type ScreenLayout = {
  readonly notice: readonly string[];
  readonly spoken: string | undefined;
  readonly lines: readonly ShownLine[];
  readonly listTop: number;
  readonly listRows: number;
  readonly top: number;
  readonly description: readonly string[];
  readonly hint: readonly string[];
};

export type LayoutInput = {
  readonly items: readonly ListedItem[];
  readonly view: ScreenView;
  readonly width: number;
  readonly height: number;
  readonly notice: string;
  readonly screenReader: boolean;
  readonly valueColumn: number;
  readonly hint: string;
  readonly unusable: (entry: SettingsEntry) => readonly string[];
};

const linesOfItems = (items: readonly ListedItem[], selectedId: string | undefined, valueColumn: number, width: number, screenReader: boolean): ShownLine[][] => {
  let number = 0;
  return items.map((item) => {
    if (item.kind === 'row') number += 1;
    return itemLines(item, number, item.kind === 'row' && item.entry.id === selectedId, valueColumn, width, screenReader);
  });
};

const linesFrom = (blocks: readonly ShownLine[][], from: number, to: number): number => blocks.slice(from, to + 1).reduce((sum, block) => sum + block.length, 0);

const lastTop = (blocks: readonly ShownLine[][], capacity: number): number => {
  let top = blocks.length;
  let used = 0;
  while (top > 0 && used + (blocks[top - 1]?.length ?? 0) <= capacity) {
    top -= 1;
    used += blocks[top]?.length ?? 0;
  }
  return Math.min(top, Math.max(0, blocks.length - 1));
};

export const fittedTop = (items: readonly ListedItem[], blocks: readonly ShownLine[][], view: ScreenView, capacity: number): number => {
  const highest = lastTop(blocks, capacity);
  if (view.scrolled) return Math.max(0, Math.min(view.top, highest));
  const at = items.findIndex((item) => item.kind === 'row' && item.entry.id === view.selected);
  if (at < 0) return 0;
  let top = Math.min(view.top, at);
  if (top === at && at > 0 && items[at - 1]?.kind === 'heading') top = at - 1;
  while (top < at && linesFrom(blocks, top, at) > capacity) top += 1;
  return top;
};

export const descriptionOf = (entry: SettingsEntry | undefined, view: ScreenView, width: number, unusable: (entry: SettingsEntry) => readonly string[]): string[] =>
  entry === undefined || view.focus !== 'list' ? [] : [entry.description, ...unusable(entry)].flatMap((line) => wrappedLines(line, width));

export const listCapacity = (input: LayoutInput, notice: readonly string[], spoken: boolean, description: number, hint: number): number =>
  Math.max(0, input.height - TITLE_ROWS - Math.max(1, notice.length) - SEARCH_BOX_ROWS - (spoken ? 1 : 0) - GAP_ROWS - description - hint);

export const screenLayout = (input: LayoutInput): ScreenLayout => {
  const { items, view, width, screenReader } = input;
  const entry = view.focus === 'list' ? selectedEntry(items, view) : undefined;
  const shownView = { ...view, selected: entry?.id ?? view.selected };
  const notice = input.notice === '' ? [] : wrappedLines(input.notice, width);
  const spoken = screenReader && entry !== undefined ? selectedText(rowTextOf(entry)) : undefined;
  const description = descriptionOf(entry, view, width, input.unusable);
  const hint = wrappedLines(input.hint, width);
  const listRows = listCapacity(input, notice, spoken !== undefined, description.length, hint.length);
  const blocks = linesOfItems(items, entry?.id, input.valueColumn, width, screenReader);
  const top = fittedTop(items, blocks, shownView, listRows);
  const lines: ShownLine[] = items.length === 0 ? [{ text: screenReader ? NO_MATCH : `${PLAIN_PREFIX}${NO_MATCH}`, kind: 'empty' }] : blocks.slice(top).flat().slice(0, listRows);
  return { notice, spoken, lines, listTop: TITLE_ROWS + Math.max(1, notice.length) + SEARCH_BOX_ROWS + (spoken === undefined ? 0 : 1), listRows, top, description, hint };
};

export const tabAt = (column: number): SettingsTab | undefined => {
  let start = displayWidth(SETTINGS_TITLE) + TITLE_GAP.length;
  for (const tab of ['general', 'advanced'] as const) {
    const end = start + displayWidth(TAB_NAMES[tab]);
    if (column >= start && column < end) return tab;
    start = end + TITLE_GAP.length;
  }
  return undefined;
};
