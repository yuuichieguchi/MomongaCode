import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeSlice } from '@momonga/foundation';
import type { LspDiagnostic, LspLocation, LspOperation, LspQueryResult, LspRange, LspSymbolInfo } from './types.ts';

export const LSP_MAX_RESULTS = 100;
export const LSP_MAX_OUTPUT_CHARS = 32_768;
export const LSP_EDIT_MAX_DIAGNOSTICS = 20;

const SYMBOL_KIND_NAMES: Readonly<Record<number, string>> = {
  1: 'File',
  2: 'Module',
  3: 'Namespace',
  4: 'Package',
  5: 'Class',
  6: 'Method',
  7: 'Property',
  8: 'Field',
  9: 'Constructor',
  10: 'Enum',
  11: 'Interface',
  12: 'Function',
  13: 'Variable',
  14: 'Constant',
  15: 'String',
  16: 'Number',
  17: 'Boolean',
  18: 'Array',
  19: 'Object',
  20: 'Key',
  21: 'Null',
  22: 'EnumMember',
  23: 'Struct',
  24: 'Event',
  25: 'Operator',
  26: 'TypeParameter',
};

const symbolKindName = (kind: number): string => SYMBOL_KIND_NAMES[kind] ?? `Symbol(${kind})`;

export const pathFromUri = (uri: string, cwd: string): string => {
  try {
    const fsPath = uri.startsWith('file://') ? fileURLToPath(uri) : uri;
    const relative = path.relative(cwd, fsPath);
    if (relative === '') return '.';
    return relative.startsWith('..') ? fsPath : relative;
  } catch {
    return uri;
  }
};

export const formatOneBasedRange = (range: LspRange): string => `${range.start.line + 1}:${range.start.character + 1}`;

const formatLocation = (loc: LspLocation, cwd: string): string => `${pathFromUri(loc.uri, cwd)}:${formatOneBasedRange(loc.range)}`;

const formatDiagnostic = (diag: LspDiagnostic, cwd: string): string => {
  const sourceCode = [diag.source, diag.code === undefined ? undefined : String(diag.code)].filter((part) => part !== undefined).join(' ');
  const suffix = sourceCode === '' ? '' : ` (${sourceCode})`;
  return `${pathFromUri(diag.uri, cwd)}:${formatOneBasedRange(diag.range)} [${diag.severity}] ${diag.message}${suffix}`;
};

const boundedLines = <T>(items: readonly T[], formatItem: (item: T) => string, emptyMessage: string): string => {
  if (items.length === 0) return emptyMessage;
  const shown = items.slice(0, LSP_MAX_RESULTS).map(formatItem);
  if (items.length > LSP_MAX_RESULTS) {
    shown.push(`... (${items.length - LSP_MAX_RESULTS} more omitted; showing first ${LSP_MAX_RESULTS} of ${items.length})`);
  }
  return clampOutput(shown.join('\n'));
};

const clampOutput = (text: string): string => {
  if (text.length <= LSP_MAX_OUTPUT_CHARS) return text;
  return `${safeSlice(text, 0, LSP_MAX_OUTPUT_CHARS - 32)}\n... [truncated at ${LSP_MAX_OUTPUT_CHARS} chars]`;
};

const formatSymbolLine = (sym: LspSymbolInfo, cwd: string): string => {
  const indent = '  '.repeat(sym.depth ?? 0);
  const detail = sym.detail === undefined || sym.detail === '' ? '' : ` — ${sym.detail}`;
  return `${indent}${symbolKindName(sym.kind)} ${sym.name}${detail} (${pathFromUri(sym.uri, cwd)}:${formatOneBasedRange(sym.selectionRange ?? sym.range)})`;
};

export const emptyQueryMessage = (operation: LspOperation, filePath: string, line?: number, character?: number): string => {
  const at = line !== undefined && character !== undefined ? `${filePath}:${line}:${character}` : filePath;
  return `No results found for ${operation} at ${at}`;
};

/** Formats an LSP query result into concise human/LLM-readable text using 1-based positions. */
export const formatLspQueryResult = (result: LspQueryResult, displayFile: string, cwd: string, line?: number, character?: number): string => {
  const empty = emptyQueryMessage(result.operation, displayFile, line, character);
  switch (result.operation) {
    case 'goToDefinition':
    case 'findReferences':
    case 'goToImplementation':
      return boundedLines(result.locations, (loc) => formatLocation(loc, cwd), empty);
    case 'hover': {
      if (result.hover === null || result.hover.contents.trim() === '') return empty;
      const range = result.hover.range === undefined ? '' : `${displayFile}:${formatOneBasedRange(result.hover.range)}\n`;
      return clampOutput(`${range}${result.hover.contents}`);
    }
    case 'documentSymbol':
    case 'workspaceSymbol':
      return boundedLines(result.symbols, (sym) => formatSymbolLine(sym, cwd), empty);
    case 'prepareCallHierarchy':
      return boundedLines(
        result.items,
        (item) => `${symbolKindName(item.kind)} ${item.name} (${pathFromUri(item.uri, cwd)}:${formatOneBasedRange(item.selectionRange)})`,
        empty,
      );
    case 'incomingCalls':
      return boundedLines(
        result.calls,
        (call) => {
          const sites = call.fromRanges.map(formatOneBasedRange).join(', ');
          return `${symbolKindName(call.from.kind)} ${call.from.name} (${pathFromUri(call.from.uri, cwd)}:${formatOneBasedRange(call.from.selectionRange)})${sites === '' ? '' : ` [calls at ${sites}]`}`;
        },
        empty,
      );
    case 'outgoingCalls':
      return boundedLines(
        result.calls,
        (call) => {
          const sites = call.fromRanges.map(formatOneBasedRange).join(', ');
          return `${symbolKindName(call.to.kind)} ${call.to.name} (${pathFromUri(call.to.uri, cwd)}:${formatOneBasedRange(call.to.selectionRange)})${sites === '' ? '' : ` [called at ${sites}]`}`;
        },
        empty,
      );
    case 'diagnostics':
      return boundedLines(result.diagnostics, (diag) => formatDiagnostic(diag, cwd), `No diagnostics reported for ${displayFile}`);
  }
};

/** Formats post-edit error/warning diagnostics for Edit/Write output (empty string when clean). */
export const formatPostWriteDiagnostics = (diagnostics: readonly LspDiagnostic[], cwd: string): string => {
  const actionable = diagnostics.filter((diag) => diag.severity === 'error' || diag.severity === 'warning');
  if (actionable.length === 0) return '';
  const errors = actionable.filter((diag) => diag.severity === 'error').length;
  const warnings = actionable.length - errors;
  const shown = actionable.slice(0, LSP_EDIT_MAX_DIAGNOSTICS).map((diag) => formatDiagnostic(diag, cwd));
  if (actionable.length > LSP_EDIT_MAX_DIAGNOSTICS) {
    shown.push(`... (${actionable.length - LSP_EDIT_MAX_DIAGNOSTICS} more omitted)`);
  }
  return `\n\nLSP diagnostics (${errors} error(s), ${warnings} warning(s)):\n${shown.join('\n')}`;
};
