import { escapeTerminalBlock } from '@momonga/protocol';
import { TAB_COLUMNS } from './constants.ts';
import { ELLIPSIS } from './output-tail.ts';
import { fileLinksIn } from './file-links.ts';
import type { FileLinks } from './file-links.ts';
import type { FillName } from './theme.ts';
import type { StyleToken } from './tokens.ts';

export type Span = readonly [start: number, end: number, token: StyleToken];

export type LinkKind = 'web' | 'file';

export type Link = readonly [start: number, end: number, url: string, kind: LinkKind];

export type RowFill = { readonly surface: FillName; readonly from: number; readonly to: number };

export type EdgeSide = 'top' | 'bottom';

export type Row = { text: string; spans: readonly Span[]; wrapped: boolean; prefixCols: number; links?: readonly Link[]; kind?: 'label' | 'edge'; edge?: EdgeSide; swing?: Row; fills?: readonly RowFill[] };

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const ZERO_WIDTH = /^[\p{Mark}\p{Default_Ignorable_Code_Point}\p{Control}]+$/u;
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1F300}-\u{1F64F}\u{1F900}-\u{1F9FF}\u{1FA70}-\u{1FAFF}\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}|️/u;

export const isPrintableAscii = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
};

export const graphemeWidth = (segment: string): number => {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }
  if (ZERO_WIDTH.test(segment)) return 0;
  return WIDE.test(segment) ? 2 : 1;
};

export const segmentsOf = (text: string): { segment: string; index: number; width: number }[] => Array.from(graphemes.segment(text), ({ segment, index }) => ({ segment, index, width: graphemeWidth(segment) }));

export const displayWidth = (text: string): number => {
  if (isPrintableAscii(text)) return text.length;
  let width = 0;
  for (const { segment } of graphemes.segment(text)) width += graphemeWidth(segment);
  return width;
};

export const withoutTabs = (text: string): string => text.replaceAll('\t', ' '.repeat(TAB_COLUMNS));

export const inertText = (text: string): string => withoutTabs(escapeTerminalBlock(text.replaceAll('\r\n', '\n')));

const BARE_URL = /https?:\/\/[^\s<>"'`\\]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}]+$/;

const WEB_PROTOCOLS: readonly string[] = ['http:', 'https:'];

export const parseWebUrl = (text: string): URL | undefined => {
  const url = URL.parse(text);
  return url !== null && WEB_PROTOCOLS.includes(url.protocol) ? url : undefined;
};

export const linksOf = (text: string): Link[] =>
  Array.from(text.matchAll(BARE_URL), (match): Link => {
    const url = match[0].replace(TRAILING_PUNCTUATION, '');
    return [match.index, match.index + url.length, url, 'web'];
  }).filter(([, , url]) => parseWebUrl(url) !== undefined);

export type WrapOptions = { first?: string; rest?: string; token?: StyleToken; links?: boolean; files?: FileLinks };

const pieceOf = (line: string, from: number, to: number, prefix: string, prefixCols: number, wrapped: boolean, token: StyleToken | undefined, links: readonly Link[]): Row => {
  const text = `${prefix}${line.slice(from, to)}`;
  const shift = prefix.length - from;
  const within = links.filter(([start, end]) => start < to && end > from).map(([start, end, url, kind]): Link => [Math.max(start, from) + shift, Math.min(end, to) + shift, url, kind]);
  return {
    text,
    spans: token === undefined ? [] : [[0, text.length, token]],
    wrapped,
    prefixCols,
    ...(within.length === 0 ? {} : { links: within }),
  };
};

export const wrapLine = (line: string, width: number, options: WrapOptions = {}): Row[] => {
  const first = options.first ?? '';
  const rest = options.rest ?? '';
  const firstWidth = displayWidth(first);
  const restWidth = displayWidth(rest);
  const web = options.links === false ? [] : linksOf(line);
  const links = options.files === undefined ? web : [...web, ...fileLinksIn(line, options.files, [], web)];
  const rows: Row[] = [];
  let rowStart = 0;
  let used = firstWidth;
  let breakAt: number | undefined;
  let usedAtBreak = 0;
  const emit = (to: number): void => {
    const firstRow = rows.length === 0;
    rows.push(pieceOf(line, rowStart, to, firstRow ? first : rest, firstRow ? firstWidth : restWidth, !firstRow, options.token, links));
    rowStart = to;
  };
  if (isPrintableAscii(line)) {
    for (let index = 0; index < line.length; index += 1) {
      if (used + 1 > width && breakAt !== undefined && breakAt > rowStart) {
        emit(breakAt);
        used = restWidth + (used - usedAtBreak);
        breakAt = undefined;
      }
      if (used + 1 > width && index > rowStart) {
        emit(index);
        used = restWidth;
        breakAt = undefined;
      }
      used += 1;
      if (line.charCodeAt(index) === 0x20) {
        breakAt = index + 1;
        usedAtBreak = used;
      }
    }
  } else {
    for (const { segment, index } of graphemes.segment(line)) {
      const cells = graphemeWidth(segment);
      if (used + cells > width && breakAt !== undefined && breakAt > rowStart) {
        emit(breakAt);
        used = restWidth + (used - usedAtBreak);
        breakAt = undefined;
      }
      if (used + cells > width && index > rowStart) {
        emit(index);
        used = restWidth;
        breakAt = undefined;
      }
      used += cells;
      if (segment === ' ') {
        breakAt = index + segment.length;
        usedAtBreak = used;
      }
    }
  }
  emit(line.length);
  return rows;
};

export const wrapText = (text: string, width: number, options: WrapOptions = {}): Row[] =>
  text.split('\n').flatMap((line, index) => wrapLine(line, width, index === 0 ? options : { ...options, first: options.rest ?? '' }));

const textOf = (row: Row): string => {
  if (row.prefixCols <= 0) return row.text;
  let cells = 0;
  for (const { segment, index } of graphemes.segment(row.text)) {
    if (cells >= row.prefixCols) return row.text.slice(index);
    cells += graphemeWidth(segment);
  }
  return '';
};

export const logicalText = (rows: readonly Row[]): string => rows.map((row, index) => `${index === 0 || row.wrapped ? '' : '\n'}${textOf(row)}`).join('');

export const behindGutter = (row: Row, gutter: string, gutterSpans: readonly Span[], fills: readonly RowFill[]): Row => {
  const shift = gutter.length;
  return {
    ...row,
    text: `${gutter}${row.text}`,
    spans: [...gutterSpans, ...row.spans.map(([start, end, token]): Span => [start + shift, end + shift, token])],
    prefixCols: displayWidth(gutter) + row.prefixCols,
    ...(row.links === undefined ? {} : { links: row.links.map(([start, end, url, kind]): Link => [start + shift, end + shift, url, kind]) }),
    fills,
  };
};

export const edgeRow = (edge: EdgeSide, fill: RowFill): Row => ({ text: '', spans: [], wrapped: false, prefixCols: 0, kind: 'edge', edge, fills: [fill] });

export const cutToWidth = (text: string, width: number): string => {
  if (displayWidth(text) <= width) return text;
  let used = 0;
  let end = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    const cells = graphemeWidth(segment);
    if (used + cells > width - 1) break;
    used += cells;
    end = index + segment.length;
  }
  return `${text.slice(0, end)}${ELLIPSIS}`;
};
