import type { ExternalEditorPort } from './external-editor.ts';
import { ModelRefError, PERMISSION_MODES, PERMISSION_MODE_DESCRIPTIONS, canDoJob, displayMapOf, isReasoningEffort, modelJobRefusal } from '@momonga/protocol';
import type { AgentSessionView, Mandate, ModelJob, MomongaModelEntry, OutputStyle, PermissionMode, ReasoningEffort } from '@momonga/protocol';
import { listingViewsOf } from '../client/gateway-client.ts';
import { listedModelOf } from '../commands/models.ts';
import { selectableModes } from '../modes.ts';
import type { ModeAvailability } from '../modes.ts';
import type { AutoModeCheckOptions, AutoModeCheckOutcome, AutoModeStatusOptions, AutoModeStatusOutcome } from '../commands/auto-mode.ts';
import type { DisplayPort } from './commands/theme.ts';
import type { SessionView } from '../client/views.ts';
import type { TuiBackend } from './backend.ts';
import { contextsOfRow, keyReported, needsReport, sentAsEscape, shownKey } from './keys/table.ts';
import type { ActionId, KeyContext, KeySpec, KeyTable } from './keys/table.ts';
import type { KeyBindingsScreen } from './commands/keybindings.ts';
import type { FoundServers } from './models/context.ts';
import { writeStart } from './models/order.ts';
import { startingModelSetText } from './models/texts.ts';
import { acceptedEffortsOf, declaredReasoning, effortRefusalText } from './effort.ts';
import { effortAnswerText, unknownEffortText, writeModelEffort, writeModelField } from './commands/effort.ts';
import { agentChoiceLabel, agentChoiceNamed, agentChoicesNotKnownText, agentChoicesOfKind, agentCurrentOf, unknownAgentChoiceText } from './agent-session.ts';
import type { OverlayPorts } from './picker.tsx';
import type { LiveSetting } from './settings-screen.tsx';
import type { NegotiationState } from './terminal/negotiation.ts';
import type { ScreenMode } from './terminal/modes.ts';

export type AutoModePort = {
  check(options: AutoModeCheckOptions, write: (text: string) => void): Promise<AutoModeCheckOutcome>;
  status(options: AutoModeStatusOptions, write: (text: string) => void): Promise<AutoModeStatusOutcome>;
};

export type ShellPort = {
  run(argv: readonly string[], io: { write(text: string): void; signal: AbortSignal; markWarningsShown?(messages: readonly string[]): Promise<readonly string[]> }): Promise<number>;
};

export type ScreenPort = { current(): ScreenMode; set(mode: ScreenMode): Promise<void> };

export type SessionsPort = { startNew(): Promise<void>; resume(id: string): Promise<void>; current(): string | undefined; now(): number; columns(): number };

export type SelectedText = { kind: 'text'; text: string } | { kind: 'too-large'; bytes: number };

export type ClipboardTextPort = { selected(): SelectedText | undefined; lastAnswer(): string | undefined };

export type WebUiStartOptions = {
  readonly lan?: boolean;
  readonly port?: number;
  readonly openBrowser?: boolean;
};

export type WebUiStatus =
  | { readonly running: false }
  | {
      readonly running: true;
      readonly url: string;
      readonly tokenizedUrl: string;
      readonly lan: boolean;
      readonly port: number;
      readonly lanUrls: readonly string[];
      readonly tokenizedLanUrls: readonly string[];
      readonly clients: number;
      readonly qr?: string;
    };

export type WebUiPort = {
  start(options: WebUiStartOptions): Promise<Extract<WebUiStatus, { running: true }>>;
  status(): WebUiStatus;
  stop(): Promise<boolean>;
};

