import path from 'node:path';
import type { Bool } from 'z3-solver';
import { sha256Hex } from '@momonga/foundation';
import type { SovereignProofReceipt } from '@momonga/protocol';
import { decodeFromZ3, escapeForZ3 } from './smt.ts';
import type { Z3Api } from './smt.ts';

export type SovereignFileAttachment = {
  readonly path: string;
  readonly content: string;
};

export type SovereignDeclassifyInput = {
  readonly question: string;
  readonly context?: string;
  readonly files: readonly SovereignFileAttachment[];
  readonly workspaceRoot?: string;
  readonly envSecrets?: readonly string[];
};

export type SovereignDeclassifiedBundle = {
  readonly outboundPayload: string;
  readonly payloadSha256: string;
  readonly symbolTable: Readonly<Record<string, string>>;
  readonly confidentialSubstrings: readonly string[];
  readonly confidentialIdentifiers: readonly string[];
  readonly redactedLiteralsCount: number;
  readonly alphaRenamedSymbolsCount: number;
  readonly anonymizedModulesCount: number;
  readonly rawBytes: number;
  readonly declassifiedBytes: number;
  readonly tokenReductionRatio: number;
};

export type VerifySovereignInput = {
  readonly outboundPayload: string;
  readonly confidentialSubstrings: readonly string[];
  readonly confidentialIdentifiers: readonly string[];
  readonly expectModules?: boolean;
  readonly redactedLiteralsCount?: number;
  readonly alphaRenamedSymbolsCount?: number;
  readonly anonymizedModulesCount?: number;
  readonly rawBytes?: number;
  readonly solverVersion?: string;
  readonly budgetMs?: number;
  readonly signal?: AbortSignal;
};

export type SovereignProveResult = {
  readonly bundle: SovereignDeclassifiedBundle;
  readonly receipt: SovereignProofReceipt;
};

const DEFAULT_SOVEREIGN_Z3_TIMEOUT_MS = 5000;
const MIN_CONFIDENTIAL_SUBSTRING_CHARS = 4;
const MAX_CONFIDENTIAL_LITERAL_CHARS = 240;
const MIN_ALPHA_IDENTIFIER_CHARS = 3;
const REDACTED_STRING_PLACEHOLDER = '"‹STR›"';
const REDACTED_SECRET_PLACEHOLDER = '‹SECRET›';

const HASH_COMMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.py',
  '.pyi',
  '.rb',
  '.sh',
  '.bash',
  '.zsh',
  '.yml',
  '.yaml',
  '.toml',
  '.pl',
  '.r',
]);

const LANGUAGE_LABEL_BY_EXT: Readonly<Record<string, string>> = {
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
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.swift': 'swift',
  '.rb': 'ruby',
  '.sh': 'shell',
};

