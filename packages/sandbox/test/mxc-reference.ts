import fs from 'node:fs';
import path from 'node:path';
import { isPathBelow, isSamePath } from '@momonga/foundation';
import type { PathFlavour } from '@momonga/foundation';

export type LayoutAccess = 'read-write' | 'read-only' | 'hidden' | 'blocked-missing';

export type MxcEffect = 'read-write' | 'read-only' | 'denied' | 'unlisted';

export type OrderedMount = { readonly path: string; readonly access: LayoutAccess };

export type MxcRuleLists = { readonly readwritePaths: readonly string[]; readonly readonlyPaths: readonly string[]; readonly deniedPaths: readonly string[] };

export type Exists = (target: string) => boolean;

export const atOrBelow = (flavour: PathFlavour, candidate: string, ancestor: string): boolean => isSamePath(flavour, candidate, ancestor) || isPathBelow(flavour, candidate, ancestor);

export const lastCoveringAccess = (mounts: readonly OrderedMount[], target: string, flavour: PathFlavour): LayoutAccess | 'unlisted' => {
  let found: LayoutAccess | 'unlisted' = 'unlisted';
  for (const mount of mounts) if (atOrBelow(flavour, target, mount.path)) found = mount.access;
  return found;
};

export const effectOf = (access: LayoutAccess | 'unlisted'): MxcEffect => (access === 'hidden' || access === 'blocked-missing' ? 'denied' : access);