export type SlashContext = ModeAvailability & {
  readonly mode: PermissionMode;
  readonly model: string | undefined;
  readonly effort: ReasoningEffort | undefined;
  readonly outputStyle?: OutputStyle | undefined;
  readonly agent?: AgentSessionView | undefined;
  readonly agentEffort?: string | undefined;
  setAgentMode?(mode: string): Promise<void>;
  setAgentEffort?(effort: string | null): Promise<void>;
  refusedWithoutOwnModel?(subject?: string, job?: ModelJob): boolean;
  shownModel(model: string): string;
  setEffort(effort: ReasoningEffort | null): Promise<void>;
  setOutputStyle?(style: OutputStyle | null): Promise<void>;
  readonly found: FoundServers;
  wait<T>(phase: string, work: (signal: AbortSignal, updatePhase?: (phase: string) => void) => Promise<T>): Promise<T>;
  toast(text: string): void;
  refreshConnection(): Promise<void>;
  readonly commands: readonly SlashCommand[];
  readonly backend: TuiBackend;
  info(text: string): void;
  startRun(text: string, options?: { skill?: string; mandate?: Mandate; synthetic?: 'command_prompt' }): Promise<void>;
  compact(instructions: string | undefined): Promise<void>;
  exit(): void;
  setMode(mode: PermissionMode): Promise<void>;
  setModel(model: string, effort?: ReasoningEffort): Promise<void>;
  showAutoNotice(session: SessionView): void;
  background<T>(label: string, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  readonly autoMode: AutoModePort;
  readonly shell: ShellPort;
  readonly screen: ScreenPort;
  readonly keys: KeyTable;
  readonly negotiation: NegotiationState;
  readonly display: DisplayPort;
  readonly keyBindings: KeyBindingsScreen;
  readonly overlays: Pick<OverlayPorts, 'choose' | 'promptText' | 'closeScreen'>;
  readonly externalEditor: Pick<ExternalEditorPort, 'open'>;
  readonly clipboard: ClipboardTextPort;
  refusedWhileRunning(): boolean;
  status(): readonly string[];
  readonly sessions: SessionsPort;
  openInspector?(tab?: string): void;
  openSettings?(live: readonly LiveSetting[]): Promise<void>;
  readonly pane: { open(): void; close(): void };
  readonly webui?: WebUiPort;
};

export type SlashSubcommand = {
  readonly name: string;
  readonly description: string;
  readonly usage?: string;
  readonly subcommands?: readonly SlashSubcommand[];
  readonly standalone?: true;
};

export type SlashCommand = {
  readonly name: string;
  readonly otherNames?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly subcommands?: readonly SlashSubcommand[];
  readonly standalone?: true;
  readonly needsSession?: boolean;
  run(args: string, context: SlashContext): Promise<void>;
};

export const namesOf = (command: SlashCommand): readonly string[] => [command.name, ...(command.otherNames ?? [])];

export type SlashRegistry = {
  list(): readonly SlashCommand[];
  find(name: string): SlashCommand | undefined;
};

export const createSlashRegistry = (commands: readonly SlashCommand[]): SlashRegistry => ({
  list: () => commands,
  find: (name) => commands.find((command) => namesOf(command).includes(name)),
});

export const NEEDS_SESSION_NOTE = 'This command needs a session. Connect a model first with /login.';

export type ParsedSlash = { name: string; args: string };

export const parseSlash = (line: string): ParsedSlash | undefined => {
  const trimmed = line.trim();
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (match === null) return undefined;
  return { name: match[1] as string, args: (match[2] ?? '').trim() };
};

const NEWLINE: ActionId = 'prompt.newline';
const KEY_JOIN = ' or ';
const HELP_GAP = '  ';
const HELP_CONTEXTS: Readonly<Record<ScreenMode, readonly KeyContext[]>> = { fullscreen: ['chat', 'viewport', 'global'], scrollback: ['chat', 'global'] };
const MOUSE_HELP: Readonly<Record<ScreenMode, readonly string[]>> = {
  fullscreen: ['wheel  scroll', 'drag  select', 'double click  select a word', 'triple click  select a line', 'click on a link  open it', 'click in the input  place the caret', 'click on a menu row  complete it'],
  scrollback: [],
};

export const newlineHelpLines = (keys: KeyTable, negotiation: NegotiationState): string[] => {
  const description = keys.rows().find((row) => row.id === NEWLINE)?.description;
  const all = keys.keysFor(NEWLINE);
  const escaped = all.filter(sentAsEscape);
  const direct = all.filter((spec) => !sentAsEscape(spec));
  const unproven = direct.filter((spec) => needsReport(spec) && !keyReported(spec, negotiation));
  const acting = (spec: KeySpec): boolean => direct.includes(spec) && !unproven.includes(spec);
  const actingKeys = keys.hintFor(NEWLINE, acting);
  const submit = keys.hintFor('prompt.submit');
  return [
    ...(actingKeys === '' && unproven.length === 0 ? [] : [`${actingKeys}${HELP_GAP}${description}${unproven.length === 0 ? '' : ` (${unproven.map(shownKey).join(KEY_JOIN)} works only if this terminal reports it; this one has not)`}`]),
    ...escaped.map((spec) => `${shownKey(spec)}${HELP_GAP}${description} where the terminal sends Alt as Escape`),
    ...(submit === '' ? [] : [`\\ then ${submit}${HELP_GAP}${description}`]),
  ];
};

export type HelpFacts = { commands: readonly SlashCommand[]; keys: KeyTable; negotiation: NegotiationState; screen: ScreenMode; status?: readonly string[] };

const indented = (lines: readonly string[]): string[] => lines.map((line) => `  ${line}`);

export const helpText = ({ commands, keys, negotiation, screen, status }: HelpFacts): string => {
  const contexts = HELP_CONTEXTS[screen];
  const keyLines = keys
    .rows()
    .filter((row) => contextsOfRow(row).some((context) => contexts.includes(context)))
    .flatMap((row) => (row.id === NEWLINE ? newlineHelpLines(keys, negotiation) : keys.keysFor(row.id).length === 0 ? [] : [`${keys.hintFor(row.id)}${HELP_GAP}${row.description}`]));
  const mouse = MOUSE_HELP[screen];
  return [
    'Commands',
    ...indented(commands.map((command) => `/${command.name}${command.usage === undefined ? '' : ` ${command.usage}`}  ${command.description}`)),
    'Keys',
    ...indented(keyLines),
    ...(mouse.length === 0 ? [] : ['Mouse', ...indented(mouse)]),
    ...(status === undefined ? [] : ['Status', ...indented(status)]),
  ].join('\n');
};

const help: SlashCommand = {
  name: 'help',
  needsSession: false,
  description: 'list the commands, the keys and the mouse actions',
  run: async (_args, context) => {
    const status = context.display.a11y().screenReader ? { status: context.status() } : {};
    context.info(helpText({ commands: context.commands, keys: context.keys, negotiation: context.negotiation, screen: context.screen.current(), ...status }));
  },
};

const exit: SlashCommand = {
  name: 'exit',
  needsSession: false,
  otherNames: ['quit'],
  description: 'leave momonga; a run that is working continues in the daemon',
  run: async (_args, context) => {
    context.exit();
  },
};

export const START_FLAG = '--start';

export const MODE_PICKER_TITLE = 'Permission mode';
export const ALSO_START_LABEL = 'also start sessions in this mode';
export const SAVING_START_MODE = 'saving the start mode';

export const modeToastText = (mode: PermissionMode): string => `${mode}: ${PERMISSION_MODE_DESCRIPTIONS[mode]}`;

const writeStartMode = async (context: SlashContext, chosen: PermissionMode): Promise<void> => {
  await context.background(SAVING_START_MODE, (signal) => context.backend.editSettings('user', { kind: 'set', path: ['permissions', 'defaultMode'], value: chosen }, signal));
};

const useMode = async (context: SlashContext, chosen: PermissionMode, start: boolean): Promise<void> => {
  await context.setMode(chosen);
  if (start) await writeStartMode(context, chosen);
};

export const AGENT_MODE_PICKER_TITLE = 'Agent mode';

export const switchAgentMode = async (word: string, agent: AgentSessionView, context: SlashContext, start = false): Promise<boolean> => {
  const model = context.model;
  if (model === undefined || context.setAgentMode === undefined) throw new Error('/mode ran in an agent session without its model');
  const name = context.shownModel(model);
  const modes = agentChoicesOfKind(agent, 'mode');
  if (modes === undefined) {
    context.info(agentChoicesNotKnownText('mode', name));
    return false;
  }
  const chosen = agentChoiceNamed(modes, word);
  if (chosen === undefined) {
    context.info(unknownAgentChoiceText('mode', word, name, modes.options.map((candidate) => candidate.value)));
    return false;
  }
  await context.setAgentMode(chosen.value);
  if (start) await context.background(SAVING_START_MODE, () => writeModelField(context, model, 'mode', chosen.value));
  return true;
};

const agentMode = async (args: string, agent: AgentSessionView, context: SlashContext): Promise<void> => {
  const model = context.model;
  if (model === undefined || context.setAgentMode === undefined) throw new Error('/mode ran in an agent session without its model');
  const name = context.shownModel(model);
  const modes = agentChoicesOfKind(agent, 'mode');
  if (modes === undefined) {
    context.info(agentChoicesNotKnownText('mode', name));
    return;
  }
  const use = async (id: string, start: boolean): Promise<void> => {
    await context.setAgentMode?.(id);
    if (start) await context.background(SAVING_START_MODE, () => writeModelField(context, model, 'mode', id));
  };
  if (args === '') {
    const current = agentCurrentOf(agent, 'mode');
    const choice = await context.overlays.choose({
      title: AGENT_MODE_PICKER_TITLE,
      rows: modes.options.map((candidate) => ({ label: agentChoiceLabel(candidate) })),
      initial: Math.max(0, modes.options.findIndex((candidate) => candidate.value === current)),
      decideOn: 'enter',
      escape: 'back',
      filter: false,
      alt: { label: ALSO_START_LABEL },
    });
    const picked = choice === undefined ? undefined : modes.options[choice.index];
    if (choice === undefined || picked === undefined) return;
    await use(picked.value, choice.alt);
    return;
  }
  const words = args.split(/\s+/).filter((word) => word !== '');
  const named = words.filter((word) => word !== START_FLAG);
  if (named.length !== 1) {
    context.info(unknownAgentChoiceText('mode', named.join(' '), name, modes.options.map((candidate) => candidate.value)));
    return;
  }
  await switchAgentMode(named[0] as string, agent, context, words.includes(START_FLAG));
};

const mode: SlashCommand = {
  name: 'mode',
  usage: `[mode] [${START_FLAG}]`,
  description: 'choose the permission mode from a list, or set it; with --start also start sessions in it',
  standalone: true,
  subcommands: PERMISSION_MODES.map((candidate) => ({ name: candidate, description: PERMISSION_MODE_DESCRIPTIONS[candidate] })),
  run: async (args, context) => {
    if (context.agent !== undefined) {
      await agentMode(args, context.agent, context);
      return;
    }
    const available = selectableModes(context);
    if (args === '') {
      const choice = await context.overlays.choose({
        title: MODE_PICKER_TITLE,
        rows: available.map((candidate) => ({ label: `${candidate}  ${PERMISSION_MODE_DESCRIPTIONS[candidate]}` })),
        initial: Math.max(0, available.indexOf(context.mode)),
        decideOn: 'enter',
        escape: 'back',
        filter: false,
        alt: { label: ALSO_START_LABEL },
      });
      const picked = choice === undefined ? undefined : available[choice.index];
      if (choice === undefined || picked === undefined) return;
      await useMode(context, picked, choice.alt);
      return;
    }
    const words = args.split(/\s+/).filter((word) => word !== '');
    const named = words.filter((word) => word !== START_FLAG);
    const chosen = available.find((candidate) => named.length === 1 && candidate === named[0]);
    if (chosen === undefined) {
      context.info(`unknown permission mode ${named.join(' ')}; available: ${available.join(', ')}`);
      return;
    }
    await useMode(context, chosen, words.includes(START_FLAG));
  },
};

const typedLevelOf = (words: readonly string[]): ReasoningEffort | undefined => {
  const last = words.at(-1);
  return words.length > 1 && isReasoningEffort(last) ? last : undefined;
};

const acceptedLevelOf = (entries: readonly MomongaModelEntry[], model: string, level: ReasoningEffort, context: SlashContext): boolean => {
  const declared = declaredReasoning(entries, model);
  const name = context.shownModel(model);
  if (!declared.known) {
    context.info(`the capabilities of ${name} are not known yet, so its reasoning efforts are not known; switch with /model ${name} and use /effort when it is ready`);
    return false;
  }
  const accepted = acceptedEffortsOf(declared);
  if (accepted.length === 0) {
    context.info(effortRefusalText(name));
    return false;
  }
  if (accepted.includes(level)) return true;
  context.info(unknownEffortText(level, name, accepted));
  return false;
};

export const switchModel = async (args: string, entries: readonly MomongaModelEntry[], context: SlashContext): Promise<void> => {
  const words = args.split(/\s+/).filter((word) => word !== '' && word !== START_FLAG);
  const started = args.split(/\s+/).includes(START_FLAG);
  const level = typedLevelOf(words);
  const text = (level === undefined ? words : words.slice(0, -1)).join(' ');
  let chosen: string;
  try {
    chosen = listedModelOf(entries, text);
  } catch (error) {
    if (!(error instanceof ModelRefError)) throw error;
    context.info(error.message);
    return;
  }
  const chosenEntry = entries.find((entry) => entry.id === chosen);
  if (chosenEntry !== undefined && !canDoJob(chosenEntry, 'session')) {
    context.info(modelJobRefusal(displayMapOf(listingViewsOf(entries)).get(chosen) ?? chosen, 'session', chosenEntry));
    return;
  }
  if (level !== undefined && !acceptedLevelOf(entries, chosen, level, context)) return;
  if (level !== undefined) await writeModelEffort(context, chosen, level);
  await context.setModel(chosen, level);
  if (level !== undefined) context.info(effortAnswerText(level, context.shownModel(chosen), 'saved'));
  if (!started) return;
  await writeStart(context, chosen);
  context.toast(startingModelSetText(displayMapOf(listingViewsOf(entries)).get(chosen) ?? chosen));
};

export const MODEL_USAGE = `[model] [effort] [${START_FLAG}]`;

export const BUILTIN_SLASH_COMMANDS: readonly SlashCommand[] = [help, mode, exit];
