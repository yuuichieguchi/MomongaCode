import { isRecord, parseOutsideJson } from '@momonga/foundation';
import {
  CODE_GRAPH_ORACLE_KINDS,
  CODE_GRAPH_ORACLE_LIFECYCLES,
  CODE_GRAPH_ORACLE_ORIGINS,
  CODE_GRAPH_ORACLE_STORE_FORMAT,
} from '@momonga/protocol';
import type {
  CodeGraphDeltaView,
  CodeGraphMutatedSymbolView,
  CodeGraphOracleKind,
  CodeGraphOracleLifecycle,
  CodeGraphOracleOrigin,
  CodeGraphOracleRuleView,
  CodeGraphOracleViolationView,
} from '@momonga/protocol';
import {
  buildHierarchicalCodeGraph,
  detectCodeGraphLanguage,
  diffCodeGraphs,
  normalizeGraphPath,
} from './code-graph.ts';
import type { BuiltCodeGraph, CodeGraphSourceFile } from './code-graph.ts';

export const DEFAULT_ORACLE_MAX_COMMITS = 30;
export const DEFAULT_ORACLE_MAX_RETRIES = 2;

export type OracleLifecycle = CodeGraphOracleLifecycle;
export type OracleOrigin = CodeGraphOracleOrigin;

export type CoChangeOracleRule = {
  readonly id: string;
  readonly kind: 'co_change';
  readonly sourcePrefix: string;
  readonly targetPath: string;
  readonly requireExportedSignatureChange: boolean;
  readonly lifecycle: OracleLifecycle;
  readonly supportCount: number;
  readonly falsePositiveCount: number;
  readonly overrideCount: number;
  readonly origin: OracleOrigin;
};

export type ForbidEdgeOracleRule = {
  readonly id: string;
  readonly kind: 'forbid_edge';
  readonly fromPrefix: string;
  readonly toPrefix: string;
  readonly lifecycle: OracleLifecycle;
  readonly supportCount: number;
  readonly falsePositiveCount: number;
  readonly overrideCount: number;
  readonly origin: OracleOrigin;
};

export type ImpactVerifiedOracleRule = {
  readonly id: string;
  readonly kind: 'impact_verified';
  readonly scopePrefix: string;
  readonly lifecycle: OracleLifecycle;
  readonly supportCount: number;
  readonly falsePositiveCount: number;
  readonly overrideCount: number;
  readonly origin: OracleOrigin;
};

export type GraphOracleRule = CoChangeOracleRule | ForbidEdgeOracleRule | ImpactVerifiedOracleRule;

export type OracleViolation = {
  readonly ruleId: string;
  readonly kind: GraphOracleRule['kind'];
  readonly message: string;
  readonly affectedPaths: readonly string[];
};

export type OracleEvaluationReport = {
  readonly passed: boolean;
  readonly violations: readonly OracleViolation[];
  readonly delta: CodeGraphDeltaView;
  readonly currentGraph: BuiltCodeGraph;
};

export type HistoricalCommit = {
  readonly id: string;
  readonly message: string;
  readonly files: Readonly<Record<string, string>>;
};

export const graphFromFiles = (files: Readonly<Record<string, string>>): BuiltCodeGraph => {
  const sourceFiles: CodeGraphSourceFile[] = Object.keys(files)
    .sort()
    .flatMap((rawPath) => {
      const normalized = normalizeGraphPath(rawPath);
      if (detectCodeGraphLanguage(normalized) === undefined) return [];
      const content = files[rawPath];
      return content === undefined ? [] : [{ path: normalized, content }];
    });
  return buildHierarchicalCodeGraph(sourceFiles);
};

const isContractMutation = (sym: CodeGraphMutatedSymbolView): boolean =>
  sym.exported && (sym.change === 'signature_changed' || sym.change === 'added' || sym.change === 'removed');

const twoSegmentSrcPrefix = (rawPath: string): string | undefined => {
  const parts = normalizeGraphPath(rawPath).split('/');
  if (parts.length >= 3 && parts[0] === 'src') {
    const dir = parts[1];
    return dir === undefined || dir === '' ? undefined : `src/${dir}/`;
  }
  if (parts.length >= 3 && parts[0] === 'packages') {
    const pkg = parts[1];
    return pkg === undefined || pkg === '' ? undefined : `packages/${pkg}/`;
  }
  return undefined;
};

export const isTestLikePath = (rawPath: string): boolean => {
  const norm = normalizeGraphPath(rawPath);
  return (
    norm.startsWith('test/') ||
    norm.includes('/test/') ||
    norm.includes('/tests/') ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(norm) ||
    /(?:^|\/)test_[^/]+\.py$/.test(norm) ||
    /_test\.(?:py|go|rs)$/.test(norm)
  );
};

/** Partitions production source files before test files while preserving sorted deterministic order. */
export const prioritizeProductionPaths = (paths: readonly string[], maxFiles: number): string[] => {
  const prod: string[] = [];
  const tests: string[] = [];
  for (const raw of paths) {
    const norm = normalizeGraphPath(raw);
    if (norm === '') continue;
    if (isTestLikePath(norm)) tests.push(norm);
    else prod.push(norm);
  }
  prod.sort();
  tests.sort();
  if (prod.length >= maxFiles) return prod.slice(0, maxFiles);
  return [...prod, ...tests.slice(0, maxFiles - prod.length)];
};

const isTypeBodyContractMutation = (sym: CodeGraphMutatedSymbolView): boolean =>
  sym.exported &&
  sym.change === 'body_changed' &&
  (sym.kind === 'interface' || sym.kind === 'type' || sym.kind === 'struct' || sym.kind === 'trait');

const isBlastRadiusMutation = (sym: CodeGraphMutatedSymbolView): boolean =>
  isContractMutation(sym) || isTypeBodyContractMutation(sym);

const archPrefixGroupOf = (rawPath: string): { readonly group: string; readonly prefix: string }[] => {
  const parts = normalizeGraphPath(rawPath).split('/');
  const out: { readonly group: string; readonly prefix: string }[] = [];
  if (parts.length >= 3 && (parts[0] === 'src' || parts[0] === 'packages' || parts[0] === 'apps' || parts[0] === 'libs')) {
    const seg = parts[1];
    if (seg !== undefined && seg !== '') {
      out.push({ group: `${parts[0]}/`, prefix: `${parts[0]}/${seg}/` });
    }
  }
  if (
    parts.length >= 5 &&
    (parts[0] === 'packages' || parts[0] === 'apps' || parts[0] === 'libs') &&
    parts[2] === 'src'
  ) {
    const pkg = parts[1];
    const layer = parts[3];
    if (pkg !== undefined && pkg !== '' && layer !== undefined && layer !== '') {
      out.push({ group: `${parts[0]}/${pkg}/src/`, prefix: `${parts[0]}/${pkg}/src/${layer}/` });
    }
  }
  return out;
};

const MAX_IMPACTED_TEST_FILES = 15;
const BARREL_HOP_LIMIT = 8;

const WORKSPACE_IMPACT_VERIFIED_RULE: ImpactVerifiedOracleRule = {
  id: 'impact_verified:workspace',
  kind: 'impact_verified',
  scopePrefix: '',
  lifecycle: 'active',
  supportCount: 1,
  falsePositiveCount: 0,
  overrideCount: 0,
  origin: 'git_history',
};

const baseStemOf = (rawPath: string): string => {
  const norm = normalizeGraphPath(rawPath);
  const slashIdx = norm.lastIndexOf('/');
  const base = slashIdx >= 0 ? norm.slice(slashIdx + 1) : norm;
  const stripped = base.replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/i, '').replace(/_test\.(?:py|go|rs)$/i, '').replace(/^test_(?=.*\.py$)/i, '');
  const dotIdx = stripped.lastIndexOf('.');
  return dotIdx > 0 ? stripped.slice(0, dotIdx) : stripped;
};

const splitTopLevelCommaList = (raw: string): string[] => {
  const items: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;
  let current = '';

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    if (quote !== null) {
      current += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[i + 1] ?? '';
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);

    if (ch === ',' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      items.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  const tail = current.trim();
  if (tail !== '' || items.length > 0) items.push(tail);
  return items.filter((item) => item !== '');
};

const hasTopLevelToken = (raw: string, token: '=' | '?'): boolean => {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote: string | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === token && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) return true;
  }
  return false;
};

const extractBalancedParensAt = (source: string, openIndex: number): { readonly inner: string; readonly closeIndex: number } | undefined => {
  if (source[openIndex] !== '(') return undefined;
  let depth = 0;
  let quote: string | null = null;

  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i] ?? '';
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return { inner: source.slice(openIndex + 1, i), closeIndex: i };
    }
  }
  return undefined;
};

export type ParamArityBounds = { readonly minArgs: number; readonly maxArgs: number };