const PRESERVED_LANGUAGE_TOKENS: ReadonlySet<string> = new Set([
  'abstract',
  'any',
  'as',
  'async',
  'await',
  'bigint',
  'bool',
  'boolean',
  'Box',
  'break',
  'Buffer',
  'byte',
  'case',
  'catch',
  'chan',
  'char',
  'class',
  'cls',
  'const',
  'continue',
  'crate',
  'Date',
  'def',
  'default',
  'defer',
  'delete',
  'do',
  'double',
  'dyn',
  'elif',
  'else',
  'enum',
  'Err',
  'error',
  'Error',
  'except',
  'export',
  'extends',
  'extern',
  'false',
  'False',
  'final',
  'finally',
  'float',
  'float32',
  'float64',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'get',
  'go',
  'if',
  'impl',
  'implements',
  'import',
  'in',
  'infer',
  'init',
  'instanceof',
  'int',
  'int32',
  'int64',
  'interface',
  'is',
  'JSON',
  'keyof',
  'lambda',
  'let',
  'long',
  'loop',
  'map',
  'Map',
  'match',
  'Math',
  'mod',
  'move',
  'mut',
  'namespace',
  'never',
  'new',
  'nil',
  'None',
  'not',
  'null',
  'number',
  'Number',
  'object',
  'Object',
  'of',
  'Ok',
  'Option',
  'or',
  'override',
  'package',
  'Partial',
  'pass',
  'Pick',
  'Omit',
  'private',
  'Promise',
  'protected',
  'pub',
  'public',
  'raise',
  'RangeError',
  'Rc',
  'Arc',
  'readonly',
  'Readonly',
  'ReadonlyArray',
  'ReadonlyMap',
  'ReadonlySet',
  'Record',
  'ref',
  'RegExp',
  'require',
  'Result',
  'return',
  ' rune',
  'select',
  'self',
  'Self',
  'set',
  'Set',
  'short',
  'signed',
  'sizeof',
  'Some',
  'static',
  'str',
  'string',
  'String',
  'struct',
  'super',
  'switch',
  'symbol',
  'Symbol',
  'then',
  'this',
  'throw',
  'throws',
  'trait',
  'true',
  'True',
  'try',
  'type',
  'TypeError',
  'typeof',
  'uint',
  'uint32',
  'uint64',
  'Uint8Array',
  'undefined',
  'union',
  'unknown',
  'unsafe',
  'unsigned',
  'use',
  'usize',
  'isize',
  'val',
  'var',
  'Vec',
  'void',
  'where',
  'while',
  'with',
  'yield',
  'SOVEREIGN_SPLIT_V1',
  'SOVEREIGN_QUERY',
  'SOVEREIGN_CONTEXT',
  'SOVEREIGN_MOD',
  'SOVEREIGN_END',
  'STR',
  'SECRET',
]);

const PRESERVED_LOWERCASE_VALUES: ReadonlySet<string> = new Set(
  [
    ...PRESERVED_LANGUAGE_TOKENS,
    ...Object.values(LANGUAGE_LABEL_BY_EXT),
    'text',
  ].map((token) => token.trim().toLowerCase()),
);

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/g,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/g,
  /https?:\/\/[^\s/:]+:[^\s/@]+@[^\s"'`<>]+/g,
];

const IDENTIFIER_CHAR = /[A-Za-z0-9_$]/;
const IDENTIFIER_START = /[A-Za-z_$]/;
const IDENTIFIER_TOKEN_GLOBAL = /[A-Za-z_$][A-Za-z0-9_$]*/g;

const normalizeRelPath = (raw: string): string => raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');

const escapeRegExp = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isReservedSyntheticSymbol = (token: string): boolean =>
  /^(?:SYM|MOD)_[0-9]+$/.test(token) || token.startsWith('SOVEREIGN_');

const isCompoundDomainIdentifier = (ident: string): boolean =>
  /[a-z][A-Z]/.test(ident) || (ident.includes('_') && ident.length >= 5);

const shouldRecordConfidentialSubstring = (candidate: string): boolean => {
  const trimmed = candidate.trim();
  if (trimmed.length < MIN_CONFIDENTIAL_SUBSTRING_CHARS) return false;
  if (trimmed.length > MAX_CONFIDENTIAL_LITERAL_CHARS) return false;
  if (trimmed.includes('\n') || trimmed.includes('\r')) return false;
  if (trimmed === '‹STR›' || trimmed === REDACTED_SECRET_PLACEHOLDER) return false;
  if (isReservedSyntheticSymbol(trimmed)) return false;
  if (/^MOD_[0-9]+/.test(trimmed) || /^SYM_[0-9]+/.test(trimmed)) return false;
  if (PRESERVED_LOWERCASE_VALUES.has(trimmed.toLowerCase())) return false;
  return true;
};

const scrubPatternSecrets = (
  input: string,
  confidentialSubstrings: Set<string>,
  counter: { redacted: number },
): string => {
  let working = input;
  for (const pattern of SECRET_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    working = working.replace(regex, (matched) => {
      const clean = matched.trim();
      if (clean.length >= MIN_CONFIDENTIAL_SUBSTRING_CHARS) {
        if (!clean.includes('\n') && !clean.includes('\r')) {
          confidentialSubstrings.add(clean);
        } else {
          for (const line of clean.split(/\r?\n/)) {
            const trimmedLine = line.trim();
            if (trimmedLine.length >= 8) confidentialSubstrings.add(trimmedLine);
          }
        }
      }
      counter.redacted += 1;
      return REDACTED_SECRET_PLACEHOLDER;
    });
  }
  return working;
};

