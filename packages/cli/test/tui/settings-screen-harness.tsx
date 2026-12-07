import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { loadUserSettings, writeTuiSetting } from '@momonga/config';
import { testKernelLock } from '@momonga/testkit';
import type { AppProps } from '../../src/tui/app.tsx';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import type { FakePlanOptions } from '../fake-plan-gateway.tsx';
import { KEYS } from '../ink-helpers.ts';
import { startAtRealTiming } from './keys-shown-screen.tsx';
import type { AtRealTiming, Shown } from './keys-shown-screen.tsx';
import type { FakeScreenSize } from './screen-fakes.ts';
import type { Place } from './settings-harness.tsx';

export const TITLE_ROW = 'Settings   General   Advanced';
export const SEARCH_PLACEHOLDER = 'Search settings…';
export const LIST_HINT = '↑/↓ to move · ←/→ to change · enter to change or open · type to search · esc: close';
export const LIST_HINT_SEARCHING = '↑/↓ to move · ←/→ to change · enter to change or open · type to search · esc: clear the search';
export const TABS_HINT = '←/→ to switch tabs · ↓ to the list · esc: close';
export const TABS_HINT_SEARCHING = '←/→ to switch tabs · ↓ to the list · esc: clear the search';
export const NO_MATCH = 'no match';
export const APPLIES_NEXT_SESSION_TEXT = 'applies from the next session';
export const SANDBOX_QUESTION = 'Run commands without a sandbox?';
export const BUBBLEWRAP_UNUSABLE = 'bubblewrap cannot be used here: bwrap is not available at /usr/bin/bwrap; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap)';
export const MXC_UNUSABLE = 'mxc cannot be used here: this build has no Windows sandbox program';
export const CHAT_FOOTER = '◇ manual';

export const GENERAL_ROWS = [
  'Output style  /style ›',
  'Theme',
  'Notify when a run ends or needs you',
  'Screen-reader display',
  'Reduced motion',
  'Screen mode at start',
  'Mouse',
  'Copy on select',
  'Attach @files when sending',
  'Prompt suggestions',
  'Sidebar',
  'Start mode, rules and directories  /permissions ›',
  'Automatic compaction',
  'Models ›',
  'Reasoning effort of a model with none saved',
  'Sandbox',
  'Automatic updates',
] as const;

export type DescribedRow = { readonly label: string; readonly section: string; readonly description: string };

export const DESCRIBED_ROWS: readonly DescribedRow[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'settings-descriptions.json'), 'utf8')) as DescribedRow[];

export const descriptionOf = (label: string): string => {
  const found = DESCRIBED_ROWS.find((row) => row.label === label);
  if (found === undefined) throw new Error(`no description for ${label}`);
  return found.description;
};

const GENERAL_FIXTURE_LABELS: readonly string[] = GENERAL_ROWS.map((row) => row.replace(/ ›$/, ''));

export const TODAYS_ORDER: readonly string[] = [
  'Open the settings file',
  'Output style  /style',
  'Theme',
  'Notify when a run ends or needs you',
  'Screen-reader display',
  'Reduced motion',
  'Screen mode at start',
  'Mouse',
  'Copy on select',
  'Attach @files when sending',
  'Prompt suggestions',
  'Sidebar',
  'Start mode, rules and directories  /permissions',
  'Approvals by folder',
  'VIGIL trace contracts',
  'SkillGuard confinement',
  'Skill policies by name',
  'Trace policy conditions',
  'Inbound session messages',
  'Adaptive budget',
  'Automatic compaction',
  'Start compaction at (% of the room above the fixed prefix)',
  'Cache prefix',
  'Output formatters',
  'Loop guidance',
  'Observed capacity',
  'Unbounded output reserve',
  'Language servers  /lsp',
  'Tool deferral',
  'Concise tool descriptions',
  'ripgrep program',
  'Time a shell command may run when the model names none (ms)',
  'Longest time the model may give a shell command (ms)',
  'What happens to a shell command at its time',
  'Time a background shell command may run when the model names none (ms)',
  'Longest time the model may give a background shell command (ms)',
  'Time without output after a shell command ended before its output is read no further (ms)',
  'Time a file search may run (ms)',
  'Time a Git or forge operation may run (ms)',
  'Web search provider',
  'SearXNG URL',
  'Language servers (LSP)',
  'LSP diagnostics after Edit and Write',
  'Computer use',
  'Reflection',
  'Reflection token limit',
  'Forget after (days)',
  'Repository facts',
  'Auto review',
  'Verification commands',
  'Verification manifests',
  'Require a completion condition',
  'Check commands by folder',
  'MCP servers  /mcp',
  'Enable every server of .mcp.json',
  'Tool idle timeout of URL servers (ms)',
  'Tool idle timeout of command servers (ms)',
  'Tool total timeout (ms)',
  'Connect timeout (ms)',
  'Resident memory bound per command server (MB, 0 turns off)',
  'Idle disconnect time of MCP servers (ms, 0 turns off)',
  'Hooks  /hooks',
  'Models',
  'Reasoning effort of a model with none saved',
  'Schema dialects',
  'Environment variables',
  'Variables treated as credentials',
  'Variables kept for commands',
  'Value patterns of credentials',
  'Plain-text token files',
  'HTTP proxy',
  'HTTPS proxy',
  'No proxy for',
  'Extra CA files',
  'Proxy from the environment',
  'Sandbox',
  'Network of a sandboxed command',
  'Unix sockets a command may connect to',
  'OTLP endpoint',
  'OTLP headers',
  'Capture message content',
  'Retention of every store (days)',
  'Prices',
  'Money limit of a run (USD)',
  'Ceiling on the money a mandate may declare (USD)',
  'Ceiling on the tokens a mandate may declare',
  'Ceiling on the time a mandate may declare (ms)',
  'Mandates by name',
  "This folder's mandate",
  'Issues the watch takes',
  'Forges for pull request operations',
  'Protected branches (a push always asks you)',
  'Approval class by operation (rule or always)',
  'Automatic updates',
  'Time an update transfer may wait for an answer or for data (ms)',
  'Time a starting daemon process may go without reporting progress before it is restarted (ms)',
  'MCP server close grace (ms)',
  'Close grace (ms)',
  'Managed server stop grace (ms)',
  'Run drain timeout (ms)',
];

