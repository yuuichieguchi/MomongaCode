import {
  buildHierarchicalCodeGraph,
  detectCodeGraphLanguage,
  diffCodeGraphs,
  normalizeGraphPath,
} from '@momonga/context';
import type { BuiltCodeGraph, CodeGraphSourceFile } from '@momonga/context';
import type { CodeGraphDeltaView, CodeGraphMutatedSymbolView } from '@momonga/protocol';

export type OracleLifecycle = 'candidate' | 'active' | 'demoted';
export type OracleOrigin = 'git_history' | 'failure_trace';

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
  if (parts.length < 3 || parts[0] !== 'src') return undefined;
  const dir = parts[1];
  return dir === undefined || dir === '' ? undefined : `src/${dir}/`;
};

const isTestLikePath = (rawPath: string): boolean => {
  const norm = normalizeGraphPath(rawPath);
  return norm.startsWith('test/') || norm.includes('/test/') || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(norm);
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
  let quote: string | null = null;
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
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ' ';
      continue;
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
    // Skip member calls (`obj.fn(`) and function declarations (`function fn(` / `function* fn(`)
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

  const target = normalizeGraphPath(rule.targetPath);
  const targetTouched = delta.modifiedModules.includes(target) || delta.addedModules.includes(target);
  if (targetTouched) return null;

  const symbolsList = [...new Set(triggering.map((s) => `${s.modulePath}:${s.symbolName}`))].join(', ');
  return {
    ruleId: rule.id,
    kind: rule.kind,
    message: `[ORACLE co_change] Exported symbol change in ${symbolsList} requires updating co-changed contract file '${target}', which was not modified.`,
    affectedPaths: [target, ...new Set(triggering.map((s) => s.modulePath))],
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

const evaluateImpactVerifiedRule = (
  rule: ImpactVerifiedOracleRule,
  currentFiles: Readonly<Record<string, string>>,
  currentGraph: BuiltCodeGraph,
  delta: CodeGraphDeltaView,
): OracleViolation | null => {
  const scope = normalizeGraphPath(rule.scopePrefix);
  const mutatedExports = delta.mutatedSymbols.filter(
    (sym) =>
      normalizeGraphPath(sym.modulePath).startsWith(scope) &&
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
    const changedTargets = new Set<string>(
      [...delta.modifiedModules, ...delta.addedModules].filter((p) => !isTestLikePath(p)),
    );
    for (const prefix of touchedPrefixes) {
      const targetList = new Set([...changedTargets].filter((p) => !p.startsWith(prefix)));
      const list = prefixTouches.get(prefix) ?? [];
      list.push(targetList);
      prefixTouches.set(prefix, list);
    }
  }

  for (const [sourcePrefix, targetSets] of prefixTouches) {
    if (targetSets.length < 2) continue;
    const first = targetSets[0]!;
    for (const candidateTarget of [...first].sort()) {
      if (targetSets.every((set) => set.has(candidateTarget))) {
        const id = `co_change:${sourcePrefix}->${candidateTarget}`;
        candidates.set(id, {
          id,
          kind: 'co_change',
          sourcePrefix,
          targetPath: candidateTarget,
          requireExportedSignatureChange: true,
          lifecycle: 'candidate',
          supportCount: targetSets.length,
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

  // 3. Mine impact_verified rule if latest commit has exported symbols + inter-module src edges
  const latestGraph = graphs[graphs.length - 1]!;
  const hasInterModuleEdge = latestGraph.edges.some(
    (edge) => normalizeGraphPath(edge.from).startsWith('src/') && normalizeGraphPath(edge.to).startsWith('src/'),
  );
  if (latestGraph.exportedSymbolsCount > 0 && hasInterModuleEdge) {
    const id = 'impact_verified:src/';
    candidates.set(id, {
      id,
      kind: 'impact_verified',
      scopePrefix: 'src/',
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

  // Synthesize missing co_change: touched in fixedDelta, missed in failedDelta
  const failedTouched = new Set([...failedDelta.modifiedModules, ...failedDelta.addedModules]);
  const fixedTouched = [...fixedDelta.modifiedModules, ...fixedDelta.addedModules].filter((p) => !isTestLikePath(p));
  const missingTargets = fixedTouched.filter((p) => !failedTouched.has(p));

  const mutatedPrefixes = new Set<string>();
  for (const sym of fixedDelta.mutatedSymbols) {
    if (!isContractMutation(sym)) continue;
    const prefix = twoSegmentSrcPrefix(sym.modulePath);
    if (prefix !== undefined) mutatedPrefixes.add(prefix);
  }

  for (const prefix of [...mutatedPrefixes].sort()) {
    for (const targetPath of missingTargets.sort()) {
      if (targetPath.startsWith(prefix)) continue;
      const id = `co_change:${prefix}->${targetPath}`;
      synthesized.set(id, {
        id,
        kind: 'co_change',
        sourcePrefix: prefix,
        targetPath,
        requireExportedSignatureChange: true,
        lifecycle: 'candidate',
        supportCount: 1,
        falsePositiveCount: 0,
        overrideCount: 0,
        origin: 'failure_trace',
      });
    }
  }

  // Synthesize forbid_edge if failedGraph introduced a cross-dir edge absent from fixedGraph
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