export const parseParamArity = (signature: string): ParamArityBounds | undefined => {
  const openIdx = signature.indexOf('(');
  if (openIdx < 0) return undefined;
  const extracted = extractBalancedParensAt(signature, openIdx);
  if (extracted === undefined) return undefined;
  const trimmed = extracted.inner.trim();
  if (trimmed === '') return { minArgs: 0, maxArgs: 0 };

  const params = splitTopLevelCommaList(trimmed);
  let minArgs = 0;
  let maxArgs = 0;
  for (const param of params) {
    if (param.startsWith('...')) {
      maxArgs = Number.POSITIVE_INFINITY;
      continue;
    }
    if (hasTopLevelToken(param, '=') || hasTopLevelToken(param, '?')) {
      if (Number.isFinite(maxArgs)) maxArgs += 1;
    } else {
      minArgs += 1;
      if (Number.isFinite(maxArgs)) maxArgs += 1;
    }
  }
  return { minArgs, maxArgs };
};

const REGEX_PRECEDING_TOKENS = new Set(['', '(', '[', '{', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>']);
const REGEX_PRECEDING_KEYWORDS = /(?:^|[^A-Za-z0-9_$])(?:return|throw|case|typeof|void|delete|in|instanceof|of|await|yield|new|else|do)$/;

const canStartRegexLiteral = (emitted: string): boolean => {
  let end = emitted.length - 1;
  while (end >= 0 && (emitted[end] === ' ' || emitted[end] === '\t' || emitted[end] === '\n' || emitted[end] === '\r')) {
    end -= 1;
  }
  if (end < 0) return true;
  const ch = emitted[end] ?? '';
  if (REGEX_PRECEDING_TOKENS.has(ch)) return true;
  const tail = emitted.slice(Math.max(0, end - 14), end + 1);
  return REGEX_PRECEDING_KEYWORDS.test(tail);
};

const stripCommentsAndStringsForScan = (source: string): string => {
  let out = '';
  let quote: '"' | "'" | null = null;
  let inTemplateText = false;
  const templateBraceStack: number[] = [];

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? '';
    if (quote !== null) {
      if (ch === '\\' && i + 1 < source.length) {
        out += '  ';
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      out += ch === '\n' ? '\n' : ' ';
      continue;
    }
    if (inTemplateText) {
      if (ch === '\\' && i + 1 < source.length) {
        out += '  ';
        i += 1;
        continue;
      }
      if (ch === '`') {
        inTemplateText = false;
        out += ' ';
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        inTemplateText = false;
        templateBraceStack.push(0);
        out += '  ';
        i += 1;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      if (i < source.length) out += '\n';
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      out += '  ';
      i += 2;
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out += '  ';
          i += 1;
          break;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }
    if (ch === '/' && canStartRegexLiteral(out)) {
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < source.length && source[j] !== '\n') {
        const rc = source[j] ?? '';
        if (rc === '\\' && j + 1 < source.length && source[j + 1] !== '\n') {
          j += 2;
          continue;
        }
        if (rc === '[') inCharClass = true;
        else if (rc === ']') inCharClass = false;
        else if (rc === '/' && !inCharClass) {
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        out += ' '.repeat(j - i + 1);
        i = j;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ' ';
      continue;
    }
    if (ch === '`') {
      inTemplateText = true;
      out += ' ';
      continue;
    }
    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]! += 1;
      } else if (ch === '}') {
        const depth = templateBraceStack[templateBraceStack.length - 1]!;
        if (depth === 0) {
          templateBraceStack.pop();
          inTemplateText = true;
          out += ' ';
          continue;
        }
        templateBraceStack[templateBraceStack.length - 1] = depth - 1;
      }
    }
    out += ch;
  }
  return out;
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const hasSymbolReference = (source: string, symbolName: string): boolean => {
  const masked = stripCommentsAndStringsForScan(source);
  const pattern = new RegExp(`\\b${escapeRegExp(symbolName)}\\b`);
  return pattern.test(masked);
};

const stripImportExportHeadersForBodyScan = (masked: string): string =>
  masked
    .replace(/\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\})\s+from\s*(?=\s|;|$)/g, (m) => ' '.repeat(m.length))
    .replace(/\bexport\s+(?:type\s+)?\{[^}]*\}\s*(?:;|$)/gm, (m) => ' '.repeat(m.length))
    .replace(/\bimport\s+(?:type\s+)?(?:\*\s+as\s+[A-Za-z_$][\w$]*|\{[^}]*\}|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[A-Za-z_$][\w$]*))?)\s+from\s*(?=\s|;|$)/g, (m) => ' '.repeat(m.length))
    .replace(/^\s*from\s+[.\w]+\s+import\s+[^\n]+/gm, (m) => ' '.repeat(m.length))
    .replace(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+[^;\n]+;/gm, (m) => ' '.repeat(m.length));

const hasBodySymbolReference = (source: string, symbolName: string): boolean => {
  const masked = stripImportExportHeadersForBodyScan(stripCommentsAndStringsForScan(source));
  const pattern = new RegExp(`\\b${escapeRegExp(symbolName)}\\b`);
  return pattern.test(masked);
};

const parseAliasPairs = (insideBraces: string): { readonly imported: string; readonly exported: string }[] => {
  const out: { readonly imported: string; readonly exported: string }[] = [];
  for (const rawPart of insideBraces.split(',')) {
    const cleaned = rawPart.replace(/^\s*type\s+/, '').trim();
    if (cleaned === '') continue;
    const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(cleaned);
    if (asMatch?.[1] !== undefined && asMatch[2] !== undefined) {
      out.push({ imported: asMatch[1], exported: asMatch[2] });
    } else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) {
      out.push({ imported: cleaned, exported: cleaned });
    }
  }
  return out;
};

const edgeSpecifiersForPair = (
  graph: BuiltCodeGraph,
  fromPath: string,
  toPath: string,
): readonly string[] => {
  const specs = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.from === fromPath && edge.to === toPath) {
      specs.add(edge.specifier);
    }
  }
  return [...specs];
};

