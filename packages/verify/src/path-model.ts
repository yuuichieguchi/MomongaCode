import path from 'node:path';
import { testFileMatcher } from '@momonga/foundation';
import type { FileMatcher, FileRuleEntry, FileRuleSet, PathProbes, PathResolution, ProtectedSet } from '@momonga/foundation';
import type { Bool, Re, Seq } from 'z3-solver';
import { singleton, subtractSets } from './char-set.ts';
import { literalNode, parseRegexSource } from './regex-source.ts';
import type { RegexDialect } from './regex-source.ts';
import type { Smt } from './smt.ts';

const SLASH = 0x2f;

export type { PathProbes };

export type PathModelContext = {
  smt: Smt;
  fileRules: FileRuleSet;
  protectedSet: ProtectedSet;
  roots: readonly string[];
  secretDirectories: readonly string[];
  probes: PathProbes;
};

export type PathVariables = { requested: Seq; resolved: Seq; domain: readonly Bool[]; domainNegatives: readonly Bool[] };

export type PathModel = {
  variables(name: string): PathVariables;
  ruleMatches(variables: PathVariables, ruleIndex: number): Bool;
  protectedWrite(resolved: Seq): Bool;
  inside(resolved: Seq): Bool;
  secret(resolved: Seq): Bool;
  under(resolved: Seq, directory: string): Promise<Bool>;
  canonicalDirectory(directory: string): Promise<PathResolution>;
  aliases: ReadonlyArray<{ lexical: string; canonical: string }>;
};

const dialectOf = (smt: Smt, ignoreCase: boolean): RegexDialect => ({ alphabet: smt.alphabet, ignoreCase });

