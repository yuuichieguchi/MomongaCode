import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET, isPathBelow, isSamePath } from '@momonga/foundation';
import type { PathFlavour } from '@momonga/foundation';
import { NEVER_CANCELLED, testKernelLock, withTempDir } from '@momonga/testkit';
import { SandboxPolicyError, nodeFilesystemPort, planBubblewrap } from '@momonga/sandbox';
import type { SandboxPolicy } from '@momonga/sandbox';
import { MXC_PATH_CEILING, intendedAccess, mxcAccessAt, mxcFactsOf, mxcPinsOf, mxcRulesOf, planMxc, renameableFromInside } from '../src/mxc-plan.ts';
import { FIXTURES, TMP_FOLDER_RULE_FIXTURES, TMP_INSIDE_AREA_OPTIONS, TMP_INSIDE_AREA_POLICY, TMP_INSIDE_AREA_TREE, WIN32_ONLY_FIXTURES, fakeTreeEntriesOf, posixFixture, windowsFixture } from './mxc-fixtures.ts';
import type { Fixture, LinuxDeviation, WindowsFixture } from './mxc-fixtures.ts';
import {
  BELOW_NAME,
  MISSING_NAMES,
  atOrBelow,
  bubblewrapMountsOf,
  deepestRuleEffect,
  deniesWithoutParent,
  disagreementsOf,
  effectOf,
  factPathsOf,
  lastCoveringAccess,
  modelAccess,
  pathsInTwoLists,
  realTreeProbes,
  renameableDirectoriesOf,
  resolvedSpelling,
  seededRandom,
  unpinnedRenameBreachesOf,
} from './mxc-reference.ts';
import type { Disagreement, Exists, LayoutAccess, ModelFacts, MxcEffect, MxcRuleLists, OrderedMount } from './mxc-reference.ts';
import { NATIVE_WINDOWS_PATH } from './windows-fake-filesystem.ts';

const rulesOfFacts = mxcRulesOf;

const pinsOfFacts = mxcPinsOf;

type DeviationCheck = { unexplained: Disagreement[]; declared: Array<{ at: string; bubblewrap: string; model: string }>; unused: string[] };

const deviationCheckOf = (
  probes: readonly string[],
  bubblewrap: (target: string) => string,
  model: (target: string) => string,
  deviations: ReadonlyArray<Omit<LinuxDeviation, 'at'> & { at: string }>,
  isRegularFile: (target: string) => boolean,
): DeviationCheck => {
  const disagreements = disagreementsOf(probes, bubblewrap, model);
  const covers = (deviation: Omit<LinuxDeviation, 'at'> & { at: string }, target: string): boolean =>
    deviation.kind === 'L3' ? atOrBelow('posix', target, deviation.at) : target === deviation.at || (!isRegularFile(deviation.at) && atOrBelow('posix', target, deviation.at));
  const explainedBy = (disagreement: Disagreement) =>
    deviations.find((deviation) => covers(deviation, disagreement.path) && deviation.bubblewrap === disagreement.expected && deviation.model === disagreement.actual);
  return {
    unexplained: disagreements.filter((disagreement) => explainedBy(disagreement) === undefined),
    declared: deviations.map((deviation) => ({ at: deviation.at, bubblewrap: bubblewrap(deviation.at), model: model(deviation.at) })),
    unused: deviations.filter((deviation) => !disagreements.some((disagreement) => explainedBy(disagreement) === deviation)).map((deviation) => deviation.at),
  };
};

const win = path.win32;

const LAYOUT_ACCESSES: readonly LayoutAccess[] = ['read-write', 'read-only', 'hidden', 'blocked-missing'];

const windowsProbes = (fixture: WindowsFixture, extra: readonly string[]): { probes: string[]; directories: string[]; exists: Exists } => {
  const entries = fakeTreeEntriesOf(fixture.layout);
  const known = new Set(entries.map((entry) => win.normalize(entry.path).toLowerCase()));
  const exists: Exists = (target) => known.has(win.normalize(target).toLowerCase());
  const directories = entries.filter((entry) => entry.kind === 'directory').map((entry) => entry.path);
  const spelled = [
    ...entries.map((entry) => entry.path),
    ...directories.flatMap((directory) => MISSING_NAMES.map((name) => win.join(directory, name))),
    ...extra.flatMap((target) => [target, win.join(target, BELOW_NAME)]),
  ];
  return { probes: [...new Set([...spelled, ...spelled.map((probe) => probe.toUpperCase())])], directories, exists };
};

const rulePathsOf = (rules: MxcRuleLists): string[] => [...rules.readwritePaths, ...rules.readonlyPaths, ...rules.deniedPaths];

const windowsFactsOf = async (fixture: WindowsFixture): Promise<ModelFacts> => mxcFactsOf(fixture.policy, fixture.options, NEVER_CANCELLED, fixture.filesystem, 'win32');

const ORACLE_FIXTURES: readonly Fixture[] = [...FIXTURES, ...WIN32_ONLY_FIXTURES];

describe('the oracle: MXC evaluates the emitted rules exactly as the model says, at every path', () => {
  it.each(ORACLE_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s', async (_name, fixture) => {
    const translated = await windowsFixture(fixture);
    const facts = await windowsFactsOf(translated);
    const rules = rulesOfFacts(facts, 'win32');
    const { probes, exists } = windowsProbes(translated, [...factPathsOf(facts), ...rulePathsOf(rules)]);

    expect(pathsInTwoLists(rules, 'win32')).toEqual([]);
    expect([...rules.readwritePaths, ...rules.readonlyPaths].filter((grant) => !exists(grant))).toEqual([]);
    expect(deniesWithoutParent(rules, exists, 'win32')).toEqual([]);
    expect(disagreementsOf(probes, (probe) => modelAccess(facts, probe, 'win32'), (probe) => intendedAccess(facts, probe, 'win32'))).toEqual([]);
    expect(
      disagreementsOf(
        probes,
        (probe) => effectOf(modelAccess(facts, probe, 'win32')),
        (probe) => deepestRuleEffect(rules, probe, exists, 'win32'),
      ),
    ).toEqual([]);
    expect(disagreementsOf(probes, (probe) => deepestRuleEffect(rules, probe, exists, 'win32'), (probe) => mxcAccessAt(rules, probe, exists, 'win32'))).toEqual([]);

    const plan = await planMxc(translated.policy, translated.options, NEVER_CANCELLED, translated.filesystem, 'win32');
    const sorted = (values: readonly string[]): string[] => [...values].sort();
    expect({ readwritePaths: plan.readwritePaths, readonlyPaths: plan.readonlyPaths, deniedPaths: plan.deniedPaths }).toEqual({
      readwritePaths: sorted(rules.readwritePaths),
      readonlyPaths: sorted(rules.readonlyPaths),
      deniedPaths: sorted(rules.deniedPaths),
    });
  });
});

const bubblewrapOptionsOf = (options: { tmpDir?: string; scratchDir?: string }) => ({
  ...(options.tmpDir === undefined ? {} : { tmpDir: options.tmpDir }),
  ...(options.scratchDir === undefined ? {} : { scratchDir: options.scratchDir }),
});