const parseReexportedAliases = (
  content: string,
  language: ReturnType<typeof detectCodeGraphLanguage>,
  matchingSpecifiers: readonly string[],
  symbolName: string,
): { readonly forwardedNames: string[]; readonly localImportNames: string[] } => {
  const forwarded = new Set<string>();
  const localImports = new Set<string>();
  if (matchingSpecifiers.length === 0) return { forwardedNames: [], localImportNames: [] };
  const specSet = new Set(matchingSpecifiers);

  if (
    language === 'typescript' ||
    language === 'javascript' ||
    language === 'vue' ||
    language === 'svelte' ||
    language === 'astro'
  ) {
    const cleaned = content.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '');
    const importToLocal = new Set<string>();
    const importFromRe = /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
    for (let match = importFromRe.exec(cleaned); match !== null; match = importFromRe.exec(cleaned)) {
      const clause = match[1] ?? '';
      const spec = (match[2] ?? '').trim();
      if (!specSet.has(spec)) continue;
      const braceMatch = /\{([^}]+)\}/.exec(clause);
      if (braceMatch?.[1] !== undefined) {
        for (const pair of parseAliasPairs(braceMatch[1])) {
          if (pair.imported === symbolName) {
            importToLocal.add(pair.exported);
            localImports.add(pair.exported);
          }
        }
      }
      const beforeBrace = clause.split('{')[0]?.replace(/\btype\b/, '').replace(/,/g, '').trim();
      if (beforeBrace !== undefined && beforeBrace !== '' && !beforeBrace.startsWith('*')) {
        if (symbolName === 'default') {
          importToLocal.add(beforeBrace);
          localImports.add(beforeBrace);
        }
      }
    }

    const exportFromRe = /\bexport\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
    for (let match = exportFromRe.exec(cleaned); match !== null; match = exportFromRe.exec(cleaned)) {
      const clause = (match[1] ?? '').trim();
      const spec = (match[2] ?? '').trim();
      if (!specSet.has(spec)) continue;
      if (clause === '*') {
        forwarded.add(symbolName);
        continue;
      }
      const braceMatch = /\{([^}]+)\}/.exec(clause);
      if (braceMatch?.[1] !== undefined) {
        for (const pair of parseAliasPairs(braceMatch[1])) {
          if (pair.imported === symbolName) {
            forwarded.add(pair.exported);
          }
        }
      }
    }

    if (importToLocal.size > 0) {
      const localExportRe = /\bexport\s+(?:type\s+)?\{([^}]+)\}(\s*from\b)?/g;
      for (let match = localExportRe.exec(cleaned); match !== null; match = localExportRe.exec(cleaned)) {
        if (match[2] !== undefined) continue;
        for (const pair of parseAliasPairs(match[1] ?? '')) {
          if (importToLocal.has(pair.imported)) {
            forwarded.add(pair.exported);
          }
        }
      }
    }
  } else if (language === 'python') {
    for (const rawLine of content.split(/\r?\n/)) {
      const trimmed = rawLine.replace(/#.*$/, '').trim();
      const fromMatch = /^from\s+(\.*[A-Za-z0-9_.]*|\.+)\s+import\s+(.+)$/.exec(trimmed);
      if (fromMatch?.[1] === undefined || !specSet.has(fromMatch[1])) continue;
      const body = (fromMatch[2] ?? '').replace(/[()]/g, '').trim();
      if (body === '*') {
        forwarded.add(symbolName);
        continue;
      }
      for (const piece of body.split(',')) {
        const cleaned = piece.trim();
        const asMatch = /^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/.exec(cleaned);
        if (asMatch?.[1] === symbolName && asMatch[2] !== undefined) {
          localImports.add(asMatch[2]);
          forwarded.add(asMatch[2]);
        } else if (cleaned === symbolName) {
          localImports.add(symbolName);
          forwarded.add(symbolName);
        }
      }
    }
  } else if (language === 'rust') {
    const useRe = /^\s*(pub(?:\([^)]*\))?\s+)?use\s+((?:crate|super|self)::[A-Za-z0-9_:{},\s*]+);/gm;
    for (let match = useRe.exec(content); match !== null; match = useRe.exec(content)) {
      const isPub = match[1] !== undefined;
      const expr = (match[2] ?? '').trim();
      const braceIdx = expr.indexOf('::{');
      if (braceIdx !== -1) {
        const prefix = expr.slice(0, braceIdx);
        if (!specSet.has(prefix)) continue;
        const inside = expr.slice(braceIdx + 3).replace(/\}.*$/, '');
        for (const piece of inside.split(',')) {
          const item = piece.trim();
          if (item === '*') {
            if (isPub) forwarded.add(symbolName);
            continue;
          }
          const asMatch = /^([A-Za-z_]\w*)\s+as\s+([A-Za-z_]\w*)$/.exec(item);
          if (asMatch?.[1] === symbolName && asMatch[2] !== undefined) {
            localImports.add(asMatch[2]);
            if (isPub) forwarded.add(asMatch[2]);
          } else if (item === symbolName) {
            localImports.add(symbolName);
            if (isPub) forwarded.add(symbolName);
          }
        }
      } else {
        const asParts = expr.split(/\s+as\s+/);
        const target = (asParts[0] ?? '').trim();
        const alias = asParts[1]?.trim();
        const segs = target.split('::');
        const last = segs.at(-1) ?? '';
        const prefix = segs.length > 2 ? segs.slice(0, -1).join('::') : target;
        if (!specSet.has(prefix) && !specSet.has(target)) continue;
        if (last === '*') {
          if (isPub) forwarded.add(symbolName);
        } else if (last === symbolName) {
          const local = alias ?? symbolName;
          localImports.add(local);
          if (isPub) forwarded.add(local);
        }
      }
    }
  }

  return { forwardedNames: [...forwarded], localImportNames: [...localImports] };
};

export type ResolvedSymbolConsumer = {
  readonly modulePath: string;
  readonly localName: string;
  readonly hopDepth: number;
  readonly viaBarrel: boolean;
  readonly hasBodyReference: boolean;
  readonly isPureBarrel: boolean;
};

/**
 * Resolves direct and transitively barrel-re-exported consumers of an exported symbol,
 * tracking `as` re-exports across JS/TS (`index.ts`, `@scope/pkg`), Python (`__init__.py`), and Rust (`pub use`).
 */
export const resolveEffectiveSymbolConsumers = (
  currentGraph: BuiltCodeGraph,
  currentFiles: Readonly<Record<string, string>>,
  originModulePath: string,
  originSymbolName: string,
): ResolvedSymbolConsumer[] => {
  const origin = normalizeGraphPath(originModulePath);
  const moduleByPath = new Map(currentGraph.modules.map((mod) => [mod.path, mod]));
  const visited = new Set<string>([`${origin}\0${originSymbolName}`]);
  const queue: { readonly providerPath: string; readonly exportedName: string; readonly depth: number }[] = [
    { providerPath: origin, exportedName: originSymbolName, depth: 0 },
  ];
  const consumersByKey = new Map<string, ResolvedSymbolConsumer>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= BARREL_HOP_LIMIT) continue;
    const providerMod = moduleByPath.get(current.providerPath);
    if (providerMod === undefined) continue;

    for (const importerPath of providerMod.importers) {
      if (importerPath === origin) continue;
      const content = currentFiles[importerPath];
      if (content === undefined) continue;
      const lang = detectCodeGraphLanguage(importerPath);
      const specs = edgeSpecifiersForPair(currentGraph, importerPath, current.providerPath);
      const { forwardedNames, localImportNames } = parseReexportedAliases(content, lang, specs, current.exportedName);
      const candidateLocalNames = localImportNames.length > 0 ? localImportNames : [current.exportedName];
      const nextDepth = current.depth + 1;

      for (const localName of candidateLocalNames) {
        const hasBodyRef = hasBodySymbolReference(content, localName);
        const isPureBarrel = forwardedNames.length > 0 && !hasBodyRef;
        const key = `${importerPath}\0${localName}`;
        const prev = consumersByKey.get(key);
        if (prev === undefined || nextDepth < prev.hopDepth || (hasBodyRef && !prev.hasBodyReference)) {
          consumersByKey.set(key, {
            modulePath: importerPath,
            localName,
            hopDepth: nextDepth,
            viaBarrel: nextDepth > 1,
            hasBodyReference: hasBodyRef,
            isPureBarrel,
          });
        }
      }

      const isPythonBarrel = lang === 'python' && importerPath.endsWith('/__init__.py');
      const allowForward = lang !== 'python' || isPythonBarrel || importerPath === '__init__.py';
      if (allowForward) {
        for (const outName of forwardedNames) {
          const visitKey = `${importerPath}\0${outName}`;
          if (!visited.has(visitKey)) {
            visited.add(visitKey);
            queue.push({ providerPath: importerPath, exportedName: outName, depth: nextDepth });
          }
        }
      }
    }
  }

  return [...consumersByKey.values()].sort(
    (a, b) => a.modulePath.localeCompare(b.modulePath) || a.localName.localeCompare(b.localName),
  );
};

const extractBalancedBracesAt = (source: string, openIndex: number): { readonly inner: string; readonly closeIndex: number } | undefined => {
  if (source[openIndex] !== '{') return undefined;
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i] ?? '';
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { inner: source.slice(openIndex + 1, i), closeIndex: i };
    }
  }
  return undefined;
};

const extractFullSymbolParamList = (
  source: string | undefined,
  startLine: number,
  fallbackSignature: string,
): string | undefined => {
  if (source !== undefined && startLine >= 1) {
    const lines = source.split(/\r?\n/);
    const slice = lines.slice(startLine - 1, Math.min(lines.length, startLine + 40)).join('\n');
    const openIdx = slice.indexOf('(');
    if (openIdx >= 0) {
      const extracted = extractBalancedParensAt(slice, openIdx);
      if (extracted !== undefined) return extracted.inner;
    }
  }
  const openIdx = fallbackSignature.indexOf('(');
  if (openIdx < 0) return undefined;
  return extractBalancedParensAt(fallbackSignature, openIdx)?.inner;
};

const splitObjectTypeMembers = (raw: string): string[] => {
  const members: string[] = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let angleDepth = 0;
  let quote: string | null = null;
  let current = '';

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    if (quote !== null) {
      current += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[i + 1] ?? '';
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1;
      current += '\n';
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 2;
      while (i + 1 < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '<') angleDepth += 1;
    else if (ch === '>' && raw[i - 1] !== '=') angleDepth = Math.max(0, angleDepth - 1);

    const atTop = parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0;
    if (atTop && (ch === ';' || ch === ',' || ch === '\n')) {
      const trimmed = current.trim();
      if (trimmed !== '') members.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail !== '') members.push(tail);
  return members;
};

export type ObjectShapeContract = {
  readonly requiredKeys: ReadonlySet<string>;
  readonly optionalKeys: ReadonlySet<string>;
  readonly openKeys: boolean;
};

const parseObjectTypeShape = (bodyInner: string): ObjectShapeContract => {
  const requiredKeys = new Set<string>();
  const optionalKeys = new Set<string>();
  let openKeys = false;

  for (const member of splitObjectTypeMembers(bodyInner)) {
    const cleaned = member.replace(/^(?:readonly|public|private|protected)\s+/, '').trim();
    if (cleaned === '') continue;
    if (/^\[[^\]]+\]\s*:/.test(cleaned)) {
      openKeys = true;
      continue;
    }
    const propMatch = /^(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))(\?)?\s*(?::|\()/.exec(cleaned);
    const key = propMatch?.[1] ?? propMatch?.[2];
    if (key === undefined) continue;
    if (propMatch?.[3] === '?') {
      optionalKeys.add(key);
    } else {
      requiredKeys.add(key);
    }
  }
  return { requiredKeys, optionalKeys, openKeys };
};

