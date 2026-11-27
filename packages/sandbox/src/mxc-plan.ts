import path from 'node:path';
import { comparablePathOf, fileRuleBlocks, isPathBelow, isSamePath, nativePathOf, settledOrAborted } from '@momonga/foundation';
import type { Awaitable, FileRuleEntry, PathFlavour } from '@momonga/foundation';
import type { FilesystemPort } from './bubblewrap.ts';
import { SandboxPolicyError } from './policy-error.ts';
import { denialMasks, isUserDeny, listingOnce, uniquePaths, walkArea } from './protected-walk.ts';
import type { DirectoryEntry, EntryKind, LinkInspector, RuleEntry } from './protected-walk.ts';
import type { SandboxPolicy } from './types.ts';

export const MXC_PATH_CEILING = 9000;

export type MxcPlan = {
  readonly readwritePaths: readonly string[];
  readonly readonlyPaths: readonly string[];
  readonly deniedPaths: readonly string[];
  readonly pins: readonly string[];
  readonly network: 'deny' | 'allow';
};

export type MxcPlanOptions = { tmpDir?: string; scratchDir?: string; readRoots: readonly string[]; protectedAreas: readonly string[] };

export type MxcFilesystemPort = Pick<FilesystemPort, 'kindOf' | 'children' | 'realpath' | 'isSymbolicLink'>;

export type Access = 'read-write' | 'read-only' | 'hidden' | 'blocked-missing';

export type MxcFacts = {
  readonly readRoots: readonly string[];
  readonly areas: readonly string[];
  readonly exempt: readonly string[];
  readonly writeProtected: readonly string[];
  readonly writeBlockedMissing: readonly string[];
  readonly moduleGitDirectories: readonly string[];
  readonly readDenied: readonly string[];
  readonly readReopened: readonly string[];
  readonly readMasks: readonly string[];
  readonly outwardLinks: readonly string[];
  readonly network: 'deny' | 'allow';
};

export type MxcRules = { readonly readwritePaths: readonly string[]; readonly readonlyPaths: readonly string[]; readonly deniedPaths: readonly string[] };

export type MxcAccess = 'read-write' | 'read-only' | 'denied' | 'unlisted';

const MODULE_PINNED_ENTRIES = ['hooks', 'config', 'config.worktree'] as const;

const depthOf = (flavour: PathFlavour, target: string): number =>
  comparablePathOf(flavour, target)
    .split(/[\\/]/)
    .filter((part) => part !== '').length;

const atOrBelow = (flavour: PathFlavour, candidate: string, ancestor: string): boolean => isSamePath(flavour, candidate, ancestor) || isPathBelow(flavour, candidate, ancestor);

const selfAndAncestorsOf = (flavour: PathFlavour, target: string): string[] => {
  const paths = path[flavour];
  const found = [paths.resolve(target)];
  for (let current = found[0] as string; current !== paths.dirname(current); current = paths.dirname(current)) found.push(paths.dirname(current));
  return found;
};

const sortedUnique = (flavour: PathFlavour, values: readonly string[]): string[] => uniquePaths(flavour, values).sort();

const missingGrantError = (target: string): SandboxPolicyError =>
  new SandboxPolicyError(
    'mxc_grant_path_missing',
    `${target} does not exist, and the Windows sandbox (MXC) cannot grant access to a path that does not exist, so the command was not started`,
    { path: target },
  );

const unreadableError = (target: string): SandboxPolicyError =>
  new SandboxPolicyError('protected_path_unreadable', `MXC cannot inspect ${target}, so it cannot plan the paths that protect the workspace`, { path: target });

type WriteRule = 'allow' | 'deny-missing' | 'deny';

const WRITE_RULE_STRENGTH: Readonly<Record<WriteRule, number>> = { allow: 0, 'deny-missing': 1, deny: 2 };

