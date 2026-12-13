import { escapeTerminalLine } from '@momonga/protocol';
import { FAILURE_DETAIL_LINE, FAILURE_REMEDY_LINE } from '../../failure.ts';
import { describeDenial } from '../../policy-messages.ts';
import { bannerRows, textLines } from '../startup.tsx';
import type { Entry, ToolEntry } from '../transcript.ts';
import { NO_FILE_LINKS } from './file-links.ts';
import type { FileLinks } from './file-links.ts';
import { markdownRowsWith, parseMarkdown } from './markdown.ts';
import type { Parsed, ParsePoint, References, TableDrawing } from './markdown.ts';
import type { StyleToken } from './tokens.ts';
import { openThoughtRows, thoughtRows } from './thought.ts';
import type { ThoughtEntry, ThoughtWrap } from './thought.ts';
import { bubbleWidth, bubbleWrapWidth } from './surface.ts';
import { elapsedSecondsOf, runningToolMark, TOOL_TREE_FIRST, TOOL_TREE_REST, toolBlockRows } from './tool-view.ts';
import type { RowFacts } from './tool-view.ts';
import { behindGutter, displayWidth, edgeRow, inertText, withoutTabs, wrapLine, wrapText } from './wrap.ts';
import type { Link, Row, RowFill, Span, WrapOptions } from './wrap.ts';

export const shown = inertText;

export const toolMark = (status: ToolEntry['status']): string => {
  switch (status) {
    case 'completed':
      return '✓';
    case 'failed':
      return '✗';
    case 'unknown':
      return '?';
    case 'running':
      return '…';
    case 'awaiting_approval':
      return '!';
    case 'requested':
      return '·';
  }
};

const NOTICE_TOKENS: Readonly<Record<Extract<Entry, { kind: 'notice' }>['level'], StyleToken>> = { error: 'error', warning: 'warning', info: 'notice' };

const errorLineToken = (line: string, index: number): StyleToken => {
  if (index === 0) return 'error';
  if (line.startsWith(FAILURE_DETAIL_LINE)) return 'dim';
  return line.startsWith(FAILURE_REMEDY_LINE) ? 'accent' : 'error';
};

const errorRows = (text: string, width: number): Row[] => text.split('\n').flatMap((line, index) => wrapText(shown(line), width, { token: errorLineToken(line, index) }));

const STATUS_BADGE_TOKENS: Readonly<Record<string, StyleToken>> = {
  '[BLOCKED]': 'success',
  '[PROVED ]': 'success',
  '[VALID]': 'success',
  '[PASS]': 'success',
  '[OK  ]': 'success',
  '[contracted]': 'success',
  '[REFUTED]': 'error',
  '[LEAKED ]': 'error',
  '[ERROR  ]': 'error',
  '[FAIL]': 'error',
  '[DENY]': 'error',
  '[TAMPERED]': 'error',
  '[tampered]': 'error',
  '[NOTES  ]': 'warning',
  '[SKIPPED]': 'warning',
  '[N/A    ]': 'warning',
  '[UNKNOWN]': 'warning',
  '[WARN]': 'warning',
  '[key missing]': 'warning',
  '[plain]': 'dim',
};

const STATUS_BADGE_PATTERN = /\[(?:BLOCKED|PROVED |VALID|PASS|OK  |contracted|REFUTED|LEAKED |ERROR  |FAIL|DENY|TAMPERED|tampered|NOTES  |SKIPPED|N\/A    |UNKNOWN|WARN|key missing|plain)\]/g;
const COMMAND_ERROR_LINE = /^(?:Refuted:|sandbox check failed\b|MODEL MISMATCH:|\/[a-z0-9-]+ (?:exited with code [1-9]\d*|stopped:|was not run:)|error:|\s*policyError:)/i;
const COMMAND_SUCCESS_LINE = /^(?:No rule is refuted|\d+\/\d+ (?:applicable )?boundaries verified in )/;
const COMMAND_WARNING_LINE = /^(?:Unknown:|\s*warning:)/i;
const COMMAND_SECTION_LINE = /^(?:Outside the proof:|Commands|Keys|Mouse|Status|(?:skills|tracePolicies) \(\d+\):)$/;
const COMMAND_TITLE_LINE = /^(?:policy verification of |sandbox check on )/;
const KEY_VALUE_LINE = /^(\s*)(status|counterexample|replay|proves|does not prove|note|model|folder|security|run|entries|checked|usage|time per phase|Unix sockets|description|location|policy|settingsPolicy|authority|seal|taint)(:\s*)(.*)$/;

