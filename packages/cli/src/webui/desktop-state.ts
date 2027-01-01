import path from 'node:path';
import { hostPaths, parseOutsideJson } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import type { CliPorts } from '../ports.ts';

export type DesktopState = {
  readonly version: 1;
  readonly lastFolder?: string;
  readonly recentFolders: readonly string[];
  readonly launchAtLogin: boolean;
};

const MAX_RECENT_FOLDERS = 12;

export const desktopStateFileOf = (paths: MomongaPaths): string => path.join(paths.state, 'desktop-state.json');

export const canonicalizeFolder = async (folder: string, signal: AbortSignal): Promise<string> => {
  const absolute = path.resolve(folder);
  try {
    return await hostPaths(signal).canonicalPath(absolute);
  } catch (error) {
    if (signal.aborted) throw error;
    return absolute;
  }
};

const dedupeFolders = async (folders: readonly unknown[], signal: AbortSignal): Promise<string[]> => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of folders) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed === '') continue;
    const canonical = await canonicalizeFolder(trimmed, signal);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    result.push(canonical);
    if (result.length >= MAX_RECENT_FOLDERS) break;
  }
  return result;
};

export const loadDesktopState = async (ports: CliPorts, paths: MomongaPaths): Promise<DesktopState> => {
  try {
    const raw = await ports.files.readTextIfPresent(desktopStateFileOf(paths));
    if (raw === undefined) {
      return { version: 1, recentFolders: [], launchAtLogin: false };
    }
    const parsed = parseOutsideJson(raw) as Partial<DesktopState>;
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) {
      return { version: 1, recentFolders: [], launchAtLogin: false };
    }
    const lastFolder =
      typeof parsed.lastFolder === 'string' && parsed.lastFolder.trim() !== ''
        ? await canonicalizeFolder(parsed.lastFolder.trim(), ports.interrupt)
        : undefined;
    const recentFolders = Array.isArray(parsed.recentFolders)
      ? await dedupeFolders(parsed.recentFolders, ports.interrupt)
      : [];
    return {
      version: 1,
      ...(lastFolder === undefined ? {} : { lastFolder }),
      recentFolders,
      launchAtLogin: parsed.launchAtLogin === true,
    };
  } catch (error) {
    if (ports.interrupt.aborted) throw error;
    return { version: 1, recentFolders: [], launchAtLogin: false };
  }
};

export const saveDesktopState = async (ports: CliPorts, paths: MomongaPaths, state: DesktopState): Promise<void> => {
  await ports.files.writeTextAtomically(desktopStateFileOf(paths), `${JSON.stringify(state, null, 2)}\n`, 0o600);
};

export const recordRecentFolder = async (
  ports: CliPorts,
  paths: MomongaPaths,
  folder: string,
): Promise<DesktopState> => {
  const canonical = await canonicalizeFolder(folder.trim(), ports.interrupt);
  const current = await loadDesktopState(ports, paths);
  const nextRecent = [canonical, ...current.recentFolders.filter((entry) => entry !== canonical)].slice(0, MAX_RECENT_FOLDERS);
  const next: DesktopState = {
    version: 1,
    lastFolder: canonical,
    recentFolders: nextRecent,
    launchAtLogin: current.launchAtLogin,
  };
  await saveDesktopState(ports, paths, next);
  return next;
};