const replaceAllLiteral = (text: string, needle: string, replacement: string): { text: string; count: number } => {
  if (needle === '' || !text.includes(needle)) return { text, count: 0 };
  const parts = text.split(needle);
  return { text: parts.join(replacement), count: parts.length - 1 };
};

type CodeScanOptions = {
  readonly hashComments: boolean;
  readonly isRust: boolean;
};

const scanCodeAndRedactLiterals = (
  source: string,
  options: CodeScanOptions,
  confidentialSubstrings: Set<string>,
  counter: { redacted: number },
): string => {
  let out = '';
  let index = 0;
  const len = source.length;

  const recordCommentSecrets = (commentText: string): void => {
    const dummy = { redacted: 0 };
    scrubPatternSecrets(commentText, confidentialSubstrings, dummy);
  };

  while (index < len) {
    const ch = source[index]!;
    const next = source[index + 1];

    if (!options.hashComments && ch === '/' && next === '/') {
      let end = index + 2;
      while (end < len && source[end] !== '\n') end += 1;
      recordCommentSecrets(source.slice(index + 2, end));
      index = end;
      continue;
    }

    if (!options.hashComments && ch === '/' && next === '*') {
      let end = index + 2;
      let newlines = 0;
      while (end < len && !(source[end] === '*' && source[end + 1] === '/')) {
        if (source[end] === '\n') newlines += 1;
        end += 1;
      }
      recordCommentSecrets(source.slice(index + 2, end));
      out += newlines > 0 ? '\n'.repeat(newlines) : ' ';
      index = Math.min(len, end + 2);
      continue;
    }

    if (options.hashComments && ch === '#') {
      let end = index + 1;
      while (end < len && source[end] !== '\n') end += 1;
      recordCommentSecrets(source.slice(index + 1, end));
      index = end;
      continue;
    }

    if (
      options.hashComments &&
      ((ch === '"' && next === '"' && source[index + 2] === '"') ||
        (ch === "'" && next === "'" && source[index + 2] === "'"))
    ) {
      const quote = ch;
      let end = index + 3;
      while (end < len && !(source[end] === quote && source[end + 1] === quote && source[end + 2] === quote)) {
        if (source[end] === '\\') end += 2;
        else end += 1;
      }
      const inner = source.slice(index + 3, end);
      recordCommentSecrets(inner);
      for (const line of inner.split(/\r?\n/)) {
        if (shouldRecordConfidentialSubstring(line)) confidentialSubstrings.add(line.trim());
      }
      counter.redacted += 1;
      out += REDACTED_STRING_PLACEHOLDER;
      index = Math.min(len, end + 3);
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      if (
        options.isRust &&
        ch === "'" &&
        next !== '\\' &&
        source[index + 2] !== "'"
      ) {
        out += ch;
        index += 1;
        continue;
      }
      const quote = ch;
      let end = index + 1;
      while (end < len) {
        const cur = source[end]!;
        if (cur === '\\') {
          end += 2;
          continue;
        }
        if (cur === quote) break;
        if (quote !== '`' && cur === '\n') break;
        end += 1;
      }
      const inner = source.slice(index + 1, end);
      recordCommentSecrets(inner);
      if (/^(?:\.\.?\/)*MOD_[0-9]+$/.test(inner.trim())) {
        out += `"${inner.trim()}"`;
      } else {
        if (shouldRecordConfidentialSubstring(inner)) {
          confidentialSubstrings.add(inner.trim());
        } else if (inner.includes('\n')) {
          for (const line of inner.split(/\r?\n/)) {
            if (shouldRecordConfidentialSubstring(line)) confidentialSubstrings.add(line.trim());
          }
        }
        counter.redacted += 1;
        out += REDACTED_STRING_PLACEHOLDER;
      }
      index = end < len && source[end] === quote ? end + 1 : end;
      continue;
    }

    const prevChar = index > 0 ? source[index - 1]! : '';
    if (/[0-9]/.test(ch) && !IDENTIFIER_CHAR.test(prevChar)) {
      const slice = source.slice(index);
      const numMatch = /^(?:0[xX][0-9a-fA-F_]+n?|0[bB][01_]+n?|0[oO][0-7_]+n?|[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9_]+)?n?)/.exec(
        slice,
      );
      if (numMatch !== null) {
        const rawNum = numMatch[0];
        const nextAfter = source[index + rawNum.length] ?? '';
        if (!IDENTIFIER_START.test(nextAfter)) {
          if (rawNum === '0' || rawNum === '1') {
            out += rawNum;
          } else {
            if (rawNum.length >= MIN_CONFIDENTIAL_SUBSTRING_CHARS) {
              confidentialSubstrings.add(rawNum);
            }
            counter.redacted += 1;
            out += '0';
          }
          index += rawNum.length;
          continue;
        }
      }
    }

    out += ch;
    index += 1;
  }

  return out;
};

