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

export type CodeCopyAction = { readonly start: number; readonly end: number; readonly text: string };

export type Row = { text: string; spans: readonly Span[]; wrapped: boolean; prefixCols: number; links?: readonly Link[]; kind?: 'label' | 'edge'; edge?: EdgeSide; swing?: Row; fills?: readonly RowFill[]; copyButton?: CodeCopyAction };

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

const HALFWIDTH_KATAKANA = /[\uff61-\uff9f]/;
const NO_BREAK_AFTER = /^[([{\u2018\u201c\u3008\u300a\u300c\u300e\u3010\u3012\u3014\u3016\u3018\u301a\u301d\uff08\uff3b\uff5b\uff5f\uff62\uffe5]/u;
const NO_BREAK_BEFORE =
  /^[.,;:!?)\]}\u00b7\u2019\u201d\u2025\u2026\u203c\u2047-\u2049\u3001\u3002\u3005\u3009\u300b\u300d\u300f\u3011\u3015\u3017\u3019\u301b\u301c\u301e\u301f\u3033-\u3035\u303b\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308e\u3095\u3096\u309b-\u309e\u30a1\u30a3\u30a5\u30a7\u30a9\u30c3\u30e3\u30e5\u30e7\u30ee\u30f5\u30f6\u30fb-\u30fe\u31f0-\u31ff\uff01\uff09\uff0c\uff0e\uff1a\uff1b\uff1f\uff3d\uff5d\uff5e\uff60\uff61\uff63-\uff65\uff67-\uff70\uff9e\uff9f]/u;

const isBreakableScript = (segment: string): boolean => WIDE.test(segment) || HALFWIDTH_KATAKANA.test(segment);

const canBreakBetween = (prev: string, next: string): boolean => {
  if (prev === ' ' || prev === '\u3000') return true;
  if (next === ' ' || next === '\u3000') return false;
  if (NO_BREAK_AFTER.test(prev) || NO_BREAK_BEFORE.test(next)) return false;
  return isBreakableScript(prev) || isBreakableScript(next);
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
  const flushTail = (): void => {
    const tail = wrapLine(line.slice(rowStart), width, { first: rest, rest, links: false, ...(options.token === undefined ? {} : { token: options.token }) });
    for (const piece of tail) emit(rowStart + piece.text.length - rest.length);
  };
  const fit = (index: number, cells: number): boolean => {
    if (used + cells > width && breakAt !== undefined && breakAt > rowStart) {
      emit(breakAt);
      used = restWidth + (used - usedAtBreak);
      breakAt = undefined;
      if (used > width && firstWidth < restWidth) {
        flushTail();
        return true;
      }
    }
    if (used + cells > width && index > rowStart) {
      emit(index);
      used = restWidth;
      breakAt = undefined;
    }
    used += cells;
    return false;
  };
  if (isPrintableAscii(line)) {
    for (let index = 0; index < line.length; index += 1) {
      if (fit(index, 1)) return rows;
      if (line.charCodeAt(index) === 0x20) {
        breakAt = index + 1;
        usedAtBreak = used;
      }
    }
  } else {
    let prevSegment: string | undefined;
    for (const { segment, index } of graphemes.segment(line)) {
      if (prevSegment !== undefined && index > rowStart && canBreakBetween(prevSegment, segment)) {
        breakAt = index;
        usedAtBreak = used;
      }
      if (fit(index, graphemeWidth(segment))) return rows;
      prevSegment = segment;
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
    ...(row.copyButton === undefined ? {} : { copyButton: { ...row.copyButton, start: row.copyButton.start + shift, end: row.copyButton.end + shift } }),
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

/** Symmetric 1/2 : 1/2 middle truncation keeping leading and trailing segments within width. */
export const cutMiddleToWidth = (text: string, width: number): string => {
  if (width <= 0) return '';
  if (displayWidth(text) <= width) return text;
  const ellipsisWidth = displayWidth(ELLIPSIS);
  if (width <= ellipsisWidth) return ELLIPSIS;
  const inner = width - ellipsisWidth;
  const headBudget = Math.floor(inner / 2);
  const tailBudget = inner - headBudget;
  const segments = segmentsOf(text);
  let headCount = 0;
  let headUsed = 0;
  for (const { width: cells } of segments) {
    if (headUsed + cells > headBudget) break;
    headUsed += cells;
    headCount += 1;
  }
  const tail: string[] = [];
  let tailUsed = 0;
  for (let i = segments.length - 1; i >= headCount; i -= 1) {
    const seg = segments[i]!;
    if (tailUsed + seg.width > tailBudget) break;
    tailUsed += seg.width;
    tail.push(seg.segment);
  }
  const head = segments.slice(0, headCount).map((seg) => seg.segment).join('');
  return `${head}${ELLIPSIS}${tail.reverse().join('')}`;
};
