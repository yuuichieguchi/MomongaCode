import { describe, expect, it } from 'vitest';
import type { FileRuleEntry, FileRuleSet } from '@momonga/foundation';
import { NEVER_CANCELLED } from '@momonga/testkit';
import { blockedPaths, denialMasks, walkArea } from '../src/protected-walk.ts';
import { NATIVE_WINDOWS_PATH, fakeWindowsFilesystem, inspectorOf, windowsFileRules, windowsProtectedSet, windowsRuleSpec } from './windows-fake-filesystem.ts';
import type { FakeWindowsLayout, WindowsRuleOptions } from './windows-fake-filesystem.ts';

const sorted = (values: readonly string[]): string[] => [...values].sort();

const onlyEntry = (set: FileRuleSet): FileRuleEntry => {
  const [entry] = set.entries;
  if (entry === undefined || set.entries.length !== 1) throw new Error('expected one entry');
  return entry;
};

const ruleOf = async (layout: FakeWindowsLayout, specifier: string, options: WindowsRuleOptions = {}) => {
  const filesystem = fakeWindowsFilesystem(layout);
  const set = await windowsFileRules(filesystem, [windowsRuleSpec(specifier, options)]);
  return { filesystem, set, entry: onlyEntry(set) };
};

const ROOT_LEVEL_LAYOUT: FakeWindowsLayout = { 'C:\\ws\\a.env': 'file', 'C:\\ws\\sub\\b.env': 'file', 'C:\\ws\\keep.txt': 'file' };

const NESTED_REPOS_LAYOUT: FakeWindowsLayout = {
  'C:\\ws\\.git\\hooks\\pre-commit': 'file',
  'C:\\ws\\.git\\objects': 'directory',
  'C:\\ws\\sub\\.git\\hooks': 'directory',
  'C:\\ws\\sub\\.git\\config': 'file',
  'C:\\ws\\sub\\deep\\.git\\hooks\\post-checkout': 'file',
  'C:\\ws\\src\\main.ts': 'file',
};

describe('blockedPaths on the win32 flavour', () => {
  it('finds root-level names under a pattern-form anchor and returns native paths', async () => {
    const { filesystem, set, entry } = await ruleOf(ROOT_LEVEL_LAYOUT, '/*.env');
    expect(entry.anchorDirectory).toBe('/c/ws');
    expect(sorted(await blockedPaths(set, entry, inspectorOf(filesystem), 'win32', NEVER_CANCELLED))).toEqual(['C:\\ws\\a.env']);
  });

  it('finds an unanchored name at every depth', async () => {
    const { filesystem, set, entry } = await ruleOf(ROOT_LEVEL_LAYOUT, '*.env');
    expect(sorted(await blockedPaths(set, entry, inspectorOf(filesystem), 'win32', NEVER_CANCELLED))).toEqual(['C:\\ws\\a.env', 'C:\\ws\\sub\\b.env']);
  });

  it('finds the hooks of nested repositories through the protected **/.git/hooks pattern', async () => {
    const filesystem = fakeWindowsFilesystem(NESTED_REPOS_LAYOUT);
    const protectedSet = await windowsProtectedSet(filesystem);
    const hooks = protectedSet.patterns.entries[0] as FileRuleEntry;
    expect(sorted(await blockedPaths(protectedSet.patterns, hooks, inspectorOf(filesystem), 'win32', NEVER_CANCELLED))).toEqual([
      'C:\\ws\\.git\\hooks',
      'C:\\ws\\sub\\.git\\hooks',
      'C:\\ws\\sub\\deep\\.git\\hooks',
    ]);
  });

  it('leaves out the names an exception keeps', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\ws\\a.env': 'file', 'C:\\ws\\keep.env': 'file' }, '*.env', { exceptions: ['keep.env'] });
    expect(sorted(await blockedPaths(set, entry, inspectorOf(filesystem), 'win32', NEVER_CANCELLED))).toEqual(['C:\\ws\\a.env']);
  });

  it('returns a wholly blocked directory itself and nothing below it', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\ws\\secret\\x.txt': 'file', 'C:\\ws\\secret\\in\\y.txt': 'file' }, '/secret', { tool: 'Edit' });
    expect(await blockedPaths(set, entry, inspectorOf(filesystem), 'win32', NEVER_CANCELLED)).toEqual(['C:\\ws\\secret']);
    expect(filesystem.listingsOf('C:\\ws\\secret')).toBe(0);
  });

  it('keeps the depth bound on Windows paths, so a directory past the deepest match is not listed', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\outside\\x.txt': 'file', 'C:\\outside\\deep\\deeper\\x.txt': 'file' }, 'C:\\outside\\*.txt');
    expect(await blockedPaths(set, entry, inspectorOf(filesystem), 'win32', NEVER_CANCELLED)).toEqual(['C:\\outside\\x.txt']);
    expect(filesystem.listingsOf('C:\\outside')).toBe(1);
    expect(filesystem.listingsOf('C:\\outside\\deep')).toBe(0);
  });

  it('asks the filesystem only with native paths', async () => {
    const { filesystem, set, entry } = await ruleOf(ROOT_LEVEL_LAYOUT, '*.env');
    await blockedPaths(set, entry, inspectorOf(filesystem), 'win32', NEVER_CANCELLED);
    expect(filesystem.asked.length).toBeGreaterThan(0);
    expect(filesystem.asked.filter((asked) => !NATIVE_WINDOWS_PATH.test(asked))).toEqual([]);
  });
});