const scrubProseSegment = (
  prose: string,
  confidentialSubstrings: Set<string>,
  counter: { redacted: number },
): string => {
  let working = scrubPatternSecrets(prose, confidentialSubstrings, counter);
  working = working.replace(/```([A-Za-z0-9_+-]*)\n([\s\S]*?)```/g, (_full, langRaw: string, codeBody: string) => {
    const lang = langRaw.trim().toLowerCase();
    const hashComments = lang === 'py' || lang === 'python' || lang === 'sh' || lang === 'bash' || lang === 'yaml' || lang === 'yml';
    const scrubbedCode = scanCodeAndRedactLiterals(
      codeBody,
      { hashComments, isRust: lang === 'rs' || lang === 'rust' },
      confidentialSubstrings,
      counter,
    );
    return `\`\`\`${lang}\n${scrubbedCode}\`\`\``;
  });
  working = working.replace(/"([^"\n\\]{4,240})"/g, (_full, inner: string) => {
    if (/^(?:\.\.?\/)*MOD_[0-9]+$/.test(inner.trim())) return `"${inner.trim()}"`;
    if (shouldRecordConfidentialSubstring(inner)) {
      confidentialSubstrings.add(inner.trim());
    }
    counter.redacted += 1;
    return REDACTED_STRING_PLACEHOLDER;
  });
  return working;
};

const replaceIdentifiersWithTable = (
  text: string,
  identToSym: ReadonlyMap<string, string>,
): string =>
  text.replace(IDENTIFIER_TOKEN_GLOBAL, (token) => identToSym.get(token) ?? token);

/**
 * Deterministically declassify a question, optional context, and attached files
 * for Sovereign Split-Execution: strips comments, redacts literals and secrets,
 * anonymizes module paths (`MOD_001..MOD_NNN`), alpha-renames local/domain
 * identifiers (`SYM_001..SYM_NNN`), and collects the confidential set S for Z3 verification.
 */
