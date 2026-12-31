import path from 'node:path';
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

export const loadDesktopState = async (ports: CliPorts, paths: MomongaPaths): Promise<DesktopState> => {
  try {
    const raw = await ports.files.readTextIfPresent(desktopStateFileOf(paths));
    if (raw === undefined) {
      return { version: 1, recentFolders: [], launchAtLogin: false };
    }
    const parsed = JSON.parse(raw) as Partial<DesktopState>;
    if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1) {
      return { version: 1, recentFolders: [], launchAtLogin: false };
    }
    return {
      version: 1,
      ...(typeof parsed.lastFolder === 'string' && parsed.lastFolder.trim() !== '' ? { lastFolder: parsed.lastFolder } : {}),
      recentFolders: Array.isArray(parsed.recentFolders)
        ? parsed.recentFolders.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').slice(0, MAX_RECENT_FOLDERS)
        : [],
      launchAtLogin: parsed.launchAtLogin === true,
    };
  } catch {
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
  const current = await loadDesktopState(ports, paths);
  const nextRecent = [folder, ...current.recentFolders.filter((entry) => entry !== folder)].slice(0, MAX_RECENT_FOLDERS);
  const next: DesktopState = {
    version: 1,
    lastFolder: folder,
    recentFolders: nextRecent,
    launchAtLogin: current.launchAtLogin,
  };
  await saveDesktopState(ports, paths, next);
  return next;
};