export const ADVANCED_LABELS: readonly string[] = TODAYS_ORDER.filter((label) => !GENERAL_FIXTURE_LABELS.includes(label));

export const linesOf = (frame: string): string[] => frame.split('\n').map((line) => line.replace(/^│ ?/, '').replace(/\s*│\s*$/, '').trimEnd());

export const selectedLine = (frame: string): string => linesOf(frame).find((line) => line.startsWith('› ')) ?? '';

const rowStart = (line: string, label: string): boolean => line.startsWith(`› ${label}`) || line.startsWith(`  ${label}`) || /^\d+\. /.test(line.trim()) && line.trim().replace(/^\d+\. /, '').startsWith(label);

export const rowValueOf = (frame: string, label: string): string | undefined => {
  const lines = linesOf(frame);
  const at = lines.findIndex((line) => rowStart(line, label) && (line.slice(2 + label.length).startsWith('  ') || line.slice(2 + label.length) === ''));
  if (at < 0) return undefined;
  const rest = (lines[at] ?? '').slice(2 + label.length).trim();
  if (rest !== '') return rest;
  const next = lines[at + 1] ?? '';
  return /^ {4,}\S/.test(next) ? next.trim() : '';
};

export const rowShows = (label: string, value: string) => (frame: string): boolean => rowValueOf(frame, label) === value;

export const isSelected = (label: string) => (frame: string): boolean => selectedLine(frame).startsWith(`› ${label}`);

export const listedLabels = (frame: string, labels: readonly string[]): string[] => {
  const lines = linesOf(frame);
  return lines.flatMap((line) => labels.filter((label) => (line.startsWith(`› ${label}`) || line.startsWith(`  ${label}`)) && (line.slice(2 + label.length) === '' || line.slice(2 + label.length).startsWith('  ') || line.slice(2 + label.length).startsWith(' ›'))).slice(0, 1));
};

export const searchBoxOf = (frame: string): string => {
  const lines = frame.split('\n');
  const top = lines.findIndex((line) => line.trimStart().startsWith('╭'));
  return top < 0 ? '' : (lines[top + 1] ?? '').replace(/^\s*│ ?/, '').replace(/\s*│\s*$/, '');
};

export const settingsOpen = (frame: string): boolean => frame.includes(TITLE_ROW);

const shownRows = (frame: string): string[] => linesOf(frame).map((line) => line.trim()).filter((line) => line !== '');

export const hintRowsOf = (frame: string, hint: string): number | undefined => {
  const rows = shownRows(frame);
  for (let count = 1; count <= Math.min(rows.length, 6); count += 1) if (rows.slice(-count).join(' ') === hint) return count;
  return undefined;
};

export const showsHint = (hint: string) => (frame: string): boolean => hintRowsOf(frame, hint) !== undefined;

export const descriptionAreaOf = (frame: string, hint: string = LIST_HINT): string => {
  const lines = linesOf(frame);
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
  lines.splice(lines.length - (hintRowsOf(frame, hint) ?? 0));
  const area: string[] = [];
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() !== '') area.unshift((lines.pop() ?? '').trim());
  return area.join(' ').replace(/\s+/g, ' ');
};

export const chatShown = (frame: string): boolean => frame.includes(CHAT_FOOTER) && !frame.includes(TITLE_ROW);

export const realTuiPort = async (place: Place): Promise<TuiSettingsPort> => ({
  initial: (await loadUserSettings({ planProfiles: PLAN_PROFILES, env: process.env, home: place.home, signal: new AbortController().signal })).settings.tui,
  save: (name, value, signal) => writeTuiSetting(place.home, place.userFile, name, value, { lock: testKernelLock(), signal }),
});

export type Begin = { readonly options?: FakePlanOptions; readonly extra?: Partial<AppProps>; readonly screen?: Partial<FakeScreenSize>; readonly live?: boolean; readonly ready?: Shown };

export const begin = async (place: Place, { options = {}, extra = {}, screen = {}, live = false, ready = CHAT_FOOTER }: Begin = {}): Promise<AtRealTiming> =>
  startAtRealTiming({
    options: { settingsPlace: { home: place.home, projectDir: place.project }, ...options },
    extra: { ...(live ? { tuiSettings: await realTuiPort(place) } : {}), ...extra },
    screen: { columns: 120, rows: 60, ...screen },
    ready,
  });

export const openSettings = async (driver: AtRealTiming, line = '/config'): Promise<string> => {
  await driver.submit(line);
  const frame = await driver.untilShown((shown) => settingsOpen(shown) && showsHint(LIST_HINT)(shown));
  await driver.settled();
  return frame;
};

export const closeSettings = async (driver: AtRealTiming): Promise<string> => {
  driver.app.stdin.write(KEYS.escape);
  const frame = await driver.untilShown(chatShown);
  await driver.settled();
  return frame;
};

export const toLast = (driver: AtRealTiming, label: string): Promise<string> => driver.step(KEYS.end, isSelected(label));

export const downTo = async (driver: AtRealTiming, label: string, steps: number): Promise<string> => driver.step(KEYS.down.repeat(steps), isSelected(label));
