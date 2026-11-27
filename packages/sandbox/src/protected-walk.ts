import path from 'node:path';
import { candidatePathOf, comparablePathOf, componentCountOf, isPathBelow, isSamePath, fileRuleBlocks, matchDepthOf, nativePathOf } from '@momonga/foundation';
import type { FileRuleEntry, FileRuleSet, PathFlavour } from '@momonga/foundation';

export type EntryKind = 'file' | 'directory';

export type DirectoryEntry = { path: string; kind: EntryKind | 'other' };

export type Inspector = {
  kindOf(target: string): Promise<EntryKind | undefined>;
  children(directory: string): Promise<DirectoryEntry[]>;
};

export type LinkInspector = Inspector & { isSymbolicLink(target: string): Promise<boolean> };

export type RuleEntry = { set: FileRuleSet; entry: FileRuleEntry };

export type AreaWalk = { blocked: ReadonlyMap<FileRuleEntry, readonly string[]>; links: readonly string[] };

export const uniquePaths = (flavour: PathFlavour, values: readonly string[]): string[] => {
  const kept = new Map<string, string>();
  for (const value of values) {
    const key = comparablePathOf(flavour, value);
    if (!kept.has(key)) kept.set(key, value);
  }
  return [...kept.values()];
};

export const isUserDeny = (entry: FileRuleEntry): boolean =>
  entry.effect === 'deny' && entry.unresolved === null && (entry.tool === 'Read' || entry.tool === 'Edit');

const directoriesOf = (entry: FileRuleEntry, flavour: PathFlavour): string[] => [
  nativePathOf(flavour, entry.anchorDirectory),
  ...(entry.denyLexical === null ? [] : [nativePathOf(flavour, entry.lexicalDirectory)]),
];

const depthBoundOf = (entry: FileRuleEntry): number | undefined => {
  const bounds = [matchDepthOf(entry.exact), matchDepthOf(entry.exactLexical ?? entry.exact)];
  return bounds.includes(undefined) ? undefined : Math.max(...(bounds as number[]));
};

const depthOf = (flavour: PathFlavour, native: string): number => componentCountOf(candidatePathOf(flavour, native));

export const blockedPaths = async (set: FileRuleSet, entry: FileRuleEntry, port: Inspector, flavour: PathFlavour, signal: AbortSignal): Promise<string[]> => {
  const found: string[] = [];
  const depthBound = depthBoundOf(entry);
  const visit = async (candidate: string, kind: EntryKind | 'other'): Promise<void> => {
    signal.throwIfAborted();
    const blocked = fileRuleBlocks(set, entry, candidate, candidate);
    if (blocked) found.push(candidate);
    if (kind !== 'directory') return;
    const wholeDirectoryBlocked = blocked && (entry.exceptions.length === 0 || entry.blockedAsWhole);
    if (wholeDirectoryBlocked) return;
    if (!blocked && depthBound !== undefined && depthOf(flavour, candidate) >= depthBound) return;
    for (const child of await port.children(candidate)) await visit(child.path, child.kind);
  };
  for (const directory of directoriesOf(entry, flavour)) {
    const kind = await port.kindOf(directory);
    if (kind !== 'directory') continue;
    await visit(directory, 'directory');
  }
  return uniquePaths(flavour, found);
};

type Cover = { whole: boolean; masks: string[] };

const ancestorsOf = (flavour: PathFlavour, target: string): string[] => {
  const found: string[] = [];
  for (let current = path[flavour].dirname(target); ; current = path[flavour].dirname(current)) {
    found.push(current);
    if (current === path[flavour].dirname(current)) return found;
  }
};

const withoutCovered = (paths: readonly string[], flavour: PathFlavour): string[] => {
  const keys = new Set(paths.map((value) => comparablePathOf(flavour, value)));
  return paths.filter((candidate) => !ancestorsOf(flavour, path[flavour].resolve(candidate)).some((ancestor) => keys.has(comparablePathOf(flavour, ancestor))));
};

type PreparedDenial = {
  readonly set: FileRuleSet;
  readonly entry: FileRuleEntry;
  readonly wholeEligible: boolean;
  readonly depthBound: number | undefined;
};

