import fs from 'node:fs';
import path from 'node:path';
import { EMPTY_PROTECTED_SET, compileFileRuleSet, patternPathOf, syncPaths } from '@momonga/foundation';
import type { FileRuleSpec, ProtectedSet } from '@momonga/foundation';
import type { SandboxPolicy } from '@momonga/sandbox';
import { fileRulesOf, fileSpec } from './file-rule-specs.ts';
import { PROTECTED_GIT_ENTRY_NAMES, fakeWindowsFilesystem, windowsFileRules, windowsProtectedSet, windowsRuleSpec } from './windows-fake-filesystem.ts';
import type { FakeWindowsFilesystem, FakeWindowsLayout, FakeWindowsNode } from './windows-fake-filesystem.ts';

export type FixtureNode = 'directory' | 'file' | 'unreachable' | { link: string };

export type FixtureRule = { specifier: string; tool?: FileRuleSpec['tool']; effect?: FileRuleSpec['effect']; absolute?: boolean };

export type FixtureProtectedSet = { roots?: readonly string[]; literals?: readonly string[]; moduleAnchors?: readonly string[]; worktreeAnchors?: readonly string[]; patterns?: boolean };

export type FixturePolicy = {
  writableRoots?: readonly string[];
  writeDenied?: readonly string[];
  writeDeniedLiterals?: readonly string[];
  readDenied?: readonly string[];
  readAllowed?: readonly string[];
  network?: SandboxPolicy['network'];
  unixSocketAllow?: readonly string[];
  rules?: readonly FixtureRule[];
  protectedSet?: FixtureProtectedSet;
};

export type FixtureOptions = { tmpDir?: string; scratchDir?: string; readRoots?: readonly string[]; protectedAreas?: readonly string[] };

export type Fixture = {
  name: string;
  tree: Readonly<Record<string, FixtureNode>>;
  policy?: FixturePolicy;
  options?: FixtureOptions;
  bubblewrap: true | { notCompared: string } | { deviations: readonly LinuxDeviation[] } | { throwsRaw: 'L4' };
};

export type DeviationAccess = 'read-write' | 'read-only' | 'hidden' | 'blocked-missing' | 'unlisted';

export type LinuxDeviation = { kind: 'L1' | 'L2' | 'L3'; at: string; bubblewrap: DeviationAccess; model: DeviationAccess };

export const DEFAULT_ROOT = '/ws';

const REPO_TREE: Readonly<Record<string, FixtureNode>> = {
  '/ws/.git/HEAD': 'file',
  '/ws/.git/objects/pack': 'directory',
  '/ws/.git/refs/heads': 'directory',
  '/ws/.git/hooks/pre-commit': 'file',
  '/ws/.git/config': 'file',
  '/ws/src/main.ts': 'file',
};

const gitDirectory = (directory: string, entries: readonly string[] = ['hooks', 'config']): Record<string, FixtureNode> => ({
  [`${directory}/HEAD`]: 'file',
  [`${directory}/objects`]: 'directory',
  [`${directory}/refs`]: 'directory',
  ...Object.fromEntries(entries.map((entry): [string, FixtureNode] => [`${directory}/${entry}`, entry === 'hooks' ? 'directory' : 'file'])),
});

const HOME_REPO: Readonly<Record<string, FixtureNode>> = { ...gitDirectory('/home/ws/.git'), '/home/k.pem': 'file' };

const RICH_TREE: Readonly<Record<string, FixtureNode>> = {
  ...REPO_TREE,
  ...gitDirectory('/ws/sub/.git', ['hooks']),
  '/ws/a/b/secret.txt': 'file',
  '/ws/a/c.env': 'file',
  '/ws/out': { link: '/other' },
  '/other/o.txt': 'file',
  '/secrets/k.pem': 'file',
  '/notes/n.txt': 'file',
};

export const RICH_POLICY: FixturePolicy = {
  writeDenied: ['/ws/.git/hooks', '/ws/.git/config', '/ws/.envrc', '/ws/pkg/.mcp.json'],
  readDenied: ['/secrets', '/gone'],
  readAllowed: ['/notes', '/secrets/none'],
  rules: [
    { specifier: 'a/**/secret.txt', tool: 'Edit' },
    { specifier: '*.env' },
  ],
  protectedSet: { patterns: true },
};