export const createPathModel = async (context: PathModelContext): Promise<PathModel> => {
  const { smt, fileRules, protectedSet, roots, secretDirectories, probes } = context;
  const rest = smt.concat(smt.chars(singleton(SLASH)), smt.anyString);
  const slash = smt.chars(singleton(SLASH));
  const segmentChars = smt.chars(subtractSets(smt.alphabet, singleton(SLASH)));
  const segment = smt.difference(smt.plus(segmentChars), smt.union(smt.text('.'), smt.text('..')));
  const pathLanguage = smt.union(slash, smt.plus(smt.concat(slash, segment)));

  const textCache = new Map<string, Re>();
  const textIn = (value: string, ignoreCase: boolean): Re => {
    const key = `${ignoreCase ? '1' : '0'}:${value}`;
    const cached = textCache.get(key);
    if (cached !== undefined) return cached;
    const compiled = smt.regex(literalNode(value, dialectOf(smt, ignoreCase)));
    textCache.set(key, compiled);
    return compiled;
  };
  const subtreeCache = new Map<string, Re>();
  const subtree = (directory: string, ignoreCase: boolean): Re => {
    const key = `${ignoreCase ? '1' : '0'}:${directory}`;
    const cached = subtreeCache.get(key);
    if (cached !== undefined) return cached;
    const compiled = directory === '/' ? smt.concat(slash, smt.anyString) : smt.concat(textIn(directory, ignoreCase), smt.optional(rest));
    subtreeCache.set(key, compiled);
    return compiled;
  };

  const expressionCache = new Map<string, Re>();
  const expressionLanguage = (expression: FileMatcher['own'], ignoreCase: boolean): Re => {
    switch (expression.kind) {
      case 'none':
        return smt.noString;
      case 'subpath':
        return subtree(expression.path, ignoreCase);
      case 'regex': {
        const key = `${ignoreCase ? '1' : '0'}:${expression.source}`;
        const cached = expressionCache.get(key);
        if (cached !== undefined) return cached;
        const compiled = smt.regex(parseRegexSource(expression.source, dialectOf(smt, ignoreCase)));
        expressionCache.set(key, compiled);
        return compiled;
      }
    }
  };

  const matcherCache = new WeakMap<FileRuleEntry, { exact?: Re; lexical?: Re }>();
  const matcherLanguage = (entry: FileRuleEntry, matcher: FileMatcher): Re => {
    let slot = matcherCache.get(entry);
    if (slot === undefined) {
      slot = {};
      matcherCache.set(entry, slot);
    }
    const kind = matcher === entry.exact ? 'exact' : 'lexical';
    const existing = slot[kind];
    if (existing !== undefined) return existing;
    const own = expressionLanguage(matcher.own, entry.ignoreCase);
    let compiled: Re;
    if (entry.exceptions.length === 0) {
      compiled = smt.union(own, expressionLanguage(matcher.below, entry.ignoreCase));
    } else {
      const exceptionOwn = smt.union(...entry.exceptions.map((exception) => expressionLanguage(exception.exact.own, entry.ignoreCase)));
      const ancestor = smt.concat(smt.difference(own, exceptionOwn), smt.optional(rest));
      const rootQualifies =
        testFileMatcher(matcher, '/', entry.ignoreCase).own && !entry.exceptions.some((exception) => testFileMatcher(exception.exact, '/', entry.ignoreCase).own);
      compiled = rootQualifies ? smt.union(ancestor, smt.concat(slash, smt.anyString)) : ancestor;
    }
    slot[kind] = compiled;
    return compiled;
  };

  const entryBlocks = (set: FileRuleSet, entry: FileRuleEntry, requested: Seq, resolved: Seq): Bool => {
    const ctx = smt.ctx;
    if (entry.unresolved !== null) return ctx.Bool.val(false);
    const exempt = set.exemptDirectory === null ? undefined : subtree(set.exemptDirectory, entry.ignoreCase);
    const exactLang = matcherLanguage(entry, entry.exact);
    const resolvedHit = smt.member(resolved, exactLang);
    const hit =
      requested === resolved && entry.exactLexical === null
        ? resolvedHit
        : (() => {
            const requestedLang = entry.exactLexical === null ? exactLang : matcherLanguage(entry, entry.exactLexical);
            const requestedHit = smt.member(requested, requestedLang);
            return entry.effect === 'allow' ? ctx.And(requestedHit, resolvedHit) : ctx.Or(requestedHit, resolvedHit);
          })();
    return exempt === undefined ? hit : ctx.And(ctx.Not(smt.member(resolved, exempt)), hit);
  };

  const aliasTable = new Map<string, string>();
  for (const entry of fileRules.entries) {
    if (entry.unresolved === null && entry.lexicalDirectory !== entry.anchorDirectory) aliasTable.set(entry.lexicalDirectory, entry.anchorDirectory);
  }
  const aliases = [...aliasTable].map(([lexical, canonical]) => ({ lexical, canonical }));

  const foldOf = async (probePath: string): Promise<boolean> => probes.volumeProbe(probePath);

  const underFolded = (resolved: Seq, directory: string, fold: boolean): Bool => smt.member(resolved, subtree(directory, fold));

  const under = async (resolved: Seq, directory: string): Promise<Bool> => underFolded(resolved, directory, await foldOf(directory));

  type Folded = { directory: string; fold: boolean };

  const folded = async (directory: string): Promise<Folded> => ({ directory, fold: await foldOf(directory) });

  const isEnotdir = (resolution: PathResolution): boolean => !resolution.ok && resolution.reason.kind === 'errno' && resolution.reason.code === 'ENOTDIR';

  const nonDirectoryBlockers = async (): Promise<Folded[]> => {
    const candidates = new Set<string>([
      ...fileRules.entries.flatMap((entry) => [entry.anchorDirectory, entry.lexicalDirectory]),
      ...protectedSet.paths,
      ...protectedSet.lexicalPaths,
      ...protectedSet.literals,
      ...protectedSet.patterns.entries.flatMap((entry) => [entry.anchorDirectory, entry.lexicalDirectory]),
      ...roots,
      ...secretDirectories,
    ]);
    const blockers = new Set<string>();
    for (const candidate of candidates) {
      if (candidate === '/') continue;
      const self = await probes.canonicalise(candidate);
      if (isEnotdir(self)) {
        let current = path.posix.dirname(candidate);
        while (current !== '/') {
          const parent = await probes.canonicalise(current);
          if (parent.ok) {
            blockers.add(current);
            blockers.add(parent.path);
            break;
          }
          if (!isEnotdir(parent)) break;
          current = path.posix.dirname(current);
        }
        continue;
      }
      if (!self.ok) continue;
      const child = await probes.canonicalise(path.posix.join(candidate, '_'));
      if (isEnotdir(child)) {
        blockers.add(candidate);
        blockers.add(self.path);
      }
    }
    const found: Folded[] = [];
    for (const directory of blockers) {
      if (directory !== '/') found.push(await folded(directory));
    }
    return found;
  };

  const nonDirectorySubtrees = (await nonDirectoryBlockers()).map(({ directory, fold }) => smt.concat(textIn(directory, fold), rest));

  const variables = (name: string): PathVariables => {
    const ctx = smt.ctx;
    const base = smt.stringVariable(`${name}_path`);
    const domain: Bool[] = [smt.member(base, pathLanguage)];
    const domainNegatives: Bool[] = [];
    let requested: Seq = base;
    let resolved: Seq = base;
    aliases.forEach((alias, index) => {
      const via = ctx.Bool.const(`${name}_via_${index}`);
      const tail = smt.stringVariable(`${name}_tail_${index}`);
      domain.push(ctx.Implies(via, smt.member(tail, smt.optional(rest))));
      requested = ctx.If(via, smt.stringValue(alias.lexical).concat(tail), requested);
      resolved = ctx.If(via, smt.stringValue(alias.canonical).concat(tail), resolved);
    });
    if (aliases.length > 0) domain.push(smt.member(resolved, pathLanguage), smt.member(requested, pathLanguage));
    for (const below of nonDirectorySubtrees) {
      domainNegatives.push(smt.member(resolved, below));
      if (aliases.length > 0) domainNegatives.push(smt.member(requested, below));
    }
    return { requested, resolved, domain, domainNegatives };
  };

  const entriesByRule = new Map<number, FileRuleEntry[]>();
  for (const entry of fileRules.entries) {
    let bucket = entriesByRule.get(entry.ruleIndex);
    if (bucket === undefined) {
      bucket = [];
      entriesByRule.set(entry.ruleIndex, bucket);
    }
    bucket.push(entry);
  }

  const ruleMatches = (vars: PathVariables, ruleIndex: number): Bool => {
    const ctx = smt.ctx;
    const entries = entriesByRule.get(ruleIndex);
    if (entries === undefined || entries.length === 0) return ctx.Bool.val(false);
    const blocks = entries.map((entry) => entryBlocks(fileRules, entry, vars.requested, vars.resolved));
    return blocks.length === 1 ? (blocks[0] as Bool) : ctx.Or(...blocks);
  };

  const canonicalFolded = async (directories: readonly string[]): Promise<Folded[]> => {
    const found: Folded[] = [];
    for (const directory of directories) {
      const resolution = await probes.canonicalise(directory);
      if (resolution.ok) found.push(await folded(resolution.path));
    }
    return found;
  };

  const underAny = (resolved: Seq, directories: readonly Folded[]): Bool => {
    const ctx = smt.ctx;
    return directories.length === 0 ? ctx.Bool.val(false) : ctx.Or(...directories.map((entry) => underFolded(resolved, entry.directory, entry.fold)));
  };

  const canonicalRoots = await canonicalFolded(roots);
  const canonicalSecrets = await canonicalFolded(secretDirectories);

  const inside = (resolved: Seq): Bool => underAny(resolved, canonicalRoots);

  const secret = (resolved: Seq): Bool => underAny(resolved, canonicalSecrets);

  const isEmptyProtected =
    protectedSet.paths.length === 0 &&
    protectedSet.lexicalPaths.length === 0 &&
    protectedSet.literals.length === 0 &&
    protectedSet.names.length === 0 &&
    protectedSet.patterns.entries.length === 0;

  const parentCanonicalForm = async (entry: string): Promise<string> => {
    const parent = await probes.canonicalise(path.dirname(entry));
    return parent.ok ? path.join(parent.path, path.basename(entry)) : entry;
  };

  type ProtectedFacts = {
    paths: Folded[];
    lexicalPaths: Folded[];
    literals: Array<{ entry: string; parentForm: string; fold: boolean }>;
    roots: Folded[];
  };

  const protectedFacts = async (): Promise<ProtectedFacts> => {
    const facts: ProtectedFacts = { paths: [], lexicalPaths: [], literals: [], roots: [] };
    if (isEmptyProtected) return facts;
    for (const entry of protectedSet.paths) {
      const resolution = await probes.canonicalise(entry);
      facts.paths.push(await folded(resolution.ok ? resolution.path : entry));
    }
    for (const entry of protectedSet.lexicalPaths) facts.lexicalPaths.push(await folded(entry));
    for (const entry of protectedSet.literals) {
      const fold = await foldOf(entry);
      facts.literals.push({ entry, parentForm: await parentCanonicalForm(entry), fold });
    }
    for (const root of protectedSet.roots) facts.roots.push(await folded(root));
    return facts;
  };

  const facts = await protectedFacts();

  const protectedWriteCache = new Map<Seq, Bool>();

  const protectedWrite = (resolved: Seq): Bool => {
    const cached = protectedWriteCache.get(resolved);
    if (cached !== undefined) return cached;
    const ctx = smt.ctx;
    if (isEmptyProtected) {
      const none = ctx.Bool.val(false);
      protectedWriteCache.set(resolved, none);
      return none;
    }
    const clauses: Bool[] = [];
    for (const { directory, fold } of facts.paths) clauses.push(underFolded(resolved, directory, fold));
    for (const { directory, fold } of facts.lexicalPaths) clauses.push(underFolded(resolved, directory, fold));
    for (const { entry, parentForm, fold } of facts.literals) clauses.push(smt.member(resolved, smt.union(textIn(entry, fold), textIn(parentForm, fold))));
    for (const { directory: root, fold } of facts.roots) {
      const prefix = root === '/' ? smt.emptyString : textIn(root, fold);
      const names = smt.union(...protectedSet.names.map((name) => textIn(name, fold)));
      const nested = smt.concat(prefix, smt.star(smt.concat(slash, segment)), slash, names, smt.optional(rest));
      clauses.push(smt.member(resolved, nested));
    }
    for (const entry of protectedSet.patterns.entries) clauses.push(entryBlocks(protectedSet.patterns, entry, resolved, resolved));
    const result = clauses.length === 0 ? ctx.Bool.val(false) : ctx.Or(...clauses);
    protectedWriteCache.set(resolved, result);
    return result;
  };

  return { variables, ruleMatches, protectedWrite, inside, secret, under, canonicalDirectory: async (directory) => probes.canonicalise(directory), aliases };
};
