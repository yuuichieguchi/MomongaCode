import type { ProjectMandateState, SettingsSnapshot } from '@momonga/config';
import { MANDATE_SECTION, OPEN_SETTINGS_FILE_ROW, MANDATE_ROW, SETTINGS_LINKS, SETTING_ROWS, SETTING_SECTIONS, currentOf, mandateRowValue, settingLeaves, settingsLinkLabel, shownValue } from '../settings-screen.tsx';
import type { OpenedTarget, SettingLeaf, SettingPresentation, SettingSection, SettingsLink, SettingSource } from '../settings-screen.tsx';
import { displayWidth } from '../screen/wrap.ts';
import { SETTING_DESCRIPTIONS } from './descriptions.ts';
import { rowMatches } from './row-matches.ts';

export const SETTINGS_TABS = ['general', 'advanced'] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export type SettingsEntry = {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly opens: boolean;
  readonly disabled: boolean;
  readonly section: SettingSection | undefined;
  readonly description: string;
  readonly target: OpenedTarget;
  readonly ring: readonly unknown[] | undefined;
  readonly current: unknown;
};

export type ListedItem = { readonly kind: 'heading'; readonly label: string } | { readonly kind: 'row'; readonly entry: SettingsEntry };

const GENERAL_IDS = ['style', 'tui.theme', 'tui.notify', 'tui.screenReader', 'tui.reducedMotion', 'tui.screen', 'tui.mouse', 'tui.copyOnSelect', 'tui.attachFileMentions', 'tui.promptSuggestions', 'tui.sidebar', 'permissions', 'context.autoCompact', 'models', 'models.effort', 'sandbox', 'autoUpdates'] as const;

const VALUE_COLUMN_GAP = 4;

const OPEN_ID = 'open';
const MANDATE_ID = 'mandate';

const NOTES: Readonly<Record<SettingSource, string>> = { default: '', user: '', project: ' (project file)', local: ' (local file)' };

const descriptionOf = (id: string): string => {
  const description = SETTING_DESCRIPTIONS[id];
  if (description === undefined) throw new Error(`the settings screen has no description for ${id}`);
  return description;
};

const ringOf = (leaf: SettingLeaf): readonly unknown[] | undefined => {
  if (leaf.kind === 'toggle') return [false, true];
  return leaf.kind === 'choice' ? (leaf.schema['enum'] as readonly unknown[]) : undefined;
};

const settingEntry = (snapshot: SettingsSnapshot, leaf: SettingLeaf, presentation: SettingPresentation): SettingsEntry => {
  const { value, source } = currentOf(snapshot, leaf.path);
  const current = value ?? presentation.standing;
  const ring = ringOf(leaf);
  return {
    id: leaf.key,
    label: presentation.label,
    value: `${shownValue(current)}${NOTES[source]}`,
    opens: ring === undefined,
    disabled: false,
    section: presentation.section,
    description: descriptionOf(leaf.key),
    target: { kind: 'setting', leaf, presentation },
    ring,
    current,
  };
};

const linkEntry = (id: string, link: SettingsLink, commands: readonly { readonly name: string }[]): SettingsEntry => ({
  id,
  label: settingsLinkLabel(link),
  value: '',
  opens: true,
  disabled: link.command !== undefined && !commands.some((candidate) => candidate.name === link.command),
  section: link.section,
  description: descriptionOf(id),
  target: { kind: 'link', link },
  ring: undefined,
  current: undefined,
});

const openEntry: SettingsEntry = { id: OPEN_ID, label: OPEN_SETTINGS_FILE_ROW, value: '', opens: true, disabled: false, section: undefined, description: descriptionOf(OPEN_ID), target: { kind: 'open' }, ring: undefined, current: undefined };

const mandateEntry = (mandate: ProjectMandateState): SettingsEntry => ({
  id: MANDATE_ID,
  label: MANDATE_ROW,
  value: mandateRowValue(mandate),
  opens: true,
  disabled: false,
  section: MANDATE_SECTION,
  description: descriptionOf(MANDATE_ID),
  target: { kind: 'mandate', mandate },
  ring: undefined,
  current: undefined,
});

export const settingsEntries = (snapshot: SettingsSnapshot, commands: readonly { readonly name: string }[], mandate: ProjectMandateState | undefined): readonly SettingsEntry[] => {
  const leaves = settingLeaves();
  const entries: SettingsEntry[] = [openEntry];
  for (const section of SETTING_SECTIONS) {
    for (const [id, link] of Object.entries(SETTINGS_LINKS)) if (link.section === section) entries.push(linkEntry(id, link, commands));
    for (const leaf of leaves) {
      const presentation = SETTING_ROWS[leaf.key];
      if (presentation?.section === section) entries.push(settingEntry(snapshot, leaf, presentation));
    }
    if (section === MANDATE_SECTION && mandate !== undefined) entries.push(mandateEntry(mandate));
  }
  return entries;
};

const isGeneral = (entry: SettingsEntry): boolean => GENERAL_IDS.some((id) => id === entry.id);

export const valueColumnOf = (entries: readonly SettingsEntry[]): number =>
  Math.max(0, ...entries.filter((entry) => isGeneral(entry) && entry.value !== '').map((entry) => displayWidth(entry.label))) + VALUE_COLUMN_GAP;

const underHeadings = (entries: readonly SettingsEntry[]): ListedItem[] => {
  const items: ListedItem[] = [];
  let section: SettingSection | undefined;
  for (const entry of entries) {
    if (entry.section !== undefined && entry.section !== section) items.push({ kind: 'heading', label: entry.section });
    section = entry.section;
    items.push({ kind: 'row', entry });
  }
  return items;
};

const generalItems = (entries: readonly SettingsEntry[]): ListedItem[] =>
  GENERAL_IDS.flatMap((id) => {
    const entry = entries.find((candidate) => candidate.id === id);
    return entry === undefined ? [] : [{ kind: 'row', entry } as const];
  });

export const listedItems = (entries: readonly SettingsEntry[], tab: SettingsTab, search: string): readonly ListedItem[] => {
  if (search !== '') return underHeadings(entries.filter((entry) => rowMatches({ label: entry.label, value: entry.value, description: entry.description, section: entry.section ?? '' }, search)));
  return tab === 'general' ? generalItems(entries) : underHeadings(entries.filter((entry) => !isGeneral(entry)));
};
