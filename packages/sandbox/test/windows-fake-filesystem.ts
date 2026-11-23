import path from 'node:path';
import { EMPTY_PROTECTED_SET, compileFileRuleSet, patternPathOf, ruleEnforcementOf } from '@momonga/foundation';
import type { FileRuleSet, FileRuleSpec, PathResolution, ProtectedSet } from '@momonga/foundation';

const win = path.win32;

export type FakeWindowsNode = 'directory' | 'file' | 'unreachable' | { link: string };

export type FakeWindowsLayout = Readonly<Record<string, FakeWindowsNode>>;

export type FakeWindowsEntry = { path: string; kind: 'file' | 'directory' | 'other' };

export type FakeWindowsFilesystem = {
  kindOf(target: string): Promise<'file' | 'directory' | undefined | 'unreachable'>;
  isSymbolicLink(target: string): Promise<boolean>;
  realpath(target: string): Promise<string>;
  children(directory: string): Promise<FakeWindowsEntry[] | 'unreachable'>;
  readonly listings: ReadonlyMap<string, number>;
  readonly asked: readonly string[];
  listingsOf(directory: string): number;
  readonly totalListings: () => number;
};

const keyOf = (target: string): string => {
  const normal = win.normalize(target);
  return (normal.length > 3 && normal.endsWith('\\') ? normal.slice(0, -1) : normal).toLowerCase();
};