const accessEvaluatorOf = (facts: MxcFacts, flavour: PathFlavour): ((target: string) => Access | 'unlisted') => {
  const keysOf = (places: readonly string[]): ReadonlySet<string> => new Set(places.map((place) => comparablePathOf(flavour, place)));
  const readRoots = keysOf(facts.readRoots);
  const exempt = keysOf(facts.exempt);
  const readDenied = keysOf(facts.readDenied);
  const reopening = keysOf([...facts.readReopened, ...facts.exempt]);
  const readMasks = keysOf(facts.readMasks);
  const outwardLinks = keysOf(facts.outwardLinks);
  const writeRules: ReadonlyArray<{ places: ReadonlySet<string>; rule: WriteRule }> = [
    { places: keysOf([...facts.areas, ...facts.moduleGitDirectories]), rule: 'allow' },
    { places: keysOf(facts.writeBlockedMissing), rule: 'deny-missing' },
    { places: keysOf(facts.writeProtected), rule: 'deny' },
  ];
  return (target) => {
    const chain = selfAndAncestorsOf(flavour, target).map((place) => comparablePathOf(flavour, place));
    const inExempt = chain.some((key) => exempt.has(key));
    let reopened = false;
    let readDeniedHere = false;
    for (const key of chain) {
      reopened ||= reopening.has(key);
      readDeniedHere ||= readDenied.has(key) && !reopened;
    }
    const unreadable = readDeniedHere || (!inExempt && chain.some((key) => readMasks.has(key) || outwardLinks.has(key)));
    if (unreadable) return 'hidden';
    if (inExempt) return 'read-write';
    for (const key of chain) {
      const here = writeRules.filter(({ places }) => places.has(key));
      if (here.length === 0) continue;
      const nearest = here.reduce((left, right) => (WRITE_RULE_STRENGTH[right.rule] > WRITE_RULE_STRENGTH[left.rule] ? right : left)).rule;
      if (nearest === 'deny-missing') return 'blocked-missing';
      if (nearest === 'allow') return 'read-write';
      break;
    }
    return chain.some((key) => readRoots.has(key)) ? 'read-only' : 'unlisted';
  };
};

export const intendedAccess = (facts: MxcFacts, target: string, flavour: PathFlavour): Access | 'unlisted' => accessEvaluatorOf(facts, flavour)(target);

const effectOf = (access: Access | 'unlisted'): MxcAccess => (access === 'hidden' || access === 'blocked-missing' ? 'denied' : access);

type Rule = { path: string; access: Exclude<MxcAccess, 'unlisted'> };

const rulesIndexOf = (rules: MxcRules, flavour: PathFlavour): Map<string, Rule> => {
  const index = new Map<string, Rule>();
  const lists: ReadonlyArray<[readonly string[], Rule['access']]> = [
    [rules.readwritePaths, 'read-write'],
    [rules.readonlyPaths, 'read-only'],
    [rules.deniedPaths, 'denied'],
  ];
  for (const [list, access] of lists) {
    for (const rulePath of list) {
      const key = comparablePathOf(flavour, rulePath);
      if (index.has(key)) throw new Error(`the MXC rules name ${rulePath} twice`);
      index.set(key, { path: rulePath, access });
    }
  }
  return index;
};

const deepestRuleOf = (index: ReadonlyMap<string, Rule>, target: string, exists: (rulePath: string) => boolean, flavour: PathFlavour): Rule | undefined => {
  for (const candidate of selfAndAncestorsOf(flavour, target)) {
    const rule = index.get(comparablePathOf(flavour, candidate));
    if (rule === undefined) continue;
    if (rule.access !== 'denied' && !exists(rule.path)) continue;
    return rule;
  }
  return undefined;
};

export const mxcAccessAt = (rules: MxcRules, target: string, exists: (rulePath: string) => boolean, flavour: PathFlavour): MxcAccess =>
  deepestRuleOf(rulesIndexOf(rules, flavour), target, exists, flavour)?.access ?? 'unlisted';

const factPathsOf = (facts: MxcFacts): string[] => [
  ...facts.readRoots,
  ...facts.areas,
  ...facts.exempt,
  ...facts.writeProtected,
  ...facts.writeBlockedMissing,
  ...facts.moduleGitDirectories,
  ...facts.readDenied,
  ...facts.readReopened,
  ...facts.readMasks,
  ...facts.outwardLinks,
];

