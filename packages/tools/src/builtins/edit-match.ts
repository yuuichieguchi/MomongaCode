import { ToolExecutionError } from '../types.ts';
import type { TextReplacement } from './applied-diff.ts';
import { numberedLines } from './format.ts';

export type MatchStrategy = 'exact' | 'crlf' | 'trailing_whitespace' | 'indent_shifted';

export type EditReplacement = {
  updated: string;
  firstStart: number;
  lastEnd: number;
  replaced: TextReplacement[];
  strategy: MatchStrategy;
};

type LineSpan = {
  start: number;
  endBody: number;
  endWithEol: number;
  body: string;
  eol: string;
};

const MAX_DUPLICATE_LINES_SHOWN = 10;
const NEAREST_MAX_LINES_DEFAULT = 12;

const splitLineSpans = (content: string): LineSpan[] => {
  const spans: LineSpan[] = [];
  let start = 0;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '\n') {
      const hasCr = i > start && content[i - 1] === '\r';
      const endBody = hasCr ? i - 1 : i;
      spans.push({
        start,
        endBody,
        endWithEol: i + 1,
        body: content.slice(start, endBody),
        eol: hasCr ? '\r\n' : '\n',
      });
      start = i + 1;
    }
  }
  if (start < content.length) {
    spans.push({
      start,
      endBody: content.length,
      endWithEol: content.length,
      body: content.slice(start),
      eol: '',
    });
  }
  return spans;
};

const occurrencesOf = (content: string, needle: string): number[] => {
  const found: number[] = [];
  for (let index = content.indexOf(needle); index !== -1; index = content.indexOf(needle, index + needle.length)) {
    found.push(index);
  }
  return found;
};

export const lineAtOffset = (text: string, position: number): number => {
  let line = 1;
  for (let index = text.indexOf('\n'); index !== -1 && index < position; index = text.indexOf('\n', index + 1)) {
    line += 1;
  }
  return line;
};

const formatDuplicateLines = (lineNumbers: readonly number[]): string => {
  const shown = lineNumbers.slice(0, MAX_DUPLICATE_LINES_SHOWN).join(', ');
  const extra = lineNumbers.length > MAX_DUPLICATE_LINES_SHOWN ? `, +${lineNumbers.length - MAX_DUPLICATE_LINES_SHOWN} more` : '';
  return `lines ${shown}${extra}`;
};

const duplicateMatchError = (count: number, lineNumbers: readonly number[]): ToolExecutionError =>
  new ToolExecutionError(`found ${count} matches; add surrounding context to make old_string unique or set replace_all (${formatDuplicateLines(lineNumbers)})`);

const applySpans = (
  content: string,
  spans: readonly { start: number; end: number; text: string }[],
  strategy: MatchStrategy,
): EditReplacement => {
  let updated = '';
  let cursor = 0;
  let firstStart = 0;
  let lastEnd = 0;
  const replaced: TextReplacement[] = [];
  spans.forEach((span, index) => {
    updated += content.slice(cursor, span.start);
    if (index === 0) firstStart = updated.length;
    updated += span.text;
    lastEnd = updated.length;
    replaced.push({ position: span.start, length: span.end - span.start, text: span.text });
    cursor = span.end;
  });
  updated += content.slice(cursor);
  return { updated, firstStart, lastEnd, replaced, strategy };
};

const trimRightSpaces = (line: string): string => line.replace(/[ \t]+$/, '');

const commonIndentOf = (lines: readonly string[]): string => {
  const nonEmpty = lines.filter((line) => line.trim() !== '');
  if (nonEmpty.length === 0) return '';
  let prefix = nonEmpty[0]!.match(/^[ \t]*/)?.[0] ?? '';
  for (const line of nonEmpty.slice(1)) {
    const indent = line.match(/^[ \t]*/)?.[0] ?? '';
    let shared = 0;
    const max = Math.min(prefix.length, indent.length);
    while (shared < max && prefix[shared] === indent[shared]) shared += 1;
    prefix = prefix.slice(0, shared);
    if (prefix === '') break;
  }
  return prefix;
};

const parseQueryLines = (raw: string): { lines: string[]; hasTrailingNewline: boolean } => {
  const normalized = raw.replaceAll('\r\n', '\n');
  const hasTrailingNewline = normalized.endsWith('\n');
  const parts = normalized.split('\n');
  if (hasTrailingNewline) parts.pop();
  return { lines: parts, hasTrailingNewline };
};