const parseDestructuredObjectShape = (braceInner: string): ObjectShapeContract => {
  const requiredKeys = new Set<string>();
  const optionalKeys = new Set<string>();
  let openKeys = false;

  for (const entry of splitTopLevelCommaList(braceInner)) {
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    if (trimmed.startsWith('...')) {
      openKeys = true;
      continue;
    }
    const hasDefault = hasTopLevelToken(trimmed, '=');
    const beforeDefault = trimmed.split('=')[0]?.trim() ?? '';
    const keyMatch = /^(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))/.exec(beforeDefault);
    const key = keyMatch?.[1] ?? keyMatch?.[2];
    if (key === undefined) continue;
    if (hasDefault) optionalKeys.add(key);
    else requiredKeys.add(key);
  }
  return { requiredKeys, optionalKeys, openKeys };
};

const NON_OBJECT_TS_TYPES: ReadonlySet<string> = new Set([
  'string',
  'number',
  'boolean',
  'void',
  'any',
  'unknown',
  'never',
  'null',
  'undefined',
  'object',
  'symbol',
  'bigint',
  'Date',
  'RegExp',
  'Error',
  'Buffer',
  'Uint8Array',
  'Promise',
  'Map',
  'Set',
  'Array',
  'Record',
  'Partial',
  'Required',
  'Pick',
  'Omit',
  'Exclude',
  'Extract',
  'ReturnType',
  'Parameters',
  'AbortSignal',
  'URL',
]);

const resolveTypeShapeInModule = (
  modulePath: string,
  typeName: string,
  files: Readonly<Record<string, string>>,
  graph: BuiltCodeGraph,
  visited: Set<string> = new Set(),
  depth = 0,
): ObjectShapeContract | undefined => {
  if (depth > 4 || NON_OBJECT_TS_TYPES.has(typeName) || !/^[A-Z_$]/.test(typeName)) return undefined;
  const visitKey = `${modulePath}\0${typeName}`;
  if (visited.has(visitKey)) return undefined;
  visited.add(visitKey);
  const content = files[modulePath];
  if (content === undefined) return undefined;

  const declRe = new RegExp(`\\b(?:export\\s+)?(?:interface|type)\\s+${escapeRegExp(typeName)}\\b(?:<[^>]+>)?\\s*(?:=|extends[^{]+)?\\s*`);
  const match = declRe.exec(content);
  if (match !== null) {
    let cursor = match.index + match[0].length;
    const tail = content.slice(cursor);
    const readonlyMatch = /^Readonly\s*<\s*/.exec(tail);
    if (readonlyMatch !== null) cursor += readonlyMatch[0].length;
    if (content[cursor] === '{') {
      const brace = extractBalancedBracesAt(content, cursor);
      if (brace !== undefined) {
        return parseObjectTypeShape(brace.inner);
      }
    }
  }

  if (!new RegExp(`\\b${escapeRegExp(typeName)}\\b`).test(content)) return undefined;
  const mod = graph.modules.find((m) => m.path === modulePath);
  if (mod === undefined || mod.imports.length === 0) return undefined;

  const cleaned = content.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, '');
  const importRe = /\bimport\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
  const importedSpecs = new Map<string, string>();
  for (let m = importRe.exec(cleaned); m !== null; m = importRe.exec(cleaned)) {
    const spec = (m[2] ?? '').trim();
    for (const pair of parseAliasPairs(m[1] ?? '')) {
      if (pair.exported === typeName) {
        importedSpecs.set(spec, pair.imported);
      }
    }
  }
  if (importedSpecs.size === 0) return undefined;

  for (const depPath of mod.imports) {
    const depSpecs = edgeSpecifiersForPair(graph, modulePath, depPath);
    for (const spec of depSpecs) {
      const importedName = importedSpecs.get(spec);
      if (importedName !== undefined) {
        const direct = resolveTypeShapeInModule(depPath, importedName, files, graph, visited, depth + 1);
        if (direct !== undefined) return direct;
        const viaBarrel = resolveReexportedTypeShape(depPath, importedName, files, graph, visited, depth + 1);
        if (viaBarrel !== undefined) return viaBarrel;
      }
    }
  }
  return undefined;
};

const resolveReexportedTypeShape = (
  modulePath: string,
  typeName: string,
  files: Readonly<Record<string, string>>,
  graph: BuiltCodeGraph,
  visited: Set<string>,
  depth = 0,
): ObjectShapeContract | undefined => {
  if (depth > 4) return undefined;
  const direct = resolveTypeShapeInModule(modulePath, typeName, files, graph, visited, depth + 1);
  if (direct !== undefined) return direct;
  const mod = graph.modules.find((m) => m.path === modulePath);
  const content = files[modulePath];
  if (mod === undefined || content === undefined) return undefined;
  for (const depPath of mod.imports) {
    const specs = edgeSpecifiersForPair(graph, modulePath, depPath);
    const { forwardedNames } = parseReexportedAliases(content, detectCodeGraphLanguage(modulePath), specs, typeName);
    if (forwardedNames.length > 0) {
      const sub = resolveReexportedTypeShape(depPath, typeName, files, graph, visited, depth + 1);
      if (sub !== undefined) return sub;
    }
  }
  return undefined;
};

const mergeObjectShapes = (
  typeShape: ObjectShapeContract | undefined,
  destructuredShape: ObjectShapeContract | undefined,
): ObjectShapeContract | undefined => {
  if (typeShape === undefined) return destructuredShape;
  if (destructuredShape === undefined) return typeShape;
  const requiredKeys = new Set<string>([...typeShape.requiredKeys, ...destructuredShape.requiredKeys]);
  const optionalKeys = new Set<string>([...typeShape.optionalKeys, ...destructuredShape.optionalKeys]);
  for (const req of requiredKeys) optionalKeys.delete(req);
  return {
    requiredKeys,
    optionalKeys,
    openKeys: typeShape.openKeys && destructuredShape.openKeys,
  };
};

const parseTopLevelTypeAnnotation = (param: string): string | undefined => {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let angleDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < param.length; i += 1) {
    const ch = param[i] ?? '';
    if (quote !== null) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === '{') braceDepth += 1;
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === '<') angleDepth += 1;
    else if (ch === '>' && param[i - 1] !== '=') angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === ':' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0 && angleDepth === 0) {
      return param.slice(i + 1).trim();
    }
  }
  return undefined;
};

const extractParamObjectShapes = (
  modulePath: string,
  paramInner: string,
  files: Readonly<Record<string, string>>,
  graph: BuiltCodeGraph,
): Map<number, ObjectShapeContract> => {
  const result = new Map<number, ObjectShapeContract>();
  const params = splitTopLevelCommaList(paramInner);
  for (let idx = 0; idx < params.length; idx += 1) {
    const rawParam = params[idx]?.trim() ?? '';
    if (rawParam === '' || rawParam.startsWith('...')) continue;
    let destructuredShape: ObjectShapeContract | undefined;
    if (rawParam.startsWith('{')) {
      const brace = extractBalancedBracesAt(rawParam, 0);
      if (brace !== undefined) {
        destructuredShape = parseDestructuredObjectShape(brace.inner);
      }
    }
    const typeAnn = parseTopLevelTypeAnnotation(rawParam);
    let typeShape: ObjectShapeContract | undefined;
    if (typeAnn !== undefined) {
      const strippedType = typeAnn.split('=')[0]?.trim() ?? '';
      const readonlyInner = /^Readonly\s*<([\s\S]+)>$/.exec(strippedType)?.[1]?.trim() ?? strippedType;
      if (readonlyInner.startsWith('{')) {
        const brace = extractBalancedBracesAt(readonlyInner, 0);
        if (brace !== undefined) {
          typeShape = parseObjectTypeShape(brace.inner);
        }
      } else {
        const namedMatch = /^([A-Za-z_$][\w$]*)$/.exec(readonlyInner);
        if (namedMatch?.[1] !== undefined) {
          typeShape = resolveTypeShapeInModule(modulePath, namedMatch[1], files, graph);
        }
      }
    }
    const merged = mergeObjectShapes(typeShape, destructuredShape);
    if (merged !== undefined && (merged.requiredKeys.size > 0 || merged.optionalKeys.size > 0)) {
      result.set(idx, merged);
    }
  }
  return result;
};