export const mxcRulesOf = (facts: MxcFacts, flavour: PathFlavour): MxcRules => {
  const paths = path[flavour];
  const missing = new Set(facts.writeBlockedMissing.map((target) => comparablePathOf(flavour, target)));
  const accessAt = accessEvaluatorOf(facts, flavour);
  const points = uniquePaths(flavour, factPathsOf(facts)).sort((left, right) => depthOf(flavour, left) - depthOf(flavour, right) || (left < right ? -1 : left > right ? 1 : 0));
  const emitted = new Map<string, Rule>();
  for (const point of points) {
    const want = effectOf(accessAt(point));
    const resolved = paths.resolve(point);
    const parent = paths.dirname(resolved);
    const have = parent === resolved ? 'unlisted' : (deepestRuleOf(emitted, parent, () => true, flavour)?.access ?? 'unlisted');
    if (want === 'unlisted' && have !== 'unlisted') throw new Error(`the MXC rules cannot leave ${point} unlisted below a ${have} rule`);
    if (want === have || want === 'unlisted') continue;
    if (want !== 'denied' && missing.has(comparablePathOf(flavour, point))) throw missingGrantError(point);
    emitted.set(comparablePathOf(flavour, point), { path: point, access: want });
  }
  if (emitted.size > MXC_PATH_CEILING) {
    throw new SandboxPolicyError(
      'deny_set_exceeds_argument_ceiling',
      `the sandbox needs ${emitted.size} paths, and the Windows sandbox (MXC) can take at most ${MXC_PATH_CEILING}, so the command was not started`,
    );
  }
  const listOf = (access: Rule['access']): string[] =>
    [...emitted.values()]
      .filter((rule) => rule.access === access)
      .map((rule) => rule.path)
      .sort();
  return { readwritePaths: listOf('read-write'), readonlyPaths: listOf('read-only'), deniedPaths: listOf('denied') };
};

export const renameableFromInside = (access: Access | 'unlisted', parentAccess: Access | 'unlisted'): boolean => access === 'read-write' && parentAccess === 'read-write';

type SharedMxcPort = MxcFilesystemPort;

const memoizedMxcPort = (port: MxcFilesystemPort, flavour: PathFlavour): SharedMxcPort => {
  const kinds = new Map<string, ReturnType<MxcFilesystemPort['kindOf']>>();
  const reals = new Map<string, ReturnType<MxcFilesystemPort['realpath']>>();
  return {
    kindOf: (target) => {
      const key = comparablePathOf(flavour, target);
      const cached = kinds.get(key);
      if (cached !== undefined) return cached;
      const pending = port.kindOf(target);
      kinds.set(key, pending);
      return pending;
    },
    realpath: (target) => {
      const key = comparablePathOf(flavour, target);
      const cached = reals.get(key);
      if (cached !== undefined) return cached;
      const pending = port.realpath(target);
      reals.set(key, pending);
      return pending;
    },
    children: (directory) => port.children(directory),
    isSymbolicLink: (target) => port.isSymbolicLink(target),
  };
};

export const mxcPinsOf = async (facts: MxcFacts, rules: MxcRules, port: MxcFilesystemPort, flavour: PathFlavour): Promise<string[]> => {
  const paths = path[flavour];
  const index = rulesIndexOf(rules, flavour);
  const rawAccessAt = accessEvaluatorOf(facts, flavour);
  const accessCache = new Map<string, Access | 'unlisted'>();
  const accessAt = (target: string): Access | 'unlisted' => {
    const key = comparablePathOf(flavour, target);
    const cached = accessCache.get(key);
    if (cached !== undefined) return cached;
    const computed = rawAccessAt(target);
    accessCache.set(key, computed);
    return computed;
  };
  const exists = async (target: string): Promise<boolean> => {
    const kind = await port.kindOf(target);
    return kind === 'file' || kind === 'directory';
  };
  const gitDirCache = new Map<string, Promise<boolean>>();
  const isGitDirectory = (directory: string): Promise<boolean> => {
    const key = comparablePathOf(flavour, directory);
    const cached = gitDirCache.get(key);
    if (cached !== undefined) return cached;
    const pending = (async () =>
      (await port.kindOf(paths.join(directory, 'HEAD'))) === 'file' &&
      (await port.kindOf(paths.join(directory, 'objects'))) === 'directory' &&
      (await port.kindOf(paths.join(directory, 'refs'))) === 'directory')();
    gitDirCache.set(key, pending);
    return pending;
  };
  const strictAncestorsOf = (target: string): string[] => selfAndAncestorsOf(flavour, target).slice(1);
  const belowRestriction = (target: string): boolean => strictAncestorsOf(target).some((ancestor) => index.get(comparablePathOf(flavour, ancestor))?.access === 'read-only' || index.get(comparablePathOf(flavour, ancestor))?.access === 'denied');
  const renameableAncestor = (target: string): boolean =>
    strictAncestorsOf(target).some((ancestor) => ancestor !== paths.dirname(ancestor) && renameableFromInside(accessAt(ancestor), accessAt(paths.dirname(ancestor))));
  const pins: string[] = [];
  for (const rule of index.values()) {
    if (rule.access === 'read-write' && !belowRestriction(rule.path)) continue;
    if (!renameableAncestor(rule.path)) continue;
    const parent = paths.dirname(paths.resolve(rule.path));
    if (await isGitDirectory(parent)) pins.push(paths.join(parent, 'objects'));
    else pins.push((await exists(rule.path)) ? rule.path : parent);
  }
  return sortedUnique(flavour, pins);
};