export const declassifyForSovereignSplitExecution = (
  input: SovereignDeclassifyInput,
): SovereignDeclassifiedBundle => {
  const rawJoined = [
    input.question,
    ...(input.context === undefined ? [] : [input.context]),
    ...input.files.map((f) => `${f.path}\n${f.content}`),
  ].join('\n');
  const rawBytes = Buffer.byteLength(rawJoined, 'utf8');

  const confidentialSubstrings = new Set<string>();
  const counter = { redacted: 0 };
  const symbolTable: Record<string, string> = {};

  const explicitSecrets: string[] = [];
  if (input.workspaceRoot !== undefined && input.workspaceRoot.trim().length >= MIN_CONFIDENTIAL_SUBSTRING_CHARS) {
    const rawRoot = input.workspaceRoot.trim();
    explicitSecrets.push(rawRoot);
    const slashRoot = rawRoot.replace(/\\/g, '/');
    if (slashRoot !== rawRoot) explicitSecrets.push(slashRoot);
  }
  for (const secret of input.envSecrets ?? []) {
    const trimmed = secret.trim();
    if (trimmed.length >= MIN_CONFIDENTIAL_SUBSTRING_CHARS && !PRESERVED_LOWERCASE_VALUES.has(trimmed.toLowerCase())) {
      explicitSecrets.push(trimmed);
    }
  }
  explicitSecrets.sort((left, right) => right.length - left.length);
  for (const secret of explicitSecrets) {
    if (!secret.includes('\n') && !secret.includes('\r')) {
      confidentialSubstrings.add(secret);
    }
  }

  const moduleEntries: {
    readonly modId: string;
    readonly language: string;
    readonly originalPath: string;
    readonly rawPath: string;
    content: string;
  }[] = [];

  for (let idx = 0; idx < input.files.length; idx += 1) {
    const file = input.files[idx]!;
    const modId = `MOD_${String(idx + 1).padStart(3, '0')}`;
    const normPath = normalizeRelPath(file.path);
    const ext = path.posix.extname(normPath).toLowerCase();
    const language = LANGUAGE_LABEL_BY_EXT[ext] ?? 'text';
    symbolTable[modId] = normPath;
    if (shouldRecordConfidentialSubstring(normPath)) {
      confidentialSubstrings.add(normPath);
    }
    const baseNoExt = path.posix.basename(normPath, ext);
    if (
      normPath.includes('/') &&
      baseNoExt.length >= 6 &&
      shouldRecordConfidentialSubstring(path.posix.basename(normPath))
    ) {
      confidentialSubstrings.add(path.posix.basename(normPath));
    }
    moduleEntries.push({
      modId,
      language,
      originalPath: normPath,
      rawPath: file.path.trim(),
      content: file.content,
    });
  }

  const pathReplacements: { needle: string; modId: string }[] = [];
  for (const mod of moduleEntries) {
    if (mod.originalPath !== '') pathReplacements.push({ needle: mod.originalPath, modId: mod.modId });
    if (mod.rawPath !== '' && mod.rawPath !== mod.originalPath) {
      pathReplacements.push({ needle: mod.rawPath, modId: mod.modId });
    }
    const ext = path.posix.extname(mod.originalPath);
    const withoutExt = ext !== '' ? mod.originalPath.slice(0, -ext.length) : '';
    if (withoutExt.includes('/') && withoutExt.length >= MIN_CONFIDENTIAL_SUBSTRING_CHARS) {
      pathReplacements.push({ needle: withoutExt, modId: mod.modId });
    }
    const baseName = path.posix.basename(mod.originalPath);
    if (baseName.length >= 6 && !PRESERVED_LOWERCASE_VALUES.has(baseName.toLowerCase())) {
      pathReplacements.push({ needle: baseName, modId: mod.modId });
    }
  }
  pathReplacements.sort((left, right) => right.needle.length - left.needle.length);

  const applySecretsAndPaths = (text: string): string => {
    let cur = text;
    for (const secret of explicitSecrets) {
      const replaced = replaceAllLiteral(cur, secret, REDACTED_SECRET_PLACEHOLDER);
      cur = replaced.text;
      counter.redacted += replaced.count;
    }
    for (const rep of pathReplacements) {
      cur = replaceAllLiteral(cur, rep.needle, rep.modId).text;
    }
    return scrubPatternSecrets(cur, confidentialSubstrings, counter);
  };

  let workingQuestion = applySecretsAndPaths(input.question.trim());
  let workingContext =
    input.context !== undefined && input.context.trim() !== ''
      ? applySecretsAndPaths(input.context.trim())
      : undefined;

  for (const mod of moduleEntries) {
    const ext = path.posix.extname(mod.originalPath).toLowerCase();
    const preScrubbed = applySecretsAndPaths(mod.content);
    mod.content = scanCodeAndRedactLiterals(
      preScrubbed,
      {
        hashComments: HASH_COMMENT_EXTENSIONS.has(ext),
        isRust: ext === '.rs',
      },
      confidentialSubstrings,
      counter,
    );
  }

  workingQuestion = scrubProseSegment(workingQuestion, confidentialSubstrings, counter);
  if (workingContext !== undefined) {
    workingContext = scrubProseSegment(workingContext, confidentialSubstrings, counter);
  }

  const identToSym = new Map<string, string>();
  const confidentialIdentifiers: string[] = [];
  let nextSymOrdinal = 1;

  const registerCodeIdentifiers = (codeText: string): void => {
    let match: RegExpExecArray | null;
    const regex = new RegExp(IDENTIFIER_TOKEN_GLOBAL.source, 'g');
    while ((match = regex.exec(codeText)) !== null) {
      const token = match[0];
      if (token.length < MIN_ALPHA_IDENTIFIER_CHARS) continue;
      if (PRESERVED_LANGUAGE_TOKENS.has(token)) continue;
      if (isReservedSyntheticSymbol(token)) continue;
      if (identToSym.has(token)) continue;
      const sym = `SYM_${String(nextSymOrdinal).padStart(3, '0')}`;
      nextSymOrdinal += 1;
      identToSym.set(token, sym);
      symbolTable[sym] = token;
      confidentialIdentifiers.push(token);
      if (isCompoundDomainIdentifier(token) && shouldRecordConfidentialSubstring(token)) {
        confidentialSubstrings.add(token);
      }
    }
  };

  for (const mod of moduleEntries) {
    registerCodeIdentifiers(mod.content);
  }

  if (workingContext !== undefined) {
    const fenceRegex = /```[A-Za-z0-9_+-]*\n([\s\S]*?)```/g;
    let fenceMatch: RegExpExecArray | null;
    while ((fenceMatch = fenceRegex.exec(workingContext)) !== null) {
      registerCodeIdentifiers(fenceMatch[1] ?? '');
    }
  }

  for (const mod of moduleEntries) {
    mod.content = replaceIdentifiersWithTable(mod.content, identToSym);
  }
  workingQuestion = replaceIdentifiersWithTable(workingQuestion, identToSym);
  if (workingContext !== undefined) {
    workingContext = replaceIdentifiersWithTable(workingContext, identToSym);
  }

  const orderedSubstrings = [...confidentialSubstrings].sort((left, right) => right.length - left.length);
  const scrubResidualSubstrings = (segment: string): string => {
    let cur = segment;
    for (const sub of orderedSubstrings) {
      if (cur.includes(sub)) {
        const mappedSym = identToSym.get(sub);
        cur = replaceAllLiteral(cur, sub, mappedSym ?? REDACTED_SECRET_PLACEHOLDER).text;
      }
    }
    return cur;
  };

  workingQuestion = scrubResidualSubstrings(workingQuestion);
  if (workingContext !== undefined) {
    workingContext = scrubResidualSubstrings(workingContext);
  }
  for (const mod of moduleEntries) {
    mod.content = scrubResidualSubstrings(mod.content);
  }

  const sections: string[] = [
    '[[SOVEREIGN_SPLIT_V1]]',
    `[[SOVEREIGN_QUERY]]\n${workingQuestion}`,
  ];
  if (workingContext !== undefined && workingContext !== '') {
    sections.push(`[[SOVEREIGN_CONTEXT]]\n${workingContext}`);
  }
  for (const mod of moduleEntries) {
    sections.push(`[[SOVEREIGN_MOD ${mod.modId} ${mod.language}]]\n${mod.content.trim()}`);
  }
  sections.push('[[SOVEREIGN_END]]');

  const outboundPayload = sections.join('\n\n');
  const declassifiedBytes = Buffer.byteLength(outboundPayload, 'utf8');
  const tokenReductionRatio =
    rawBytes === 0 ? 0 : Math.round(Math.max(0, 1 - declassifiedBytes / rawBytes) * 10_000) / 10_000;

  return {
    outboundPayload,
    payloadSha256: sha256Hex(outboundPayload),
    symbolTable,
    confidentialSubstrings: orderedSubstrings,
    confidentialIdentifiers,
    redactedLiteralsCount: counter.redacted,
    alphaRenamedSymbolsCount: confidentialIdentifiers.length,
    anonymizedModulesCount: moduleEntries.length,
    rawBytes,
    declassifiedBytes,
    tokenReductionRatio,
  };
};