export const denialMasks = async (entries: readonly RuleEntry[], port: Inspector, keptMounts: readonly string[], flavour: PathFlavour, signal: AbortSignal): Promise<string[]> => {
  const prepared: PreparedDenial[] = entries.map(({ set, entry }) => ({
    set,
    entry,
    wholeEligible: entry.exceptions.length === 0 || entry.blockedAsWhole,
    depthBound: depthBoundOf(entry),
  }));
  const foldable = (directory: string): boolean => !keptMounts.some((kept) => isSamePath(flavour, kept, directory) || isPathBelow(flavour, kept, directory));
  const visit = async (candidate: string, kind: EntryKind | 'other', activeEntries: readonly PreparedDenial[]): Promise<Cover> => {
    signal.throwIfAborted();
    let isBlocked = false;
    let isBlockedWhole = false;
    const candDepth = kind === 'directory' ? depthOf(flavour, candidate) : 0;
    const childEntries: PreparedDenial[] = [];
    for (const item of activeEntries) {
      const entryBlocked = fileRuleBlocks(item.set, item.entry, candidate, candidate);
      if (entryBlocked) {
        isBlocked = true;
        if (item.wholeEligible) isBlockedWhole = true;
      }
      if (kind === 'directory' && (entryBlocked || item.depthBound === undefined || candDepth < item.depthBound)) {
        childEntries.push(item);
      }
    }
    if (kind !== 'directory') return { whole: isBlocked, masks: [] };
    if (isBlockedWhole && foldable(candidate)) return { whole: true, masks: [] };
    if (childEntries.length === 0) return { whole: false, masks: [] };
    const covers: Array<[string, Cover]> = [];
    for (const child of await port.children(candidate)) covers.push([child.path, await visit(child.path, child.kind, childEntries)]);
    const complete = covers.length === 0 ? isBlocked : covers.every(([, cover]) => cover.whole);
    if (complete && foldable(candidate)) return { whole: true, masks: [] };
    return { whole: false, masks: covers.flatMap(([childPath, cover]) => (cover.whole ? [childPath] : cover.masks)) };
  };
  const roots = uniquePaths(flavour, entries.flatMap(({ entry }) => directoriesOf(entry, flavour)));
  const masks: string[] = [];
  for (const root of roots) {
    if ((await port.kindOf(root)) !== 'directory') continue;
    const cover = await visit(root, 'directory', prepared);
    masks.push(...(cover.whole ? [root] : cover.masks));
  }
  return withoutCovered(uniquePaths(flavour, masks), flavour);
};

export const listingOnce = <T extends Inspector>(port: T, flavour: PathFlavour): T => {
  const listed = new Map<string, Promise<DirectoryEntry[]>>();
  return {
    ...port,
    children: (directory: string): Promise<DirectoryEntry[]> => {
      const key = comparablePathOf(flavour, directory);
      const known = listed.get(key);
      if (known !== undefined) return known;
      const listing = port.children(directory);
      listed.set(key, listing);
      return listing;
    },
  };
};

export const walkArea = async (entries: readonly RuleEntry[], areas: readonly string[], port: LinkInspector, flavour: PathFlavour, signal: AbortSignal): Promise<AreaWalk> => {
  const once = listingOnce(port, flavour);
  const links: string[] = [];
  const visited = new Set<string>();
  const visit = async (directory: string): Promise<void> => {
    signal.throwIfAborted();
    const key = comparablePathOf(flavour, directory);
    if (visited.has(key)) return;
    visited.add(key);
    for (const child of await once.children(directory)) {
      if (child.kind === 'directory') await visit(child.path);
      else if (child.kind === 'other' && (await port.isSymbolicLink(child.path))) links.push(child.path);
    }
  };
  for (const area of areas) if ((await port.kindOf(area)) === 'directory') await visit(area);
  const blocked = new Map<FileRuleEntry, readonly string[]>();
  for (const { set, entry } of entries) blocked.set(entry, await blockedPaths(set, entry, once, flavour, signal));
  return { blocked, links: uniquePaths(flavour, links) };
};