export async function mxcFactsOf(policy: SandboxPolicy, options: MxcPlanOptions, signal: AbortSignal, port: MxcFilesystemPort, flavour: PathFlavour): Promise<MxcFacts> {
  const paths = path[flavour];
  const unique = (values: readonly string[]): string[] => uniquePaths(flavour, values);
  const network = policy.network;
  if (typeof network === 'object') {
    throw new SandboxPolicyError(
      'named_hosts_unsupported',
      'the command may reach only the hosts it was granted, and the Windows sandbox (MXC) cannot restrict traffic to named hosts, so the command was not started',
    );
  }
  const ask = <T>(question: () => Awaitable<T>): Promise<T> => {
    signal.throwIfAborted();
    return settledOrAborted((async () => question())(), signal);
  };
  const realpath = (target: string): Promise<string> => ask(() => port.realpath(target));
  const canonicalize = async (target: string): Promise<string> => {
    const kind = await ask(() => port.kindOf(target));
    if (kind === 'file' || kind === 'directory') return realpath(target);
    const parent = paths.dirname(target);
    return parent === target ? target : paths.join(await canonicalize(parent), paths.basename(target));
  };
  const nameOf = async (target: string): Promise<string> => {
    const parent = paths.dirname(target);
    return parent === target ? target : paths.join(await canonicalize(parent), paths.basename(target));
  };
  const grantable = async (target: string): Promise<string> => {
    const kind = await ask(() => port.kindOf(target));
    if (kind === 'unreachable') throw unreadableError(target);
    if (kind === undefined) throw missingGrantError(target);
    return realpath(target);
  };
  const grantableAll = async (targets: readonly string[]): Promise<string[]> => {
    const found: string[] = [];
    for (const target of targets) found.push(await grantable(target));
    return unique(found);
  };

  const roots = await grantableAll(policy.writableRoots);
  const exempt = await grantableAll([...(options.tmpDir === undefined ? [] : [options.tmpDir]), ...(options.scratchDir === undefined ? [] : [options.scratchDir])]);
  const readRoots = await grantableAll(options.readRoots);
  const wideningAreas: string[] = [];
  for (const entry of policy.fileRules.entries) {
    if (!entry.widening) continue;
    const closure = entry.subset.closure;
    if (closure.kind !== 'subpath') continue;
    const closurePath = nativePathOf(flavour, closure.path);
    const closureKind = await ask(() => port.kindOf(closurePath));
    if (closureKind === 'directory' || closureKind === 'file') wideningAreas.push(await realpath(closurePath));
  }
  const areas = unique([...roots, ...wideningAreas]);

  const insideAreas = (target: string): boolean => areas.some((area) => isPathBelow(flavour, target, area));
  const changeable = (target: string): boolean => insideAreas(target) || areas.some((area) => atOrBelow(flavour, area, target));
  const refuseUnreachable = (target: string): void => {
    if (changeable(target)) throw unreadableError(target);
  };
  const kindOf = async (target: string): Promise<EntryKind | undefined> => {
    const kind = await ask(() => port.kindOf(target));
    if (kind !== 'unreachable') return kind;
    refuseUnreachable(target);
    return undefined;
  };
  const inspector: LinkInspector = listingOnce(
    {
      kindOf,
      isSymbolicLink: (target: string) => ask(() => port.isSymbolicLink(target)),
      children: async (directory: string): Promise<DirectoryEntry[]> => {
        if (exempt.some((folder) => atOrBelow(flavour, directory, folder))) return [];
        const found = await ask(() => port.children(directory));
        if (found !== 'unreachable') return found;
        refuseUnreachable(directory);
        return [];
      },
    },
    flavour,
  );

  const firstMissingComponent = async (target: string): Promise<string | undefined> => {
    let missing = target;
    for (let parent = paths.dirname(missing); parent !== missing; parent = paths.dirname(missing)) {
      const kind = await kindOf(parent);
      if (kind === 'directory') return missing;
      if (kind === 'file') return undefined;
      missing = parent;
    }
    return undefined;
  };

  const writeProtected: string[] = [];
  const writeBlockedMissing: string[] = [];
  const moduleGitDirectories: string[] = [];
  const protectedTargets: string[] = [];
  const readOnlyModuleDirectories: string[] = [];
  const refuseLinkName = async (target: string): Promise<void> => {
    if (insideAreas(target) && (await inspector.isSymbolicLink(target))) {
      throw new SandboxPolicyError(
        'protected_link_not_pinnable',
        `MXC cannot protect the symbolic link ${target}: a protected name that is a link could be replaced from inside the sandbox`,
        { path: target },
      );
    }
  };
  const protect = async (target: string): Promise<void> => {
    await refuseLinkName(target);
    if ((await kindOf(target)) !== undefined) {
      const resolved = await realpath(target);
      writeProtected.push(resolved);
      protectedTargets.push(resolved);
      return;
    }
    const missing = await firstMissingComponent(target);
    if (missing === undefined || !insideAreas(missing)) return;
    writeBlockedMissing.push(missing);
    protectedTargets.push(missing);
  };

  const writeDenied: string[] = [];
  for (const target of policy.writeDenied) writeDenied.push(await canonicalize(target));
  const literals: string[] = [];
  for (const target of [...policy.writeDeniedLiterals, ...policy.protectedSet.literals]) literals.push(await nameOf(target));
  const ruleEntryOf = (entry: FileRuleEntry): RuleEntry => ({ set: policy.protectedSet.patterns.entries.includes(entry) ? policy.protectedSet.patterns : policy.fileRules, entry });
  const userDenies = [...policy.fileRules.entries, ...policy.protectedSet.patterns.entries].filter(isUserDeny).map(ruleEntryOf);
  const writeDenies = userDenies.filter(({ entry }) => entry.access === 'write');
  const walk = await walkArea(writeDenies, areas, inspector, flavour, signal);
  for (const target of unique(literals)) await refuseLinkName(target);
  for (const target of [...unique(writeDenied), ...unique(literals)]) await protect(target);
  for (const { set, entry } of writeDenies) {
    for (const target of walk.blocked.get(entry) as readonly string[]) await protect(target);
    const anchors = [nativePathOf(flavour, entry.anchorDirectory), ...(entry.denyLexical === null ? [] : [nativePathOf(flavour, entry.lexicalDirectory)])];
    for (const anchor of unique(anchors)) if ((await kindOf(anchor)) !== 'directory' && fileRuleBlocks(set, entry, anchor, anchor)) await protect(anchor);
  }

  const isGitDirectory = async (directory: string): Promise<boolean> =>
    (await kindOf(paths.join(directory, 'HEAD'))) === 'file' &&
    (await kindOf(paths.join(directory, 'objects'))) === 'directory' &&
    (await kindOf(paths.join(directory, 'refs'))) === 'directory';
  const anchorModules = async (anchor: string): Promise<void> => {
    if (!insideAreas(anchor)) return;
    if ((await kindOf(anchor)) !== 'directory') {
      await protect(anchor);
      return;
    }
    const resolved = await realpath(anchor);
    writeProtected.push(resolved);
    readOnlyModuleDirectories.push(resolved);
    await walkModules(resolved);
  };
  const walkModules = async (directory: string): Promise<void> => {
    for (const child of await inspector.children(directory)) {
      if (child.kind !== 'directory') continue;
      if (!(await isGitDirectory(child.path))) {
        readOnlyModuleDirectories.push(child.path);
        await walkModules(child.path);
        continue;
      }
      moduleGitDirectories.push(child.path);
      for (const name of MODULE_PINNED_ENTRIES) await protect(paths.join(child.path, name));
      await anchorModules(paths.join(child.path, 'modules'));
      await pinWorktrees(paths.join(child.path, 'worktrees'));
    }
  };
  const pinWorktrees = async (anchor: string): Promise<void> => {
    if (!insideAreas(anchor) || (await kindOf(anchor)) !== 'directory') return;
    for (const child of await inspector.children(anchor)) if (child.kind === 'directory') await protect(paths.join(child.path, 'config.worktree'));
  };
  for (const anchor of policy.protectedSet.moduleAnchors) await anchorModules(await nameOf(anchor));
  for (const anchor of policy.protectedSet.worktreeAnchors) await pinWorktrees(await nameOf(anchor));

  const existingCanonical = async (targets: readonly string[]): Promise<string[]> => {
    const found: string[] = [];
    for (const target of targets) if ((await kindOf(target)) !== undefined) found.push(await realpath(target));
    return found;
  };
  const readAllowed: string[] = [];
  for (const target of policy.readAllowed ?? []) readAllowed.push(await canonicalize(target));
  const readDenied: string[] = [];
  for (const target of policy.readDenied) readDenied.push(await canonicalize(target));
  const knownModuleOrAreaKeys = new Set<string>([...areas, ...readOnlyModuleDirectories].map((p) => comparablePathOf(flavour, p)));
  const reboundAncestors: string[] = [];
  const reboundKeys = new Set<string>();
  for (const target of unique(protectedTargets)) {
    for (let ancestor = paths.dirname(target); ancestor !== paths.dirname(ancestor); ancestor = paths.dirname(ancestor)) {
      if (!insideAreas(ancestor)) break;
      const key = comparablePathOf(flavour, ancestor);
      if (reboundKeys.has(key)) break;
      if (knownModuleOrAreaKeys.has(key)) continue;
      if ((await kindOf(ancestor)) === 'directory') {
        reboundKeys.add(key);
        reboundAncestors.push(ancestor);
      }
    }
  }
  const keptMounts = unique([...areas, ...moduleGitDirectories, ...reboundAncestors, ...writeBlockedMissing, ...readAllowed, ...exempt]);
  const readMasks = await existingCanonical(await denialMasks(userDenies.filter(({ entry }) => entry.access === 'read'), inspector, keptMounts, flavour, signal));

  const outwardLinks: string[] = [];
  for (const link of walk.links) {
    const kind = await ask(() => port.kindOf(link));
    const target = kind === 'file' || kind === 'directory' ? await realpath(link) : undefined;
    if (target === undefined || ![...areas, ...exempt].some((location) => atOrBelow(flavour, target, location))) outwardLinks.push(link);
  }

  const facts: MxcFacts = {
    readRoots: sortedUnique(flavour, readRoots),
    areas: sortedUnique(flavour, areas),
    exempt: sortedUnique(flavour, exempt),
    writeProtected: sortedUnique(flavour, writeProtected),
    writeBlockedMissing: sortedUnique(flavour, writeBlockedMissing),
    moduleGitDirectories: sortedUnique(flavour, moduleGitDirectories),
    readDenied: sortedUnique(flavour, await existingCanonical(readDenied)),
    readReopened: sortedUnique(flavour, await existingCanonical(readAllowed)),
    readMasks: sortedUnique(flavour, readMasks),
    outwardLinks: sortedUnique(flavour, outwardLinks),
    network,
  };

  const accessAt = accessEvaluatorOf(facts, flavour);
  for (const target of options.protectedAreas) {
    const kind = await ask(() => port.kindOf(target));
    if (kind !== 'file' && kind !== 'directory') continue;
    const resolved = await realpath(target);
    if (accessAt(resolved) !== 'read-only') {
      throw new SandboxPolicyError('mxc_paths_conflict', `the Windows sandbox (MXC) would not keep the protected folder ${resolved} read-only under this policy, so the command was not started`, { path: resolved });
    }
  }
  return facts;
}

export async function planMxc(policy: SandboxPolicy, options: MxcPlanOptions, signal: AbortSignal, rawPort: MxcFilesystemPort, flavour: PathFlavour): Promise<MxcPlan> {
  const port = memoizedMxcPort(rawPort, flavour);
  const facts = await mxcFactsOf(policy, options, signal, port, flavour);
  const rules = mxcRulesOf(facts, flavour);
  const pins = await mxcPinsOf(facts, rules, port, flavour);
  return { readwritePaths: rules.readwritePaths, readonlyPaths: rules.readonlyPaths, deniedPaths: rules.deniedPaths, pins, network: facts.network };
}