const deviationsOf = (fixture: Fixture): readonly LinuxDeviation[] | undefined =>
  fixture.bubblewrap === true ? [] : 'deviations' in fixture.bubblewrap ? fixture.bubblewrap.deviations : undefined;

const COMPARED_FIXTURES = FIXTURES.filter((fixture) => deviationsOf(fixture) !== undefined);

describe('the model against bubblewrap: equal at every probe of a real tree, except the declared Linux deviations', () => {
  it('compares more than a handful of fixtures and every deviation L1 to L3', () => {
    expect(COMPARED_FIXTURES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(COMPARED_FIXTURES.flatMap((fixture) => (deviationsOf(fixture) ?? []).map((deviation) => deviation.kind)))).toEqual(new Set(['L1', 'L2', 'L3']));
  });

  it.for(COMPARED_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s', async ([, fixture], context) => {
    const base = fs.realpathSync(withTempDir(context));
    const translated = await posixFixture(fixture, base);
    const port = nodeFilesystemPort(testKernelLock());
    const mountsAsSpelled = bubblewrapMountsOf(await planBubblewrap(translated.policy, bubblewrapOptionsOf(translated.options), NEVER_CANCELLED, port));
    const mounts = mountsAsSpelled.map((mount) => ({ ...mount, path: mount.path === '/' ? '/' : resolvedSpelling(mount.path) }));
    const facts = await mxcFactsOf(translated.policy, translated.options, NEVER_CANCELLED, port, 'posix');
    const deviations = (deviationsOf(fixture) ?? []).map((deviation) => ({ ...deviation, at: translated.to(deviation.at) }));
    const { probes } = realTreeProbes([base], [...mountsAsSpelled.map((mount) => mount.path), ...factPathsOf(facts), ...deviations.map((deviation) => deviation.at)]);

    expect(disagreementsOf(probes, (probe) => modelAccess(facts, probe, 'posix'), (probe) => intendedAccess(facts, probe, 'posix'))).toEqual([]);
    expect(
      deviationCheckOf(
        probes,
        (probe) => lastCoveringAccess(mounts, resolvedSpelling(probe), 'posix'),
        (probe) => modelAccess(facts, resolvedSpelling(probe), 'posix'),
        deviations,
        (target) => fs.existsSync(target) && fs.lstatSync(target).isFile(),
      ),
    ).toEqual({ unexplained: [], declared: deviations.map(({ at, bubblewrap, model }) => ({ at, bubblewrap, model })), unused: [] });
  });

  it.for(FIXTURES.filter((fixture) => fixture.bubblewrap !== true && 'throwsRaw' in fixture.bubblewrap).map((fixture) => [fixture.name, fixture] as const))(
    'L4: bubblewrap throws a raw error and the model adds nothing: %s',
    async ([, fixture], context) => {
      const base = fs.realpathSync(withTempDir(context));
      const translated = await posixFixture(fixture, base);
      const port = nodeFilesystemPort(testKernelLock());
      const raw = await refusalOf(() => planBubblewrap(translated.policy, bubblewrapOptionsOf(translated.options), NEVER_CANCELLED, port));
      expect(raw).toBeInstanceOf(Error);
      expect(raw).not.toBeInstanceOf(SandboxPolicyError);
      const facts = await mxcFactsOf(translated.policy, translated.options, NEVER_CANCELLED, port, 'posix');
      expect(modelAccess(facts, translated.to('/ws/blob/x'), 'posix')).toBe('read-write');
      expect(intendedAccess(facts, translated.to('/ws/blob'), 'posix')).toBe('read-write');
      expect(rulesOfFacts(facts, 'posix')).toEqual({ readwritePaths: [translated.to('/ws')], readonlyPaths: ['/'], deniedPaths: [] });
    },
  );
});