export const TMP_INSIDE_AREA_TREE: Readonly<Record<string, FixtureNode>> = {
  '/ws/tmp/s/out': { link: '/other' },
  '/ws/tmp/s/a.env': 'file',
  '/ws/tmp/s/b.cfg': 'file',
  '/ws/tmp/s/d/c.env': 'file',
  '/ws/tmp/k': 'file',
  '/ws/scratch/out': { link: '/other' },
  '/ws/scratch/b.cfg': 'file',
  '/ws/out': { link: '/other' },
  '/ws/src/main.ts': 'file',
  '/other/o.txt': 'file',
};

export const TMP_INSIDE_AREA_POLICY: FixturePolicy = {
  readDenied: ['/ws/tmp'],
  readAllowed: ['/ws/tmp/s'],
  rules: [{ specifier: '**/*.env' }, { specifier: '**/b.cfg', tool: 'Edit' }],
};

export const TMP_INSIDE_AREA_OPTIONS: FixtureOptions = { tmpDir: '/ws/tmp/s', scratchDir: '/ws/scratch' };

const TMP_FOLDER_TREE: Readonly<Record<string, FixtureNode>> = Object.fromEntries(Object.entries(TMP_INSIDE_AREA_TREE).filter(([key]) => key !== '/ws/out'));

export const TMP_FOLDER_RULE_FIXTURES: readonly Fixture[] = [
  {
    name: 'user Read and Edit deny rules naming the tmp and scratch folders themselves inside the area',
    tree: TMP_FOLDER_TREE,
    policy: {
      readDenied: ['/ws/tmp'],
      readAllowed: ['/ws/tmp/s'],
      rules: [{ specifier: 'tmp/s' }, { specifier: 'tmp/s', tool: 'Edit' }, { specifier: 'scratch' }, { specifier: 'scratch', tool: 'Edit' }],
    },
    options: TMP_INSIDE_AREA_OPTIONS,
    bubblewrap: true,
  },
  {
    name: 'user Read and Edit deny rules naming the parent of the tmp folder inside the area',
    tree: TMP_FOLDER_TREE,
    policy: {
      readDenied: ['/ws/tmp'],
      readAllowed: ['/ws/tmp/s'],
      rules: [{ specifier: 'tmp/**' }, { specifier: 'tmp/**', tool: 'Edit' }],
    },
    options: TMP_INSIDE_AREA_OPTIONS,
    bubblewrap: true,
  },
];

const NOT_VALID_FOR_BUBBLEWRAP = (reason: string) => ({ notCompared: `not a valid policy for bubblewrap: validateSandboxPolicy refuses it (${reason})` });

const OUTWARD_LINK = { notCompared: 'R3: an outward link in a read-write location, which MXC hides and bubblewrap leaves as it is' };

const NOT_COMPARED = (cause: string) => ({ notCompared: cause });

const SCRATCH_NOT_PLANNED = {
  notCompared:
    'bubblewrap is never planned with this state: the scratch folder is made fresh and empty at spawn and only for a command without a session tmp folder; the realistic variant that follows is compared',
};

const entriesBelow = (tree: Fixture['tree'], folder: string): string[] => Object.keys(tree).filter((key) => key.startsWith(`${folder}/`));

const plannedByBubblewrap = (fixture: Fixture): boolean => {
  const scratch = fixture.options?.scratchDir;
  return scratch === undefined || (fixture.options?.tmpDir === undefined && entriesBelow(fixture.tree, scratch).length === 0);
};

const realisticVariantOf = (fixture: Fixture): Fixture => {
  const scratch = fixture.options?.scratchDir as string;
  const withoutScratch: FixtureOptions = Object.fromEntries(Object.entries(fixture.options ?? {}).filter(([key]) => key !== 'scratchDir'));
  const inScratch = new Set(entriesBelow(fixture.tree, scratch));
  const tree = Object.fromEntries(Object.entries(fixture.tree).filter(([key]) => !inScratch.has(key)));
  if (fixture.options?.tmpDir !== undefined) return { ...fixture, name: `${fixture.name} (as bubblewrap plans it: session tmp only)`, tree, options: withoutScratch };
  return { ...fixture, name: `${fixture.name} (as bubblewrap plans it: an empty scratch folder)`, tree: { ...tree, [scratch]: 'directory' } };
};

const compared = (fixture: Fixture): boolean => fixture.bubblewrap === true || 'deviations' in fixture.bubblewrap;

