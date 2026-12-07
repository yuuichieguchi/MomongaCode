import path from 'node:path';
import { sha256Hex } from '@momonga/foundation';
import { ESTIMATED_CHARACTERS_PER_TOKEN } from '@momonga/protocol';
import type {
  CodeGraphDeltaView,
  CodeGraphEdgeView,
  CodeGraphModuleView,
  CodeGraphMutatedSymbolView,
  CodeGraphSymbolKind,
  CodeGraphSymbolView,
} from '@momonga/protocol';

/** Default cap on workspace source files indexed in a single graph pass to keep latency sub-second. */
export const DEFAULT_CODE_GRAPH_MAX_FILES = 200;

/** Upper bound on individual source file byte size admitted into structural graph extraction (512 KiB). */
export const MAX_CODE_GRAPH_FILE_BYTES = 512 * 1024;

/** Maximum signature characters kept on a single rendered skeleton line so signatures stay cache-dense. */
const MAX_SIGNATURE_CHARS = 160;

/** Maximum lines scanned forward from a symbol header to close a multi-line signature or block body. */
const MAX_SYMBOL_SPAN_SCAN_LINES = 2500;

/** Short SHA-256 hex prefix rendered in L0 skeleton lines for compact cache-stable visual grounding. */
const SKELETON_HASH_PREFIX_CHARS = 8;

/** Rounding precision multiplier (4 decimal places) for token reduction ratios. */
const RATIO_PRECISION = 10_000;

export type SupportedGraphLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'rust'
  | 'go'
  | 'c'
  | 'cpp'
  | 'java'
  | 'kotlin'
  | 'swift';

/** External LSP symbol record compatible with LSP DocumentSymbol / SymbolInformation wire coordinates. */
export type ExternalLspSymbol = {
  readonly name: string;
  readonly detail?: string;
  readonly kind: number;
  readonly startLine: number;
  readonly endLine: number;
};

export type CodeGraphSourceFile = {
  readonly path: string;
  readonly content: string;
  readonly lspSymbols?: readonly ExternalLspSymbol[];
};

export type BuiltCodeGraph = {
  readonly graphDigest: string;
  readonly scannedFilesCount: number;
  readonly totalSymbolsCount: number;
  readonly exportedSymbolsCount: number;
  readonly edgesCount: number;
  readonly rawBytes: number;
  readonly skeletonBytes: number;
  readonly estimatedRawTokens: number;
  readonly estimatedSkeletonTokens: number;
  readonly tokenReductionRatio: number;
  readonly modules: CodeGraphModuleView[];
  readonly edges: CodeGraphEdgeView[];
  readonly skeleton: string;
};

const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, SupportedGraphLanguage>> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.swift': 'swift',
};

const TS_JS_RESOLUTION_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];

const CONTROL_FLOW_NAMES: ReadonlySet<string> = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'throw',
  'else',
  'do',
  'try',
  'match',
  'loop',
  'sizeof',
  'typeof',
  'delete',
  'await',
  'yield',
]);

/** Maps a file path to a supported structural graph language, or undefined for unsupported extensions. */
export const detectCodeGraphLanguage = (filePath: string): SupportedGraphLanguage | undefined => {
  const ext = path.posix.extname(normalizeGraphPath(filePath)).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext];
};

/** Normalizes workspace-relative paths to forward-slash POSIX form without leading `./`. */
export const normalizeGraphPath = (rawPath: string): string => {
  const unified = rawPath.replace(/\\/g, '/').trim();
  const normalized = path.posix.normalize(unified);
  return normalized.startsWith('./') ? normalized.slice(2) : normalized;
};

const utf8ByteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

const estimatedTokensOfBytes = (bytes: number): number =>
  bytes <= 0 ? 0 : Math.max(1, Math.ceil(bytes / ESTIMATED_CHARACTERS_PER_TOKEN));

const normalizeSignatureText = (raw: string): string => {
  const collapsed = raw
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, '')
    .replace(/#.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  const strippedBody = collapsed
    .replace(/\s*\{[\s\S]*$/, '')
    .replace(/\s*=>[\s\S]*$/, '')
    .replace(/;$/, '')
    .trim();
  const base = strippedBody === '' ? collapsed : strippedBody;
  return base.length <= MAX_SIGNATURE_CHARS ? base : `${base.slice(0, MAX_SIGNATURE_CHARS - 3)}...`;
};

const normalizeBodyForHash = (lines: readonly string[], startLine: number, endLine: number): string => {
  const clampedStart = Math.max(1, startLine);
  const clampedEnd = Math.max(clampedStart, Math.min(lines.length, endLine));
  const slice: string[] = [];
  for (let idx = clampedStart - 1; idx < clampedEnd; idx += 1) {
    const trimmedRight = (lines[idx] ?? '').replace(/\s+$/, '');
    if (trimmedRight.trim() !== '') {
      slice.push(trimmedRight);
    }
  }
  return slice.join('\n');
};

const countBraceDelta = (line: string, inBlockComment: { value: boolean }): { delta: number; sawOpen: boolean; sawSemicolonAtZero: boolean } => {
  let delta = 0;
  let sawOpen = false;
  let sawSemicolonAtZero = false;
  let idx = 0;
  while (idx < line.length) {
    if (inBlockComment.value) {
      const endComment = line.indexOf('*/', idx);
      if (endComment === -1) return { delta, sawOpen, sawSemicolonAtZero };
      inBlockComment.value = false;
      idx = endComment + 2;
      continue;
    }
    const ch = line[idx];
    const next = line[idx + 1];
    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      inBlockComment.value = true;
      idx += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      idx += 1;
      while (idx < line.length) {
        if (line[idx] === '\\') {
          idx += 2;
          continue;
        }
        if (line[idx] === quote) {
          idx += 1;
          break;
        }
        idx += 1;
      }
      continue;
    }
    if (ch === '{') {
      delta += 1;
      sawOpen = true;
    } else if (ch === '}') {
      delta -= 1;
    } else if (ch === ';' && delta === 0 && !sawOpen) {
      sawSemicolonAtZero = true;
    }
    idx += 1;
  }
  return { delta, sawOpen, sawSemicolonAtZero };
};

