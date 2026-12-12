import { defaultTuiSettings, honouredPartOf } from '@momonga/config';
import type { ResolvedTuiSettings, SettingsSnapshot } from '@momonga/config';
import { isRecord } from '@momonga/foundation';
import { NOTIFY_MODES } from './screen/notify.ts';
import { THEME_IDS } from './screen/theme.ts';

const accepted = (key: keyof ResolvedTuiSettings, value: unknown, fallback: unknown): boolean => {
  if (typeof value !== typeof fallback) return false;
  if (key === 'theme') return THEME_IDS.some((id) => id === value);
  if (key === 'notify') return NOTIFY_MODES.some((mode) => mode === value);
  return true;
};

export const effectiveTuiOf = (snapshot: SettingsSnapshot): ResolvedTuiSettings => {
  const resolved: Record<string, unknown> = { ...defaultTuiSettings() };
  const defaults = defaultTuiSettings() as unknown as Record<string, unknown>;
  for (const key of Object.keys(defaults) as (keyof ResolvedTuiSettings)[]) {
    for (const view of snapshot.layers.toReversed()) {
      const tui = honouredPartOf(view.layer, view.document)['tui'];
      if (isRecord(tui) && Object.hasOwn(tui, key) && accepted(key, tui[key], defaults[key])) {
        resolved[key] = tui[key];
        break;
      }
    }
  }
  return resolved as unknown as ResolvedTuiSettings;
};