const LISTED_FIXTURES: readonly Fixture[] = [
  {
    name: 'writable root reached through a link, with session tmp and scratch folders',
    tree: { '/link': { link: '/ws' }, '/tmp/s': 'directory', '/tmp/other': 'file', '/scratch': 'directory', '/ws/src/main.ts': 'file' },
    policy: { writableRoots: ['/link'], readDenied: ['/tmp'], readAllowed: ['/tmp/s'] },
    options: { tmpDir: '/tmp/s', scratchDir: '/scratch' },
    bubblewrap: true,
  },
  {
    name: 'read-allowed paths and product folders',
    tree: { '/opt/tool/t.exe': 'file', '/momonga/bin/m.exe': 'file', '/ws/src/main.ts': 'file' },
    policy: { readAllowed: ['/opt/tool', '/opt/gone'] },
    options: { protectedAreas: ['/momonga/bin', '/momonga/missing'] },
    bubblewrap: NOT_VALID_FOR_BUBBLEWRAP('a read-allowed path must lie inside a read-denied folder'),
  },
  {
    name: 'workspace repository with protected git entries',
    tree: REPO_TREE,
    policy: { writeDenied: ['/ws/.git/hooks', '/ws/.git/config', '/ws/.git/commondir'] },
    bubblewrap: true,
  },
  {
    name: 'workspace that is not a repository',
    tree: { '/ws/src/main.ts': 'file' },
    policy: { writeDenied: ['/ws/.git/hooks', '/ws/.git/config'] },
    bubblewrap: true,
  },
  {
    name: 'existing protected name directly below the area root',
    tree: { '/ws/.envrc': 'file' },
    policy: { writeDenied: ['/ws/.envrc'] },
    bubblewrap: true,
  },
  {
    name: 'nested repository found by the protected patterns',
    tree: gitDirectory('/ws/sub/.git'),
    policy: { protectedSet: { patterns: true } },
    bubblewrap: true,
  },
  {
    name: 'deep Edit deny match',
    tree: { '/ws/a/b/secret.txt': 'file', '/ws/a/b/other.txt': 'file' },
    policy: { rules: [{ specifier: 'a/**/secret.txt', tool: 'Edit' }] },
    bubblewrap: true,
  },
  {
    name: 'missing protected name below an existing inside directory',
    tree: { '/ws/pkg/index.ts': 'file' },
    policy: { writeDenied: ['/ws/pkg/.envrc'] },
    bubblewrap: true,
  },
  {
    name: 'literals of the policy and of the protected set',
    tree: { '/ws/.vscode/settings.json': 'file', '/ws/.idea': 'directory' },
    policy: { writeDeniedLiterals: ['/ws/.vscode'], protectedSet: { literals: ['/ws/.idea'] } },
    bubblewrap: true,
  },
  {
    name: 'missing target canonicalised through a link above it',
    tree: { '/ws/real/r.txt': 'file', '/ws/alias': { link: '/ws/real' } },
    policy: { writeDenied: ['/ws/alias/gone/x'] },
    bubblewrap: true,
  },
  {
    name: 'missing target whose parent is a file',
    tree: { '/ws/blob': 'file' },
    policy: { writeDenied: ['/ws/blob/x'] },
    bubblewrap: { throwsRaw: 'L4' },
  },
  {
    name: 'missing target outside every area',
    tree: { '/elsewhere/e.txt': 'file', '/ws/src/main.ts': 'file' },
    policy: { writeDenied: ['/elsewhere/gone/x'] },
    bubblewrap: true,
  },
  {
    name: 'submodules under a module anchor',
    tree: { ...gitDirectory('/ws/.git/modules/lib'), ...gitDirectory('/ws/.git/modules/group/inner', ['config']) },
    policy: { protectedSet: { moduleAnchors: ['/ws/.git/modules'] } },
    bubblewrap: true,
  },
  {
    name: 'submodules inside a workspace repository',
    tree: { ...REPO_TREE, ...gitDirectory('/ws/.git/modules/lib') },
    policy: { protectedSet: { moduleAnchors: ['/ws/.git/modules'] } },
    bubblewrap: true,
  },
  {
    name: 'linked worktrees under a worktree anchor',
    tree: { '/ws/.git/worktrees/one/config.worktree': 'file', '/ws/.git/worktrees/two/HEAD': 'file' },
    policy: { protectedSet: { worktreeAnchors: ['/ws/.git/worktrees'] } },
    bubblewrap: true,
  },
  {
    name: 'write-denied links inward and outward',
    tree: { '/ws/real/s.json': 'file', '/ws/.vscode': { link: '/ws/real' }, '/ws/cfg': { link: '/other' }, '/other/o.txt': 'file' },
    policy: { writeDenied: ['/ws/.vscode', '/ws/cfg'] },
    bubblewrap: OUTWARD_LINK,
  },
  {
    name: 'write-denied link inward',
    tree: { '/ws/real/s.json': 'file', '/ws/.vscode': { link: '/ws/real' } },
    policy: { writeDenied: ['/ws/.vscode'] },
    bubblewrap: true,
  },
  {
    name: 'unreachable path outside every area',
    tree: { '/elsewhere/locked': 'unreachable', '/ws/src/main.ts': 'file' },
    policy: { writeDenied: ['/elsewhere/locked/x'] },
    bubblewrap: { notCompared: 'the fake filesystem answers unreachable; a real directory cannot without changing its mode' },
  },
  {
    name: 'read-denied paths existing and missing',
    tree: { '/secrets/key.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/secrets', '/gone'] },
    bubblewrap: true,
  },
  {
    name: 'Read deny rule inside the area',
    tree: { '/ws/a.env': 'file', '/ws/b.env': 'file', '/ws/keep.txt': 'file' },
    policy: { rules: [{ specifier: '/*.env' }] },
    bubblewrap: true,
  },
  {
    name: 'read-allowed folder inside a read-denied folder',
    tree: { '/secrets/ok/o.txt': 'file', '/secrets/key.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/secrets'], readAllowed: ['/secrets/ok'] },
    bubblewrap: true,
  },
  {
    name: 'session tmp folder inside a read-denied folder',
    tree: { '/secrets/tmp/t.txt': 'file', '/secrets/key.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/secrets'] },
    options: { tmpDir: '/secrets/tmp' },
    bubblewrap: NOT_VALID_FOR_BUBBLEWRAP('the session tmp folder is not read-allowed'),
  },
  {
    name: 'session tmp folder inside a read-denied folder that is also read-allowed',
    tree: { '/secrets/tmp/t.txt': 'file', '/secrets/key.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/secrets'], readAllowed: ['/secrets/tmp'] },
    options: { tmpDir: '/secrets/tmp' },
    bubblewrap: true,
  },
  {
    name: 'Read deny directory that holds the session tmp folder',
    tree: { '/ws/secret/x.txt': 'file', '/ws/secret/tmp/t.txt': 'file' },
    policy: { rules: [{ specifier: '/secret' }] },
    options: { tmpDir: '/ws/secret/tmp' },
    bubblewrap: NOT_VALID_FOR_BUBBLEWRAP('the session tmp folder is not read-allowed'),
  },
  {
    name: 'outward, inward and dead links in the area',
    tree: { '/ws/out': { link: '/other' }, '/other/o.txt': 'file', '/ws/in': { link: '/ws/src' }, '/ws/src/main.ts': 'file', '/ws/dead': { link: '/nowhere' } },
    bubblewrap: OUTWARD_LINK,
  },
  {
    name: 'read-allowed path equal to the area',
    tree: { '/ws/src/main.ts': 'file' },
    policy: { readAllowed: ['/ws'] },
    bubblewrap: NOT_VALID_FOR_BUBBLEWRAP('a read-allowed path must lie inside a read-denied folder'),
  },
  {
    name: 'rich workspace',
    tree: RICH_TREE,
    policy: RICH_POLICY,
    bubblewrap: NOT_COMPARED('not a valid policy for bubblewrap (the read-allowed /notes lies inside no read-denied folder), and it holds an R3 outward link'),
  },
  {
    name: 'rich workspace with submodule and worktree anchors',
    tree: { ...RICH_TREE, ...gitDirectory('/ws/.git/modules/lib', []), '/ws/.git/modules/lib/worktrees/w/HEAD': 'file' },
    policy: { ...RICH_POLICY, protectedSet: { patterns: true, moduleAnchors: ['/ws/.git/modules'], worktreeAnchors: ['/ws/.git/worktrees'] } },
    bubblewrap: NOT_COMPARED('not a valid policy for bubblewrap (the read-allowed /notes lies inside no read-denied folder), and it holds an R3 outward link'),
  },
  {
    name: 'repository inside a read-denied folder of the area',
    tree: gitDirectory('/ws/private/r/.git'),
    policy: { readDenied: ['/ws/private'], protectedSet: { patterns: true } },
    bubblewrap: true,
  },
  {
    name: 'Edit-denied file inside a Read-denied folder',
    tree: { '/ws/private/a.key': 'file', '/ws/private/b.txt': 'file' },
    policy: { rules: [{ specifier: 'private/**' }, { specifier: 'private/**/a.key', tool: 'Edit' }] },
    bubblewrap: true,
  },
  {
    name: 'module git directory that is read-denied',
    tree: gitDirectory('/ws/.git/modules/lib', ['config']),
    policy: { readDenied: ['/ws/.git/modules/lib'], protectedSet: { moduleAnchors: ['/ws/.git/modules'] } },
    bubblewrap: true,
  },
  {
    name: 'read-denied folder with an ancestor inside the area',
    tree: { '/ws/a/private/k.pem': 'file' },
    policy: { readDenied: ['/ws/a/private'] },
    bubblewrap: true,
  },
  {
    name: 'read-denied folder directly below the area root',
    tree: { '/ws/private/k.pem': 'file' },
    policy: { readDenied: ['/ws/private'] },
    bubblewrap: true,
  },
  {
    name: 'per-file read-deny masks',
    tree: { '/ws/a/b/x.env': 'file', '/ws/a/b/keep.txt': 'file' },
    policy: { rules: [{ specifier: 'a/b/*.env' }] },
    bubblewrap: true,
  },
  {
    name: 'read-allowed folder of the area beside Read deny matches',
    tree: { '/ws/docs/a.env': 'file', '/ws/b.env': 'file' },
    policy: { readAllowed: ['/ws/docs'], rules: [{ specifier: '*.env' }] },
    bubblewrap: NOT_VALID_FOR_BUBBLEWRAP('a read-allowed path must lie inside a read-denied folder'),
  },
  {
    name: 'write protection inside a read-allowed folder',
    tree: { '/ws/docs/a/x.txt': 'file' },
    policy: { readAllowed: ['/ws/docs'], writeDenied: ['/ws/docs/a/.envrc'] },
    bubblewrap: NOT_VALID_FOR_BUBBLEWRAP('a read-allowed path must lie inside a read-denied folder'),
  },
  {
    name: 'links in the session tmp folder',
    tree: {
      '/tmp/s/out': { link: '/other' },
      '/tmp/s/in': { link: '/ws/src' },
      '/tmp/s/self': { link: '/tmp/s/x' },
      '/tmp/s/x/y.txt': 'file',
      '/tmp/k': 'file',
      '/ws/src/main.ts': 'file',
      '/ws/totmp': { link: '/tmp/s/x' },
      '/other/o.txt': 'file',
    },
    policy: { readDenied: ['/tmp'], readAllowed: ['/tmp/s'] },
    options: { tmpDir: '/tmp/s' },
    bubblewrap: true,
  },
  {
    name: 'widening area with an outward link',
    tree: { '/extra/a/b.txt': 'file', '/extra/l': { link: '/other' }, '/other/o.txt': 'file', '/ws/src/main.ts': 'file' },
    policy: { rules: [{ specifier: '/extra/**', tool: 'Edit', effect: 'allow', absolute: true }], writeDenied: ['/extra/a/b.txt'] },
    bubblewrap: OUTWARD_LINK,
  },
  {
    name: 'widening area',
    tree: { '/extra/a/b.txt': 'file', '/extra/c/d.txt': 'file', '/ws/src/main.ts': 'file' },
    policy: { rules: [{ specifier: '/extra/**', tool: 'Edit', effect: 'allow', absolute: true }], writeDenied: ['/extra/a/b.txt'] },
    bubblewrap: true,
  },
  {
    name: 'area below a read-denied folder that is read-allowed',
    tree: HOME_REPO,
    policy: { writableRoots: ['/home/ws'], readDenied: ['/home'], readAllowed: ['/home/ws'], writeDeniedLiterals: ['/home/ws/.git/config', '/home/ws/.git/hooks'] },
    bubblewrap: { deviations: [{ kind: 'L3', at: '/home/ws', bubblewrap: 'read-only', model: 'read-write' }] },
  },
  {
    name: 'area below a read-denied folder',
    tree: HOME_REPO,
    policy: { writableRoots: ['/home/ws'], readDenied: ['/home'], writeDeniedLiterals: ['/home/ws/.git/config', '/home/ws/.git/hooks'] },
    bubblewrap: true,
  },
  {
    name: 'protected entry of the session tmp folder below a read-denied folder',
    tree: { '/home/tmp/s/a/b.cfg': 'file', '/home/k.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/home'], readAllowed: ['/home/tmp/s'], writeDeniedLiterals: ['/home/tmp/s/a/b.cfg'] },
    options: { tmpDir: '/home/tmp/s' },
    bubblewrap: true,
  },
  {
    name: 'read-allowed folder between a read-denied folder and a protected target',
    tree: { '/home/docs/x': 'file', '/home/k.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/home'], readAllowed: ['/home/docs'], writeDenied: ['/home/docs/x'] },
    bubblewrap: true,
  },
  {
    name: 'module git directory of an area below a read-denied folder',
    tree: { ...gitDirectory('/home/ws/.git/modules/lib', []), '/home/k.pem': 'file' },
    policy: { writableRoots: ['/home/ws'], readDenied: ['/home'], protectedSet: { roots: ['/home/ws'], moduleAnchors: ['/home/ws/.git/modules'] } },
    bubblewrap: true,
  },
  {
    name: 'existing protected entry inside the session tmp folder',
    tree: { '/tmp/s/a/b.cfg': 'file', '/tmp/x': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/tmp'], readAllowed: ['/tmp/s'], writeDeniedLiterals: ['/tmp/s/a/b.cfg'] },
    options: { tmpDir: '/tmp/s' },
    bubblewrap: true,
  },
  {
    name: 'missing protected entry inside the session tmp folder',
    tree: { '/tmp/s/a/x.txt': 'file', '/tmp/x': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/tmp'], readAllowed: ['/tmp/s'], writeDeniedLiterals: ['/tmp/s/a/gone'] },
    options: { tmpDir: '/tmp/s' },
    bubblewrap: true,
  },
  {
    name: 'L1: exact-file Edit deny of an existing file',
    tree: { '/ws/a/secret.txt': 'file', '/ws/a/other.txt': 'file' },
    policy: { rules: [{ specifier: 'a/secret.txt', tool: 'Edit' }] },
    bubblewrap: { deviations: [{ kind: 'L1', at: '/ws/a/secret.txt', bubblewrap: 'read-write', model: 'read-only' }] },
  },
  {
    name: 'L1: exact-file Edit deny of a file that does not exist yet',
    tree: { '/ws/a/other.txt': 'file' },
    policy: { rules: [{ specifier: 'a/new.txt', tool: 'Edit' }] },
    bubblewrap: { deviations: [{ kind: 'L1', at: '/ws/a/new.txt', bubblewrap: 'read-write', model: 'blocked-missing' }] },
  },
  {
    name: 'L2: user Read deny match below a read-allowed folder',
    tree: { '/home/docs/a.env': 'file', '/home/docs/keep.txt': 'file', '/home/k.pem': 'file', '/ws/src/main.ts': 'file' },
    policy: { readDenied: ['/home'], readAllowed: ['/home/docs'], rules: [{ specifier: '/home/docs/*.env', absolute: true }] },
    bubblewrap: { deviations: [{ kind: 'L2', at: '/home/docs/a.env', bubblewrap: 'read-only', model: 'hidden' }] },
  },
  {
    name: 'L3: read-allowed folder inside the area',
    tree: { '/ws/private/ok/o.txt': 'file', '/ws/private/k.pem': 'file' },
    policy: { readDenied: ['/ws/private'], readAllowed: ['/ws/private/ok'] },
    bubblewrap: { deviations: [{ kind: 'L3', at: '/ws/private/ok', bubblewrap: 'read-only', model: 'read-write' }] },
  },
  {
    name: 'protected entries inside the scratch folder',
    tree: { '/scratch/a/b.cfg': 'file', '/scratch/c.cfg': 'file', '/ws/src/main.ts': 'file' },
    policy: { writeDeniedLiterals: ['/scratch/a/b.cfg', '/scratch/c.cfg', '/scratch/a/gone'] },
    options: { scratchDir: '/scratch' },
    bubblewrap: true,
  },
  {
    name: 'tmp and scratch inside the area, with an outward link in the area beside them',
    tree: TMP_INSIDE_AREA_TREE,
    policy: TMP_INSIDE_AREA_POLICY,
    options: TMP_INSIDE_AREA_OPTIONS,
    bubblewrap: OUTWARD_LINK,
  },
  {
    name: 'tmp and scratch inside the area, with links and rule matches inside them',
    tree: Object.fromEntries(Object.entries(TMP_INSIDE_AREA_TREE).filter(([key]) => key !== '/ws/out')),
    policy: TMP_INSIDE_AREA_POLICY,
    options: TMP_INSIDE_AREA_OPTIONS,
    bubblewrap: true,
  },
  ...TMP_FOLDER_RULE_FIXTURES,
  {
    name: 'literal and read root reached through links',
    tree: { '/ws/real/sub/x.txt': 'file', '/ws/alias': { link: '/ws/real' }, '/vol': { link: '/volume' }, '/volume/v.txt': 'file' },
    policy: { writeDeniedLiterals: ['/ws/alias/sub/.envrc'] },
    options: { readRoots: ['/', '/vol'] },
    bubblewrap: NOT_COMPARED('a read root other than /, which bubblewrap has no option for; its inward-link literal is compared in the next fixture'),
  },
  {
    name: 'literal reached through an inward link',
    tree: { '/ws/real/sub/x.txt': 'file', '/ws/alias': { link: '/ws/real' } },
    policy: { writeDeniedLiterals: ['/ws/alias/sub/.envrc'] },
    bubblewrap: true,
  },
];

export const FIXTURES: readonly Fixture[] = LISTED_FIXTURES.flatMap((fixture) =>
  compared(fixture) && !plannedByBubblewrap(fixture) ? [{ ...fixture, bubblewrap: SCRATCH_NOT_PLANNED }, realisticVariantOf(fixture)] : [fixture],
);

export const WIN32_ONLY_FIXTURES: readonly Fixture[] = [
  {
    name: 'two spellings of one Windows path',
    tree: { '/opt/t.exe': 'file', '/ws/src/main.ts': 'file' },
    policy: { readAllowed: ['/OPT'] },
    options: { readRoots: ['/', '/OPT'] },
    bubblewrap: NOT_COMPARED('Windows letter case, which a case-sensitive POSIX tree cannot stand for'),
  },
  {
    name: 'protected targets spelled in another letter case',
    tree: { ...REPO_TREE, '/ws/Pkg/index.ts': 'file' },
    policy: { writeDenied: ['/WS/.GIT/hooks', '/ws/.Git/CONFIG', '/Ws/pkg/.ENVRC'], readDenied: ['/WS/SRC'] },
    bubblewrap: NOT_COMPARED('Windows letter case, which a case-sensitive POSIX tree cannot stand for'),
  },
];

export const winPathOf = (abstract: string): string => (abstract === '/' ? 'C:\\' : `C:${abstract.replace(/\//g, '\\')}`);

export const posixPathIn =
  (base: string) =>
  (abstract: string): string =>
    abstract === '/' ? '/' : `${base}${abstract}`;

type Translated = { policy: SandboxPolicy; options: { tmpDir?: string; scratchDir?: string; readRoots: string[]; protectedAreas: string[] } };

const translatedOptions = (fixture: Fixture, to: (abstract: string) => string): Translated['options'] => {
  const options = fixture.options ?? {};
  return {
    ...(options.tmpDir === undefined ? {} : { tmpDir: to(options.tmpDir) }),
    ...(options.scratchDir === undefined ? {} : { scratchDir: to(options.scratchDir) }),
    readRoots: (options.readRoots ?? ['/']).map(to),
    protectedAreas: (options.protectedAreas ?? []).map(to),
  };
};

const basePolicyOf = (shape: FixturePolicy, to: (abstract: string) => string): Omit<SandboxPolicy, 'fileRules' | 'protectedSet'> => ({
  writableRoots: (shape.writableRoots ?? [DEFAULT_ROOT]).map(to),
  writeDenied: (shape.writeDenied ?? []).map(to),
  writeDeniedLiterals: (shape.writeDeniedLiterals ?? []).map(to),
  readDenied: (shape.readDenied ?? []).map(to),
  readAllowed: (shape.readAllowed ?? []).map(to),
  network: shape.network ?? 'deny',
  ...(shape.unixSocketAllow === undefined ? {} : { unixSocketAllow: shape.unixSocketAllow.map(to) }),
});

export type WindowsFixture = Translated & { filesystem: FakeWindowsFilesystem; layout: FakeWindowsLayout };

export const windowsFixture = async (fixture: Fixture): Promise<WindowsFixture> => {
  const layout: FakeWindowsLayout = Object.fromEntries(
    Object.entries(fixture.tree).map(([key, node]): [string, FakeWindowsNode] => [winPathOf(key), typeof node === 'object' ? { link: winPathOf(node.link) } : node]),
  );
  const filesystem = fakeWindowsFilesystem({ 'C:\\ws': 'directory', ...layout });
  const shape = fixture.policy ?? {};
  const roots = (shape.writableRoots ?? [DEFAULT_ROOT]).map(winPathOf);
  const specs = (shape.rules ?? []).map((rule) =>
    windowsRuleSpec(rule.absolute === true ? winPathOf(rule.specifier) : rule.specifier, { ...(rule.tool === undefined ? {} : { tool: rule.tool }), ...(rule.effect === undefined ? {} : { effect: rule.effect }), roots }),
  );
  const protectedShape = shape.protectedSet ?? {};
  const policy: SandboxPolicy = {
    ...basePolicyOf(shape, winPathOf),
    fileRules: await windowsFileRules(filesystem, specs, roots, fixture.options?.tmpDir === undefined ? null : winPathOf(fixture.options.tmpDir)),
    protectedSet: await windowsProtectedSet(filesystem, {
      patterns: protectedShape.patterns ?? false,
      ...(protectedShape.roots === undefined ? {} : { roots: protectedShape.roots.map(winPathOf) }),
      literals: (protectedShape.literals ?? []).map(winPathOf),
      moduleAnchors: (protectedShape.moduleAnchors ?? []).map(winPathOf),
      worktreeAnchors: (protectedShape.worktreeAnchors ?? []).map(winPathOf),
    }),
  };
  return { filesystem, layout, policy, options: translatedOptions(fixture, winPathOf) };
};

const posixProtectedSet = async (shape: FixtureProtectedSet, roots: readonly string[], to: (abstract: string) => string): Promise<ProtectedSet> => {
  const patternRoots = shape.roots === undefined ? roots : shape.roots.map(to);
  const specifiers = shape.patterns === true ? patternRoots.flatMap((root) => PROTECTED_GIT_ENTRY_NAMES.map((name) => `//${patternPathOf('posix', root).slice(1)}/**/.git/${name}`)) : [];
  const patterns = await compileFileRuleSet(
    specifiers.map((specifier, ruleIndex) => ({
      ruleIndex,
      tool: 'Edit' as const,
      access: 'write' as const,
      effect: 'deny' as const,
      specifier,
      exceptions: [],
      context: { roots: patternRoots, home: '/', settingsRoot: '/', effect: 'deny' as const },
      provenance: { ruleText: 'protected set', layer: 'protected' as const, source: 'momonga' },
    })),
    patternRoots,
    null,
    syncPaths.resolveCanonicalPath,
    syncPaths.volumeIsCaseInsensitive,
    'posix',
    'exact-paths',
  );
  return {
    ...EMPTY_PROTECTED_SET,
    roots: [...patternRoots],
    names: ['.git'],
    literals: (shape.literals ?? []).map(to),
    moduleAnchors: (shape.moduleAnchors ?? []).map(to),
    worktreeAnchors: (shape.worktreeAnchors ?? []).map(to),
    patterns,
  };
};

export type PosixFixture = Translated & { base: string; to: (abstract: string) => string };

export const posixFixture = async (fixture: Fixture, base: string): Promise<PosixFixture> => {
  const to = posixPathIn(base);
  fs.mkdirSync(to(DEFAULT_ROOT), { recursive: true });
  const entries = Object.entries(fixture.tree);
  for (const [key, node] of entries) {
    const target = to(key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (node === 'directory') fs.mkdirSync(target, { recursive: true });
    else if (node === 'file') fs.writeFileSync(target, '');
    else if (node === 'unreachable') throw new Error(`the fixture ${fixture.name} has an unreachable entry, which a real directory cannot stand for`);
  }
  for (const [key, node] of entries) if (typeof node === 'object') fs.symlinkSync(to(node.link), to(key));
  const shape = fixture.policy ?? {};
  const roots = (shape.writableRoots ?? [DEFAULT_ROOT]).map(to);
  const specs = (shape.rules ?? []).map((rule) =>
    fileSpec(rule.absolute === true ? `/${to(rule.specifier)}` : rule.specifier, { roots, home: to('/home'), ...(rule.tool === undefined ? {} : { tool: rule.tool }), ...(rule.effect === undefined ? {} : { effect: rule.effect }) }),
  );
  const policy: SandboxPolicy = {
    ...basePolicyOf(shape, to),
    fileRules: await fileRulesOf(specs, roots, fixture.options?.tmpDir === undefined ? null : to(fixture.options.tmpDir)),
    protectedSet: await posixProtectedSet(shape.protectedSet ?? {}, roots, to),
  };
  return { base, to, policy, options: translatedOptions(fixture, to) };
};

export type FakeTreeEntry = { path: string; kind: 'directory' | 'file' | 'link' | 'unreachable' };

export const fakeTreeEntriesOf = (layout: FakeWindowsLayout): FakeTreeEntry[] => {
  const win = path.win32;
  const entries = new Map<string, FakeTreeEntry>();
  const keyOf = (target: string): string => win.normalize(target).toLowerCase();
  for (const [target, node] of Object.entries({ 'C:\\ws': 'directory' as const, ...layout })) {
    for (let parent = win.dirname(target); ; parent = win.dirname(parent)) {
      if (!entries.has(keyOf(parent))) entries.set(keyOf(parent), { path: parent, kind: 'directory' });
      if (parent === win.dirname(parent)) break;
    }
    entries.set(keyOf(target), { path: win.normalize(target), kind: typeof node === 'object' ? 'link' : node });
  }
  return [...entries.values()].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
};