/**
 * Prove non-interference on an outbound Sovereign Split-Execution payload using Z3:
 * 1. `QF_S` substring non-interference: proves `UNSAT` that any confidential literal,
 *    secret, path, or compound domain identifier appears as a substring of `outboundPayload`.
 * 2. `QF_S` identifier non-interference: proves `UNSAT` that any alpha-renamed source
 *    identifier intersects the identifier token set of `outboundPayload`.
 * 3. `QF_SLIA` structural non-vacuity: proves `SAT` that the payload is non-empty and
 *    carries the anonymized module skeleton when files were attached.
 */
export const verifySovereignDeclassificationWithZ3 = async (
  api: Z3Api,
  input: VerifySovereignInput,
): Promise<SovereignProofReceipt> => {
  input.signal?.throwIfAborted();
  const ctx = new api.Context('main');
  const solver = new ctx.Solver();
  const timeoutMs = Math.max(100, input.budgetMs ?? DEFAULT_SOVEREIGN_Z3_TIMEOUT_MS);
  solver.set('timeout', timeoutMs);

  const subs = [...new Set(input.confidentialSubstrings.filter((entry) => entry.length > 0))];
  const ids = [...new Set(input.confidentialIdentifiers.filter((entry) => entry.length > 0))];
  const checkedSet = new Set<string>([...subs, ...ids]);
  const payloadSha256 = sha256Hex(input.outboundPayload);
  const declassifiedBytes = Buffer.byteLength(input.outboundPayload, 'utf8');
  const rawBytes = input.rawBytes ?? declassifiedBytes;
  const tokenReductionRatio =
    rawBytes === 0 ? 0 : Math.round(Math.max(0, 1 - declassifiedBytes / rawBytes) * 10_000) / 10_000;
  const solverLabel = input.solverVersion ?? 'z3';

  const makeReceipt = (
    status: SovereignProofReceipt['status'],
    leakedWitness?: string,
  ): SovereignProofReceipt => ({
    status,
    solver: solverLabel,
    payloadSha256,
    checkedConfidentialCount: checkedSet.size,
    redactedLiteralsCount: input.redactedLiteralsCount ?? 0,
    alphaRenamedSymbolsCount: input.alphaRenamedSymbolsCount ?? ids.length,
    anonymizedModulesCount: input.anonymizedModulesCount ?? 0,
    rawBytes,
    declassifiedBytes,
    tokenReductionRatio,
    ...(leakedWitness === undefined ? {} : { leakedWitness }),
  });

  const escapedPayload = escapeForZ3(input.outboundPayload);

  if (subs.length > 0) {
    input.signal?.throwIfAborted();
    solver.push();
    const payloadVar = ctx.String.const('sovereign_outbound_payload');
    solver.add(payloadVar.eq(ctx.String.val(escapedPayload)));
    const tracked: { readonly flag: Bool<'main'>; readonly term: string }[] = [];
    for (let idx = 0; idx < subs.length; idx += 1) {
      const term = subs[idx]!;
      const flag = ctx.Bool.const(`sovereign_sub_leak_${idx}`);
      solver.add(flag.eq(payloadVar.contains(ctx.String.val(escapeForZ3(term)))));
      tracked.push({ flag, term });
    }
    solver.add(tracked.length === 1 ? tracked[0]!.flag : ctx.Or(...tracked.map((entry) => entry.flag)));
    const subStatus = await solver.check();
    if (subStatus === 'unknown') {
      solver.pop();
      return makeReceipt('unknown');
    }
    if (subStatus === 'sat') {
      const model = solver.model();
      const matched = tracked.find((entry) => ctx.isTrue(model.eval(entry.flag, true)))?.term ?? subs[0]!;
      solver.pop();
      return makeReceipt('refuted', matched);
    }
    solver.pop();
  }

  if (ids.length > 0) {
    const outboundTokens = [...new Set(input.outboundPayload.match(IDENTIFIER_TOKEN_GLOBAL) ?? [])];
    if (outboundTokens.length > 0) {
      input.signal?.throwIfAborted();
      solver.push();
      const idWitness = ctx.String.const('sovereign_id_witness');
      const inConfidential = ids.map((ident) => idWitness.eq(ctx.String.val(escapeForZ3(ident))));
      const inOutbound = outboundTokens.map((tok) => idWitness.eq(ctx.String.val(escapeForZ3(tok))));
      solver.add(inConfidential.length === 1 ? inConfidential[0]! : ctx.Or(...inConfidential));
      solver.add(inOutbound.length === 1 ? inOutbound[0]! : ctx.Or(...inOutbound));
      const idStatus = await solver.check();
      if (idStatus === 'unknown') {
        solver.pop();
        return makeReceipt('unknown');
      }
      if (idStatus === 'sat') {
        const model = solver.model();
        const evaluated = model.eval(idWitness, true);
        const witness = ctx.isString(evaluated) ? decodeFromZ3(evaluated.asString()) : ids[0]!;
        solver.pop();
        return makeReceipt('refuted', witness);
      }
      solver.pop();
    }
  }

  input.signal?.throwIfAborted();
  solver.push();
  const nonVacuousPayload = ctx.String.const('sovereign_non_vacuous_payload');
  solver.add(nonVacuousPayload.eq(ctx.String.val(escapedPayload)));
  solver.add(nonVacuousPayload.length().gt(0));
  if (input.expectModules === true) {
    solver.add(nonVacuousPayload.contains(ctx.String.val('MOD_001')));
  }
  const vacuityStatus = await solver.check();
  solver.pop();
  if (vacuityStatus === 'unknown') {
    return makeReceipt('unknown');
  }
  if (vacuityStatus !== 'sat') {
    return makeReceipt('refuted');
  }

  return makeReceipt('proved');
};