const findCallArgumentLists = (source: string, symbolName: string): string[][] => {
  const masked = stripCommentsAndStringsForScan(source);
  const pattern = new RegExp(`\\b${escapeRegExp(symbolName)}\\s*\\(`, 'g');
  const calls: string[][] = [];

  for (const match of masked.matchAll(pattern)) {
    const startIdx = match.index ?? 0;
    const prefix = masked.slice(Math.max(0, startIdx - 24), startIdx);
    if (/\.\s*$/.test(prefix) || /\bfunction(?:\s*\*?)?\s+$/.test(prefix)) continue;
    const openIdx = startIdx + match[0].length - 1;
    const extracted = extractBalancedParensAt(source, openIdx);
    if (extracted === undefined) continue;
    const inner = extracted.inner.trim();
    calls.push(inner === '' ? [] : splitTopLevelCommaList(inner));
  }
  return calls;
};

const parseObjectLiteralArg = (
  argText: string,
): { readonly keys: ReadonlySet<string>; readonly hasSpread: boolean } | undefined => {
  const trimmed = argText.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;
  const brace = extractBalancedBracesAt(trimmed, 0);
  if (brace === undefined || brace.closeIndex !== trimmed.length - 1) return undefined;
  const keys = new Set<string>();
  let hasSpread = false;

  for (const entry of splitTopLevelCommaList(brace.inner)) {
    const item = entry.trim();
    if (item === '') continue;
    if (item.startsWith('...')) {
      hasSpread = true;
      continue;
    }
    const match = /^(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))\s*(?:[:,(]|$)/.exec(item);
    const key = match?.[1] ?? match?.[2];
    if (key !== undefined) keys.add(key);
  }
  return { keys, hasSpread };
};

const compareObjectShapeContracts = (
  baselineShape: ObjectShapeContract | undefined,
  currentShape: ObjectShapeContract,
): { readonly addedRequired: string[]; readonly removedKeys: string[] } => {
  const addedRequired: string[] = [];
  const removedKeys: string[] = [];
  if (baselineShape === undefined) {
    return { addedRequired, removedKeys };
  }
  for (const reqKey of currentShape.requiredKeys) {
    if (!baselineShape.requiredKeys.has(reqKey)) {
      addedRequired.push(reqKey);
    }
  }
  if (!currentShape.openKeys) {
    const currentAll = new Set([...currentShape.requiredKeys, ...currentShape.optionalKeys]);
    for (const oldKey of [...baselineShape.requiredKeys, ...baselineShape.optionalKeys]) {
      if (!currentAll.has(oldKey)) removedKeys.push(oldKey);
    }
  }
  return { addedRequired: addedRequired.sort(), removedKeys: removedKeys.sort() };
};

const evaluateCoChangeRule = (rule: CoChangeOracleRule, delta: CodeGraphDeltaView): OracleViolation | null => {
  const triggering = delta.mutatedSymbols.filter(
    (sym) =>
      normalizeGraphPath(sym.modulePath).startsWith(rule.sourcePrefix) &&
      (!rule.requireExportedSignatureChange || isContractMutation(sym)),
  );
  if (triggering.length === 0) return null;

  const contractPath = normalizeGraphPath(rule.targetPath);
  const contractTouched = delta.modifiedModules.includes(contractPath) || delta.addedModules.includes(contractPath);
  if (contractTouched) return null;

  const symbolsList = [...new Set(triggering.map((s) => `${s.modulePath}:${s.symbolName}`))].join(', ');
  return {
    ruleId: rule.id,
    kind: rule.kind,
    message: `[ORACLE co_change] Exported symbol change in ${symbolsList} requires updating co-changed contract file '${contractPath}', which was not modified.`,
    affectedPaths: [contractPath, ...new Set(triggering.map((s) => s.modulePath))],
  };
};

const evaluateForbidEdgeRule = (rule: ForbidEdgeOracleRule, currentGraph: BuiltCodeGraph): OracleViolation | null => {
  const offending = currentGraph.edges.filter(
    (edge) =>
      normalizeGraphPath(edge.from).startsWith(rule.fromPrefix) &&
      normalizeGraphPath(edge.to).startsWith(rule.toPrefix),
  );
  if (offending.length === 0) return null;

  const details = offending.map((e) => `${e.from} -> ${e.to}`).join(', ');
  const affectedPaths = [...new Set(offending.flatMap((e) => [e.from, e.to]))].sort();
  return {
    ruleId: rule.id,
    kind: rule.kind,
    message: `[ORACLE forbid_edge] Forbidden dependency edge from '${rule.fromPrefix}' to '${rule.toPrefix}' detected: ${details}. Keep '${rule.fromPrefix}' independent of '${rule.toPrefix}'.`,
    affectedPaths,
  };
};

const normalizeScopePrefix = (raw: string): string => {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '.') return '';
  const norm = normalizeGraphPath(trimmed);
  return norm === '.' ? '' : norm;
};

const evaluateImpactVerifiedRule = (
  rule: ImpactVerifiedOracleRule,
  baselineFiles: Readonly<Record<string, string>>,
  currentFiles: Readonly<Record<string, string>>,
  baselineGraph: BuiltCodeGraph,
  currentGraph: BuiltCodeGraph,
  delta: CodeGraphDeltaView,
): OracleViolation | null => {
  const scope = normalizeScopePrefix(rule.scopePrefix);
  const mutatedExports = delta.mutatedSymbols.filter(
    (sym) =>
      (scope === '' || normalizeGraphPath(sym.modulePath).startsWith(scope)) &&
      sym.exported &&
      (sym.change === 'signature_changed' || sym.change === 'removed' || isTypeBodyContractMutation(sym)),
  );
  if (mutatedExports.length === 0) return null;

  const baseModuleByPath = new Map(baselineGraph.modules.map((mod) => [mod.path, mod]));
  const currModuleByPath = new Map(currentGraph.modules.map((mod) => [mod.path, mod]));
  const issues = new Set<string>();
  const affected = new Set<string>();

  const checkFunctionContract = (
    modulePath: string,
    symbolName: string,
    symbolKind: CodeGraphMutatedSymbolView['kind'],
  ): void => {
    const currMod = currModuleByPath.get(modulePath);
    const currSym = currMod?.symbols.find((s) => s.name === symbolName && s.kind === symbolKind);
    if (currSym === undefined) return;
    const baseMod = baseModuleByPath.get(modulePath);
    const baseSym = baseMod?.symbols.find((s) => s.name === symbolName && s.kind === symbolKind);

    const currParamInner = extractFullSymbolParamList(currentFiles[modulePath], currSym.startLine, currSym.signature);
    const baseParamInner =
      baseSym === undefined
        ? undefined
        : extractFullSymbolParamList(baselineFiles[modulePath], baseSym.startLine, baseSym.signature);
    if (currParamInner === undefined) return;

    const arity = parseParamArity(`(${currParamInner})`);
    const currShapes = extractParamObjectShapes(modulePath, currParamInner, currentFiles, currentGraph);
    const baseShapes =
      baseParamInner === undefined
        ? new Map<number, ObjectShapeContract>()
        : extractParamObjectShapes(modulePath, baseParamInner, baselineFiles, baselineGraph);

    const consumers = resolveEffectiveSymbolConsumers(currentGraph, currentFiles, modulePath, symbolName);
    for (const consumer of consumers) {
      if (consumer.modulePath === modulePath || isTestLikePath(consumer.modulePath) || consumer.isPureBarrel) continue;
      const content = currentFiles[consumer.modulePath];
      if (content === undefined) continue;

      const callArgLists = findCallArgumentLists(content, consumer.localName);
      for (const argList of callArgLists) {
        if (arity !== undefined && (argList.length < arity.minArgs || argList.length > arity.maxArgs)) {
          const expected = Number.isFinite(arity.maxArgs)
            ? arity.minArgs === arity.maxArgs
              ? `${arity.minArgs}`
              : `${arity.minArgs}..${arity.maxArgs}`
            : `>=${arity.minArgs}`;
          issues.add(
            `${consumer.modulePath} calls ${consumer.localName}(...) with ${argList.length} arg(s), expected ${expected} matching '${currSym.signature}'`,
          );
          affected.add(consumer.modulePath);
          continue;
        }

        for (const [paramIdx, currShape] of currShapes) {
          const baseShape = baseShapes.get(paramIdx);
          const { addedRequired, removedKeys } = compareObjectShapeContracts(baseShape, currShape);
          if (addedRequired.length === 0 && removedKeys.length === 0) continue;
          const argText = argList[paramIdx];
          if (argText === undefined) continue;
          const objArg = parseObjectLiteralArg(argText);
          if (objArg === undefined) continue;
          if (!objArg.hasSpread) {
            for (const reqKey of addedRequired) {
              if (!objArg.keys.has(reqKey)) {
                issues.add(
                  `${consumer.modulePath} calls ${consumer.localName}({...}) missing newly required property '${reqKey}'`,
                );
                affected.add(consumer.modulePath);
              }
            }
          }
          for (const remKey of removedKeys) {
            if (objArg.keys.has(remKey)) {
              issues.add(
                `${consumer.modulePath} calls ${consumer.localName}({...}) with removed property '${remKey}'`,
              );
              affected.add(consumer.modulePath);
            }
          }
        }
      }
    }
  };

  for (const sym of mutatedExports) {
    if (sym.change === 'removed') {
      const consumers = resolveEffectiveSymbolConsumers(currentGraph, currentFiles, sym.modulePath, sym.symbolName);
      for (const consumer of consumers) {
        if (isTestLikePath(consumer.modulePath)) continue;
        const content = currentFiles[consumer.modulePath];
        if (content !== undefined && hasSymbolReference(content, consumer.localName)) {
          issues.add(`${consumer.modulePath} still references removed export '${sym.symbolName}' from ${sym.modulePath}`);
          affected.add(consumer.modulePath);
        }
      }
      continue;
    }

    if (sym.kind === 'interface' || sym.kind === 'type') {
      const typeName = sym.symbolName;
      const typeRefRe = new RegExp(`\\b${escapeRegExp(typeName)}\\b`);
      const ownerMod = currModuleByPath.get(sym.modulePath);
      const modulesToScan = new Set<string>([sym.modulePath]);
      for (const consumer of resolveEffectiveSymbolConsumers(currentGraph, currentFiles, sym.modulePath, typeName)) {
        if (!isTestLikePath(consumer.modulePath) && !consumer.isPureBarrel) {
          modulesToScan.add(consumer.modulePath);
        }
      }
      for (const modPath of modulesToScan) {
        const mod = modPath === sym.modulePath ? ownerMod : currModuleByPath.get(modPath);
        if (mod === undefined) continue;
        for (const candidateFn of mod.symbols) {
          if (!candidateFn.exported || (candidateFn.kind !== 'function' && candidateFn.kind !== 'method')) continue;
          const paramInner = extractFullSymbolParamList(currentFiles[modPath], candidateFn.startLine, candidateFn.signature);
          if (paramInner !== undefined && typeRefRe.test(paramInner)) {
            checkFunctionContract(modPath, candidateFn.name, candidateFn.kind);
          }
        }
      }
      continue;
    }

    checkFunctionContract(sym.modulePath, sym.symbolName, sym.kind);
  }

  if (issues.size === 0) return null;
  return {
    ruleId: rule.id,
    kind: rule.kind,
    message: `[ORACLE impact_verified] Caller contract mismatch after exported signature change: ${[...issues].join('; ')}.`,
    affectedPaths: [...affected].sort(),
  };
};