export type ModelFacts = {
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

export const factPathsOf = (facts: ModelFacts): string[] => [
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

const depthIn = (flavour: PathFlavour, target: string): number => path[flavour].resolve(target).split(/[\\/]/).filter((part) => part !== '').length;

type WriteRule = 'allow' | 'deny' | 'deny-missing';

const WRITE_RULE_STRENGTH: Readonly<Record<WriteRule, number>> = { allow: 0, 'deny-missing': 1, deny: 2 };

export const modelAccess = (facts: ModelFacts, target: string, flavour: PathFlavour): LayoutAccess | 'unlisted' => {
  const covers = (place: string): boolean => atOrBelow(flavour, target, place);
  const inExempt = facts.exempt.some(covers);
  const reopenedWithin = (denied: string): boolean =>
    [...facts.readReopened, ...facts.exempt].some((reopening) => atOrBelow(flavour, reopening, denied) && covers(reopening));
  const unreadable =
    facts.readDenied.some((denied) => covers(denied) && !reopenedWithin(denied)) || (!inExempt && facts.readMasks.some(covers)) || (!inExempt && facts.outwardLinks.some(covers));
  if (unreadable) return 'hidden';
  if (inExempt) return 'read-write';
  const candidates: Array<{ place: string; rule: WriteRule }> = [
    ...facts.areas.map((place) => ({ place, rule: 'allow' as const })),
    ...facts.moduleGitDirectories.map((place) => ({ place, rule: 'allow' as const })),
    ...facts.writeProtected.map((place) => ({ place, rule: 'deny' as const })),
    ...facts.writeBlockedMissing.map((place) => ({ place, rule: 'deny-missing' as const })),
  ].filter(({ place }) => covers(place));
  let nearest: { depth: number; rule: WriteRule } | undefined;
  for (const { place, rule } of candidates) {
    const depth = depthIn(flavour, place);
    if (nearest === undefined || depth > nearest.depth || (depth === nearest.depth && WRITE_RULE_STRENGTH[rule] > WRITE_RULE_STRENGTH[nearest.rule])) nearest = { depth, rule };
  }
  if (nearest?.rule === 'deny-missing') return 'blocked-missing';
  if (nearest?.rule === 'allow') return 'read-write';
  return facts.readRoots.some(covers) ? 'read-only' : 'unlisted';
};

const STRICTNESS: Readonly<Record<Exclude<MxcEffect, 'unlisted'>, number>> = { 'read-write': 0, 'read-only': 1, denied: 2 };

export const deepestRuleEffect = (rules: MxcRuleLists, target: string, exists: Exists, flavour: PathFlavour): MxcEffect => {
  const candidates: Array<{ path: string; effect: Exclude<MxcEffect, 'unlisted'> }> = [
    ...rules.readwritePaths.filter(exists).map((rule) => ({ path: rule, effect: 'read-write' as const })),
    ...rules.readonlyPaths.filter(exists).map((rule) => ({ path: rule, effect: 'read-only' as const })),
    ...rules.deniedPaths.filter((rule) => exists(rule) || exists(path[flavour].dirname(rule))).map((rule) => ({ path: rule, effect: 'denied' as const })),
  ].filter((rule) => atOrBelow(flavour, target, rule.path));
  let best: { depth: number; effect: Exclude<MxcEffect, 'unlisted'> } | undefined;
  for (const rule of candidates) {
    const depth = path[flavour].resolve(rule.path).split(/[\\/]/).filter((part) => part !== '').length;
    if (best === undefined || depth > best.depth || (depth === best.depth && STRICTNESS[rule.effect] > STRICTNESS[best.effect])) best = { depth, effect: rule.effect };
  }
  return best === undefined ? 'unlisted' : best.effect;
};

export type Disagreement = { path: string; expected: string; actual: string };

export const disagreementsOf = (probes: readonly string[], expected: (target: string) => string, actual: (target: string) => string): Disagreement[] =>
  probes.flatMap((probe) => {
    const left = expected(probe);
    const right = actual(probe);
    return left === right ? [] : [{ path: probe, expected: left, actual: right }];
  });

export const deniesWithoutParent = (rules: MxcRuleLists, exists: Exists, flavour: PathFlavour): string[] =>
  rules.deniedPaths.filter((rule) => !exists(rule) && !exists(path[flavour].dirname(rule)));

export const pathsInTwoLists = (rules: MxcRuleLists, flavour: PathFlavour): string[] => {
  const all = [...rules.readwritePaths, ...rules.readonlyPaths, ...rules.deniedPaths];
  return all.filter((candidate, index) => all.findIndex((other) => isSamePath(flavour, other, candidate)) !== index);
};

const PERMISSIVENESS: Readonly<Record<MxcEffect, number>> = { unlisted: 0, denied: 0, 'read-only': 1, 'read-write': 2 };

export type RenameBreach = { directory: string; path: string; place: 'moved' | 're-created'; expected: MxcEffect; actual: MxcEffect };

export type RenameInput = {
  directories: readonly string[];
  probes: readonly string[];
  rules: MxcRuleLists;
  exists: Exists;
  layoutAccess: (target: string) => LayoutAccess | 'unlisted';
  pins: readonly string[];
  flavour: PathFlavour;
};

export const RENAMED_NAME = 'renamed-by-the-sandbox';

export const renameableDirectoriesOf = ({ directories, rules, exists, flavour }: Pick<RenameInput, 'directories' | 'rules' | 'exists' | 'flavour'>): string[] =>
  directories.filter((directory) => {
    const parent = path[flavour].dirname(directory);
    return parent !== directory && deepestRuleEffect(rules, directory, exists, flavour) === 'read-write' && deepestRuleEffect(rules, parent, exists, flavour) === 'read-write';
  });

export const unpinnedRenameBreachesOf = (input: RenameInput): RenameBreach[] => {
  const { probes, rules, exists, layoutAccess, pins, flavour } = input;
  const paths = path[flavour];
  return renameableDirectoriesOf(input).flatMap((directory) => {
    if (pins.some((pin) => atOrBelow(flavour, pin, directory))) return [];
    const renamed = paths.join(paths.dirname(directory), RENAMED_NAME);
    const existsAfter: Exists = (target) => exists(target) && !atOrBelow(flavour, target, directory);
    return probes
      .filter((probe) => atOrBelow(flavour, probe, directory))
      .flatMap((probe): RenameBreach[] => {
        const expected = effectOf(layoutAccess(probe));
        const moved = deepestRuleEffect(rules, paths.join(renamed, paths.relative(directory, probe)), existsAfter, flavour);
        const recreated = deepestRuleEffect(rules, probe, existsAfter, flavour);
        return [
          ...(PERMISSIVENESS[moved] > PERMISSIVENESS[expected] ? [{ directory, path: probe, place: 'moved' as const, expected, actual: moved }] : []),
          ...(PERMISSIVENESS[recreated] > PERMISSIVENESS[expected] ? [{ directory, path: probe, place: 're-created' as const, expected, actual: recreated }] : []),
        ];
      });
  });
};

export type BubblewrapArgs = { readonly args: readonly string[]; readonly placeholders: readonly string[] };

const NO_VALUE_FLAGS: ReadonlySet<string> = new Set(['--unshare-pid', '--unshare-ipc', '--unshare-net', '--die-with-parent']);

const SYSTEMD_RESOLVE_DIRECTORY = '/run/systemd/resolve';

export const bubblewrapMountsOf = ({ args, placeholders }: BubblewrapArgs): OrderedMount[] => {
  const mounts: OrderedMount[] = [];
  let inBase = true;
  let index = 0;
  const take = (count: number): string[] => {
    const values = args.slice(index + 1, index + 1 + count);
    if (values.length !== count) throw new Error(`bubblewrap argument ${args[index] ?? ''} at ${index} lacks its values`);
    index += count + 1;
    return [...values];
  };
  while (index < args.length) {
    const flag = args[index] as string;
    if (NO_VALUE_FLAGS.has(flag)) {
      index += 1;
      continue;
    }
    if (flag === '--remount-ro' || flag === '--chdir') {
      take(1);
      continue;
    }
    if (flag === '--dev' || flag === '--proc') {
      const [target] = take(1);
      if (!inBase) throw new Error(`bubblewrap argument ${flag} ${target ?? ''} outside the base mounts`);
      continue;
    }
    if (flag === '--tmpfs') {
      const [target] = take(1) as [string];
      if (inBase && target === '/run') continue;
      inBase = false;
      mounts.push({ path: target, access: 'hidden' });
      continue;
    }
    if (flag === '--bind') {
      const [source, target] = take(2) as [string, string];
      if (source !== target) throw new Error(`bubblewrap binds ${source} onto another path ${target}`);
      inBase = false;
      mounts.push({ path: target, access: 'read-write' });
      continue;
    }
    if (flag === '--ro-bind') {
      const [source, target] = take(2) as [string, string];
      if (source === '/' && target === '/' && mounts.length === 0) {
        mounts.push({ path: '/', access: 'read-only' });
        continue;
      }
      if (inBase && source === SYSTEMD_RESOLVE_DIRECTORY && target === SYSTEMD_RESOLVE_DIRECTORY) continue;
      inBase = false;
      if (source === '/dev/null') {
        mounts.push({ path: target, access: 'hidden' });
        continue;
      }
      if (source !== target) throw new Error(`bubblewrap binds ${source} onto another path ${target}`);
      mounts.push({ path: target, access: placeholders.includes(target) ? 'blocked-missing' : 'read-only' });
      continue;
    }
    throw new Error(`bubblewrap argument ${flag} at ${index} is not understood by the comparison`);
  }
  return mounts;
};

export const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
};

export const MISSING_NAMES = ['missing-one', 'Missing-Two'] as const;

export const BELOW_NAME = 'below-name';

export const resolvedSpelling = (target: string): string => {
  const rest: string[] = [];
  for (let current = target; ; current = path.dirname(current)) {
    try {
      return path.join(fs.realpathSync(current), ...rest.reverse());
    } catch {
      if (current === path.dirname(current)) return target;
      rest.push(path.basename(current));
    }
  }
};

export type ProbeSet = { probes: string[]; directories: string[]; exists: Exists };

export const realTreeProbes = (bases: readonly string[], extra: readonly string[]): ProbeSet => {
  const entries: string[] = [];
  const directories: string[] = [];
  const visit = (target: string): void => {
    entries.push(target);
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory()) return;
    directories.push(target);
    for (const name of fs.readdirSync(target).sort()) visit(path.join(target, name));
  };
  const ancestors: string[] = [];
  for (const base of bases) {
    for (let parent = path.dirname(base); ; parent = path.dirname(parent)) {
      ancestors.push(parent);
      if (parent === path.dirname(parent)) break;
    }
    visit(base);
  }
  const exists: Exists = (target) => {
    try {
      fs.lstatSync(target);
      return true;
    } catch {
      return false;
    }
  };
  const probes = [
    ...ancestors,
    ...entries,
    ...directories.flatMap((directory) => MISSING_NAMES.map((name) => path.join(directory, name))),
    ...extra.flatMap((target) => (exists(target) && !fs.lstatSync(target).isDirectory() ? [target] : [target, path.join(target, BELOW_NAME)])),
  ];
  return { probes: [...new Set(probes)], directories, exists };
};