describe('the pins: no renameable directory without a pin can defeat a rule', () => {
  it.each(ORACLE_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('%s', async (_name, fixture) => {
    const translated = await windowsFixture(fixture);
    const facts = await windowsFactsOf(translated);
    const rules = rulesOfFacts(facts, 'win32');
    const { probes, directories, exists } = windowsProbes(translated, [...factPathsOf(facts), ...rulePathsOf(rules)]);
    const plan = await planMxc(translated.policy, translated.options, NEVER_CANCELLED, translated.filesystem, 'win32');
    const pins = await pinsOfFacts(facts, rules, translated.filesystem, 'win32');

    expect(plan.pins).toEqual(pins);
    expect(pins).toEqual([...new Set(pins)].sort());
    expect(unpinnedRenameBreachesOf({ directories, probes, rules, exists, layoutAccess: (probe) => intendedAccess(facts, probe, 'win32'), pins, flavour: 'win32' })).toEqual([]);
  });
});

const EMPTY_FACTS: ModelFacts = {
  readRoots: [],
  areas: [],
  exempt: [],
  writeProtected: [],
  writeBlockedMissing: [],
  moduleGitDirectories: [],
  readDenied: [],
  readReopened: [],
  readMasks: [],
  outwardLinks: [],
  network: 'deny',
};

const TABLE_FACTS: ModelFacts = {
  ...EMPTY_FACTS,
  readRoots: ['C:\\'],
  areas: ['C:\\ws', 'C:\\ws\\both'],
  exempt: ['C:\\home\\tmp\\s', 'C:\\scratch', 'C:\\ws\\locked\\tmp'],
  writeProtected: ['C:\\ws\\.git\\config', 'C:\\ws\\.git\\modules', 'C:\\ws\\.git\\modules\\lib\\config', 'C:\\ws\\locked', 'C:\\ws\\both'],
  writeBlockedMissing: ['C:\\ws\\.envrc'],
  moduleGitDirectories: ['C:\\ws\\.git\\modules\\lib'],
  readDenied: ['C:\\home', 'C:\\secrets'],
  readReopened: ['C:\\secrets\\ok', 'C:\\ws\\docs\\pub'],
  readMasks: ['C:\\ws\\a.env', 'C:\\secrets\\ok\\b.env', 'C:\\ws\\docs', 'C:\\home\\tmp\\s\\c.env'],
  outwardLinks: ['C:\\ws\\out', 'C:\\home\\tmp\\s\\out', 'C:\\scratch\\lnk'],
};

const MODEL_TABLE: ReadonlyArray<readonly [string, string, LayoutAccess | 'unlisted']> = [
  ['read root, nothing else', 'C:\\x', 'read-only'],
  ['outside every read root', 'D:\\x', 'unlisted'],
  ['area', 'C:\\ws\\f', 'read-write'],
  ['protected entry inside the area', 'C:\\ws\\.git\\config', 'read-only'],
  ['inside a read-only module anchor', 'C:\\ws\\.git\\modules\\x', 'read-only'],
  ['module git directory inside the anchor', 'C:\\ws\\.git\\modules\\lib\\HEAD', 'read-write'],
  ['config of the module git directory', 'C:\\ws\\.git\\modules\\lib\\config', 'read-only'],
  ['deny-missing name', 'C:\\ws\\.envrc', 'blocked-missing'],
  ['below a deny-missing name', 'C:\\ws\\.envrc\\x', 'blocked-missing'],
  ['R1 without a re-opening path', 'C:\\home\\k', 'hidden'],
  ['R1 re-opened by a read-allowed path: readable, not writable', 'C:\\secrets\\ok\\f', 'read-only'],
  ['R1 re-opened by tmp, which is writable', 'C:\\home\\tmp\\s\\f', 'read-write'],
  ['R2', 'C:\\ws\\a.env', 'hidden'],
  ['R2 not undone by a read-allowed folder above it', 'C:\\secrets\\ok\\b.env', 'hidden'],
  ['R2 not undone by a read-allowed folder below it', 'C:\\ws\\docs\\pub\\f', 'hidden'],
  ['R2 exempt under tmp', 'C:\\home\\tmp\\s\\c.env', 'read-write'],
  ['R3 outward link', 'C:\\ws\\out\\f', 'hidden'],
  ['R3 exempt under tmp: a link inside the session tmp folder is left alone, tmp stays writable', 'C:\\home\\tmp\\s\\out\\f', 'read-write'],
  ['R3 exempt under scratch: an outward-link fact inside the scratch folder still reads read-write', 'C:\\scratch\\lnk\\f', 'read-write'],
  ['same-path tie: an area that is also write-protected is read-only', 'C:\\ws\\both\\f', 'read-only'],
  ['write-protected folder', 'C:\\ws\\locked\\f', 'read-only'],
  ['tmp below a write-protected folder is writable', 'C:\\ws\\locked\\tmp\\f', 'read-write'],
  ['scratch outside every area is writable', 'C:\\scratch\\f', 'read-write'],
];

describe('the model: intendedAccess, one row per clause', () => {
  it.each(MODEL_TABLE)('the reference: %s (%s)', (_clause, target, expected) => {
    expect(modelAccess(TABLE_FACTS, target, 'win32')).toBe(expected);
  });

  it.each(MODEL_TABLE)('intendedAccess: %s (%s)', (_clause, target, expected) => {
    expect(intendedAccess(TABLE_FACTS, target, 'win32')).toBe(expected);
  });
});

describe('the rule generator alone, on random facts', () => {
  const NAMES = ['a', 'b', 'c'];

  const randomCase = (next: () => number, flavour: PathFlavour) => {
    const paths = path[flavour];
    const root = flavour === 'win32' ? 'C:\\' : '/';
    const top = paths.join(root, 'r');
    const tree = new Set<string>([root, top]);
    const directories = [top];
    const nodeCount = 1 + Math.floor(next() * 10);
    for (let index = 0; index < nodeCount; index += 1) {
      const parent = directories[Math.floor(next() * directories.length)] as string;
      const child = paths.join(parent, NAMES[Math.floor(next() * NAMES.length)] as string);
      if (tree.has(child)) continue;
      tree.add(child);
      if (next() < 0.7) directories.push(child);
    }
    const existing = [...tree].filter((entry) => entry !== root);
    const missing = directories.map((directory) => paths.join(directory, 'gone'));
    const exists: Exists = (target) => [...tree].some((entry) => (flavour === 'win32' ? entry.toLowerCase() === win.normalize(target).toLowerCase() : entry === target));
    const some = (chance: number, pool: readonly string[]): string[] => pool.filter(() => next() < chance);
    const facts: ModelFacts = {
      ...EMPTY_FACTS,
      readRoots: next() < 0.8 ? [root] : [],
      areas: some(0.25, existing),
      exempt: some(0.08, existing),
      writeProtected: some(0.2, existing),
      writeBlockedMissing: some(0.3, missing),
      moduleGitDirectories: some(0.1, existing),
      readDenied: some(0.12, existing),
      readReopened: some(0.12, existing),
      readMasks: some(0.1, existing),
      outwardLinks: some(0.05, existing),
    };
    const probes = [...new Set([...tree, ...missing, ...directories.flatMap((directory) => MISSING_NAMES.map((name) => paths.join(directory, name)))])];
    const allProbes = flavour === 'win32' ? [...probes, ...probes.map((probe) => probe.toUpperCase())] : probes;
    const unlistedBelowAGrant = probes.filter(
      (probe) =>
        modelAccess(facts, probe, flavour) === 'unlisted' &&
        probes.some((above) => isPathBelow(flavour, probe, above) && modelAccess(facts, above, flavour) !== 'unlisted'),
    );
    return { facts, probes: allProbes, exists, expressible: unlistedBelowAGrant.length === 0 };
  };

  const MINIMUM_COMPARED_ROUNDS = 300;

  it.each(['posix', 'win32'] as const)('emits rules that MXC evaluates as the model, for 400 seeded facts (%s)', (flavour) => {
    const next = seededRandom(flavour === 'posix' ? 20261123 : 20261124);
    let compared = 0;
    let withoutReadRoots = 0;
    for (let round = 0; round < 400; round += 1) {
      const { facts, probes, exists, expressible } = randomCase(next, flavour);
      if (!expressible) continue;
      compared += 1;
      if (facts.readRoots.length === 0) withoutReadRoots += 1;
      const rules = rulesOfFacts(facts, flavour);
      const found = {
        round,
        facts,
        inTwoLists: pathsInTwoLists(rules, flavour),
        grantsOnMissing: [...rules.readwritePaths, ...rules.readonlyPaths].filter((grant) => !exists(grant)),
        deniesWithoutParent: deniesWithoutParent(rules, exists, flavour),
        disagreements: disagreementsOf(
          probes,
          (probe) => effectOf(modelAccess(facts, probe, flavour)),
          (probe) => deepestRuleEffect(rules, probe, exists, flavour),
        ),
      };
      expect(found).toEqual({ round, facts, inTwoLists: [], grantsOnMissing: [], deniesWithoutParent: [], disagreements: [] });
    }
    expect(compared).toBeGreaterThanOrEqual(MINIMUM_COMPARED_ROUNDS);
    expect(withoutReadRoots).toBeGreaterThan(0);
  });

  it.each(['posix', 'win32'] as const)('refuses with a plain Error the seeded facts that want unlisted below a grant, which MXC cannot express (%s)', (flavour) => {
    const next = seededRandom(flavour === 'posix' ? 20261123 : 20261124);
    const refused: number[] = [];
    for (let round = 0; round < 400; round += 1) {
      const { facts, expressible } = randomCase(next, flavour);
      if (expressible) continue;
      refused.push(round);
      let thrown: unknown;
      try {
        rulesOfFacts(facts, flavour);
      } catch (error) {
        thrown = error;
      }
      expect({ round, thrown: thrown instanceof Error, policyError: thrown instanceof SandboxPolicyError }).toEqual({ round, thrown: true, policyError: false });
    }
    expect(refused).toContain(flavour === 'posix' ? 9 : 19);
  });

  it.each(['posix', 'win32'] as const)('has evaluators that agree with the references on 400 seeded facts (%s)', (flavour) => {
    const next = seededRandom(flavour === 'posix' ? 7 : 8);
    for (let round = 0; round < 400; round += 1) {
      const { facts, probes, exists, expressible } = randomCase(next, flavour);
      expect({ round, found: disagreementsOf(probes, (probe) => modelAccess(facts, probe, flavour), (probe) => intendedAccess(facts, probe, flavour)) }).toEqual({ round, found: [] });
      if (!expressible) continue;
      const rules = rulesOfFacts(facts, flavour);
      expect({ round, found: disagreementsOf(probes, (probe) => deepestRuleEffect(rules, probe, exists, flavour), (probe) => mxcAccessAt(rules, probe, exists, flavour)) }).toEqual({ round, found: [] });
    }
  });

  it('emits a rule only where the access changes', () => {
    const facts: ModelFacts = {
      ...EMPTY_FACTS,
      readRoots: ['C:\\'],
      areas: ['C:\\ws', 'C:\\ws\\sub'],
      writeProtected: ['C:\\ws\\.git\\config'],
      readDenied: ['C:\\secrets', 'C:\\secrets\\inner'],
    };
    const rules = rulesOfFacts(facts, 'win32');
    expect({ readwritePaths: [...rules.readwritePaths].sort(), readonlyPaths: [...rules.readonlyPaths].sort(), deniedPaths: [...rules.deniedPaths].sort() }).toEqual({
      readwritePaths: ['C:\\ws'],
      readonlyPaths: ['C:\\', 'C:\\ws\\.git\\config'],
      deniedPaths: ['C:\\secrets'],
    });
  });
});

describe('the evaluators on hand-computed cases', () => {
  const MOUNTS: OrderedMount[] = [
    { path: 'C:\\', access: 'read-only' },
    { path: 'C:\\ws', access: 'read-write' },
    { path: 'C:\\ws\\.git\\config', access: 'read-only' },
    { path: 'C:\\home', access: 'hidden' },
    { path: 'C:\\ws', access: 'read-only' },
    { path: 'C:\\ws\\tmp', access: 'read-write' },
  ];
  const LAST_COVERING: ReadonlyArray<readonly [string, LayoutAccess | 'unlisted']> = [
    ['C:\\x', 'read-only'],
    ['C:\\ws\\a', 'read-only'],
    ['c:\\WS\\TMP\\f', 'read-write'],
    ['C:\\ws\\.git\\config', 'read-only'],
    ['C:\\home\\k', 'hidden'],
    ['D:\\data', 'unlisted'],
  ];
  const RULES: MxcRuleLists = { readwritePaths: ['C:\\ws', 'C:\\ws\\gone'], readonlyPaths: ['C:\\', 'C:\\ws\\.git\\config'], deniedPaths: ['C:\\ws\\.git', 'C:\\ws\\missing'] };
  const EXISTING = new Set(['c:\\', 'c:\\ws', 'c:\\ws\\.git', 'c:\\ws\\.git\\config']);
  const exists: Exists = (target) => EXISTING.has(target.toLowerCase());
  const DEEPEST: ReadonlyArray<readonly [string, MxcEffect]> = [
    ['C:\\x', 'read-only'],
    ['C:\\ws\\a', 'read-write'],
    ['C:\\ws\\.git\\HEAD', 'denied'],
    ['C:\\WS\\.GIT\\CONFIG', 'read-only'],
    ['C:\\ws\\gone\\x', 'read-write'],
    ['C:\\ws\\missing\\x', 'denied'],
    ['D:\\data', 'unlisted'],
  ];

  it.each(LAST_COVERING)('the reference: the last covering mount decides %s', (target, expected) => {
    expect(lastCoveringAccess(MOUNTS, target, 'win32')).toBe(expected);
  });

  it.each(DEEPEST)('the reference: the deepest covering rule decides %s, and a grant on a missing path is ignored', (target, expected) => {
    expect(deepestRuleEffect(RULES, target, exists, 'win32')).toBe(expected);
  });

  it.each(DEEPEST)('mxcAccessAt: the deepest covering rule decides %s, and a grant on a missing path is ignored', (target, expected) => {
    expect(mxcAccessAt(RULES, target, exists, 'win32')).toBe(expected);
  });
});

describe('the checkers detect what they are there to detect', () => {
  const LAYOUT: OrderedMount[] = [
    { path: 'C:\\', access: 'read-only' },
    { path: 'C:\\ws', access: 'read-write' },
    { path: 'C:\\ws\\private', access: 'hidden' },
    { path: 'C:\\ws\\a\\secret.txt', access: 'read-only' },
  ];
  const EXISTING = new Set(['c:\\', 'c:\\ws', 'c:\\ws\\private', 'c:\\ws\\private\\k.pem', 'c:\\ws\\a', 'c:\\ws\\a\\secret.txt']);
  const exists: Exists = (target) => EXISTING.has(target.toLowerCase());
  const PROBES = ['C:\\', 'C:\\ws', 'C:\\ws\\private', 'C:\\ws\\private\\k.pem', 'C:\\ws\\a', 'C:\\ws\\a\\secret.txt', 'C:\\ws\\a\\other'];
  const RULES: MxcRuleLists = { readwritePaths: ['C:\\ws'], readonlyPaths: ['C:\\', 'C:\\ws\\a\\secret.txt'], deniedPaths: ['C:\\ws\\private'] };
  const oracle = (rules: MxcRuleLists) =>
    disagreementsOf(
      PROBES,
      (probe) => effectOf(lastCoveringAccess(LAYOUT, probe, 'win32')),
      (probe) => deepestRuleEffect(rules, probe, exists, 'win32'),
    );

  it('the oracle accepts correct rules', () => {
    expect(oracle(RULES)).toEqual([]);
  });

  it('detects rules with one deny missing', () => {
    expect(oracle({ ...RULES, deniedPaths: [] })).toEqual([
      { path: 'C:\\ws\\private', expected: 'denied', actual: 'read-write' },
      { path: 'C:\\ws\\private\\k.pem', expected: 'denied', actual: 'read-write' },
    ]);
  });

  it('detects rules with a read-only rule on a missing path, which MXC drops', () => {
    expect(oracle({ ...RULES, readonlyPaths: ['C:\\', 'C:\\ws\\a\\other'] })).toEqual([{ path: 'C:\\ws\\a\\secret.txt', expected: 'read-only', actual: 'read-write' }]);
  });

  const DIRECTORIES = ['C:\\', 'C:\\ws', 'C:\\ws\\private', 'C:\\ws\\a'];
  const pinBreaches = (pins: readonly string[]) =>
    unpinnedRenameBreachesOf({ directories: DIRECTORIES, probes: PROBES, rules: RULES, exists, layoutAccess: (probe) => lastCoveringAccess(LAYOUT, probe, 'win32'), pins, flavour: 'win32' });

  it('the pin simulation finds exactly the renameable directories', () => {
    expect(renameableDirectoriesOf({ directories: DIRECTORIES, rules: RULES, exists, flavour: 'win32' })).toEqual(['C:\\ws\\a']);
  });

  it('the pin simulation accepts a plan that pins the protected file', () => {
    expect(pinBreaches(['C:\\ws\\a\\secret.txt'])).toEqual([]);
  });

  it('detects a plan without the pin that keeps a renameable folder in place', () => {
    expect(pinBreaches([])).toEqual([
      { directory: 'C:\\ws\\a', path: 'C:\\ws\\a\\secret.txt', place: 'moved', expected: 'read-only', actual: 'read-write' },
      { directory: 'C:\\ws\\a', path: 'C:\\ws\\a\\secret.txt', place: 're-created', expected: 'read-only', actual: 'read-write' },
    ]);
  });

  it('detects a pin that lies outside the renameable folder', () => {
    expect(pinBreaches(['C:\\ws\\private'])).toHaveLength(2);
  });

  it('reads bubblewrap arguments as ordered mounts and refuses an argument it does not know', () => {
    const args = [
      ...['--unshare-pid', '--unshare-ipc', '--unshare-net', '--die-with-parent'],
      ...['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/run'],
      ...['--bind', '/w', '/w', '--bind', '/w/.git', '/w/.git'],
      ...['--ro-bind', '/w/.git/config', '/w/.git/config', '--ro-bind', '/w/.envrc', '/w/.envrc'],
      ...['--tmpfs', '/h/.ssh', '--ro-bind', '/dev/null', '/h/.npmrc'],
      ...['--ro-bind', '/h/.ssh/ok', '/h/.ssh/ok', '--bind', '/h/tmp', '/h/tmp'],
      ...['--remount-ro', '/h/.ssh', '--chdir', '/w'],
    ];
    expect(bubblewrapMountsOf({ args, placeholders: ['/w/.envrc'] })).toEqual([
      { path: '/', access: 'read-only' },
      { path: '/w', access: 'read-write' },
      { path: '/w/.git', access: 'read-write' },
      { path: '/w/.git/config', access: 'read-only' },
      { path: '/w/.envrc', access: 'blocked-missing' },
      { path: '/h/.ssh', access: 'hidden' },
      { path: '/h/.npmrc', access: 'hidden' },
      { path: '/h/.ssh/ok', access: 'read-only' },
      { path: '/h/tmp', access: 'read-write' },
    ]);
    expect(() => bubblewrapMountsOf({ args: ['--ro-bind', '/', '/', '--overlay-src', '/x'], placeholders: [] })).toThrow(/not understood/);
    expect(bubblewrapMountsOf({ args: ['--ro-bind', '/', '/', '--bind', '/w', '/w', '--tmpfs', '/run'], placeholders: [] })).toContainEqual({ path: '/run', access: 'hidden' });
  });

  it('detects a layout with two mounts swapped against the real bubblewrap plan', async (context) => {
    const base = fs.realpathSync(withTempDir(context));
    const work = path.join(base, 'work');
    const secret = path.join(work, 'a', 'secret.txt');
    fs.mkdirSync(path.join(work, 'a'), { recursive: true });
    fs.writeFileSync(secret, '');
    const policy: SandboxPolicy = {
      writableRoots: [work],
      writeDenied: [secret],
      writeDeniedLiterals: [],
      readDenied: [],
      network: 'deny',
      fileRules: EMPTY_FILE_RULES,
      protectedSet: EMPTY_PROTECTED_SET,
    };
    const mounts = bubblewrapMountsOf(await planBubblewrap(policy, {}, NEVER_CANCELLED, nodeFilesystemPort(testKernelLock())));
    const probes = [base, work, path.join(work, 'a'), secret, path.join(work, 'a', 'other')];
    const compare = (layout: readonly OrderedMount[]) =>
      disagreementsOf(
        probes,
        (probe) => lastCoveringAccess(mounts, probe, 'posix'),
        (probe) => lastCoveringAccess(layout, probe, 'posix'),
      );
    const swapped = [...mounts];
    const workAt = swapped.findIndex((mount) => mount.path === work);
    const secretAt = swapped.findIndex((mount) => mount.path === secret);
    [swapped[workAt], swapped[secretAt]] = [swapped[secretAt] as OrderedMount, swapped[workAt] as OrderedMount];

    expect(compare(mounts)).toEqual([]);
    expect(compare(swapped)).toEqual([{ path: secret, expected: 'read-only', actual: 'read-write' }]);
  });

  it('detects a deny on a missing path whose parent is missing, which MXC does not enforce', () => {
    const rules: MxcRuleLists = { ...RULES, deniedPaths: ['C:\\ws\\private', 'C:\\ws\\gone\\deeper'] };
    expect(deniesWithoutParent(rules, exists, 'win32')).toEqual(['C:\\ws\\gone\\deeper']);
    expect(deepestRuleEffect(rules, 'C:\\ws\\gone\\deeper\\x', exists, 'win32')).toBe('read-write');
    expect(deepestRuleEffect({ ...RULES, deniedPaths: ['C:\\ws\\a\\gone'] }, 'C:\\ws\\a\\gone', exists, 'win32')).toBe('denied');
  });

  it('detects a wrong intended access against the model reference', () => {
    const wrong = (target: string): LayoutAccess | 'unlisted' => (target === 'C:\\secrets\\ok\\b.env' ? 'read-only' : modelAccess(TABLE_FACTS, target, 'win32'));
    expect(disagreementsOf(MODEL_TABLE.map(([, target]) => target), (target) => modelAccess(TABLE_FACTS, target, 'win32'), wrong)).toEqual([
      { path: 'C:\\secrets\\ok\\b.env', expected: 'hidden', actual: 'read-only' },
    ]);
  });

  it('detects a bubblewrap disagreement outside every declared deviation, and a declared deviation that does not occur', () => {
    const probes = ['/w/a', '/w/b', '/w/b/c'];
    const bubblewrap = (target: string): string => (target === '/w/a' ? 'read-write' : 'read-only');
    const model = (target: string): string => (target === '/w/a' ? 'read-only' : 'read-write');
    const declared = { kind: 'L1' as const, at: '/w/b', bubblewrap: 'read-only' as const, model: 'read-write' as const };
    const noFiles = (): boolean => false;
    expect(deviationCheckOf(probes, bubblewrap, model, [declared], noFiles)).toEqual({
      unexplained: [{ path: '/w/a', expected: 'read-write', actual: 'read-only' }],
      declared: [{ at: '/w/b', bubblewrap: 'read-only', model: 'read-write' }],
      unused: [],
    });
    expect(deviationCheckOf(probes, bubblewrap, bubblewrap, [declared], noFiles).unused).toEqual(['/w/b']);
  });

  it.each(['L1', 'L2'] as const)('detects an undeclared disagreement next to or below a declared %s file, which only the file itself explains', (kind) => {
    const probes = ['/w/f', '/w/f/below', '/w/g'];
    const bubblewrap = (): string => 'read-write';
    const model = (): string => 'read-only';
    const declared = { kind, at: '/w/f', bubblewrap: 'read-write' as const, model: 'read-only' as const };
    expect(deviationCheckOf(probes, bubblewrap, model, [declared], (target) => target === '/w/f').unexplained).toEqual([
      { path: '/w/f/below', expected: 'read-write', actual: 'read-only' },
      { path: '/w/g', expected: 'read-write', actual: 'read-only' },
    ]);
    expect(deviationCheckOf(probes, bubblewrap, model, [{ ...declared, kind: 'L3' }], (target) => target === '/w/f').unexplained).toEqual([{ path: '/w/g', expected: 'read-write', actual: 'read-only' }]);
  });
});

describe('renameableFromInside, the one assumption about renaming on Windows', () => {
  it.each(LAYOUT_ACCESSES.flatMap((access) => LAYOUT_ACCESSES.map((parent) => [access, parent] as const)))('a folder %s below a parent %s', (access, parent) => {
    expect(renameableFromInside(access, parent)).toBe(access === 'read-write' && parent === 'read-write');
  });
});

const refusalOf = async (run: () => Promise<unknown>): Promise<unknown> =>
  await run().then(
    () => undefined,
    (failure: unknown) => failure,
  );

const fixtureOf = (tree: Fixture['tree'], policy: Fixture['policy'] = {}, options: Fixture['options'] = {}): Fixture => ({ name: 'case', tree, policy, options, bubblewrap: { notCompared: 'a single case' } });

const planOf = async (fixture: Fixture) => {
  const translated = await windowsFixture(fixture);
  return { filesystem: translated.filesystem, plan: await planMxc(translated.policy, translated.options, NEVER_CANCELLED, translated.filesystem, 'win32') };
};

const factsFor = async (fixture: Fixture): Promise<ModelFacts> => windowsFactsOf(await windowsFixture(fixture));

const factsRefusalOf = async (fixture: Fixture): Promise<unknown> => {
  const translated = await windowsFixture(fixture);
  return refusalOf(() => mxcFactsOf(translated.policy, translated.options, NEVER_CANCELLED, translated.filesystem, 'win32'));
};

const REPO: Fixture['tree'] = {
  '/ws/.git/HEAD': 'file',
  '/ws/.git/objects/pack': 'directory',
  '/ws/.git/refs/heads': 'directory',
  '/ws/.git/hooks/pre-commit': 'file',
  '/ws/.git/config': 'file',
  '/ws/src/main.ts': 'file',
};

describe('pins: the exact cases', () => {
  it('pins the objects folder of the git directory instead of its protected entries', async () => {
    const { plan } = await planOf(fixtureOf({ ...REPO, '/ws/.git/sub/x': 'file' }, { writeDenied: ['/ws/.git/hooks', '/ws/.git/config', '/ws/.git/commondir'] }));
    expect(plan.readonlyPaths).toEqual(['C:\\', 'C:\\ws\\.git\\config', 'C:\\ws\\.git\\hooks']);
    expect(plan.deniedPaths).toEqual(['C:\\ws\\.git\\commondir']);
    expect(plan.pins).toEqual(['C:\\ws\\.git\\objects']);
  });

  it('pins the objects folder of a nested repository once', async () => {
    const { plan } = await planOf(
      fixtureOf({ '/ws/sub/.git/HEAD': 'file', '/ws/sub/.git/objects': 'directory', '/ws/sub/.git/refs': 'directory', '/ws/sub/.git/hooks': 'directory', '/ws/sub/.git/config': 'file' }, { protectedSet: { patterns: true } }),
    );
    expect(plan.pins).toEqual(['C:\\ws\\sub\\.git\\objects']);
  });

  it('pins nothing for protected targets directly below the area root', async () => {
    const { plan } = await planOf(fixtureOf({ '/ws/.envrc': 'file', '/ws/private/k.pem': 'file' }, { writeDenied: ['/ws/.envrc', '/ws/.git/hooks'], readDenied: ['/ws/private'] }));
    expect(plan.deniedPaths).toEqual(['C:\\ws\\.git', 'C:\\ws\\private']);
    expect(plan.readonlyPaths).toEqual(['C:\\', 'C:\\ws\\.envrc']);
    expect(plan.pins).toEqual([]);
  });

  it('pins a deep protected file itself and the parent of a deep missing one', async () => {
    const { plan } = await planOf(fixtureOf({ '/ws/a/b/secret.txt': 'file', '/ws/pkg/index.ts': 'file' }, { writeDenied: ['/ws/a/b/secret.txt', '/ws/pkg/.envrc'] }));
    expect(plan.pins).toEqual(['C:\\ws\\a\\b\\secret.txt', 'C:\\ws\\pkg']);
  });
});

describe('facts bubblewrap does not have', () => {
  it('accepts an existing product folder that the policy keeps read-only and skips a missing one', async () => {
    const facts = await factsFor(fixtureOf({ '/momonga/bin/m.exe': 'file' }, {}, { protectedAreas: ['/momonga/bin', '/momonga/missing'] }));
    expect(intendedAccess(facts, 'C:\\momonga\\bin\\m.exe', 'win32')).toBe('read-only');
  });

  it('records each outward or dead link of the area, leaves inward links alone, and neither walks nor records links in tmp or scratch', async () => {
    const fixture = await windowsFixture(
      fixtureOf(
        {
          '/ws/out': { link: '/other' },
          '/ws/in': { link: '/ws/src' },
          '/ws/dead': { link: '/nowhere' },
          '/ws/totmp': { link: '/tmp/s/x' },
          '/ws/src/main.ts': 'file',
          '/other/o.txt': 'file',
          '/tmp/s/out': { link: '/other' },
          '/tmp/s/self': { link: '/tmp/s/x' },
          '/tmp/s/x/y': 'file',
          '/scratch/out': { link: '/other' },
          '/scratch/d/e': 'file',
        },
        {},
        { tmpDir: '/tmp/s', scratchDir: '/scratch' },
      ),
    );
    const facts = await windowsFactsOf(fixture);
    expect(facts.outwardLinks).toEqual(['C:\\ws\\dead', 'C:\\ws\\out']);
    expect(['C:\\tmp\\s', 'C:\\tmp\\s\\x', 'C:\\scratch', 'C:\\scratch\\d'].map((directory) => [directory, fixture.filesystem.listingsOf(directory)])).toEqual([
      ['C:\\tmp\\s', 0],
      ['C:\\tmp\\s\\x', 0],
      ['C:\\scratch', 0],
      ['C:\\scratch\\d', 0],
    ]);
    expect(intendedAccess(facts, 'C:\\ws\\in', 'win32')).toBe('read-write');
    expect(intendedAccess(facts, 'C:\\ws\\totmp', 'win32')).toBe('read-write');
    expect(intendedAccess(facts, 'C:\\ws\\out\\o.txt', 'win32')).toBe('hidden');
    expect(intendedAccess(facts, 'C:\\tmp\\s\\out', 'win32')).toBe('read-write');
    expect(intendedAccess(facts, 'C:\\scratch\\out', 'win32')).toBe('read-write');
    const plan = await planMxc(fixture.policy, fixture.options, NEVER_CANCELLED, fixture.filesystem, 'win32');
    const tmpOrScratch = (entry: string): boolean => atOrBelow('win32', entry, 'C:\\tmp\\s') || atOrBelow('win32', entry, 'C:\\scratch');
    expect([...plan.deniedPaths, ...plan.readonlyPaths, ...plan.pins].filter(tmpOrScratch)).toEqual([]);
  });

  it('gathers each kind of fact as native canonical paths, skipping missing read-denied and read-allowed entries', async () => {
    const facts = await factsFor(
      fixtureOf(
        { '/secrets/ok/o': 'file', '/ws/.git/config': 'file', '/ws/a.env': 'file', '/tmp/s': 'directory' },
        { readDenied: ['/secrets', '/gone'], readAllowed: ['/secrets/ok', '/secrets/none'], writeDenied: ['/ws/.git/config', '/ws/pkg/.envrc'], rules: [{ specifier: '/*.env' }] },
        { tmpDir: '/tmp/s' },
      ),
    );
    expect(facts).toEqual({
      ...EMPTY_FACTS,
      readRoots: ['C:\\'],
      areas: ['C:\\ws'],
      exempt: ['C:\\tmp\\s'],
      writeProtected: ['C:\\ws\\.git\\config'],
      writeBlockedMissing: ['C:\\ws\\pkg'],
      readDenied: ['C:\\secrets'],
      readReopened: ['C:\\secrets\\ok'],
      readMasks: ['C:\\ws\\a.env'],
    });
  });
});

describe('refusals', () => {
  it('refuses named hosts, which MXC cannot limit traffic to, in the layout and in the plan', async () => {
    const fixture = fixtureOf({}, { network: { loopbackPort: 8080 } });
    for (const error of [await factsRefusalOf(fixture), await refusalOf(() => planOf(fixture))]) {
      expect(error).toBeInstanceOf(SandboxPolicyError);
      expect(error).toMatchObject({ code: 'named_hosts_unsupported' });
    }
  });

  it('carries deny and allow', async () => {
    expect((await factsFor(fixtureOf({}, { network: 'deny' }))).network).toBe('deny');
    expect((await planOf(fixtureOf({}, { network: 'allow' }))).plan.network).toBe('allow');
  });

  it('refuses a protected name inside an area that is a symbolic link, naming MXC', async () => {
    const error = await factsRefusalOf(fixtureOf({ '/ws/real/s.json': 'file', '/ws/.vscode': { link: '/ws/real' } }, { writeDeniedLiterals: ['/ws/.vscode'] }));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect(error).toMatchObject({ code: 'protected_link_not_pinnable', path: 'C:\\ws\\.vscode' });
    expect((error as Error).message).toContain('MXC');
    expect((error as Error).message).not.toContain('bubblewrap');
  });

  it('refuses a protected path it cannot inspect inside an area', async () => {
    const error = await factsRefusalOf(fixtureOf({ '/ws/locked': 'unreachable' }, { writeDenied: ['/ws/locked/x'] }));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect(error).toMatchObject({ code: 'protected_path_unreadable' });
  });

  it('treats a path it cannot inspect outside every area as absent', async () => {
    const facts = await factsFor(fixtureOf({ '/elsewhere/locked': 'unreachable' }, { writeDenied: ['/elsewhere/locked/x'] }));
    expect(facts).toEqual({ ...EMPTY_FACTS, readRoots: ['C:\\'], areas: ['C:\\ws'] });
  });

  it.each([
    ['inside the session tmp folder', {}, { tmpDir: '/tmp/s' }, '/tmp/s/bin'],
    ['inside the scratch folder', {}, { scratchDir: '/scratch' }, '/scratch/bin'],
    ['inside the area', {}, {}, '/ws/bin'],
    ['hidden by a read denial with no re-opening path', { readDenied: ['/apps'] }, {}, '/apps/momonga/bin'],
  ] as const)('refuses a product folder that the policy does not keep read-only: %s', async (_name, policy, options, area) => {
    const error = await factsRefusalOf(fixtureOf({ [`${area}/m.exe`]: 'file', '/tmp/s': 'directory', '/scratch': 'directory', '/apps/other': 'file' }, policy, { ...options, protectedAreas: [area] }));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect(error).toMatchObject({ code: 'mxc_paths_conflict' });
  });

  it('accepts a product folder below a read-denied folder that re-opens it', async () => {
    const facts = await factsFor(fixtureOf({ '/apps/momonga/bin/m.exe': 'file', '/apps/other': 'file' }, { readDenied: ['/apps'], readAllowed: ['/apps/momonga'] }, { protectedAreas: ['/apps/momonga/bin'] }));
    expect(intendedAccess(facts, 'C:\\apps\\momonga\\bin\\m.exe', 'win32')).toBe('read-only');
    expect(intendedAccess(facts, 'C:\\apps\\other', 'win32')).toBe('hidden');
  });

  it.each([
    ['writable root', { writableRoots: ['/gone'] }, {}],
    ['session tmp folder', {}, { tmpDir: '/tmp/gone' }],
    ['scratch folder', {}, { scratchDir: '/scratch/gone' }],
    ['read root', {}, { readRoots: ['/', '/vol/gone'] }],
  ] as const)('refuses a missing %s, because MXC would drop its grant without a word', async (_name, policy, options) => {
    const error = await factsRefusalOf(fixtureOf({ '/tmp/x': 'file', '/scratch/x': 'file' }, policy, options));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect(error).toMatchObject({ code: 'mxc_grant_path_missing' });
  });
});

describe('ceiling', () => {
  const manyFiles = (count: number): Record<string, 'file'> => Object.fromEntries(Array.from({ length: count }, (_, index) => [`/big/f${index}`, 'file' as const]));
  const manyDenied = (count: number): string[] => Array.from({ length: count }, (_, index) => `/big/f${index}`);

  it('is 9000 paths', () => {
    expect(MXC_PATH_CEILING).toBe(9000);
  });

  it('accepts a plan of exactly the ceiling', async () => {
    const { plan } = await planOf(fixtureOf(manyFiles(8998), { readDenied: manyDenied(8998) }));
    expect(plan.readwritePaths.length + plan.readonlyPaths.length + plan.deniedPaths.length).toBe(9000);
  });

  it('refuses a plan one path over the ceiling', async () => {
    const error = await refusalOf(() => planOf(fixtureOf(manyFiles(8999), { readDenied: manyDenied(8999) })));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect(error).toMatchObject({ code: 'deny_set_exceeds_argument_ceiling' });
  });
});

describe('traversal and determinism', () => {
  const RICH = FIXTURES.find((fixture) => fixture.name === 'rich workspace') as Fixture;
  const RICH_MODULES = FIXTURES.find((fixture) => fixture.name === 'rich workspace with submodule and worktree anchors') as Fixture;

  it.each([RICH, RICH_MODULES].map((fixture) => [fixture.name, fixture] as const))('lists each directory at most once for the whole plan: %s', async (_name, fixture) => {
    const { filesystem } = await planOf(fixture);
    expect([...filesystem.listings.entries()].filter(([, count]) => count > 1)).toEqual([]);
    expect(filesystem.listingsOf('C:\\ws')).toBe(1);
  });

  it('asks the filesystem only with native paths', async () => {
    const { filesystem } = await planOf(RICH);
    expect(filesystem.asked.filter((asked) => !NATIVE_WINDOWS_PATH.test(asked))).toEqual([]);
  });

  it('gives the same sorted plan for the same input and for reversed policy arrays', async () => {
    const reversed = <T,>(values: readonly T[] | undefined): T[] => [...(values ?? [])].reverse();
    const policy = RICH.policy ?? {};
    const first = (await planOf(RICH)).plan;
    const again = (await planOf(RICH)).plan;
    const shuffled = (
      await planOf({
        ...RICH,
        policy: { ...policy, writeDenied: reversed(policy.writeDenied), readDenied: reversed(policy.readDenied), readAllowed: reversed(policy.readAllowed), rules: reversed(policy.rules) },
      })
    ).plan;
    expect(again).toEqual(first);
    expect(shuffled).toEqual(first);
    for (const list of [first.readwritePaths, first.readonlyPaths, first.deniedPaths, first.pins]) expect(list).toEqual([...list].sort());
  });

  it('leaves the Unix-socket allow list out of the plan', async () => {
    const without = (await planOf(fixtureOf({ '/pipes/agent.sock': 'file' }))).plan;
    const withSockets = (await planOf(fixtureOf({ '/pipes/agent.sock': 'file' }, { unixSocketAllow: ['/pipes/agent.sock'] }))).plan;
    expect(withSockets).toEqual(without);
  });
});

describe('tmp and scratch inside an area are neither walked nor protected', () => {
  const TMP = 'C:\\ws\\tmp\\s';
  const SCRATCH = 'C:\\ws\\scratch';
  const inTmpOrScratch = (entry: string): boolean => atOrBelow('win32', entry, TMP) || atOrBelow('win32', entry, SCRATCH);
  const insideArea = (tree: Fixture['tree']): Fixture => fixtureOf(tree, TMP_INSIDE_AREA_POLICY, TMP_INSIDE_AREA_OPTIONS);

  it('records only the outward link outside tmp and scratch, lists neither of them, and plans nothing below them', async () => {
    const fixture = await windowsFixture(insideArea(TMP_INSIDE_AREA_TREE));
    const facts = await windowsFactsOf(fixture);
    expect(facts.outwardLinks).toEqual(['C:\\ws\\out']);
    expect([...fixture.filesystem.listings.entries()].filter(([directory, count]) => count > 0 && inTmpOrScratch(directory))).toEqual([]);
    const plan = await planMxc(fixture.policy, fixture.options, NEVER_CANCELLED, fixture.filesystem, 'win32');
    expect(
      [...plan.readwritePaths, ...plan.readonlyPaths, ...plan.deniedPaths, ...plan.pins].filter((entry) => inTmpOrScratch(entry) && !isSamePath('win32', entry, TMP) && !isSamePath('win32', entry, SCRATCH)),
    ).toEqual([]);
    expect(intendedAccess(facts, 'C:\\ws\\out\\o.txt', 'win32')).toBe('hidden');
    expect(intendedAccess(facts, 'C:\\ws\\tmp\\s\\out', 'win32')).toBe('read-write');
    expect(intendedAccess(facts, 'C:\\ws\\scratch\\out', 'win32')).toBe('read-write');
  });

  it('leaves files inside tmp and scratch that user Read and Edit deny rules match read-write', async () => {
    const facts = await windowsFactsOf(await windowsFixture(insideArea(TMP_INSIDE_AREA_TREE)));
    expect(['C:\\ws\\tmp\\s\\a.env', 'C:\\ws\\tmp\\s\\d\\c.env', 'C:\\ws\\tmp\\s\\b.cfg', 'C:\\ws\\scratch\\b.cfg'].map((target) => [target, intendedAccess(facts, target, 'win32')])).toEqual([
      ['C:\\ws\\tmp\\s\\a.env', 'read-write'],
      ['C:\\ws\\tmp\\s\\d\\c.env', 'read-write'],
      ['C:\\ws\\tmp\\s\\b.cfg', 'read-write'],
      ['C:\\ws\\scratch\\b.cfg', 'read-write'],
    ]);
    expect(intendedAccess(facts, 'C:\\ws\\tmp\\k', 'win32')).toBe('hidden');
  });

  it('plans despite an unreadable entry inside tmp and scratch', async () => {
    const fixture = await windowsFixture(insideArea({ ...TMP_INSIDE_AREA_TREE, '/ws/tmp/s/locked': 'unreachable', '/ws/scratch/locked': 'unreachable' }));
    const plan = await planMxc(fixture.policy, fixture.options, NEVER_CANCELLED, fixture.filesystem, 'win32');
    expect(plan.readwritePaths).toContain(TMP);
  });

  it('still refuses an unreadable entry elsewhere in the area', async () => {
    const error = await factsRefusalOf(fixtureOf({ ...TMP_INSIDE_AREA_TREE, '/ws/locked': 'unreachable' }, { ...TMP_INSIDE_AREA_POLICY, writeDenied: ['/ws/locked/x'] }, TMP_INSIDE_AREA_OPTIONS));
    expect(error).toBeInstanceOf(SandboxPolicyError);
    expect(error).toMatchObject({ code: 'protected_path_unreadable' });
  });

  it.each(TMP_FOLDER_RULE_FIXTURES.map((fixture) => [fixture.name, fixture] as const))('keeps tmp, scratch and everything below them read-write with no protecting rule or pin: %s', async (_name, fixture) => {
    const translated = await windowsFixture(fixture);
    const plan = await planMxc(translated.policy, translated.options, NEVER_CANCELLED, translated.filesystem, 'win32');
    expect([...plan.readonlyPaths, ...plan.deniedPaths, ...plan.pins].filter(inTmpOrScratch)).toEqual([]);
    expect(plan.readwritePaths.filter((entry) => isSamePath('win32', entry, TMP) || isSamePath('win32', entry, SCRATCH))).toEqual([TMP]);
    const exists = (target: string): boolean => fakeTreeEntriesOf(translated.layout).some((entry) => isSamePath('win32', entry.path, target));
    expect([TMP, 'C:\\ws\\tmp\\s\\a.env', 'C:\\ws\\tmp\\s\\d', SCRATCH, 'C:\\ws\\scratch\\b.cfg'].map((target) => [target, mxcAccessAt(plan, target, exists, 'win32')])).toEqual([
      [TMP, 'read-write'],
      ['C:\\ws\\tmp\\s\\a.env', 'read-write'],
      ['C:\\ws\\tmp\\s\\d', 'read-write'],
      [SCRATCH, 'read-write'],
      ['C:\\ws\\scratch\\b.cfg', 'read-write'],
    ]);
  });
});