const scanBraceBlockEndLine = (lines: readonly string[], startLine: number): number => {
  const maxLine = Math.min(lines.length, startLine + MAX_SYMBOL_SPAN_SCAN_LINES);
  let depth = 0;
  let opened = false;
  const inBlockComment = { value: false };
  for (let lineNo = startLine; lineNo <= maxLine; lineNo += 1) {
    const line = lines[lineNo - 1] ?? '';
    const step = countBraceDelta(line, inBlockComment);
    if (step.sawOpen) opened = true;
    depth += step.delta;
    if (opened && depth <= 0) return lineNo;
    if (!opened && step.sawSemicolonAtZero) return lineNo;
    if (!opened && lineNo > startLine + 12 && line.trim() === '') return lineNo - 1;
  }
  return opened ? maxLine : startLine;
};

const leadingIndentWidth = (line: string): number => {
  let width = 0;
  for (let idx = 0; idx < line.length; idx += 1) {
    if (line[idx] === ' ') width += 1;
    else if (line[idx] === '\t') width += 4;
    else break;
  }
  return width;
};

const scanPythonBlockEndLine = (lines: readonly string[], startLine: number): number => {
  const baseIndent = leadingIndentWidth(lines[startLine - 1] ?? '');
  const maxLine = Math.min(lines.length, startLine + MAX_SYMBOL_SPAN_SCAN_LINES);
  let lastContentLine = startLine;
  let inHeaderContinuation = !(lines[startLine - 1] ?? '').trimEnd().endsWith(':');
  for (let lineNo = startLine + 1; lineNo <= maxLine; lineNo += 1) {
    const raw = lines[lineNo - 1] ?? '';
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (inHeaderContinuation) {
      lastContentLine = lineNo;
      if (trimmed.endsWith(':')) inHeaderContinuation = false;
      continue;
    }
    const indent = leadingIndentWidth(raw);
    if (indent <= baseIndent) break;
    lastContentLine = lineNo;
  }
  return lastContentLine;
};

type RawSymbolCandidate = {
  readonly name: string;
  readonly kind: CodeGraphSymbolKind;
  readonly exported: boolean;
  readonly signature: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly source: 'structural' | 'lsp';
};

const collectMultiLineHeader = (lines: readonly string[], startLine: number, language: SupportedGraphLanguage): string => {
  const chunks: string[] = [];
  const bound = Math.min(lines.length, startLine + 6);
  for (let lineNo = startLine; lineNo <= bound; lineNo += 1) {
    const line = (lines[lineNo - 1] ?? '').trim();
    if (line === '') break;
    chunks.push(line);
    if (language === 'python') {
      if (line.endsWith(':')) break;
    } else if (line.includes('{') || line.endsWith(';') || line.includes('=>')) {
      break;
    }
  }
  return normalizeSignatureText(chunks.join(' '));
};