describe('denialMasks on the win32 flavour', () => {
  it('masks each denied file of a directory that holds the writable area', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\ws\\a.env': 'file', 'C:\\ws\\b.env': 'file', 'C:\\ws\\keep.txt': 'file' }, '/*.env');
    expect(sorted(await denialMasks([{ set, entry }], inspectorOf(filesystem), ['C:\\ws'], 'win32', NEVER_CANCELLED))).toEqual(['C:\\ws\\a.env', 'C:\\ws\\b.env']);
  });

  it('folds a wholly denied directory into one native mask', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\ws\\secret\\x.txt': 'file', 'C:\\ws\\secret\\in\\y.txt': 'file', 'C:\\ws\\open.txt': 'file' }, 'secret');
    expect(await denialMasks([{ set, entry }], inspectorOf(filesystem), ['C:\\ws'], 'win32', NEVER_CANCELLED)).toEqual(['C:\\ws\\secret']);
  });

  it('does not fold a denied directory that holds a kept mount below it', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\ws\\secret\\x.txt': 'file', 'C:\\ws\\secret\\tmp\\t.txt': 'file' }, 'secret');
    const masks = await denialMasks([{ set, entry }], inspectorOf(filesystem), ['C:\\ws', 'C:\\ws\\secret\\tmp'], 'win32', NEVER_CANCELLED);
    expect(masks).not.toContain('C:\\ws\\secret');
    expect(masks).toContain('C:\\ws\\secret\\x.txt');
  });

  it('does not fold a denied directory whose kept mount below it is spelt in another letter case', async () => {
    const { filesystem, set, entry } = await ruleOf({ 'C:\\ws\\secret\\x.txt': 'file', 'C:\\ws\\secret\\tmp\\t.txt': 'file' }, 'secret');
    const masks = await denialMasks([{ set, entry }], inspectorOf(filesystem), ['C:\\WS', 'C:\\WS\\SECRET\\TMP'], 'win32', NEVER_CANCELLED);
    expect(sorted(masks)).toEqual(['C:\\ws\\secret\\tmp\\t.txt', 'C:\\ws\\secret\\x.txt']);
  });

  it('drops a mask that a mask of another entry already covers', async () => {
    const filesystem = fakeWindowsFilesystem({ 'C:\\ws\\secret\\deep\\a.env': 'file', 'C:\\ws\\secret\\x.txt': 'file', 'C:\\ws\\open.txt': 'file' });
    const set = await windowsFileRules(filesystem, [windowsRuleSpec('/secret/deep/*.env'), windowsRuleSpec('/secret')]);
    const entries = set.entries.map((entry) => ({ set, entry }));
    expect(await denialMasks(entries, inspectorOf(filesystem), ['C:\\ws'], 'win32', NEVER_CANCELLED)).toEqual(['C:\\ws\\secret']);
  });
});

const sameAsPerEntry = async (layout: FakeWindowsLayout, specs: Array<[string, WindowsRuleOptions]>, expected: ReadonlyArray<readonly string[]>): Promise<void> => {
  const filesystem = fakeWindowsFilesystem(layout);
  const set = await windowsFileRules(filesystem, specs.map(([specifier, options]) => windowsRuleSpec(specifier, options)));
  const entries = set.entries.map((entry) => ({ set, entry }));
  const walk = await walkArea(entries, ['C:\\ws'], inspectorOf(filesystem), 'win32', NEVER_CANCELLED);
  for (const [index, { entry }] of entries.entries()) {
    expect(sorted(walk.blocked.get(entry) ?? [])).toEqual(sorted(expected[index] as readonly string[]));
    expect(sorted(await blockedPaths(set, entry, inspectorOf(fakeWindowsFilesystem(layout)), 'win32', NEVER_CANCELLED))).toEqual(sorted(expected[index] as readonly string[]));
  }
};

describe('walkArea', () => {
  it('blocks the same root-level and nested names as blockedPaths per entry', async () => {
    await sameAsPerEntry(ROOT_LEVEL_LAYOUT, [['/*.env', {}], ['*.env', { tool: 'Edit' }]], [['C:\\ws\\a.env'], ['C:\\ws\\a.env', 'C:\\ws\\sub\\b.env']]);
  });

  it('blocks the same entries as blockedPaths for an entry with exceptions and a wholly blocked directory', async () => {
    await sameAsPerEntry(
      { 'C:\\ws\\a.env': 'file', 'C:\\ws\\keep.env': 'file', 'C:\\ws\\secret\\x.txt': 'file' },
      [['*.env', { exceptions: ['keep.env'] }], ['/secret', { tool: 'Edit' }]],
      [['C:\\ws\\a.env'], ['C:\\ws\\secret']],
    );
  });

  it('blocks the hooks of nested repositories for the protected patterns', async () => {
    const filesystem = fakeWindowsFilesystem(NESTED_REPOS_LAYOUT);
    const protectedSet = await windowsProtectedSet(filesystem);
    const entries = protectedSet.patterns.entries.map((entry) => ({ set: protectedSet.patterns, entry }));
    const walk = await walkArea(entries, ['C:\\ws'], inspectorOf(filesystem), 'win32', NEVER_CANCELLED);
    const [hooks, config, configWorktree, commondir] = protectedSet.patterns.entries as FileRuleEntry[];
    expect(sorted(walk.blocked.get(hooks as FileRuleEntry) ?? [])).toEqual(['C:\\ws\\.git\\hooks', 'C:\\ws\\sub\\.git\\hooks', 'C:\\ws\\sub\\deep\\.git\\hooks']);
    expect(walk.blocked.get(config as FileRuleEntry)).toEqual(['C:\\ws\\sub\\.git\\config']);
    expect(walk.blocked.get(configWorktree as FileRuleEntry)).toEqual([]);
    expect(walk.blocked.get(commondir as FileRuleEntry)).toEqual([]);
  });

  const LINKED_LAYOUT: FakeWindowsLayout = {
    'C:\\ws\\src\\main.ts': 'file',
    'C:\\ws\\src\\out': { link: 'C:\\other' },
    'C:\\ws\\secret\\inner\\back': { link: 'C:\\elsewhere' },
    'C:\\ws\\a.env': 'file',
    'C:\\ws2\\lib\\ref': { link: 'C:\\ws\\src' },
    'C:\\ws2\\lib\\deep\\more\\x.txt': 'file',
    'C:\\other\\target.txt': 'file',
    'C:\\elsewhere\\e.txt': 'file',
    'C:\\outside\\x.txt': 'file',
    'C:\\outside\\deep\\deeper\\x.txt': 'file',
  };

  const linkedWalk = async () => {
    const filesystem = fakeWindowsFilesystem(LINKED_LAYOUT);
    const set = await windowsFileRules(filesystem, [windowsRuleSpec('/secret', { tool: 'Edit' }), windowsRuleSpec('*.env'), windowsRuleSpec('C:\\outside\\*.txt')]);
    const entries = set.entries.map((entry) => ({ set, entry }));
    const walk = await walkArea(entries, ['C:\\ws', 'C:\\ws2'], inspectorOf(filesystem), 'win32', NEVER_CANCELLED);
    return { filesystem, set, walk };
  };

  it('reports every link below the areas, including one below a wholly blocked directory', async () => {
    const { walk } = await linkedWalk();
    expect(sorted(walk.links)).toEqual(['C:\\ws2\\lib\\ref', 'C:\\ws\\secret\\inner\\back', 'C:\\ws\\src\\out']);
  });

  it('keeps the blockedPaths answer of each entry while walking the areas whole', async () => {
    const { set, walk } = await linkedWalk();
    const [secret, env, outside] = set.entries as FileRuleEntry[];
    expect(walk.blocked.get(secret as FileRuleEntry)).toEqual(['C:\\ws\\secret']);
    expect(walk.blocked.get(env as FileRuleEntry)).toEqual(['C:\\ws\\a.env']);
    expect(walk.blocked.get(outside as FileRuleEntry)).toEqual(['C:\\outside\\x.txt']);
  });

  it('does not descend into a link', async () => {
    const { filesystem } = await linkedWalk();
    expect(filesystem.listingsOf('C:\\other')).toBe(0);
    expect(filesystem.listingsOf('C:\\elsewhere')).toBe(0);
    expect(filesystem.listingsOf('C:\\ws\\src\\out')).toBe(0);
    expect(filesystem.listingsOf('C:\\ws2\\lib\\ref')).toBe(0);
  });

  it('lists every directory of the areas exactly once and keeps the depth bound outside them', async () => {
    const { filesystem } = await linkedWalk();
    for (const directory of ['C:\\ws', 'C:\\ws\\src', 'C:\\ws\\secret', 'C:\\ws\\secret\\inner', 'C:\\ws2', 'C:\\ws2\\lib', 'C:\\ws2\\lib\\deep', 'C:\\ws2\\lib\\deep\\more']) {
      expect([directory, filesystem.listingsOf(directory)]).toEqual([directory, 1]);
    }
    expect(filesystem.listingsOf('C:\\outside')).toBe(1);
    expect(filesystem.listingsOf('C:\\outside\\deep')).toBe(0);
    expect([...filesystem.listings.values()].every((count) => count === 1)).toBe(true);
  });

  it('lists a directory once when two areas spell it in different letter cases', async () => {
    const filesystem = fakeWindowsFilesystem(LINKED_LAYOUT);
    const set = await windowsFileRules(filesystem, [windowsRuleSpec('*.env')]);
    await walkArea(set.entries.map((entry) => ({ set, entry })), ['C:\\ws', 'C:\\WS'], inspectorOf(filesystem), 'win32', NEVER_CANCELLED);
    expect(filesystem.listingsOf('C:\\ws')).toBe(1);
    expect(filesystem.listingsOf('C:\\ws\\src')).toBe(1);
  });

  it('asks the filesystem only with native paths', async () => {
    const { filesystem } = await linkedWalk();
    expect(filesystem.asked.filter((asked) => !NATIVE_WINDOWS_PATH.test(asked))).toEqual([]);
  });

  it('stops at the first visit once the signal is aborted', async () => {
    const filesystem = fakeWindowsFilesystem(LINKED_LAYOUT);
    const set = await windowsFileRules(filesystem, [windowsRuleSpec('*.env')]);
    const controller = new AbortController();
    controller.abort(new Error('walk stopped'));
    await expect(walkArea(set.entries.map((entry) => ({ set, entry })), ['C:\\ws'], inspectorOf(filesystem), 'win32', controller.signal)).rejects.toThrow('walk stopped');
    expect(filesystem.totalListings()).toBe(0);
  });
});
