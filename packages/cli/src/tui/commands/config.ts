import { A11Y_SETTINGS, switchWordOf } from '../screen/a11y.ts';
import { NOTIFY_MODES } from '../screen/notify.ts';
import { THEME_IDS } from '../screen/theme.ts';
import type { LiveSetting } from '../settings-screen.tsx';
import type { SlashCommand } from '../slash.ts';

const notifyRow: LiveSetting = {
  name: 'notify',
  store: async (context, value, signal) => {
    const chosen = NOTIFY_MODES.find((mode) => mode === value);
    if (chosen !== undefined) await context.display.storeNotify(chosen, signal);
  },
};

const a11yRows: readonly LiveSetting[] = A11Y_SETTINGS.map(({ name, setting }) => ({
  name,
  store: (context, value, signal) => context.display.storeA11y(setting, value === switchWordOf(true), signal),
}));

const suggestionsRow: LiveSetting = {
  name: 'suggestions',
  store: (context, value, signal) => context.display.storeTui('promptSuggestions', value === switchWordOf(true), signal),
};

const themeSetting: LiveSetting = {
  name: 'theme',
  store: async (context, value, signal) => {
    const chosen = THEME_IDS.find((id) => id === value);
    if (chosen !== undefined) await context.display.storeTheme(chosen, signal);
  },
};

const promptSuggestionsSetting: LiveSetting = { name: 'prompt-suggestions', store: suggestionsRow.store };

const sidebarSetting: LiveSetting = {
  name: 'sidebar',
  store: (context, value, signal) => context.display.storeTui('sidebar', value === switchWordOf(true), signal),
};

export const liveSettings = (): readonly LiveSetting[] => [notifyRow, ...a11yRows, suggestionsRow, themeSetting, promptSuggestionsSetting, sidebarSetting];

export const configCommand: SlashCommand = {
  name: 'config',
  description: 'open the settings screen',
  standalone: true,
  needsSession: false,
  run: async (_args, context) => {
    await context.openSettings?.(liveSettings());
  },
};