const renderReplacementText = (
  newString: string,
  hasTrailingNewline: boolean,
  targetEol: '\n' | '\r\n',
  indentShift?: { from: string; to: string },
): string | undefined => {
  const normalized = newString.replaceAll('\r\n', '\n');
  const newEndsWithNl = normalized.endsWith('\n');
  const rawLines = normalized.split('\n');
  if (newEndsWithNl) rawLines.pop();
  const adjustedLines: string[] = [];
  for (const line of rawLines) {
    if (indentShift === undefined) {
      adjustedLines.push(line);
      continue;
    }
    if (line.trim() === '') {
      adjustedLines.push('');
      continue;
    }
    if (!line.startsWith(indentShift.from)) return undefined;
    adjustedLines.push(`${indentShift.to}${line.slice(indentShift.from.length)}`);
  }
  let joined = adjustedLines.join(targetEol);
  if (newEndsWithNl || (hasTrailingNewline && adjustedLines.length > 0)) {
    joined += targetEol;
  }
  return joined;
};

const tryLineMatches = (
  content: string,
  contentLines: readonly LineSpan[],
  oldString: string,
  newString: string,
  replaceAll: boolean,
): EditReplacement | undefined => {
  if (contentLines.length === 0) return undefined;
  const { lines: oldLines, hasTrailingNewline } = parseQueryLines(oldString);
  if (oldLines.length === 0 || oldLines.every((line) => line.trim() === '')) return undefined;
  if (oldLines.length > contentLines.length) return undefined;
  const targetEol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';

  // Tier 2: trailing whitespace normalized line match
  const oldTrimmedRight = oldLines.map(trimRightSpaces);
  const trailingMatches: { start: number; end: number; startLine: number }[] = [];
  for (let i = 0; i <= contentLines.length - oldLines.length; i += 1) {
    const lastSpan = contentLines[i + oldLines.length - 1]!;
    if (hasTrailingNewline && lastSpan.eol === '') continue;
    let ok = true;
    for (let k = 0; k < oldLines.length; k += 1) {
      if (trimRightSpaces(contentLines[i + k]!.body) !== oldTrimmedRight[k]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      trailingMatches.push({
        start: contentLines[i]!.start,
        end: hasTrailingNewline ? lastSpan.endWithEol : lastSpan.endBody,
        startLine: i + 1,
      });
    }
  }
  if (trailingMatches.length > 0) {
    if (trailingMatches.length > 1 && !replaceAll) {
      throw duplicateMatchError(
        trailingMatches.length,
        trailingMatches.map((m) => m.startLine),
      );
    }
    const text = renderReplacementText(newString, hasTrailingNewline, targetEol)!;
    return applySpans(
      content,
      trailingMatches.map((m) => ({ start: m.start, end: m.end, text })),
      'trailing_whitespace',
    );
  }

  // Tier 3: common leading indent shift + trailing whitespace normalized
  const oldIndent = commonIndentOf(oldLines);
  const oldCore = oldLines.map((line) => (line.trim() === '' ? '' : trimRightSpaces(line.slice(oldIndent.length))));
  const indentMatches: { start: number; end: number; startLine: number; targetIndent: string }[] = [];
  for (let i = 0; i <= contentLines.length - oldLines.length; i += 1) {
    const windowSpans = contentLines.slice(i, i + oldLines.length);
    const lastSpan = windowSpans[windowSpans.length - 1]!;
    if (hasTrailingNewline && lastSpan.eol === '') continue;
    const bodies = windowSpans.map((span) => span.body);
    const targetIndent = commonIndentOf(bodies);
    let ok = true;
    for (let k = 0; k < oldLines.length; k += 1) {
      const targetCore = bodies[k]!.trim() === '' ? '' : trimRightSpaces(bodies[k]!.slice(targetIndent.length));
      if (targetCore !== oldCore[k]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      indentMatches.push({
        start: windowSpans[0]!.start,
        end: hasTrailingNewline ? lastSpan.endWithEol : lastSpan.endBody,
        startLine: i + 1,
        targetIndent,
      });
    }
  }
  if (indentMatches.length > 0) {
    if (indentMatches.length > 1 && !replaceAll) {
      throw duplicateMatchError(
        indentMatches.length,
        indentMatches.map((m) => m.startLine),
      );
    }
    const spans: { start: number; end: number; text: string }[] = [];
    for (const match of indentMatches) {
      const rendered = renderReplacementText(newString, hasTrailingNewline, targetEol, {
        from: oldIndent,
        to: match.targetIndent,
      });
      if (rendered === undefined) return undefined;
      spans.push({ start: match.start, end: match.end, text: rendered });
    }
    return applySpans(content, spans, 'indent_shifted');
  }

  return undefined;
};

export const findNearestBlock = (
  content: string,
  oldString: string,
  maxLines: number = NEAREST_MAX_LINES_DEFAULT,
): { startLine: number; endLine: number; snippet: string } | undefined => {
  const contentSpans = splitLineSpans(content);
  if (contentSpans.length === 0) return undefined;
  const oldTrimmed = new Set(
    oldString
      .replaceAll('\r\n', '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length >= 3),
  );
  const oldTokens = new Set(oldString.match(/[A-Za-z0-9_]{3,}/g) ?? []);
  if (oldTrimmed.size === 0 && oldTokens.size === 0) return undefined;

  const bodies = contentSpans.map((span) => span.body);
  const oldLineCount = Math.max(1, oldString.replaceAll('\r\n', '\n').split('\n').length);
  const windowSize = Math.min(bodies.length, Math.max(3, Math.min(maxLines, oldLineCount + 2)));

  let bestStart = -1;
  let bestScore = 0;
  let bestLineHits = 0;
  let bestTokenHits = 0;

  for (let i = 0; i <= bodies.length - windowSize; i += 1) {
    const windowBodies = bodies.slice(i, i + windowSize);
    let lineHits = 0;
    const seenTokens = new Set<string>();
    for (const body of windowBodies) {
      const trimmed = body.trim();
      if (trimmed.length >= 3 && oldTrimmed.has(trimmed)) lineHits += 1;
      for (const token of body.match(/[A-Za-z0-9_]{3,}/g) ?? []) {
        if (oldTokens.has(token)) seenTokens.add(token);
      }
    }
    const tokenHits = seenTokens.size;
    const score = lineHits * 10 + tokenHits * 2;
    if (score > bestScore) {
      bestScore = score;
      bestStart = i;
      bestLineHits = lineHits;
      bestTokenHits = tokenHits;
    }
  }

  if (bestStart === -1 || (bestLineHits === 0 && bestTokenHits < 2)) return undefined;
  const startLine = bestStart + 1;
  const endLine = bestStart + windowSize;
  return {
    startLine,
    endLine,
    snippet: numberedLines(bodies.slice(bestStart, endLine), startLine),
  };
};

export const computeNormalizedReplacement = (
  content: string,
  input: { old_string: string; new_string: string; replace_all?: boolean },
  shown: string,
): EditReplacement => {
  const replaceAll = input.replace_all === true;

  // Tier 1: exact / CRLF match
  let oldString = input.old_string;
  let newString = input.new_string;
  let positions = occurrencesOf(content, oldString);
  let strategy: MatchStrategy = 'exact';
  if (positions.length === 0 && content.includes('\r\n')) {
    oldString = oldString.replaceAll('\n', '\r\n');
    newString = newString.replaceAll('\n', '\r\n');
    positions = occurrencesOf(content, oldString);
    strategy = 'crlf';
  }
  if (positions.length > 0) {
    if (positions.length > 1 && !replaceAll) {
      throw duplicateMatchError(
        positions.length,
        positions.map((pos) => lineAtOffset(content, pos)),
      );
    }
    return applySpans(
      content,
      positions.map((pos) => ({ start: pos, end: pos + oldString.length, text: newString })),
      strategy,
    );
  }

  // Tiers 2 & 3: deterministic trailing-whitespace / common-indent normalization
  const contentLines = splitLineSpans(content);
  const normalized = tryLineMatches(content, contentLines, input.old_string, input.new_string, replaceAll);
  if (normalized !== undefined) return normalized;

  // 0 matches across all tiers: include nearest candidate lines when meaningful overlap exists
  const near = findNearestBlock(content, input.old_string);
  const baseMessage = `old_string was not found in ${shown}. It must match the file exactly, including whitespace and indentation.`;
  if (near !== undefined) {
    throw new ToolExecutionError(
      `${baseMessage}\nClosest lines in ${shown} (lines ${near.startLine}–${near.endLine}):\n${near.snippet}\nRetry Edit using the exact lines above.`,
    );
  }
  throw new ToolExecutionError(baseMessage);
};