const wrapLineWithSpans = (line: string, width: number, lineSpans: readonly Span[], options: WrapOptions = {}): Row[] => {
  const rows = wrapLine(line, width, options);
  if (lineSpans.length === 0) return rows;
  let offset = 0;
  return rows.map((row, index) => {
    const prefixLength = (index === 0 ? (options.first ?? '') : (options.rest ?? '')).length;
    const rowStart = offset;
    const rowEnd = offset + row.text.length - prefixLength;
    offset = rowEnd;
    const mapped: Span[] = [];
    for (const [start, end, token] of lineSpans) {
      if (start < rowEnd && end > rowStart) {
        mapped.push([Math.max(start, rowStart) - rowStart + prefixLength, Math.min(end, rowEnd) - rowStart + prefixLength, token]);
      }
    }
    return mapped.length === 0 ? row : { ...row, spans: [...row.spans, ...mapped] };
  });
};

const wrapTextWithSpans = (text: string, width: number, textSpans: readonly Span[], options: WrapOptions = {}): Row[] => {
  let lineStart = 0;
  return text.split('\n').flatMap((line, index) => {
    const lineEnd = lineStart + line.length;
    const lineSpans: Span[] = [];
    for (const [start, end, token] of textSpans) {
      if (start < lineEnd && end > lineStart) {
        lineSpans.push([Math.max(start, lineStart) - lineStart, Math.min(end, lineEnd) - lineStart, token]);
      }
    }
    lineStart = lineEnd + 1;
    return wrapLineWithSpans(line, width, lineSpans, index === 0 ? options : { ...options, first: options.rest ?? '' });
  });
};

const statusValueSpans = (key: string, valueStart: number, value: string): Span[] => {
  if (value === '') return [];
  const end = valueStart + value.length;
  if (key === 'counterexample') return [[valueStart, end, 'error'], [valueStart, end, 'bold']];
  if (key === 'replay') return value.startsWith('MODEL MISMATCH:') ? [[valueStart, end, 'error'], [valueStart, end, 'bold']] : [[valueStart, end, 'warning']];
  if (key === 'status') {
    if (/^valid\b/.test(value)) return [[valueStart, end, 'success'], [valueStart, end, 'bold']];
    if (/^(?:tampered|key_missing)\b/.test(value)) return [[valueStart, end, 'error'], [valueStart, end, 'bold']];
    if (/^(?:unsealed|legacy)\b/.test(value)) return [[valueStart, end, 'warning']];
  }
  return [];
};

