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

const isTestLikePath = (rawPath: string): boolean => {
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

const MAX_IMPACTED_TEST_FILES = 15;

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

const findCallArgCounts = (source: string, symbolName: string): number[] => {
  const masked = stripCommentsAndStringsForScan(source);
  const pattern = new RegExp(`\\b${escapeRegExp(symbolName)}\\s*\\(`, 'g');
  const counts: number[] = [];

  for (const match of masked.matchAll(pattern)) {
    const startIdx = match.index ?? 0;
    const prefix = masked.slice(Math.max(0, startIdx - 24), startIdx);
    if (/\.\s*$/.test(prefix) || /\bfunction(?:\s*\*?)?\s+$/.test(prefix)) continue;
    const openIdx = startIdx + match[0].length - 1;
    const extracted = extractBalancedParensAt(source, openIdx);
    if (extracted === undefined) continue;
    const inner = extracted.inner.trim();
    counts.push(inner === '' ? 0 : splitTopLevelCommaList(inner).length);
  }
  return counts;
};

const hasSymbolReference = (source: string, symbolName: string): boolean => {
  const masked = stripCommentsAndStringsForScan(source);
  const pattern = new RegExp(`\\b${escapeRegExp(symbolName)}\\b`);
  return pattern.test(masked);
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
  currentFiles: Readonly<Record<string, string>>,
  currentGraph: BuiltCodeGraph,
  delta: CodeGraphDeltaView,
): OracleViolation | null => {
  const scope = normalizeScopePrefix(rule.scopePrefix);
  const mutatedExports = delta.mutatedSymbols.filter(
    (sym) =>
      (scope === '' || normalizeGraphPath(sym.modulePath).startsWith(scope)) &&
      sym.exported &&
      (sym.change === 'signature_changed' || sym.change === 'removed'),
  );
  if (mutatedExports.length === 0) return null;

  const moduleByPath = new Map(currentGraph.modules.map((mod) => [mod.path, mod]));
  const issues: string[] = [];
  const affected = new Set<string>();

  for (const sym of mutatedExports) {
    const sourceMod = moduleByPath.get(sym.modulePath);
    const importers = sourceMod?.importers ?? [];

    if (sym.change === 'removed') {
      for (const importerPath of importers) {
        if (isTestLikePath(importerPath)) continue;
        const content = currentFiles[importerPath];
        if (content !== undefined && hasSymbolReference(content, sym.symbolName)) {
          issues.push(`${importerPath} still references removed export '${sym.symbolName}' from ${sym.modulePath}`);
          affected.add(importerPath);
        }
      }
      continue;
    }

    const currentSym = sourceMod?.symbols.find((s) => s.name === sym.symbolName && s.kind === sym.kind);
    if (currentSym === undefined) continue;
    const arity = parseParamArity(currentSym.signature);
    if (arity === undefined) continue;

    for (const importerPath of delta.impactedModules) {
      if (importerPath === sym.modulePath || isTestLikePath(importerPath)) continue;
      const importerMod = moduleByPath.get(importerPath);
      if (importerMod === undefined || !importerMod.imports.includes(sym.modulePath)) continue;
      const content = currentFiles[importerPath];
      if (content === undefined) continue;

      const callCounts = findCallArgCounts(content, sym.symbolName);
      for (const argCount of callCounts) {
        if (argCount < arity.minArgs || argCount > arity.maxArgs) {
          const expected = Number.isFinite(arity.maxArgs)
            ? arity.minArgs === arity.maxArgs
              ? `${arity.minArgs}`
              : `${arity.minArgs}..${arity.maxArgs}`
            : `>=${arity.minArgs}`;
          issues.push(
            `${importerPath} calls ${sym.symbolName}(...) with ${argCount} arg(s), expected ${expected} matching '${currentSym.signature}'`,
          );
          affected.add(importerPath);
        }
      }
    }
  }

  if (issues.length === 0) return null;
  return {
    ruleId: rule.id,
    kind: rule.kind,
    message: `[ORACLE impact_verified] Caller contract mismatch after exported signature change: ${issues.join('; ')}.`,
    affectedPaths: [...affected].sort(),
  };
};

export const evaluateOracleRule = (
  rule: GraphOracleRule,
  _baselineFiles: Readonly<Record<string, string>>,
  currentFiles: Readonly<Record<string, string>>,
  _baselineGraph: BuiltCodeGraph,
  currentGraph: BuiltCodeGraph,
  delta: CodeGraphDeltaView,
): OracleViolation | null => {
  switch (rule.kind) {
    case 'co_change':
      return evaluateCoChangeRule(rule, delta);
    case 'forbid_edge':
      return evaluateForbidEdgeRule(rule, currentGraph);
    case 'impact_verified':
      return evaluateImpactVerifiedRule(rule, currentFiles, currentGraph, delta);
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

  // 2. Mine forbid_edge rules across all historical graphs
  const allDirs = new Set<string>();
  const edgePairCounts = new Map<string, number>();
  for (const graph of graphs) {
    for (const mod of graph.modules) {
      const dir = twoSegmentSrcPrefix(mod.path);
      if (dir !== undefined) allDirs.add(dir);
    }
    for (const edge of graph.edges) {
      const fromDir = twoSegmentSrcPrefix(edge.from);
      const toDir = twoSegmentSrcPrefix(edge.to);
      if (fromDir !== undefined && toDir !== undefined && fromDir !== toDir) {
        const key = `${fromDir}=>${toDir}`;
        edgePairCounts.set(key, (edgePairCounts.get(key) ?? 0) + 1);
      }
    }
  }

  const sortedDirs = [...allDirs].sort();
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

  // 3. Mine impact_verified rule if latest commit has exported symbols + inter-module edges
  const latestGraph = graphs[graphs.length - 1]!;
  const hasSrcInterModuleEdge = latestGraph.edges.some(
    (edge) => normalizeGraphPath(edge.from).startsWith('src/') && normalizeGraphPath(edge.to).startsWith('src/'),
  );
  const hasPackagesInterModuleEdge = latestGraph.edges.some(
    (edge) => normalizeGraphPath(edge.from).startsWith('packages/') && normalizeGraphPath(edge.to).startsWith('packages/'),
  );
  if (latestGraph.exportedSymbolsCount > 0 && (hasSrcInterModuleEdge || hasPackagesInterModuleEdge)) {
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
      const fromDir = twoSegmentSrcPrefix(e.from);
      const toDir = twoSegmentSrcPrefix(e.to);
      return fromDir !== undefined && toDir !== undefined && fromDir !== toDir ? [`${fromDir}=>${toDir}`] : [];
    }),
  );

  for (const edge of failedGraph.edges) {
    const fromDir = twoSegmentSrcPrefix(edge.from);
    const toDir = twoSegmentSrcPrefix(edge.to);
    if (fromDir === undefined || toDir === undefined || fromDir === toDir) continue;
    if (!fixedEdges.has(`${fromDir}=>${toDir}`)) {
      const id = `forbid_edge:${fromDir}->${toDir}`;
      synthesized.set(id, {
        id,
        kind: 'forbid_edge',
        fromPrefix: fromDir,
        toPrefix: toDir,
        lifecycle: 'candidate',
        supportCount: 1,
        falsePositiveCount: 0,
        overrideCount: 0,
        origin: 'failure_trace',
      });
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
  const mutatedExports = singleDelta.mutatedSymbols.filter(isContractMutation);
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

  const currentMod = currentGraph.modules.find((mod) => mod.path === relPath);
  const directImporters = (currentMod?.importers ?? []).filter((p) => p !== relPath && !isTestLikePath(p));
  const mutatedNames = [...new Set(mutatedExports.map((sym) => sym.symbolName))];

  const referencingCallers: string[] = [];
  const otherDirectImporters: string[] = [];
  for (const importerPath of [...directImporters].sort()) {
    const content = currentFiles[importerPath];
    if (content !== undefined && mutatedNames.some((name) => hasSymbolReference(content, name))) {
      referencingCallers.push(importerPath);
    } else {
      otherDirectImporters.push(importerPath);
    }
  }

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