const extractTsJsSymbols = (lines: readonly string[]): RawSymbolCandidate[] => {
  const found: RawSymbolCandidate[] = [];
  let braceDepth = 0;
  let currentClass: { name: string; depth: number; exported: boolean } | undefined;
  const inBlockComment = { value: false };
  const namedExports = new Set<string>();

  for (const rawLine of lines) {
    const exportListMatch = /^\s*export\s*(?:type\s*)?\{([^}]+)\}/.exec(rawLine);
    if (exportListMatch?.[1] !== undefined) {
      for (const piece of exportListMatch[1].split(',')) {
        const cleaned = piece.trim().split(/\s+as\s+/)[0]?.replace(/^type\s+/, '').trim();
        if (cleaned !== undefined && cleaned !== '') namedExports.add(cleaned);
      }
    }
  }

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const raw = lines[idx] ?? '';
    const trimmed = raw.trim();
    const depthAtStart = braceDepth;

    if (!inBlockComment.value && trimmed !== '' && !trimmed.startsWith('//') && !trimmed.startsWith('*')) {
      if (depthAtStart === 0) {
        const fnMatch = /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        const classMatch = /^(export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        const ifaceMatch = /^(export\s+(?:default\s+)?)?(?:declare\s+)?interface\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        const typeMatch = /^(export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        const enumMatch = /^(export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        const constFnMatch = /^(export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/.exec(trimmed);
        const constValMatch = /^(export\s+)?(?:declare\s+)?const\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);

        const recordTop = (name: string, kind: CodeGraphSymbolKind, hasExportPrefix: boolean): void => {
          const exported = hasExportPrefix || namedExports.has(name);
          found.push({
            name,
            kind,
            exported,
            signature: collectMultiLineHeader(lines, lineNo, 'typescript'),
            startLine: lineNo,
            endLine: scanBraceBlockEndLine(lines, lineNo),
            source: 'structural',
          });
        };

        if (fnMatch?.[2] !== undefined) {
          recordTop(fnMatch[2], 'function', fnMatch[1] !== undefined);
        } else if (classMatch?.[2] !== undefined) {
          const exported = classMatch[1] !== undefined || namedExports.has(classMatch[2]);
          recordTop(classMatch[2], 'class', exported);
          currentClass = { name: classMatch[2], depth: depthAtStart + 1, exported };
        } else if (ifaceMatch?.[2] !== undefined) {
          recordTop(ifaceMatch[2], 'interface', ifaceMatch[1] !== undefined);
        } else if (typeMatch?.[2] !== undefined) {
          recordTop(typeMatch[2], 'type', typeMatch[1] !== undefined);
        } else if (enumMatch?.[2] !== undefined) {
          recordTop(enumMatch[2], 'enum', enumMatch[1] !== undefined);
        } else if (constFnMatch?.[2] !== undefined) {
          recordTop(constFnMatch[2], 'function', constFnMatch[1] !== undefined);
        } else if (constValMatch?.[2] !== undefined) {
          recordTop(constValMatch[2], 'const', constValMatch[1] !== undefined);
        }
      } else if (currentClass !== undefined && depthAtStart === currentClass.depth) {
        const methodMatch = /^(?:(?:public|protected|private|readonly|static|abstract|override|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\(/.exec(trimmed);
        const methodName = methodMatch?.[1];
        if (methodName !== undefined && !CONTROL_FLOW_NAMES.has(methodName)) {
          const isPrivate = /^(?:private\s+|#)/.test(trimmed);
          found.push({
            name: `${currentClass.name}.${methodName}`,
            kind: 'method',
            exported: currentClass.exported && !isPrivate,
            signature: collectMultiLineHeader(lines, lineNo, 'typescript'),
            startLine: lineNo,
            endLine: scanBraceBlockEndLine(lines, lineNo),
            source: 'structural',
          });
        }
      }
    }

    const step = countBraceDelta(raw, inBlockComment);
    braceDepth = Math.max(0, braceDepth + step.delta);
    if (currentClass !== undefined && braceDepth < currentClass.depth) {
      currentClass = undefined;
    }
  }
  return found;
};

const extractPythonSymbols = (lines: readonly string[]): RawSymbolCandidate[] => {
  const found: RawSymbolCandidate[] = [];
  let activeClass: { name: string; indent: number; exported: boolean } | undefined;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const raw = lines[idx] ?? '';
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const indent = leadingIndentWidth(raw);
    if (activeClass !== undefined && indent <= activeClass.indent) {
      activeClass = undefined;
    }

    const classMatch = /^class\s+([A-Za-z_]\w*)\b/.exec(trimmed);
    if (classMatch?.[1] !== undefined && indent === 0) {
      const name = classMatch[1];
      const exported = !name.startsWith('_');
      found.push({
        name,
        kind: 'class',
        exported,
        signature: collectMultiLineHeader(lines, lineNo, 'python'),
        startLine: lineNo,
        endLine: scanPythonBlockEndLine(lines, lineNo),
        source: 'structural',
      });
      activeClass = { name, indent, exported };
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (defMatch?.[1] !== undefined) {
      const fnName = defMatch[1];
      if (indent === 0) {
        found.push({
          name: fnName,
          kind: 'function',
          exported: !fnName.startsWith('_'),
          signature: collectMultiLineHeader(lines, lineNo, 'python'),
          startLine: lineNo,
          endLine: scanPythonBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else if (activeClass !== undefined) {
        const isPublicMethod = !fnName.startsWith('_') || fnName === '__init__';
        found.push({
          name: `${activeClass.name}.${fnName}`,
          kind: 'method',
          exported: activeClass.exported && isPublicMethod,
          signature: collectMultiLineHeader(lines, lineNo, 'python'),
          startLine: lineNo,
          endLine: scanPythonBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      }
      continue;
    }

    if (indent === 0) {
      const constMatch = /^([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/.exec(trimmed);
      if (constMatch?.[1] !== undefined) {
        found.push({
          name: constMatch[1],
          kind: 'const',
          exported: !constMatch[1].startsWith('_'),
          signature: normalizeSignatureText(trimmed),
          startLine: lineNo,
          endLine: lineNo,
          source: 'structural',
        });
      }
    }
  }
  return found;
};

const extractRustSymbols = (lines: readonly string[]): RawSymbolCandidate[] => {
  const found: RawSymbolCandidate[] = [];
  let braceDepth = 0;
  let activeImplTarget: { name: string; depth: number } | undefined;
  const inBlockComment = { value: false };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const raw = lines[idx] ?? '';
    const trimmed = raw.trim();
    const depthAtStart = braceDepth;

    if (!inBlockComment.value && trimmed !== '' && !trimmed.startsWith('//')) {
      if (depthAtStart === 0) {
        const implMatch = /^(?:unsafe\s+)?impl(?:\s*<[^>]+>)?\s+(?:[A-Za-z_][\w:<>]*\s+for\s+)?([A-Za-z_]\w*)/.exec(trimmed);
        const fnMatch = /^(pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]+"\s+)?fn\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        const structMatch = /^(pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        const enumMatch = /^(pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        const traitMatch = /^(pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?trait\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        const typeMatch = /^(pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        const constMatch = /^(pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        const modMatch = /^(pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\b/.exec(trimmed);

        const pushRust = (name: string, kind: CodeGraphSymbolKind, pubPrefix: string | undefined): void => {
          const isPublic = pubPrefix !== undefined && !pubPrefix.includes('super') && !pubPrefix.includes('self');
          found.push({
            name,
            kind,
            exported: isPublic,
            signature: collectMultiLineHeader(lines, lineNo, 'rust'),
            startLine: lineNo,
            endLine: scanBraceBlockEndLine(lines, lineNo),
            source: 'structural',
          });
        };

        if (implMatch?.[1] !== undefined) {
          activeImplTarget = { name: implMatch[1], depth: 1 };
        } else if (fnMatch?.[2] !== undefined) {
          pushRust(fnMatch[2], 'function', fnMatch[1]);
        } else if (structMatch?.[2] !== undefined) {
          pushRust(structMatch[2], 'struct', structMatch[1]);
        } else if (enumMatch?.[2] !== undefined) {
          pushRust(enumMatch[2], 'enum', enumMatch[1]);
        } else if (traitMatch?.[2] !== undefined) {
          pushRust(traitMatch[2], 'trait', traitMatch[1]);
        } else if (typeMatch?.[2] !== undefined) {
          pushRust(typeMatch[2], 'type', typeMatch[1]);
        } else if (constMatch?.[2] !== undefined) {
          pushRust(constMatch[2], 'const', constMatch[1]);
        } else if (modMatch?.[2] !== undefined) {
          pushRust(modMatch[2], 'module', modMatch[1]);
        }
      } else if (activeImplTarget !== undefined && depthAtStart === activeImplTarget.depth) {
        const methodMatch = /^(pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)\b/.exec(trimmed);
        if (methodMatch?.[2] !== undefined) {
          found.push({
            name: `${activeImplTarget.name}.${methodMatch[2]}`,
            kind: 'method',
            exported: methodMatch[1] !== undefined,
            signature: collectMultiLineHeader(lines, lineNo, 'rust'),
            startLine: lineNo,
            endLine: scanBraceBlockEndLine(lines, lineNo),
            source: 'structural',
          });
        }
      }
    }

    const step = countBraceDelta(raw, inBlockComment);
    braceDepth = Math.max(0, braceDepth + step.delta);
    if (activeImplTarget !== undefined && braceDepth < activeImplTarget.depth) {
      activeImplTarget = undefined;
    }
  }
  return found;
};

const isGoExported = (identifier: string): boolean => /^[A-Z]/.test(identifier);

const extractGoSymbols = (lines: readonly string[]): RawSymbolCandidate[] => {
  const found: RawSymbolCandidate[] = [];
  let braceDepth = 0;
  const inBlockComment = { value: false };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const raw = lines[idx] ?? '';
    const trimmed = raw.trim();
    if (!inBlockComment.value && braceDepth === 0 && trimmed !== '' && !trimmed.startsWith('//')) {
      const methodMatch = /^func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)(?:\[[^\]]+\])?\s*\)\s*([A-Za-z_]\w*)\s*(?:\[[^\]]+\])?\s*\(/.exec(trimmed);
      const fnMatch = /^func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]+\])?\s*\(/.exec(trimmed);
      const typeStructMatch = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]+\])?\s+struct\b/.exec(trimmed);
      const typeIfaceMatch = /^type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]+\])?\s+interface\b/.exec(trimmed);
      const typeAliasMatch = /^type\s+([A-Za-z_]\w*)\b/.exec(trimmed);
      const constMatch = /^(?:const|var)\s+([A-Za-z_]\w*)\b/.exec(trimmed);

      if (methodMatch?.[1] !== undefined && methodMatch[2] !== undefined) {
        const recv = methodMatch[1];
        const mName = methodMatch[2];
        found.push({
          name: `${recv}.${mName}`,
          kind: 'method',
          exported: isGoExported(recv) && isGoExported(mName),
          signature: collectMultiLineHeader(lines, lineNo, 'go'),
          startLine: lineNo,
          endLine: scanBraceBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else if (fnMatch?.[1] !== undefined) {
        found.push({
          name: fnMatch[1],
          kind: 'function',
          exported: isGoExported(fnMatch[1]),
          signature: collectMultiLineHeader(lines, lineNo, 'go'),
          startLine: lineNo,
          endLine: scanBraceBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else if (typeStructMatch?.[1] !== undefined) {
        found.push({
          name: typeStructMatch[1],
          kind: 'struct',
          exported: isGoExported(typeStructMatch[1]),
          signature: collectMultiLineHeader(lines, lineNo, 'go'),
          startLine: lineNo,
          endLine: scanBraceBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else if (typeIfaceMatch?.[1] !== undefined) {
        found.push({
          name: typeIfaceMatch[1],
          kind: 'interface',
          exported: isGoExported(typeIfaceMatch[1]),
          signature: collectMultiLineHeader(lines, lineNo, 'go'),
          startLine: lineNo,
          endLine: scanBraceBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else if (typeAliasMatch?.[1] !== undefined) {
        found.push({
          name: typeAliasMatch[1],
          kind: 'type',
          exported: isGoExported(typeAliasMatch[1]),
          signature: collectMultiLineHeader(lines, lineNo, 'go'),
          startLine: lineNo,
          endLine: scanBraceBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else if (constMatch?.[1] !== undefined) {
        found.push({
          name: constMatch[1],
          kind: 'const',
          exported: isGoExported(constMatch[1]),
          signature: normalizeSignatureText(trimmed),
          startLine: lineNo,
          endLine: lineNo,
          source: 'structural',
        });
      }
    }
    const step = countBraceDelta(raw, inBlockComment);
    braceDepth = Math.max(0, braceDepth + step.delta);
  }
  return found;
};

const extractBraceOOAndCSymbols = (lines: readonly string[], language: SupportedGraphLanguage): RawSymbolCandidate[] => {
  const found: RawSymbolCandidate[] = [];
  let braceDepth = 0;
  const inBlockComment = { value: false };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const raw = lines[idx] ?? '';
    const trimmed = raw.trim();
    if (!inBlockComment.value && braceDepth <= 1 && trimmed !== '' && !trimmed.startsWith('//') && !trimmed.startsWith('#')) {
      const typeDecl = /^(?:(?:public|internal|open|final|abstract|sealed|data|private|protected|export)\s+)*(class|struct|interface|enum|protocol|trait)\s+([A-Za-z_]\w*)\b/.exec(trimmed);
      if (typeDecl?.[1] !== undefined && typeDecl[2] !== undefined) {
        const kw = typeDecl[1];
        const kind: CodeGraphSymbolKind =
          kw === 'struct'
            ? 'struct'
            : kw === 'interface' || kw === 'protocol'
              ? 'interface'
              : kw === 'enum'
                ? 'enum'
                : kw === 'trait'
                  ? 'trait'
                  : 'class';
        const isPrivate = /\b(?:private|fileprivate)\b/.test(trimmed);
        found.push({
          name: typeDecl[2],
          kind,
          exported: !isPrivate,
          signature: collectMultiLineHeader(lines, lineNo, language),
          startLine: lineNo,
          endLine: scanBraceBlockEndLine(lines, lineNo),
          source: 'structural',
        });
      } else {
        const swiftKtFn = /^(?:(?:public|internal|open|private|protected|override|static|final|suspend|inline|mutating|async)\s+)*(?:func|fun)\s+([A-Za-z_]\w*)\s*(?:<[^>]+>)?\s*\(/.exec(trimmed);
        const cJavaFn = /^(?:(?:public|protected|private|static|final|synchronized|inline|extern|virtual|constexpr|const)\s+)*[A-Za-z_][\w:<>,*\s&]*?\b([A-Za-z_]\w*)\s*\([^;]*$/.exec(trimmed);
        const fnName = swiftKtFn?.[1] ?? cJavaFn?.[1];
        if (fnName !== undefined && !CONTROL_FLOW_NAMES.has(fnName)) {
          const isStaticFileLocal = (language === 'c' || language === 'cpp') && /^\s*static\b/.test(raw);
          const isPrivate = /\b(?:private|fileprivate)\b/.test(trimmed) || isStaticFileLocal;
          found.push({
            name: fnName,
            kind: braceDepth === 0 ? 'function' : 'method',
            exported: !isPrivate,
            signature: collectMultiLineHeader(lines, lineNo, language),
            startLine: lineNo,
            endLine: scanBraceBlockEndLine(lines, lineNo),
            source: 'structural',
          });
        }
      }
    }
    const step = countBraceDelta(raw, inBlockComment);
    braceDepth = Math.max(0, braceDepth + step.delta);
  }
  return found;
};

const lspKindToGraphKind = (lspKind: number): CodeGraphSymbolKind | undefined => {
  switch (lspKind) {
    case 2:
    case 3:
    case 4:
      return 'module';
    case 5:
      return 'class';
    case 6:
    case 9:
      return 'method';
    case 10:
      return 'enum';
    case 11:
      return 'interface';
    case 12:
      return 'function';
    case 14:
      return 'const';
    case 23:
      return 'struct';
    case 26:
      return 'type';
    default:
      return undefined;
  }
};

const mergeLspSymbols = (
  lines: readonly string[],
  language: SupportedGraphLanguage,
  structural: readonly RawSymbolCandidate[],
  lspSymbols: readonly ExternalLspSymbol[] | undefined,
): RawSymbolCandidate[] => {
  if (lspSymbols === undefined || lspSymbols.length === 0) return [...structural];
  const byStartAndName = new Map<string, RawSymbolCandidate>();
  for (const sym of structural) {
    byStartAndName.set(`${sym.startLine}:${sym.name}`, sym);
  }
  for (const lsp of lspSymbols) {
    const mappedKind = lspKindToGraphKind(lsp.kind);
    if (mappedKind === undefined) continue;
    const startLine = Math.max(1, Math.min(lines.length, lsp.startLine));
    const endLine = Math.max(startLine, Math.min(lines.length, lsp.endLine));
    const existing =
      byStartAndName.get(`${startLine}:${lsp.name}`) ??
      structural.find((s) => s.name === lsp.name || s.name.endsWith(`.${lsp.name}`));
    const rawHeader = collectMultiLineHeader(lines, startLine, language);
    const signature =
      lsp.detail !== undefined && lsp.detail.trim() !== '' && rawHeader.length < lsp.name.length
        ? normalizeSignatureText(`${lsp.name}: ${lsp.detail}`)
        : rawHeader;
    const exported = existing !== undefined ? existing.exported : !lsp.name.startsWith('_');
    const key = existing !== undefined ? `${existing.startLine}:${existing.name}` : `${startLine}:${lsp.name}`;
    byStartAndName.set(key, {
      name: existing?.name ?? lsp.name,
      kind: existing?.kind ?? mappedKind,
      exported,
      signature,
      startLine,
      endLine,
      source: 'lsp',
    });
  }
  return [...byStartAndName.values()].sort((left, right) => left.startLine - right.startLine || left.name.localeCompare(right.name));
};

type RawImportCandidate = {
  readonly specifier: string;
  readonly symbols: string[];
};

const stripCodeCommentsForImports = (content: string, language: SupportedGraphLanguage): string => {
  if (language === 'python') {
    return content
      .replace(/"""[\s\S]*?"""/g, '')
      .replace(/'''[\s\S]*?'''/g, '')
      .replace(/#.*$/gm, '');
  }
  return content
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
};

const parseJsNamedClause = (clause: string): string[] => {
  const symbols: string[] = [];
  const braceMatch = /\{([^}]+)\}/.exec(clause);
  if (braceMatch?.[1] !== undefined) {
    for (const part of braceMatch[1].split(',')) {
      const base = part.replace(/\btype\s+/, '').trim().split(/\s+as\s+/)[0]?.trim();
      if (base !== undefined && base !== '') symbols.push(base);
    }
  }
  const starMatch = /\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(clause);
  if (starMatch?.[1] !== undefined) symbols.push(`* as ${starMatch[1]}`);
  const beforeBrace = clause.split('{')[0]?.replace(/\btype\b/, '').replace(/,/g, '').trim();
  if (beforeBrace !== undefined && beforeBrace !== '' && !beforeBrace.startsWith('*')) {
    symbols.push(beforeBrace);
  }
  return symbols;
};

const extractRawImports = (content: string, language: SupportedGraphLanguage): RawImportCandidate[] => {
  const cleaned = stripCodeCommentsForImports(content, language);
  const bySpecifier = new Map<string, Set<string>>();
  const record = (specifier: string, symbols: readonly string[]): void => {
    const trimmed = specifier.trim();
    if (trimmed === '') return;
    let bucket = bySpecifier.get(trimmed);
    if (bucket === undefined) {
      bucket = new Set();
      bySpecifier.set(trimmed, bucket);
    }
    for (const sym of symbols) {
      if (sym !== '') bucket.add(sym);
    }
  };

  if (language === 'typescript' || language === 'javascript') {
    const importFromRe = /\b(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
    for (let match = importFromRe.exec(cleaned); match !== null; match = importFromRe.exec(cleaned)) {
      record(match[2] ?? '', parseJsNamedClause(match[1] ?? ''));
    }
    const sideEffectImportRe = /\bimport\s+['"]([^'"]+)['"]/g;
    for (let match = sideEffectImportRe.exec(cleaned); match !== null; match = sideEffectImportRe.exec(cleaned)) {
      record(match[1] ?? '', []);
    }
    const dynamicOrRequireRe = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    for (let match = dynamicOrRequireRe.exec(cleaned); match !== null; match = dynamicOrRequireRe.exec(cleaned)) {
      record(match[1] ?? '', []);
    }
  } else if (language === 'python') {
    for (const rawLine of cleaned.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      const fromMatch = /^from\s+(\.*[A-Za-z0-9_.]*|\.+)\s+import\s+(.+)$/.exec(trimmed);
      if (fromMatch?.[1] !== undefined) {
        const syms = (fromMatch[2] ?? '')
          .replace(/[()]/g, '')
          .split(',')
          .map((part) => part.trim().split(/\s+as\s+/)[0]?.trim() ?? '')
          .filter((part) => part !== '');
        record(fromMatch[1], syms);
        continue;
      }
      const importMatch = /^import\s+([A-Za-z0-9_.,\s]+)$/.exec(trimmed);
      if (importMatch?.[1] !== undefined) {
        for (const piece of importMatch[1].split(',')) {
          const modName = piece.trim().split(/\s+as\s+/)[0]?.trim();
          if (modName !== undefined && modName !== '') record(modName, []);
        }
      }
    }
  } else if (language === 'rust') {
    const modRe = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/gm;
    for (let match = modRe.exec(cleaned); match !== null; match = modRe.exec(cleaned)) {
      if (match[1] !== undefined) record(`mod:${match[1]}`, [match[1]]);
    }
    const useRe = /^\s*(?:pub\s+)?use\s+((?:crate|super|self)::[A-Za-z0-9_:{},\s*]+);/gm;
    for (let match = useRe.exec(cleaned); match !== null; match = useRe.exec(cleaned)) {
      const expr = (match[1] ?? '').trim();
      const braceIdx = expr.indexOf('::{');
      if (braceIdx !== -1) {
        const prefix = expr.slice(0, braceIdx);
        const inside = expr.slice(braceIdx + 3).replace(/\}.*$/, '');
        const syms = inside.split(',').map((s) => s.trim()).filter((s) => s !== '' && s !== 'self');
        record(prefix, syms);
      } else {
        const parts = expr.split('::');
        const last = parts.at(-1) ?? '';
        record(parts.length > 2 ? parts.slice(0, -1).join('::') : expr, last !== '' ? [last] : []);
      }
    }
  } else if (language === 'go') {
    const blockRe = /\bimport\s*\(([\s\S]*?)\)/g;
    for (let match = blockRe.exec(cleaned); match !== null; match = blockRe.exec(cleaned)) {
      const innerRe = /"([^"]+)"/g;
      const body = match[1] ?? '';
      for (let sub = innerRe.exec(body); sub !== null; sub = innerRe.exec(body)) {
        record(sub[1] ?? '', []);
      }
    }
    const singleRe = /^\s*import\s+(?:[A-Za-z_.]\w*\s+)?"([^"]+)"/gm;
    for (let match = singleRe.exec(cleaned); match !== null; match = singleRe.exec(cleaned)) {
      record(match[1] ?? '', []);
    }
  } else if (language === 'c' || language === 'cpp') {
    const includeRe = /^\s*#\s*include\s+"([^"]+)"/gm;
    for (let match = includeRe.exec(cleaned); match !== null; match = includeRe.exec(cleaned)) {
      record(match[1] ?? '', []);
    }
  }

  return [...bySpecifier.entries()]
    .map(([specifier, set]) => ({ specifier, symbols: [...set].sort() }))
    .sort((left, right) => left.specifier.localeCompare(right.specifier));
};

const resolveModuleSpecifier = (
  fromPath: string,
  specifier: string,
  language: SupportedGraphLanguage,
  knownFiles: ReadonlySet<string>,
  knownList: readonly string[],
): string | undefined => {
  const fromDir = path.posix.dirname(fromPath);

  if (language === 'typescript' || language === 'javascript') {
    if (specifier.startsWith('.')) {
      const joined = normalizeGraphPath(path.posix.join(fromDir, specifier));
      if (knownFiles.has(joined)) return joined;
      const strippedJsExt = joined.replace(/\.(?:m|c)?jsx?$/, '');
      for (const ext of TS_JS_RESOLUTION_EXTENSIONS) {
        if (knownFiles.has(`${joined}${ext}`)) return `${joined}${ext}`;
        if (strippedJsExt !== joined && knownFiles.has(`${strippedJsExt}${ext}`)) return `${strippedJsExt}${ext}`;
        const idxCandidate = normalizeGraphPath(path.posix.join(joined, `index${ext}`));
        if (knownFiles.has(idxCandidate)) return idxCandidate;
      }
      return undefined;
    }
    if (specifier.startsWith('@/')) {
      const tail = specifier.slice(2);
      for (const prefix of ['src', '']) {
        const base = normalizeGraphPath(prefix === '' ? tail : `${prefix}/${tail}`);
        if (knownFiles.has(base)) return base;
        for (const ext of TS_JS_RESOLUTION_EXTENSIONS) {
          if (knownFiles.has(`${base}${ext}`)) return `${base}${ext}`;
          if (knownFiles.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
        }
      }
    }
    const workspacePkgMatch = /^@[A-Za-z0-9_-]+\/([A-Za-z0-9_-]+)(?:\/(.+))?$/.exec(specifier);
    if (workspacePkgMatch?.[1] !== undefined) {
      const pkg = workspacePkgMatch[1];
      const sub = workspacePkgMatch[2] ?? 'src/index';
      for (const candidateBase of [`packages/${pkg}/${sub}`, `packages/${pkg}/src/${sub}`]) {
        if (knownFiles.has(candidateBase)) return candidateBase;
        for (const ext of TS_JS_RESOLUTION_EXTENSIONS) {
          if (knownFiles.has(`${candidateBase}${ext}`)) return `${candidateBase}${ext}`;
        }
      }
    }
    return undefined;
  }

  if (language === 'python') {
    if (specifier.startsWith('.')) {
      const dotMatch = /^(\.+)(.*)$/.exec(specifier);
      const dots = dotMatch?.[1]?.length ?? 1;
      const rest = (dotMatch?.[2] ?? '').replace(/\./g, '/');
      let anchor = fromDir;
      for (let step = 1; step < dots; step += 1) {
        anchor = path.posix.dirname(anchor);
      }
      const targetBase = normalizeGraphPath(rest === '' ? anchor : path.posix.join(anchor, rest));
      if (knownFiles.has(`${targetBase}.py`)) return `${targetBase}.py`;
      if (knownFiles.has(`${targetBase}/__init__.py`)) return `${targetBase}/__init__.py`;
      return undefined;
    }
    const dotted = specifier.replace(/\./g, '/');
    for (const prefix of ['', 'src/']) {
      const candidate = `${prefix}${dotted}`;
      if (knownFiles.has(`${candidate}.py`)) return `${candidate}.py`;
      if (knownFiles.has(`${candidate}/__init__.py`)) return `${candidate}/__init__.py`;
    }
    return undefined;
  }

  if (language === 'rust') {
    if (specifier.startsWith('mod:')) {
      const modName = specifier.slice(4);
      const baseDir = path.posix.basename(fromPath) === 'mod.rs' || path.posix.basename(fromPath) === 'lib.rs' || path.posix.basename(fromPath) === 'main.rs'
        ? fromDir
        : path.posix.join(fromDir, path.posix.basename(fromPath, '.rs'));
      for (const candidate of [
        normalizeGraphPath(path.posix.join(baseDir, `${modName}.rs`)),
        normalizeGraphPath(path.posix.join(baseDir, modName, 'mod.rs')),
      ]) {
        if (knownFiles.has(candidate)) return candidate;
      }
      return undefined;
    }
    const crateMatch = /^(?:crate|self|super)::(.+)$/.exec(specifier);
    if (crateMatch?.[1] !== undefined) {
      const segs = crateMatch[1].split('::');
      const baseRoot = specifier.startsWith('super::')
        ? path.posix.dirname(fromDir)
        : specifier.startsWith('self::')
          ? fromDir
          : fromPath.startsWith('src/')
            ? 'src'
            : fromDir;
      for (let len = segs.length; len >= 1; len -= 1) {
        const sub = segs.slice(0, len).join('/');
        const direct = normalizeGraphPath(path.posix.join(baseRoot, `${sub}.rs`));
        const nested = normalizeGraphPath(path.posix.join(baseRoot, sub, 'mod.rs'));
        if (knownFiles.has(direct)) return direct;
        if (knownFiles.has(nested)) return nested;
      }
    }
    return undefined;
  }

  if (language === 'c' || language === 'cpp') {
    const localCandidate = normalizeGraphPath(path.posix.join(fromDir, specifier));
    if (knownFiles.has(localCandidate)) return localCandidate;
    if (knownFiles.has(normalizeGraphPath(specifier))) return normalizeGraphPath(specifier);
    const suffix = `/${normalizeGraphPath(specifier)}`;
    return knownList.find((candidate) => candidate.endsWith(suffix));
  }

  if (language === 'go') {
    const lastSeg = specifier.split('/').at(-1);
    if (lastSeg !== undefined && lastSeg !== '') {
      return knownList.find((candidate) => path.posix.dirname(candidate) === lastSeg || path.posix.dirname(candidate).endsWith(`/${lastSeg}`));
    }
  }

  return undefined;
};

const renderModuleSkeleton = (
  modulePath: string,
  language: SupportedGraphLanguage,
  fileSha256: string,
  imports: readonly string[],
  symbols: readonly CodeGraphSymbolView[],
): string => {
  const headerImports = imports.length === 0 ? '' : ` -> [${imports.join(', ')}]`;
  const lines: string[] = [
    `## ${modulePath} (${language} #${fileSha256.slice(0, SKELETON_HASH_PREFIX_CHARS)})${headerImports}`,
  ];
  if (symbols.length === 0) {
    lines.push('  (no top-level structural symbols)');
  } else {
    for (const sym of symbols) {
      const vis = sym.exported ? 'export ' : 'local ';
      lines.push(
        `  - ${vis}${sym.kind} ${sym.name}: ${sym.signature} [L${sym.startLine}-L${sym.endLine} sig:${sym.signatureSha256.slice(0, SKELETON_HASH_PREFIX_CHARS)} body:${sym.bodySha256.slice(0, SKELETON_HASH_PREFIX_CHARS)}]`,
      );
    }
  }
  return lines.join('\n');
};

const extractSymbolsForLanguage = (lines: readonly string[], language: SupportedGraphLanguage): RawSymbolCandidate[] => {
  switch (language) {
    case 'typescript':
    case 'javascript':
      return extractTsJsSymbols(lines);
    case 'python':
      return extractPythonSymbols(lines);
    case 'rust':
      return extractRustSymbols(lines);
    case 'go':
      return extractGoSymbols(lines);
    case 'c':
    case 'cpp':
    case 'java':
    case 'kotlin':
    case 'swift':
      return extractBraceOOAndCSymbols(lines, language);
  }
};

/**
 * Builds a deterministic, prompt-cacheable hierarchical code graph from workspace source files,
 * computing per-symbol signature & body SHA-256 hashes, cross-module import/importer edges,
 * L0 structural skeleton text, and token reduction ratio against raw source bytes.
 */
export const buildHierarchicalCodeGraph = (files: readonly CodeGraphSourceFile[]): BuiltCodeGraph => {
  const sortedInputs = [...files]
    .map((entry) => ({
      path: normalizeGraphPath(entry.path),
      content: entry.content,
      lspSymbols: entry.lspSymbols,
      language: detectCodeGraphLanguage(entry.path),
    }))
    .filter((entry): entry is typeof entry & { language: SupportedGraphLanguage } => entry.language !== undefined)
    .sort((left, right) => left.path.localeCompare(right.path));

  const knownPaths = sortedInputs.map((f) => f.path);
  const knownSet = new Set<string>(knownPaths);

  const forwardImports = new Map<string, Set<string>>();
  const reverseImporters = new Map<string, Set<string>>();
  const edges: CodeGraphEdgeView[] = [];
  const prelimModules: {
    path: string;
    language: SupportedGraphLanguage;
    sha256: string;
    rawBytes: number;
    symbols: CodeGraphSymbolView[];
  }[] = [];

  for (const file of sortedInputs) {
    const lines = file.content === '' ? [] : file.content.split(/\r?\n/);
    const structural = extractSymbolsForLanguage(lines, file.language);
    const mergedRaw = mergeLspSymbols(lines, file.language, structural, file.lspSymbols);
    const seenIds = new Set<string>();
    const symbols: CodeGraphSymbolView[] = [];

    for (const candidate of mergedRaw) {
      let id = `${file.path}#${candidate.name}`;
      if (seenIds.has(id)) {
        id = `${file.path}#${candidate.name}@L${candidate.startLine}`;
      }
      seenIds.add(id);
      const signatureSha256 = sha256Hex(`${candidate.kind}:${candidate.exported ? 'pub' : 'priv'}:${candidate.signature}`);
      const bodySha256 = sha256Hex(normalizeBodyForHash(lines, candidate.startLine, candidate.endLine));
      symbols.push({
        id,
        name: candidate.name,
        kind: candidate.kind,
        exported: candidate.exported,
        signature: candidate.signature,
        startLine: candidate.startLine,
        endLine: candidate.endLine,
        signatureSha256,
        bodySha256,
        source: candidate.source,
      });
    }

    const rawImports = extractRawImports(file.content, file.language);
    const modForward = new Set<string>();
    for (const imp of rawImports) {
      const resolvedTarget = resolveModuleSpecifier(file.path, imp.specifier, file.language, knownSet, knownPaths);
      if (resolvedTarget !== undefined && resolvedTarget !== file.path) {
        modForward.add(resolvedTarget);
        let rev = reverseImporters.get(resolvedTarget);
        if (rev === undefined) {
          rev = new Set();
          reverseImporters.set(resolvedTarget, rev);
        }
        rev.add(file.path);
      }
      edges.push({
        from: file.path,
        to: resolvedTarget ?? imp.specifier,
        specifier: imp.specifier,
        resolved: resolvedTarget !== undefined,
        symbols: imp.symbols,
      });
    }
    forwardImports.set(file.path, modForward);

    prelimModules.push({
      path: file.path,
      language: file.language,
      sha256: sha256Hex(file.content),
      rawBytes: utf8ByteLength(file.content),
      symbols,
    });
  }

  const modules: CodeGraphModuleView[] = [];
  const skeletonBlocks: string[] = [];
  let totalRawBytes = 0;
  let totalSymbolsCount = 0;
  let exportedSymbolsCount = 0;

  for (const prelim of prelimModules) {
    const imports = [...(forwardImports.get(prelim.path) ?? [])].sort();
    const importers = [...(reverseImporters.get(prelim.path) ?? [])].sort();
    const block = renderModuleSkeleton(prelim.path, prelim.language, prelim.sha256, imports, prelim.symbols);
    const modSkeletonBytes = utf8ByteLength(block);
    skeletonBlocks.push(block);
    totalRawBytes += prelim.rawBytes;
    totalSymbolsCount += prelim.symbols.length;
    exportedSymbolsCount += prelim.symbols.filter((s) => s.exported).length;
    modules.push({
      path: prelim.path,
      language: prelim.language,
      sha256: prelim.sha256,
      rawBytes: prelim.rawBytes,
      skeletonBytes: modSkeletonBytes,
      imports,
      importers,
      symbols: prelim.symbols,
    });
  }

  const skeleton = skeletonBlocks.join('\n\n');
  const skeletonBytes = utf8ByteLength(skeleton);
  const estimatedRawTokens = estimatedTokensOfBytes(totalRawBytes);
  const estimatedSkeletonTokens = estimatedTokensOfBytes(skeletonBytes);
  const rawRatio =
    totalRawBytes <= 0 || skeletonBytes >= totalRawBytes ? 0 : (totalRawBytes - skeletonBytes) / totalRawBytes;
  const tokenReductionRatio = Math.round(rawRatio * RATIO_PRECISION) / RATIO_PRECISION;

  const graphDigest = sha256Hex(
    modules
      .map(
        (m) =>
          `${m.path}:${m.sha256}:${m.imports.join(',')}:${m.symbols.map((s) => `${s.name}@${s.signatureSha256.slice(0, 12)}/${s.bodySha256.slice(0, 12)}`).join(',')}`,
      )
      .join('\n'),
  );

  return {
    graphDigest,
    scannedFilesCount: modules.length,
    totalSymbolsCount,
    exportedSymbolsCount,
    edgesCount: edges.length,
    rawBytes: totalRawBytes,
    skeletonBytes,
    estimatedRawTokens,
    estimatedSkeletonTokens,
    tokenReductionRatio,
    modules,
    edges,
    skeleton,
  };
};

/**
 * Computes the symbol-level AST/content-hash delta between a baseline graph (e.g. git HEAD)
 * and a current graph. Implementation-only edits (`body_changed`) keep caller contract hashes valid,
 * whereas exported contract changes (`signature_changed`, `added`, `removed`) propagate invalidation
 * transitively across reverse `importers` edges.
 */
export const diffCodeGraphs = (
  baseline: BuiltCodeGraph,
  current: BuiltCodeGraph,
  baselineLabel = 'HEAD',
): CodeGraphDeltaView => {
  const baseByPath = new Map(baseline.modules.map((m) => [m.path, m]));
  const currByPath = new Map(current.modules.map((m) => [m.path, m]));

  const addedModules: string[] = [];
  const removedModules: string[] = [];
  const modifiedModules: string[] = [];
  let unchangedModulesCount = 0;
  let cachedSymbolsReusedCount = 0;
  const mutatedSymbols: CodeGraphMutatedSymbolView[] = [];
  const contractInvalidatedSeeds = new Set<string>();
  const directlyTouched = new Set<string>();

  for (const curr of current.modules) {
    const prev = baseByPath.get(curr.path);
    if (prev === undefined) {
      addedModules.push(curr.path);
      directlyTouched.add(curr.path);
      contractInvalidatedSeeds.add(curr.path);
      for (const sym of curr.symbols) {
        mutatedSymbols.push({
          modulePath: curr.path,
          symbolName: sym.name,
          kind: sym.kind,
          exported: sym.exported,
          change: 'added',
        });
      }
      continue;
    }

    if (prev.sha256 === curr.sha256) {
      unchangedModulesCount += 1;
      cachedSymbolsReusedCount += curr.symbols.length;
      continue;
    }

    modifiedModules.push(curr.path);
    directlyTouched.add(curr.path);
    const prevSyms = new Map(prev.symbols.map((s) => [`${s.kind}:${s.name}`, s]));
    const currSyms = new Map(curr.symbols.map((s) => [`${s.kind}:${s.name}`, s]));

    for (const [key, sym] of currSyms) {
      const oldSym = prevSyms.get(key);
      if (oldSym === undefined) {
        mutatedSymbols.push({
          modulePath: curr.path,
          symbolName: sym.name,
          kind: sym.kind,
          exported: sym.exported,
          change: 'added',
        });
        if (sym.exported) contractInvalidatedSeeds.add(curr.path);
      } else if (oldSym.signatureSha256 !== sym.signatureSha256) {
        mutatedSymbols.push({
          modulePath: curr.path,
          symbolName: sym.name,
          kind: sym.kind,
          exported: sym.exported,
          change: 'signature_changed',
        });
        if (sym.exported || oldSym.exported) contractInvalidatedSeeds.add(curr.path);
      } else if (oldSym.bodySha256 !== sym.bodySha256) {
        mutatedSymbols.push({
          modulePath: curr.path,
          symbolName: sym.name,
          kind: sym.kind,
          exported: sym.exported,
          change: 'body_changed',
        });
      } else {
        cachedSymbolsReusedCount += 1;
      }
    }

    for (const [key, oldSym] of prevSyms) {
      if (!currSyms.has(key)) {
        mutatedSymbols.push({
          modulePath: curr.path,
          symbolName: oldSym.name,
          kind: oldSym.kind,
          exported: oldSym.exported,
          change: 'removed',
        });
        if (oldSym.exported) contractInvalidatedSeeds.add(curr.path);
      }
    }
  }

  for (const prev of baseline.modules) {
    if (!currByPath.has(prev.path)) {
      removedModules.push(prev.path);
      for (const importer of prev.importers) {
        if (currByPath.has(importer)) {
          directlyTouched.add(importer);
          contractInvalidatedSeeds.add(importer);
        }
      }
      for (const sym of prev.symbols) {
        mutatedSymbols.push({
          modulePath: prev.path,
          symbolName: sym.name,
          kind: sym.kind,
          exported: sym.exported,
          change: 'removed',
        });
      }
    }
  }

  const impacted = new Set<string>(directlyTouched);
  const queue = [...contractInvalidatedSeeds];
  while (queue.length > 0) {
    const nextPath = queue.shift()!;
    const mod = currByPath.get(nextPath) ?? baseByPath.get(nextPath);
    if (mod === undefined) continue;
    for (const importer of mod.importers) {
      if (currByPath.has(importer) && !impacted.has(importer)) {
        impacted.add(importer);
        queue.push(importer);
      }
    }
  }

  return {
    baselineLabel,
    addedModules: addedModules.sort(),
    removedModules: removedModules.sort(),
    modifiedModules: modifiedModules.sort(),
    unchangedModulesCount,
    mutatedSymbols,
    impactedModules: [...impacted].sort(),
    cachedSymbolsReusedCount,
  };
};