const commandOutputLineRows = (line: string, width: number): Row[] => {
  if (COMMAND_ERROR_LINE.test(line)) return wrapLineWithSpans(line, width, [[0, line.length, 'error'], [0, line.length, 'bold']]);
  if (COMMAND_SUCCESS_LINE.test(line)) return wrapLineWithSpans(line, width, [[0, line.length, 'success'], [0, line.length, 'bold']]);
  if (COMMAND_WARNING_LINE.test(line)) return wrapLine(line, width, { token: 'warning' });
  if (COMMAND_SECTION_LINE.test(line)) return wrapLineWithSpans(line, width, [[0, line.length, 'accent'], [0, line.length, 'bold']]);
  if (COMMAND_TITLE_LINE.test(line)) return wrapLine(line, width, { token: 'bold' });

  const spans: Span[] = [];
  for (const match of line.matchAll(STATUS_BADGE_PATTERN)) {
    const token = STATUS_BADGE_TOKENS[match[0]];
    if (token === undefined) continue;
    const start = match.index;
    const end = start + match[0].length;
    spans.push([start, end, token]);
    if (token !== 'dim') spans.push([start, end, 'bold']);
  }
  const kv = KEY_VALUE_LINE.exec(line);
  if (kv !== null) {
    const labelStart = kv[1]?.length ?? 0;
    const labelEnd = labelStart + (kv[2]?.length ?? 0) + 1;
    spans.push([labelStart, labelEnd, 'accent']);
    const valueStart = labelStart + (kv[2]?.length ?? 0) + (kv[3]?.length ?? 0);
    spans.push(...statusValueSpans(kv[2] ?? '', valueStart, kv[4] ?? ''));
  }
  return wrapLineWithSpans(line, width, spans);
};

const commandOutputRows = (text: string, width: number): Row[] => shown(text).split('\n').flatMap((line) => commandOutputLineRows(line, width));

const ENDED: readonly ToolEntry['status'][] = ['completed', 'failed', 'unknown'];

const TOOL_STATUS_TOKENS: Readonly<Record<ToolEntry['status'], StyleToken>> = {
  completed: 'success',
  failed: 'error',
  awaiting_approval: 'warning',
  running: 'accent',
  requested: 'dim',
  unknown: 'dim',
};

const KNOWN_TOOL_VERB_PREFIXES: readonly string[] = [
  'Read output of ',
  'Read output ',
  'Search history for ',
  'Read history of ',
  'Search memories for ',
  'Send message to ',
  'Read ',
  'Edit ',
  'Write ',
  'Glob ',
  'Grep ',
  'Fetch ',
  'Search ',
  'LSP ',
  'Stop ',
];

const toolVerbSpanLength = (entry: ToolEntry, title: string): number | undefined => {
  const matched = KNOWN_TOOL_VERB_PREFIXES.find((prefix) => title.startsWith(prefix));
  if (matched !== undefined) return matched.length - 1;
  if (entry.name !== undefined && entry.name !== '' && title.toLowerCase().startsWith(`${entry.name.toLowerCase()} `)) {
    return entry.name.length;
  }
  return undefined;
};

const isShellCommandTitle = (entry: ToolEntry, title: string): boolean => entry.toolKind === 'execute' || title.startsWith('! ') || title.startsWith('!! ');

const toolHeaderRows = (entry: ToolEntry, width: number, a11y: RowFacts['a11y']): Row[] => {
  const mark = entry.status === 'running' ? runningToolMark(entry, a11y) : toolMark(entry.status);
  const shownTitle = shown(entry.title);
  const suffix = entry.status === 'running' ? ` · ${elapsedSecondsOf(entry)}s` : '';
  const fullText = `${mark} ${shownTitle}${suffix}`;
  const titleStart = mark.length + 1;
  const titleEnd = titleStart + shownTitle.length;
  const spans: Span[] = [[0, mark.length, TOOL_STATUS_TOKENS[entry.status]]];
  if (shownTitle.length > 0) {
    const verbLength = toolVerbSpanLength(entry, shownTitle);
    if (verbLength !== undefined) {
      spans.push([titleStart, titleStart + verbLength, 'banner.fur'], [titleStart, titleStart + verbLength, 'bold']);
    } else if (!isShellCommandTitle(entry, shownTitle)) {
      spans.push([titleStart, titleEnd, 'bold']);
    }
  }
  if (suffix.length > 0) spans.push([titleEnd, fullText.length, 'dim']);
  return wrapTextWithSpans(fullText, width, spans, { files: entry.fileLinks ?? NO_FILE_LINKS });
};

