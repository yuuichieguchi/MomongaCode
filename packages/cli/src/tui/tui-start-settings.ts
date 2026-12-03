import type { PlanProfiles } from '@momonga/config';
import { ConfigError, defaultTuiSettings, honouredPartOf, loadSettings, loadUserSettings, readSettingsSnapshot } from '@momonga/config';
import type { ResolvedTuiSettings } from '@momonga/config';
import { isRecord } from '@momonga/foundation';
import type { SettingSource } from './settings-screen.tsx';

export type TuiKey = keyof ResolvedTuiSettings;

export type TuiStart =
  | { readonly kind: 'loaded'; readonly settings: ResolvedTuiSettings; readonly sources: Readonly<Record<TuiKey, SettingSource>> }
  | { readonly kind: 'broken'; readonly file: string | undefined; readonly message: string };

export type TuiStartPlace = { readonly env: Readonly<Record<string, string | undefined>>; readonly home: string; readonly projectDir: string; readonly userFile: string; readonly signal: AbortSignal; readonly isTrusted: () => Promise<boolean>; readonly planProfiles: PlanProfiles };

const brokenBy = async (file: string | undefined, read: () => Promise<unknown>): Promise<TuiStart | undefined> => {
  try {
    await read();
    return undefined;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { kind: 'broken', file, message: error.message };
  }
};

export const readTuiStart = async ({ env, home, projectDir, userFile, signal, isTrusted, planProfiles }: TuiStartPlace): Promise<TuiStart> => {
  const trusted = await isTrusted();
  const userBroken = await brokenBy(userFile, () => loadUserSettings({ env, home, signal, planProfiles }));
  if (userBroken !== undefined) return userBroken;
  let settings: ResolvedTuiSettings = defaultTuiSettings();
  const layersBroken = await brokenBy(undefined, async () => {
    settings = (await loadSettings({ env, home, projectDir, cli: {}, trust: { isTrusted: () => trusted }, signal, planProfiles })).settings.tui;
  });
  if (layersBroken !== undefined) return layersBroken;
  const snapshot = await readSettingsSnapshot({ env, home, projectDir, trusted, signal, planProfiles });
  const keys = Object.keys(defaultTuiSettings()) as TuiKey[];
  const merged = settings;
  const sourceOf = (key: TuiKey): SettingSource => {
    for (const view of snapshot.layers.toReversed()) {
      const tui = honouredPartOf(view.layer, view.document)['tui'];
      if (isRecord(tui) && Object.hasOwn(tui, key) && tui[key] === merged[key]) return view.layer;
    }
    return 'default';
  };
  return { kind: 'loaded', settings, sources: Object.fromEntries(keys.map((key) => [key, sourceOf(key)])) as Record<TuiKey, SettingSource> };
};

export const setByPerson = (start: Extract<TuiStart, { kind: 'loaded' }>, key: TuiKey): boolean => start.sources[key] !== 'default';