export const evaluateOracleRule = (
  rule: GraphOracleRule,
  baselineFiles: Readonly<Record<string, string>>,
  currentFiles: Readonly<Record<string, string>>,
  baselineGraph: BuiltCodeGraph,
  currentGraph: BuiltCodeGraph,
  delta: CodeGraphDeltaView,
): OracleViolation | null => {
  switch (rule.kind) {
    case 'co_change':
      return evaluateCoChangeRule(rule, delta);
    case 'forbid_edge':
      return evaluateForbidEdgeRule(rule, currentGraph);
    case 'impact_verified':
      return evaluateImpactVerifiedRule(rule, baselineFiles, currentFiles, baselineGraph, currentGraph, delta);
  }
};

export const evaluateOracles = (
  rules: readonly GraphOracleRule[],
  baselineFiles: Readonly<Record<string, string>>,
  currentFiles: Readonly<Record<string, string>>,
  options?: { readonly includeInactive?: boolean },
): OracleEvaluationReport => {
  const baselineGraph = graphFromFiles(baselineFiles);
  const currentGraph = graphFromFiles(currentFiles);
  const delta = diffCodeGraphs(baselineGraph, currentGraph, 'BASE');
  const includeInactive = options?.includeInactive === true;

  const violations: OracleViolation[] = [];
  for (const rule of rules) {
    if (!includeInactive && rule.lifecycle !== 'active') continue;
    const violation = evaluateOracleRule(rule, baselineFiles, currentFiles, baselineGraph, currentGraph, delta);
    if (violation !== null) violations.push(violation);
  }

  return {
    passed: violations.length === 0,
    violations,
    delta,
    currentGraph,
  };
};

export const mineOracleCandidatesFromHistory = (commits: readonly HistoricalCommit[]): GraphOracleRule[] => {
  if (commits.length < 2) return [];

  const graphs = commits.map((commit) => graphFromFiles(commit.files));
  const deltas: CodeGraphDeltaView[] = [];
  for (let i = 1; i < graphs.length; i += 1) {
    deltas.push(diffCodeGraphs(graphs[i - 1]!, graphs[i]!, commits[i - 1]!.id));
  }

  const candidates = new Map<string, GraphOracleRule>();

  // 1. Mine co_change rules across historical deltas
  const prefixTouches = new Map<string, Set<string>[]>();
  for (const delta of deltas) {
    const touchedPrefixes = new Set<string>();
    for (const sym of delta.mutatedSymbols) {
      if (!isContractMutation(sym)) continue;
      const prefix = twoSegmentSrcPrefix(sym.modulePath);
      if (prefix !== undefined) touchedPrefixes.add(prefix);
    }
    const changedPaths = new Set<string>(
      [...delta.modifiedModules, ...delta.addedModules].filter((p) => !isTestLikePath(p)),
    );
    for (const prefix of touchedPrefixes) {
      const companionList = new Set([...changedPaths].filter((p) => !p.startsWith(prefix)));
      const list = prefixTouches.get(prefix) ?? [];
      list.push(companionList);
      prefixTouches.set(prefix, list);
    }
  }

  for (const [sourcePrefix, companionSets] of prefixTouches) {
    if (companionSets.length < 2) continue;
    const first = companionSets[0]!;
    for (const candidatePath of [...first].sort()) {
      if (companionSets.every((set) => set.has(candidatePath))) {
        const id = `co_change:${sourcePrefix}->${candidatePath}`;
        candidates.set(id, {
          id,
          kind: 'co_change',
          sourcePrefix,
          targetPath: candidatePath,
          requireExportedSignatureChange: true,
          lifecycle: 'candidate',
          supportCount: companionSets.length,
          falsePositiveCount: 0,
          overrideCount: 0,
          origin: 'git_history',
        });
      }
    }
  }

  // 2. Mine forbid_edge rules across peer architectural prefix groups in all historical graphs
  const dirsByGroup = new Map<string, Set<string>>();
  const edgePairCounts = new Map<string, number>();
  for (const graph of graphs) {
    for (const mod of graph.modules) {
      for (const entry of archPrefixGroupOf(mod.path)) {
        const set = dirsByGroup.get(entry.group) ?? new Set<string>();
        set.add(entry.prefix);
        dirsByGroup.set(entry.group, set);
      }
    }
    for (const edge of graph.edges) {
      const fromEntries = archPrefixGroupOf(edge.from);
      const toEntries = archPrefixGroupOf(edge.to);
      for (const f of fromEntries) {
        for (const t of toEntries) {
          if (f.group === t.group && f.prefix !== t.prefix) {
            const key = `${f.prefix}=>${t.prefix}`;
            edgePairCounts.set(key, (edgePairCounts.get(key) ?? 0) + 1);
          }
        }
      }
    }
  }

  for (const dirSet of dirsByGroup.values()) {
    const sortedDirs = [...dirSet].sort();
    for (const dirA of sortedDirs) {
      for (const dirB of sortedDirs) {
        if (dirA === dirB) continue;
        const forwardCount = edgePairCounts.get(`${dirA}=>${dirB}`) ?? 0;
        const reverseCount = edgePairCounts.get(`${dirB}=>${dirA}`) ?? 0;
        if (forwardCount === 0 && reverseCount >= 1) {
          const id = `forbid_edge:${dirA}->${dirB}`;
          candidates.set(id, {
            id,
            kind: 'forbid_edge',
            fromPrefix: dirA,
            toPrefix: dirB,
            lifecycle: 'candidate',
            supportCount: commits.length,
            falsePositiveCount: 0,
            overrideCount: 0,
            origin: 'git_history',
          });
        }
      }
    }
  }

  // 3. Mine impact_verified rule if latest commit has exported symbols + inter-module edges
  const latestGraph = graphs[graphs.length - 1]!;
  const hasSrcInterModuleEdge = latestGraph.edges.some(
    (edge) => normalizeGraphPath(edge.from).startsWith('src/') && normalizeGraphPath(edge.to).startsWith('src/'),
  );
  const hasMonorepoInterModuleEdge = latestGraph.edges.some((edge) => {
    const fromNorm = normalizeGraphPath(edge.from);
    const toNorm = normalizeGraphPath(edge.to);
    return (
      (fromNorm.startsWith('packages/') || fromNorm.startsWith('apps/') || fromNorm.startsWith('libs/')) &&
      (toNorm.startsWith('packages/') || toNorm.startsWith('apps/') || toNorm.startsWith('libs/'))
    );
  });
  if (latestGraph.exportedSymbolsCount > 0 && (hasSrcInterModuleEdge || hasMonorepoInterModuleEdge)) {
    const scopePrefix = hasSrcInterModuleEdge ? 'src/' : 'packages/';
    const id = `impact_verified:${scopePrefix}`;
    candidates.set(id, {
      id,
      kind: 'impact_verified',
      scopePrefix,
      lifecycle: 'candidate',
      supportCount: commits.length,
      falsePositiveCount: 0,
      overrideCount: 0,
      origin: 'git_history',
    });
  }

  return [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id));
};