const toolDenialRows = (denial: NonNullable<ToolEntry['denial']>, width: number, screenReader: boolean): Row[] => {
  const reason = withoutTabs(escapeTerminalLine(describeDenial(denial)));
  if (screenReader) return wrapText(reason, width, { token: 'error' });
  return wrapTextWithSpans(reason, width, [[0, reason.length, 'error']], { first: TOOL_TREE_FIRST, rest: TOOL_TREE_REST }).map((row, index) => {
    if (index !== 0 || row.text.length === 0) return row;
    const prefixEnd = Math.min(row.text.length, TOOL_TREE_FIRST.length);
    return { ...row, spans: [[0, prefixEnd, 'dim'], ...row.spans] };
  });
};

const toolRows = (entry: ToolEntry, width: number, { keys, a11y, filled }: RowFacts): Row[] => {
  if (a11y.screenReader && !ENDED.includes(entry.status)) return [];
  return [
    ...toolHeaderRows(entry, width, a11y),
    ...(entry.status === 'failed' && entry.denial !== undefined ? toolDenialRows(entry.denial, width, a11y.screenReader) : []),
    ...toolBlockRows(entry, width, keys, { screenReader: a11y.screenReader, filled: filled === true }),
  ];
};

const BUBBLE_PADDING = '  ';
const USER_PREFIX = '> ';
const USER_REST = '  ';

const NO_ATTACHMENTS: readonly string[] = [];

const attachmentRowsOf = (attachments: readonly string[], width: number): Row[] => attachments.flatMap((line) => wrapText(shown(line), width, { token: 'dim' }));

const nonLinkSpans = (length: number, links: readonly Link[] | undefined, token: StyleToken): Span[] => {
  if (length === 0) return [];
  if (links === undefined || links.length === 0) return [[0, length, token]];
  const sorted = [...links].sort((first, second) => first[0] - second[0]);
  const spans: Span[] = [];
  let cursor = 0;
  for (const [start, end] of sorted) {
    const clampedStart = Math.max(cursor, Math.min(start, length));
    if (clampedStart > cursor) spans.push([cursor, clampedStart, token]);
    cursor = Math.max(cursor, Math.min(end, length));
  }
  if (cursor < length) spans.push([cursor, length, token]);
  return spans;
};

const paintUserRows = (rows: readonly Row[]): Row[] => rows.map((row) => ({ ...row, spans: nonLinkSpans(row.text.length, row.links, 'user') }));

const bubbleRows = (text: string, attachments: readonly string[], width: number): Row[] => {
  const room = bubbleWrapWidth(width);
  const wrapAt = Math.max(1, room < 1 ? width - 2 * BUBBLE_PADDING.length : room);
  const inner = [...paintUserRows(wrapText(shown(text), wrapAt)), ...attachmentRowsOf(attachments, wrapAt)];
  const widest = Math.max(...inner.map((row) => displayWidth(row.text)));
  const fill: RowFill = { surface: 'surface.user', from: width - bubbleWidth(width, widest), to: width };
  return [edgeRow('top', fill), ...inner.map((row) => behindGutter(row, `${' '.repeat(fill.from)}${BUBBLE_PADDING}`, [], [fill])), edgeRow('bottom', fill)];
};

const plainUserRows = (text: string, width: number, screenReader: boolean): Row[] => {
  const rows = wrapText(shown(text), width, { first: USER_PREFIX, rest: USER_REST });
  return screenReader ? rows : paintUserRows(rows);
};

const userRows = (entry: Extract<Entry, { kind: 'user' }>, width: number, facts: RowFacts): Row[] => {
  const attachments = entry.attachments ?? NO_ATTACHMENTS;
  if (entry.peer !== true && facts.filled === true) return bubbleRows(entry.text, attachments, width);
  const text = entry.peer === true ? wrapText(shown(entry.text), width, { first: '← ', rest: '  ', token: 'notice' }) : plainUserRows(entry.text, width, facts.a11y.screenReader);
  return [...text, ...attachmentRowsOf(attachments, width)];
};