/**
 * Declassify an advisor consultation input and formally prove non-interference with Z3.
 */
export const proveSovereignSplitExecution = async (
  api: Z3Api,
  input: SovereignDeclassifyInput,
  options: { readonly solverVersion?: string; readonly budgetMs?: number; readonly signal?: AbortSignal } = {},
): Promise<SovereignProveResult> => {
  const bundle = declassifyForSovereignSplitExecution(input);
  const receipt = await verifySovereignDeclassificationWithZ3(api, {
    outboundPayload: bundle.outboundPayload,
    confidentialSubstrings: bundle.confidentialSubstrings,
    confidentialIdentifiers: bundle.confidentialIdentifiers,
    expectModules: bundle.anonymizedModulesCount > 0,
    redactedLiteralsCount: bundle.redactedLiteralsCount,
    alphaRenamedSymbolsCount: bundle.alphaRenamedSymbolsCount,
    anonymizedModulesCount: bundle.anonymizedModulesCount,
    rawBytes: bundle.rawBytes,
    ...(options.solverVersion === undefined ? {} : { solverVersion: options.solverVersion }),
    ...(options.budgetMs === undefined ? {} : { budgetMs: options.budgetMs }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return { bundle, receipt };
};

/**
 * Re-hydrate synthetic `SYM_xxx` and `MOD_xxx` tokens in external advisor guidance
 * back to the local folder's real identifiers and module paths.
 */
export const rehydrateSovereignAdvice = (
  advice: string,
  symbolTable: Readonly<Record<string, string>>,
): string => {
  const keys = Object.keys(symbolTable).filter((key) => /^(?:SYM|MOD)_[0-9]+$/.test(key));
  if (keys.length === 0 || advice === '') return advice;
  const pattern = new RegExp(`\\b(?:${keys.map(escapeRegExp).join('|')})\\b`, 'g');
  return advice.replace(pattern, (matched) => symbolTable[matched] ?? matched);
};