export const synthesizeOracleFromFailure = (
  baselineFiles: Readonly<Record<string, string>>,
  failedFiles: Readonly<Record<string, string>>,
  fixedFiles: Readonly<Record<string, string>>,
): GraphOracleRule[] => {
  const baseGraph = graphFromFiles(baselineFiles);
  const failedGraph = graphFromFiles(failedFiles);
  const fixedGraph = graphFromFiles(fixedFiles);

  const failedDelta = diffCodeGraphs(baseGraph, failedGraph, 'BASE');
  const fixedDelta = diffCodeGraphs(baseGraph, fixedGraph, 'BASE');
  const synthesized = new Map<string, GraphOracleRule>();

  const failedTouched = new Set([...failedDelta.modifiedModules, ...failedDelta.addedModules]);
  const fixedTouched = [...fixedDelta.modifiedModules, ...fixedDelta.addedModules].filter((p) => !isTestLikePath(p));
  const missingCompanionPaths = fixedTouched.filter((p) => !failedTouched.has(p));

  const mutatedPrefixes = new Set<string>();
  for (const sym of fixedDelta.mutatedSymbols) {
    if (!isContractMutation(sym)) continue;
    const prefix = twoSegmentSrcPrefix(sym.modulePath);
    if (prefix !== undefined) mutatedPrefixes.add(prefix);
  }

  for (const prefix of [...mutatedPrefixes].sort()) {
    for (const companionPath of missingCompanionPaths.sort()) {
      if (companionPath.startsWith(prefix)) continue;
      const id = `co_change:${prefix}->${companionPath}`;
      synthesized.set(id, {
        id,
        kind: 'co_change',
        sourcePrefix: prefix,
        targetPath: companionPath,
        requireExportedSignatureChange: true,
        lifecycle: 'candidate',
        supportCount: 1,
        falsePositiveCount: 0,
        overrideCount: 0,
        origin: 'failure_trace',
      });
    }
  }

  const fixedEdges = new Set(
    fixedGraph.edges.flatMap((e) => {
      const pairs: string[] = [];
      for (const f of archPrefixGroupOf(e.from)) {
        for (const t of archPrefixGroupOf(e.to)) {
          if (f.group === t.group && f.prefix !== t.prefix) pairs.push(`${f.prefix}=>${t.prefix}`);
        }
      }
      return pairs;
    }),
  );

  for (const edge of failedGraph.edges) {
    for (const f of archPrefixGroupOf(edge.from)) {
      for (const t of archPrefixGroupOf(edge.to)) {
        if (f.group !== t.group || f.prefix === t.prefix) continue;
        if (!fixedEdges.has(`${f.prefix}=>${t.prefix}`)) {
          const id = `forbid_edge:${f.prefix}->${t.prefix}`;
          synthesized.set(id, {
            id,
            kind: 'forbid_edge',
            fromPrefix: f.prefix,
            toPrefix: t.prefix,
            lifecycle: 'candidate',
            supportCount: 1,
            falsePositiveCount: 0,
            overrideCount: 0,
            origin: 'failure_trace',
          });
        }
      }
    }
  }

  return [...synthesized.values()].sort((a, b) => a.id.localeCompare(b.id));
};

export const backtestAndPromoteOracles = (
  candidates: readonly GraphOracleRule[],
  commits: readonly HistoricalCommit[],
): GraphOracleRule[] => {
  if (commits.length < 2) {
    return candidates.map((rule) => ({
      ...rule,
      lifecycle: rule.supportCount >= 1 ? 'active' : 'demoted',
    }));
  }

  const graphs = commits.map((commit) => graphFromFiles(commit.files));
  const deltas: CodeGraphDeltaView[] = [];
  for (let i = 1; i < graphs.length; i += 1) {
    deltas.push(diffCodeGraphs(graphs[i - 1]!, graphs[i]!, commits[i - 1]!.id));
  }

  return candidates.map((rule) => {
    let falsePositiveCount = 0;
    for (let i = 1; i < commits.length; i += 1) {
      const violation = evaluateOracleRule(
        rule,
        commits[i - 1]!.files,
        commits[i]!.files,
        graphs[i - 1]!,
        graphs[i]!,
        deltas[i - 1]!,
      );
      if (violation !== null) falsePositiveCount += 1;
    }

    const lifecycle: OracleLifecycle = falsePositiveCount === 0 && rule.supportCount >= 1 ? 'active' : 'demoted';
    return {
      ...rule,
      falsePositiveCount,
      lifecycle,
    };
  });
};

export const recordOracleOverride = (
  rules: readonly GraphOracleRule[],
  ruleId: string,
): GraphOracleRule[] =>
  rules.map((rule) =>
    rule.id === ruleId
      ? {
          ...rule,
          overrideCount: rule.overrideCount + 1,
          lifecycle: 'demoted',
        }
      : rule,
  );

export const restoreOracleRule = (
  rules: readonly GraphOracleRule[],
  ruleId: string,
): GraphOracleRule[] =>
  rules.map((rule) =>
    rule.id === ruleId
      ? {
          ...rule,
          lifecycle: 'active',
        }
      : rule,
  );

export const mergeOracleRules = (
  existing: readonly GraphOracleRule[],
  incoming: readonly GraphOracleRule[],
): GraphOracleRule[] => {
  const merged = new Map<string, GraphOracleRule>(existing.map((rule) => [rule.id, rule]));
  for (const next of incoming) {
    const prev = merged.get(next.id);
    if (prev === undefined) {
      merged.set(next.id, next);
      continue;
    }
    if (prev.overrideCount > 0) {
      merged.set(next.id, {
        ...next,
        overrideCount: prev.overrideCount,
        lifecycle: 'demoted',
      });
      continue;
    }
    merged.set(next.id, {
      ...next,
      overrideCount: prev.overrideCount,
    });
  }
  return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
};

export const ruleToView = (rule: GraphOracleRule): CodeGraphOracleRuleView => {
  const base = {
    id: rule.id,
    kind: rule.kind,
    lifecycle: rule.lifecycle,
    origin: rule.origin,
    supportCount: rule.supportCount,
    falsePositiveCount: rule.falsePositiveCount,
    overrideCount: rule.overrideCount,
  };
  switch (rule.kind) {
    case 'co_change':
      return {
        ...base,
        sourcePrefix: rule.sourcePrefix,
        targetPath: rule.targetPath,
        requireExportedSignatureChange: rule.requireExportedSignatureChange,
      };
    case 'forbid_edge':
      return {
        ...base,
        fromPrefix: rule.fromPrefix,
        toPrefix: rule.toPrefix,
      };
    case 'impact_verified':
      return {
        ...base,
        scopePrefix: rule.scopePrefix,
      };
  }
};

export const violationToView = (violation: OracleViolation): CodeGraphOracleViolationView => ({
  ruleId: violation.ruleId,
  kind: violation.kind,
  message: violation.message,
  affectedPaths: [...violation.affectedPaths],
});

const isNonNegInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

const isString = (value: unknown): value is string => typeof value === 'string';

const isMember = <T extends string>(allowed: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value);

export const viewToRule = (raw: unknown): GraphOracleRule | undefined => {
  if (!isRecord(raw)) return undefined;
  const id = raw['id'];
  const kind = raw['kind'];
  const lifecycle = raw['lifecycle'];
  const origin = raw['origin'];
  const supportCount = raw['supportCount'];
  const falsePositiveCount = raw['falsePositiveCount'];
  const overrideCount = raw['overrideCount'];
  if (
    !isString(id) ||
    id === '' ||
    !isMember<CodeGraphOracleKind>(CODE_GRAPH_ORACLE_KINDS, kind) ||
    !isMember<OracleLifecycle>(CODE_GRAPH_ORACLE_LIFECYCLES, lifecycle) ||
    !isMember<OracleOrigin>(CODE_GRAPH_ORACLE_ORIGINS, origin) ||
    !isNonNegInt(supportCount) ||
    !isNonNegInt(falsePositiveCount) ||
    !isNonNegInt(overrideCount)
  ) {
    return undefined;
  }

  const base = { id, lifecycle, origin, supportCount, falsePositiveCount, overrideCount };
  if (kind === 'co_change') {
    const sourcePrefix = raw['sourcePrefix'];
    const targetPath = raw['targetPath'];
    const req = raw['requireExportedSignatureChange'];
    if (!isString(sourcePrefix) || !isString(targetPath)) return undefined;
    return {
      ...base,
      kind: 'co_change',
      sourcePrefix,
      targetPath,
      requireExportedSignatureChange: typeof req === 'boolean' ? req : true,
    };
  }
  if (kind === 'forbid_edge') {
    const fromPrefix = raw['fromPrefix'];
    const toPrefix = raw['toPrefix'];
    if (!isString(fromPrefix) || !isString(toPrefix)) return undefined;
    return { ...base, kind: 'forbid_edge', fromPrefix, toPrefix };
  }
  const scopePrefix = raw['scopePrefix'];
  if (!isString(scopePrefix)) return undefined;
  return { ...base, kind: 'impact_verified', scopePrefix };
};