const tablesOf = ({ a11y }: RowFacts): TableDrawing => (a11y.screenReader ? 'records' : 'grid');

export const assistantTextRows = (text: string, width: number, facts: RowFacts, files: FileLinks): Row[] =>
  markdownRowsWith(text, width, { tables: tablesOf(facts), files, filled: facts.filled === true, codeCopyButton: facts.codeCopyButton === true });

export type AnswerReading = { references: References; files: FileLinks; settled: boolean; unit: boolean };

export const answerRowsFrom = (text: string, from: ParsePoint, width: number, reading: AnswerReading, facts: RowFacts): Parsed =>
  parseMarkdown(text, from, width, { ...reading, tables: tablesOf(facts), filled: facts.filled === true, codeCopyButton: facts.codeCopyButton === true });

export const plainTextRows = (text: string, width: number): Row[] => wrapText(shown(text), width, { links: false });

const UNSPOKEN_THOUGHT: ThoughtWrap = { width: 0, window: 0, characters: 0, wrapped: 0, kept: [], rows: [] };

export const openThoughtRowsFrom = (entry: ThoughtEntry, width: number, before: ThoughtWrap | undefined, { a11y }: RowFacts): ThoughtWrap => (a11y.screenReader ? UNSPOKEN_THOUGHT : openThoughtRows(entry, width, before));

const plainBannerRows = (banner: Extract<Entry, { kind: 'banner' }>['banner'], width: number): Row[] =>
  [...textLines(banner.config, banner.model, banner.cwd), ...banner.notices.map((notice) => `! ${notice}`)].flatMap((line) => wrapText(shown(line), width));

const planItemRows = (item: Extract<Entry, { kind: 'plan' }>['entries'][number], width: number): Row[] => {
  const box = item.status === 'completed' ? '[x]' : item.status === 'in_progress' ? '[~]' : '[ ]';
  const text = shown(`${box} ${item.content}`);
  const spans: Span[] =
    item.status === 'completed'
      ? [[0, box.length, 'success'], [box.length, text.length, 'dim']]
      : item.status === 'in_progress'
        ? [[0, text.length, 'accent'], [0, text.length, 'bold']]
        : [[0, box.length, 'dim']];
  return wrapTextWithSpans(text, width, spans);
};

export const rowsOfEntry = (entry: Entry, width: number, facts: RowFacts): Row[] => {
  switch (entry.kind) {
    case 'banner':
      if (facts.hideBannerChrome === true && !facts.a11y.screenReader) {
        return entry.banner.notices.flatMap((notice) => wrapText(shown(`! ${notice}`), width, { token: 'warning', links: false }));
      }
      return facts.a11y.screenReader
        ? plainBannerRows(entry.banner, width)
        : bannerRows(facts.bannerFigure === undefined ? entry.banner : { ...entry.banner, figure: entry.banner.figure && facts.bannerFigure }, width, facts.filled === true);
    case 'user':
      return userRows(entry, width, facts);
    case 'assistant':
      return assistantTextRows(entry.text, width, facts, entry.fileLinks ?? NO_FILE_LINKS);
    case 'thought':
      return facts.a11y.screenReader && entry.endedAt === undefined ? [] : thoughtRows(entry, width);
    case 'tool':
      return toolRows(entry, width, facts);
    case 'plan':
      return entry.entries.flatMap((item) => planItemRows(item, width));
    case 'notice':
      return wrapText(shown(entry.text), width, { token: NOTICE_TOKENS[entry.level] });
    case 'error':
      return errorRows(entry.text, width);
    case 'info':
      return entry.tone === 'output' ? commandOutputRows(entry.text, width) : wrapText(shown(entry.text), width, { token: 'dim' });
    case 'wait':
      return entry.retired === true ? [] : wrapText(shown(entry.text), width, { token: 'dim' });
    case 'retired':
      return [];
  }
};
