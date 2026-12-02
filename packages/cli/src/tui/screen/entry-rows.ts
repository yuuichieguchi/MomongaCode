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
import { onToolSurface, runningToolText, toolBlockRows, toolSurfaceWidth } from './tool-view.ts';
import type { RowFacts } from './tool-view.ts';
import { behindGutter, displayWidth, edgeRow, inertText, withoutTabs, wrapLine, wrapText } from './wrap.ts';
import type { Row, RowFill, Span } from './wrap.ts';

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

const wrapLineWithSpans = (line: string, width: number, lineSpans: readonly Span[]): Row[] => {
  const rows = wrapLine(line, width);
  if (lineSpans.length === 0) return rows;
  let offset = 0;
  return rows.map((row) => {
    const rowStart = offset;
    const rowEnd = offset + row.text.length;
    offset = rowEnd;
    const mapped: Span[] = [];
    for (const [start, end, token] of lineSpans) {
      if (start < rowEnd && end > rowStart) {
        mapped.push([Math.max(start, rowStart) - rowStart, Math.min(end, rowEnd) - rowStart, token]);
      }
    }
    return mapped.length === 0 ? row : { ...row, spans: [...row.spans, ...mapped] };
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

const plainToolRows = (entry: ToolEntry, width: number, { keys, a11y }: RowFacts): Row[] => {
  if (a11y.screenReader && !ENDED.includes(entry.status)) return [];
  return [
    ...wrapText(shown(entry.status === 'running' ? runningToolText(entry, a11y) : `${toolMark(entry.status)} ${entry.title}`), width, { files: entry.fileLinks ?? NO_FILE_LINKS }),
    ...(entry.status === 'failed' && entry.denial !== undefined ? wrapText(withoutTabs(escapeTerminalLine(describeDenial(entry.denial))), width, { token: 'error' }) : []),
    ...toolBlockRows(entry, width, keys),
  ];
};

const toolRows = (entry: ToolEntry, width: number, facts: RowFacts): Row[] => {
  if (facts.filled === true) return onToolSurface(plainToolRows(entry, toolSurfaceWidth(width), facts), width);
  return plainToolRows(entry, width, facts);
};

const BUBBLE_PADDING = '  ';

const NO_ATTACHMENTS: readonly string[] = [];

const attachmentRowsOf = (attachments: readonly string[], width: number): Row[] => attachments.flatMap((line) => wrapText(shown(line), width, { token: 'dim' }));

const bubbleRows = (text: string, attachments: readonly string[], width: number): Row[] => {
  const room = bubbleWrapWidth(width);
  const wrapAt = Math.max(1, room < 1 ? width - 2 * BUBBLE_PADDING.length : room);
  const inner = [...wrapText(shown(text), wrapAt, { token: 'user' }), ...attachmentRowsOf(attachments, wrapAt)];
  const widest = Math.max(...inner.map((row) => displayWidth(row.text)));
  const fill: RowFill = { surface: 'surface.user', from: width - bubbleWidth(width, widest), to: width };
  return [edgeRow('top', fill), ...inner.map((row) => behindGutter(row, `${' '.repeat(fill.from)}${BUBBLE_PADDING}`, [], [fill])), edgeRow('bottom', fill)];
};

const userRows = (entry: Extract<Entry, { kind: 'user' }>, width: number, facts: RowFacts): Row[] => {
  const attachments = entry.attachments ?? NO_ATTACHMENTS;
  if (entry.peer !== true && facts.filled === true) return bubbleRows(entry.text, attachments, width);
  const text = entry.peer === true ? wrapText(shown(entry.text), width, { first: '← ', rest: '  ', token: 'notice' }) : wrapText(shown(entry.text), width, { first: '> ', rest: '  ', token: 'user' });
  return [...text, ...attachmentRowsOf(attachments, width)];
};

const tablesOf = ({ a11y }: RowFacts): TableDrawing => (a11y.screenReader ? 'records' : 'grid');

export const assistantTextRows = (text: string, width: number, facts: RowFacts, files: FileLinks): Row[] => markdownRowsWith(text, width, { tables: tablesOf(facts), files });

export type AnswerReading = { references: References; files: FileLinks; settled: boolean; unit: boolean };

export const answerRowsFrom = (text: string, from: ParsePoint, width: number, reading: AnswerReading, facts: RowFacts): Parsed => parseMarkdown(text, from, width, { ...reading, tables: tablesOf(facts) });

export const plainTextRows = (text: string, width: number): Row[] => wrapText(shown(text), width, { links: false });

const UNSPOKEN_THOUGHT: ThoughtWrap = { width: 0, window: 0, characters: 0, wrapped: 0, kept: [], rows: [] };

export const openThoughtRowsFrom = (entry: ThoughtEntry, width: number, before: ThoughtWrap | undefined, { a11y }: RowFacts): ThoughtWrap => (a11y.screenReader ? UNSPOKEN_THOUGHT : openThoughtRows(entry, width, before));

const plainBannerRows = (banner: Extract<Entry, { kind: 'banner' }>['banner'], width: number): Row[] =>
  [...textLines(banner.config, banner.model, banner.cwd), ...banner.notices.map((notice) => `! ${notice}`)].flatMap((line) => wrapText(shown(line), width));

export const rowsOfEntry = (entry: Entry, width: number, facts: RowFacts): Row[] => {
  switch (entry.kind) {
    case 'banner':
      if (facts.hideEmptyBanner === true && entry.banner.notices.length === 0 && !facts.a11y.screenReader) return [];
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
      return entry.entries.flatMap((item) => wrapText(shown(`${item.status === 'completed' ? '[x]' : item.status === 'in_progress' ? '[~]' : '[ ]'} ${item.content}`), width));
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