const errorOf = (code: string, target: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: ${target}`), { code });

export const fakeWindowsFilesystem = (layout: FakeWindowsLayout): FakeWindowsFilesystem => {
  const nodes = new Map<string, { name: string; node: FakeWindowsNode }>();
  const add = (target: string, node: FakeWindowsNode): void => {
    const normal = win.normalize(target);
    for (let parent = win.dirname(normal); ; parent = win.dirname(parent)) {
      if (!nodes.has(keyOf(parent))) nodes.set(keyOf(parent), { name: parent, node: 'directory' });
      if (parent === win.dirname(parent)) break;
    }
    nodes.set(keyOf(normal), { name: normal, node });
  };
  for (const [target, node] of Object.entries(layout)) add(target, node);
  const listings = new Map<string, number>();
  const asked: string[] = [];

  const resolve = (target: string, hops = 0): { kind: 'found'; path: string; node: FakeWindowsNode } | { kind: 'missing' } | { kind: 'unreachable' } => {
    if (hops > 40) return { kind: 'unreachable' };
    const parts = win.normalize(target).split('\\').filter((part) => part !== '');
    let current = `${parts[0] as string}\\`;
    const root = nodes.get(keyOf(current));
    if (root === undefined) return { kind: 'missing' };
    let node: FakeWindowsNode = root.node;
    for (const part of parts.slice(1)) {
      if (node === 'unreachable') return { kind: 'unreachable' };
      if (node !== 'directory') return { kind: 'missing' };
      const next = nodes.get(keyOf(win.join(current, part)));
      if (next === undefined) return { kind: 'missing' };
      if (typeof next.node === 'object') {
        const followed = resolve(next.node.link, hops + 1);
        if (followed.kind !== 'found') return followed;
        current = followed.path;
        node = followed.node;
        continue;
      }
      current = next.name;
      node = next.node;
    }
    return { kind: 'found', path: current, node };
  };

  const parentResolved = (target: string): ReturnType<typeof resolve> => {
    const normal = win.normalize(target);
    const parent = win.dirname(normal);
    if (parent === normal) return resolve(normal);
    const above = resolve(parent);
    if (above.kind !== 'found') return above;
    if (above.node === 'unreachable') return { kind: 'unreachable' };
    if (above.node !== 'directory') return { kind: 'missing' };
    const own = nodes.get(keyOf(win.join(above.path, win.basename(normal))));
    return own === undefined ? { kind: 'missing' } : { kind: 'found', path: own.name, node: own.node };
  };

  return {
    listings,
    asked,
    listingsOf: (directory) => listings.get(keyOf(directory)) ?? 0,
    totalListings: () => [...listings.values()].reduce((sum, count) => sum + count, 0),
    kindOf: async (target) => {
      asked.push(target);
      const found = resolve(target);
      if (found.kind === 'missing') return undefined;
      if (found.kind === 'unreachable' || found.node === 'unreachable') return 'unreachable';
      return found.node === 'directory' ? 'directory' : 'file';
    },
    isSymbolicLink: async (target) => {
      asked.push(target);
      const own = parentResolved(target);
      return own.kind === 'found' && typeof own.node === 'object';
    },
    realpath: async (target) => {
      asked.push(target);
      const found = resolve(target);
      if (found.kind === 'missing') throw errorOf('ENOENT', target);
      if (found.kind === 'unreachable' || found.node === 'unreachable') throw errorOf('EACCES', target);
      return found.path;
    },
    children: async (directory) => {
      asked.push(directory);
      listings.set(keyOf(directory), (listings.get(keyOf(directory)) ?? 0) + 1);
      const found = resolve(directory);
      if (found.kind === 'unreachable' || (found.kind === 'found' && found.node === 'unreachable')) return 'unreachable';
      if (found.kind === 'missing' || found.node !== 'directory') return [];
      const prefix = keyOf(found.path);
      const below = [...nodes.entries()].filter(([key]) => key !== prefix && keyOf(win.dirname(key)) === prefix);
      return below
        .map(([, { name, node }]) => ({ path: win.join(directory, win.basename(name)), kind: typeof node === 'object' ? ('other' as const) : node === 'directory' ? ('directory' as const) : node === 'file' ? ('file' as const) : ('directory' as const) }))
        .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    },
  };
};

export const NATIVE_WINDOWS_PATH = /^[A-Z]:\\/;

export type WindowsInspector = {
  kindOf(target: string): Promise<'file' | 'directory' | undefined>;
  children(directory: string): Promise<FakeWindowsEntry[]>;
  isSymbolicLink(target: string): Promise<boolean>;
};

export const inspectorOf = (filesystem: FakeWindowsFilesystem): WindowsInspector => ({
  kindOf: async (target) => {
    const kind = await filesystem.kindOf(target);
    return kind === 'unreachable' ? undefined : kind;
  },
  children: async (directory) => {
    const found = await filesystem.children(directory);
    return found === 'unreachable' ? [] : found;
  },
  isSymbolicLink: (target) => filesystem.isSymbolicLink(target),
});

export const WINDOWS_ROOT = 'C:\\ws';

export const WINDOWS_HOME = 'C:\\Users\\me';

const canonicaliseIn =
  (filesystem: FakeWindowsFilesystem) =>
  async (absolute: string): Promise<PathResolution> => {
    try {
      return { ok: true, path: await filesystem.realpath(absolute) };
    } catch {
      return { ok: true, path: win.normalize(absolute) };
    }
  };

export type WindowsRuleOptions = { tool?: FileRuleSpec['tool']; effect?: FileRuleSpec['effect']; exceptions?: readonly string[]; roots?: readonly string[] };

export const windowsRuleSpec = (specifier: string, options: WindowsRuleOptions = {}): FileRuleSpec => {
  const tool = options.tool ?? 'Read';
  const effect = options.effect ?? 'deny';
  const roots = options.roots ?? [WINDOWS_ROOT];
  return {
    ruleIndex: 0,
    tool,
    access: tool === 'Edit' ? 'write' : 'read',
    effect,
    specifier,
    exceptions: options.exceptions ?? [],
    context: { roots, home: WINDOWS_HOME, settingsRoot: roots[0] as string, effect },
    provenance: { ruleText: `${tool}(${specifier})`, layer: 'user', source: 'user-settings' },
  };
};

export const windowsFileRules = async (filesystem: FakeWindowsFilesystem, specs: readonly FileRuleSpec[], roots: readonly string[] = [WINDOWS_ROOT], exemptDirectory: string | null = null): Promise<FileRuleSet> =>
  await compileFileRuleSet(
    specs.map((spec, ruleIndex) => ({ ...spec, ruleIndex })),
    roots,
    exemptDirectory,
    canonicaliseIn(filesystem),
    () => true,
    'win32',
    ruleEnforcementOf('mxc'),
  );

export const PROTECTED_GIT_ENTRY_NAMES = ['hooks', 'config', 'config.worktree', 'commondir'] as const;

export const protectedGitPatternSpecifiers = (roots: readonly string[]): string[] =>
  roots.flatMap((root) => PROTECTED_GIT_ENTRY_NAMES.map((name) => `//${patternPathOf('win32', root).slice(1)}/**/.git/${name}`));

export type WindowsProtectedOptions = { roots?: readonly string[]; literals?: readonly string[]; moduleAnchors?: readonly string[]; worktreeAnchors?: readonly string[]; patterns?: boolean };

export const windowsProtectedSet = async (filesystem: FakeWindowsFilesystem, options: WindowsProtectedOptions = {}): Promise<ProtectedSet> => {
  const roots = options.roots ?? [WINDOWS_ROOT];
  const specifiers = options.patterns === false ? [] : protectedGitPatternSpecifiers(roots);
  const patterns = await compileFileRuleSet(
    specifiers.map((specifier, ruleIndex) => ({
      ruleIndex,
      tool: 'Edit' as const,
      access: 'write' as const,
      effect: 'deny' as const,
      specifier,
      exceptions: [],
      context: { roots, home: '/', settingsRoot: '/', effect: 'deny' as const },
      provenance: { ruleText: 'protected set', layer: 'protected' as const, source: 'momonga' },
    })),
    roots,
    null,
    canonicaliseIn(filesystem),
    () => true,
    'win32',
    'exact-paths',
  );
  return {
    ...EMPTY_PROTECTED_SET,
    roots: [...roots],
    names: ['.git'],
    literals: [...(options.literals ?? [])],
    moduleAnchors: [...(options.moduleAnchors ?? [])],
    worktreeAnchors: [...(options.worktreeAnchors ?? [])],
    patterns,
  };
};