export const encodeOracleStoreFile = (rules: readonly GraphOracleRule[]): string => {
  const sorted = [...rules].sort((a, b) => a.id.localeCompare(b.id)).map(ruleToView);
  return `${JSON.stringify({ format: CODE_GRAPH_ORACLE_STORE_FORMAT, rules: sorted }, null, 2)}\n`;
};

export const parseOracleStoreFile = (text: string): GraphOracleRule[] => {
  const parsed = parseOutsideJson(text);
  if (!isRecord(parsed) || parsed['format'] !== CODE_GRAPH_ORACLE_STORE_FORMAT) {
    throw new Error(`Invalid CodeGraph oracle store format: expected ${CODE_GRAPH_ORACLE_STORE_FORMAT}`);
  }
  const rawRules = parsed['rules'];
  if (!Array.isArray(rawRules)) {
    throw new Error('Invalid CodeGraph oracle store: rules must be an array');
  }
  const out: GraphOracleRule[] = [];
  for (const item of rawRules) {
    const rule = viewToRule(item);
    if (rule !== undefined) out.push(rule);
  }
  return out;
};

export type SingleFileBlastRadiusInput = {
  readonly relPath: string;
  readonly preContent: string | null;
  readonly postContent: string;
  readonly loadWorkspaceAndRules: () => Promise<{
    readonly workspaceFiles: Readonly<Record<string, string>>;
    readonly activeRules: readonly GraphOracleRule[];
  }>;
};

export type SingleFileBlastRadiusReport = {
  readonly relPath: string;
  readonly mutatedExports: readonly CodeGraphMutatedSymbolView[];
  readonly referencingCallers: readonly string[];
  readonly otherDirectImporters: readonly string[];
  readonly coChangeTargets: readonly string[];
  readonly staticViolations: readonly OracleViolation[];
};

export const ensureWorkspaceImpactVerifiedRule = (rules: readonly GraphOracleRule[]): GraphOracleRule[] => {
  const hasWorkspaceScope = rules.some(
    (rule) => rule.lifecycle === 'active' && rule.kind === 'impact_verified' && normalizeScopePrefix(rule.scopePrefix) === '',
  );
  return hasWorkspaceScope ? [...rules] : [...rules, WORKSPACE_IMPACT_VERIFIED_RULE];
};

export const inspectSingleFileBlastRadius = async (
  input: SingleFileBlastRadiusInput,
): Promise<SingleFileBlastRadiusReport | null> => {
  const relPath = normalizeGraphPath(input.relPath);
  if (relPath === '' || detectCodeGraphLanguage(relPath) === undefined) return null;

  const preOnly: Record<string, string> = input.preContent === null ? {} : { [relPath]: input.preContent };
  const postOnly: Record<string, string> = { [relPath]: input.postContent };
  const singleDelta = diffCodeGraphs(graphFromFiles(preOnly), graphFromFiles(postOnly), 'PRE');
  const mutatedExports = singleDelta.mutatedSymbols.filter(isBlastRadiusMutation);
  if (mutatedExports.length === 0) return null;

  const { workspaceFiles, activeRules } = await input.loadWorkspaceAndRules();
  const currentFiles: Record<string, string> = { ...workspaceFiles, [relPath]: input.postContent };
  const baselineFiles: Record<string, string> = { ...workspaceFiles };
  if (input.preContent === null) {
    delete baselineFiles[relPath];
  } else {
    baselineFiles[relPath] = input.preContent;
  }

  const baselineGraph = graphFromFiles(baselineFiles);
  const currentGraph = graphFromFiles(currentFiles);
  const delta = diffCodeGraphs(baselineGraph, currentGraph, 'PRE');

  const referencingSet = new Set<string>();
  const otherImporterSet = new Set<string>();
  for (const sym of mutatedExports) {
    const consumers = resolveEffectiveSymbolConsumers(currentGraph, currentFiles, relPath, sym.symbolName);
    for (const consumer of consumers) {
      if (consumer.modulePath === relPath || isTestLikePath(consumer.modulePath)) continue;
      if (consumer.hasBodyReference) {
        referencingSet.add(consumer.modulePath);
        otherImporterSet.delete(consumer.modulePath);
      } else if (!consumer.isPureBarrel && !referencingSet.has(consumer.modulePath)) {
        otherImporterSet.add(consumer.modulePath);
      }
    }
  }

  const currentMod = currentGraph.modules.find((mod) => mod.path === relPath);
  for (const importerPath of currentMod?.importers ?? []) {
    if (importerPath === relPath || isTestLikePath(importerPath)) continue;
    if (!referencingSet.has(importerPath) && !otherImporterSet.has(importerPath)) {
      const content = currentFiles[importerPath];
      const lang = detectCodeGraphLanguage(importerPath);
      const specs = edgeSpecifiersForPair(currentGraph, importerPath, relPath);
      const isBarrelOnly =
        content !== undefined &&
        mutatedExports.some((sym) => {
          const parsed = parseReexportedAliases(content, lang, specs, sym.symbolName);
          return parsed.forwardedNames.length > 0 && !hasBodySymbolReference(content, sym.symbolName);
        });
      if (!isBarrelOnly) {
        otherImporterSet.add(importerPath);
      }
    }
  }

  const referencingCallers = [...referencingSet].sort();
  const otherDirectImporters = [...otherImporterSet].sort();

  const effectiveRules = ensureWorkspaceImpactVerifiedRule(activeRules.filter((rule) => rule.lifecycle === 'active'));
  const coChangeSet = new Set<string>();
  const staticViolations: OracleViolation[] = [];
  for (const rule of effectiveRules) {
    const violation = evaluateOracleRule(rule, baselineFiles, currentFiles, baselineGraph, currentGraph, delta);
    if (violation === null) continue;
    if (rule.kind === 'co_change') {
      coChangeSet.add(normalizeGraphPath(rule.targetPath));
    } else {
      staticViolations.push(violation);
    }
  }

  const coChangeTargets = [...coChangeSet].sort();
  if (
    referencingCallers.length === 0 &&
    otherDirectImporters.length === 0 &&
    coChangeTargets.length === 0 &&
    staticViolations.length === 0
  ) {
    return null;
  }

  return {
    relPath,
    mutatedExports,
    referencingCallers,
    otherDirectImporters,
    coChangeTargets,
    staticViolations,
  };
};

export const discoverImpactedTestPaths = (
  currentGraph: BuiltCodeGraph,
  modifiedOrAddedPaths: readonly string[],
  allWorkspacePaths: readonly string[],
): string[] => {
  const normalizedModified = [...new Set(modifiedOrAddedPaths.map(normalizeGraphPath).filter((p) => p !== ''))];
  if (normalizedModified.length === 0) return [];

  const moduleByPath = new Map(currentGraph.modules.map((mod) => [mod.path, mod]));
  const impacted = new Set<string>();
  const visited = new Set<string>();
  const queue: string[] = [...normalizedModified];

  for (const p of normalizedModified) {
    visited.add(p);
    if (isTestLikePath(p)) impacted.add(p);
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const mod = moduleByPath.get(current);
    if (mod === undefined) continue;
    for (const importer of mod.importers) {
      const norm = normalizeGraphPath(importer);
      if (visited.has(norm)) continue;
      visited.add(norm);
      if (isTestLikePath(norm)) {
        impacted.add(norm);
      }
      queue.push(norm);
    }
  }

  const modifiedStems = new Set(
    normalizedModified.filter((p) => !isTestLikePath(p)).map(baseStemOf).filter((stem) => stem.length >= 2),
  );
  if (modifiedStems.size > 0) {
    for (const rawPath of allWorkspacePaths) {
      const norm = normalizeGraphPath(rawPath);
      if (!isTestLikePath(norm)) continue;
      const stem = baseStemOf(norm);
      if (modifiedStems.has(stem)) {
        impacted.add(norm);
      }
    }
  }

  return [...impacted].sort().slice(0, MAX_IMPACTED_TEST_FILES);
};
