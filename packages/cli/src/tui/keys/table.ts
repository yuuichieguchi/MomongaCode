import type { KeyEvent, KeyModifiers } from '../terminal/events.ts';
import { NEWLINE_HINT } from '../terminal/negotiation.ts';
import type { NegotiationState } from '../terminal/negotiation.ts';

export const KEY_CONTEXTS = ['chat', 'menu', 'suggestion', 'agents', 'sidebar', 'select', 'viewport', 'viewer', 'shell', 'inspector', 'settings', 'terminal', 'global'] as const;

export type KeyContext = (typeof KEY_CONTEXTS)[number];

export type KeySpec = string;

export type KeyRow = { readonly id: string; readonly context: KeyContext; readonly also?: readonly KeyContext[]; readonly default: readonly KeySpec[]; readonly description: string };

export const BUSY_KEYS = { enter: 'steer', second: 'tab' } as const;

export const KEYS = [
  { id: 'prompt.submit', context: 'chat', default: ['enter'], description: 'send the message or run the command' },
  { id: 'prompt.queue', context: 'chat', default: ['tab'], description: 'while a run works: queue the message for after this run' },
  { id: 'prompt.steer', context: 'chat', default: ['enter'], description: 'while a run works: steer the run with the message after the next tool call' },
  { id: 'prompt.newline', context: 'chat', default: ['shift+enter', 'alt+enter', 'ctrl+j'], description: 'new line' },
  { id: 'editor.deleteBefore', context: 'chat', default: ['backspace'], description: 'delete before the caret' },
  { id: 'editor.deleteAfter', context: 'chat', default: ['delete'], description: 'delete after the caret' },
  { id: 'editor.lineStart', context: 'chat', default: ['ctrl+a', 'home'], description: 'line start' },
  { id: 'editor.lineEnd', context: 'chat', default: ['ctrl+e', 'end'], description: 'line end' },
  { id: 'editor.left', context: 'chat', default: ['left'], description: 'one character left' },
  { id: 'editor.right', context: 'chat', default: ['right'], description: 'one character right' },
  { id: 'editor.wordLeft', context: 'chat', default: ['alt+left', 'alt+b', 'ctrl+left'], description: 'one word left' },
  { id: 'editor.wordRight', context: 'chat', default: ['alt+right', 'alt+f', 'ctrl+right'], description: 'one word right' },
  { id: 'editor.killLineStart', context: 'chat', default: ['ctrl+u'], description: 'delete to the line start' },
  { id: 'editor.killLineEnd', context: 'chat', default: ['ctrl+k'], description: 'delete to the line end' },
  { id: 'editor.killWordBefore', context: 'chat', default: ['ctrl+w'], description: 'delete the word before the caret' },
  { id: 'editor.killWordAfter', context: 'chat', default: ['alt+d'], description: 'delete the word after the caret' },
  { id: 'editor.yank', context: 'chat', default: ['ctrl+y'], description: 'insert the text last deleted' },
  { id: 'editor.undo', context: 'chat', default: ['ctrl+_'], description: 'undo' },
  { id: 'editor.selectAll', context: 'chat', default: ['cmd+a'], description: 'select all of the input' },
  { id: 'editor.copy', context: 'chat', default: ['cmd+c'], description: 'copy the selected input text' },
  { id: 'editor.cut', context: 'chat', default: ['cmd+x'], description: 'cut the selected input text' },
  { id: 'editor.selectLeft', context: 'chat', default: ['shift+left'], description: 'extend the selection one character left' },
  { id: 'editor.selectRight', context: 'chat', default: ['shift+right'], description: 'extend the selection one character right' },
  { id: 'editor.selectUp', context: 'chat', default: ['shift+up'], description: 'extend the selection one line up' },
  { id: 'editor.selectDown', context: 'chat', default: ['shift+down'], description: 'extend the selection one line down' },
  { id: 'editor.selectLineStart', context: 'chat', default: ['shift+home'], description: 'extend the selection to the line start' },
  { id: 'editor.selectLineEnd', context: 'chat', default: ['shift+end'], description: 'extend the selection to the line end' },
  { id: 'editor.selectWordLeft', context: 'chat', default: ['alt+shift+left', 'ctrl+shift+left'], description: 'extend the selection one word left' },
  { id: 'editor.selectWordRight', context: 'chat', default: ['alt+shift+right', 'ctrl+shift+right'], description: 'extend the selection one word right' },
  { id: 'editor.up', context: 'chat', default: ['up'], description: 'line up, then older history' },
  { id: 'editor.down', context: 'chat', default: ['down'], description: 'line down, then newer history' },
  { id: 'history.search', context: 'chat', default: ['ctrl+r'], description: 'search the history' },
  { id: 'editor.external', context: 'chat', default: ['ctrl+g'], description: 'edit the draft in $VISUAL or $EDITOR' },
  { id: 'editor.submitValue', context: 'select', default: ['ctrl+x enter'], description: 'confirm the value of the structured editor' },
  { id: 'transcript.detail', context: 'chat', default: ['ctrl+o'], description: 'show or fold the detail' },
  { id: 'mode.cycle', context: 'chat', default: ['shift+tab'], description: 'cycles the mode' },
  { id: 'run.stop', context: 'chat', default: ['escape'], description: 'stops the run' },
  { id: 'prompt.interrupt', context: 'chat', default: ['ctrl+c'], description: 'cancel the run or clear the input; twice on an empty input to exit' },
  { id: 'prompt.exit', context: 'chat', default: ['ctrl+d'], description: 'twice on an empty input to exit' },
  { id: 'prompt.pasteImage', context: 'chat', default: ['ctrl+v', 'alt+v', 'cmd+v'], description: 'paste text or an image from the clipboard' },
  { id: 'shell.run', context: 'shell', default: ['enter'], description: 'run the command' },
  { id: 'shell.leave', context: 'shell', default: ['escape'], description: 'leave the shell mode' },
  { id: 'menu.up', context: 'menu', default: ['up'], description: 'move up in the menu' },
  { id: 'menu.down', context: 'menu', default: ['down'], description: 'move down in the menu' },
  { id: 'menu.left', context: 'menu', default: ['left'], description: 'move back in the menu' },
  { id: 'menu.right', context: 'menu', default: ['right'], description: 'open submenu in the menu' },
  { id: 'menu.complete', context: 'menu', default: ['tab'], description: 'complete the highlighted command' },
  { id: 'menu.run', context: 'menu', default: ['enter'], description: 'run the highlighted command' },
  { id: 'menu.close', context: 'menu', default: ['escape', 'ctrl+c'], description: 'close the menu' },
  { id: 'suggestion.accept', context: 'suggestion', default: ['right', 'tab'], description: 'accept suggestion' },
  { id: 'agents.previous', context: 'agents', default: ['up'], description: 'the row above in the list of views; above main, back to the input' },
  { id: 'agents.next', context: 'agents', default: ['down'], description: 'the row below in the list of views' },
  { id: 'agents.open', context: 'agents', default: ['enter'], description: 'show the view of the chosen row: main or a running subagent' },
  { id: 'sidebar.toggle', context: 'chat', default: ['ctrl+x b'], description: 'show or hide the sidebar' },
  { id: 'sidebar.focus', context: 'chat', default: ['ctrl+x s'], description: 'focus the sidebar' },
  { id: 'sidebar.up', context: 'sidebar', default: ['up'], description: 'move up in the sidebar' },
  { id: 'sidebar.down', context: 'sidebar', default: ['down'], description: 'move down in the sidebar' },
  { id: 'sidebar.open', context: 'sidebar', default: ['enter'], description: 'choose the highlighted sidebar row' },
  { id: 'sidebar.close', context: 'sidebar', default: ['escape'], description: 'return focus from the sidebar to the input' },
  { id: 'select.up', context: 'select', default: ['up', 'ctrl+p', 'k'], description: 'move up' },
  { id: 'select.down', context: 'select', default: ['down', 'ctrl+n', 'j'], description: 'move down' },
  { id: 'select.left', context: 'select', default: ['left'], description: 'previous button' },
  { id: 'select.right', context: 'select', default: ['right'], description: 'next button' },
  { id: 'select.pageUp', context: 'select', default: ['pageup'], description: 'move up by a page' },
  { id: 'select.pageDown', context: 'select', default: ['pagedown'], description: 'move down by a page' },
  { id: 'select.first', context: 'select', default: ['home'], description: 'move to the first row' },
  { id: 'select.last', context: 'select', default: ['end'], description: 'move to the last row' },
  { id: 'select.decide', context: 'select', default: ['enter'], description: 'choose the highlighted row' },
  { id: 'select.escape', context: 'select', default: ['escape'], description: 'decline or go back' },
  { id: 'select.interrupt', context: 'select', default: ['ctrl+c'], description: 'interrupt' },
  { id: 'select.alt', context: 'select', default: ['tab'], description: 'the second choice of a list that has one' },
  { id: 'select.detail', context: 'select', default: ['ctrl+o'], description: 'show all of what is asked' },
  { id: 'select.filterBack', context: 'select', default: ['backspace'], description: 'delete the last character of the filter' },
  { id: 'select.delete', context: 'select', default: ['delete'], description: 'delete the highlighted row of a list that has it, after asking' },
  { id: 'select.copy', context: 'select', default: ['ctrl+y'], description: 'copy the sign-in URL' },
  { id: 'viewport.pageUp', context: 'viewport', default: ['pageup'], description: 'scroll up half a screen' },
  { id: 'viewport.pageDown', context: 'viewport', default: ['pagedown'], description: 'scroll down half a screen' },
  { id: 'viewport.top', context: 'viewport', default: ['ctrl+home'], description: 'go to the top' },
  { id: 'viewport.bottom', context: 'viewport', default: ['ctrl+end', 'end'], description: 'go to the bottom' },
  { id: 'selection.copy', context: 'viewport', default: ['ctrl+shift+c'], description: 'copy the selection' },
  { id: 'selection.clear', context: 'viewport', default: ['escape'], description: 'clear the selection' },
  { id: 'viewer.up', context: 'viewer', default: ['up'], description: 'scroll up a line' },
  { id: 'viewer.down', context: 'viewer', default: ['down'], description: 'scroll down a line' },
  { id: 'viewer.pageUp', context: 'viewer', default: ['pageup'], description: 'scroll up a page' },
  { id: 'viewer.pageDown', context: 'viewer', default: ['pagedown'], description: 'scroll down a page' },
  { id: 'viewer.first', context: 'viewer', default: ['home'], description: 'go to the first line' },
  { id: 'viewer.last', context: 'viewer', default: ['end'], description: 'go to the last line' },
  { id: 'viewer.older', context: 'viewer', default: ['tab'], description: 'the next older tool output' },
  { id: 'viewer.newer', context: 'viewer', default: ['shift+tab'], description: 'the next newer tool output' },
  { id: 'viewer.close', context: 'viewer', default: ['escape'], description: 'return' },
  { id: 'inspector.open', context: 'chat', default: ['ctrl+x i'], description: 'open agent inspector' },
  { id: 'inspector.close', context: 'inspector', default: ['escape', 'q'], description: 'close inspector' },
  { id: 'inspector.tabNext', context: 'inspector', default: ['tab'], description: 'next tab' },
  { id: 'inspector.tabPrev', context: 'inspector', default: ['shift+tab'], description: 'previous tab' },
  { id: 'inspector.left', context: 'inspector', default: ['left'], description: 'move left in bar' },
  { id: 'inspector.right', context: 'inspector', default: ['right'], description: 'move right in bar' },
  { id: 'inspector.tab1', context: 'inspector', default: ['1'], description: 'overview' },
  { id: 'inspector.tab2', context: 'inspector', default: ['2'], description: 'context' },
  { id: 'inspector.tab3', context: 'inspector', default: ['3'], description: 'memory' },
  { id: 'inspector.tab4', context: 'inspector', default: ['4'], description: 'usage' },
  { id: 'inspector.tab5', context: 'inspector', default: ['5'], description: 'execution' },
  { id: 'inspector.up', context: 'inspector', default: ['up', 'k'], description: 'move selection up' },
  { id: 'inspector.down', context: 'inspector', default: ['down', 'j'], description: 'move selection down' },
  { id: 'inspector.openDetail', context: 'inspector', default: ['enter'], description: 'view detail' },
  { id: 'inspector.back', context: 'inspector', default: ['backspace'], description: 'close detail' },
  { id: 'inspector.sort', context: 'inspector', default: ['s'], description: 'cycle sort order' },
  { id: 'inspector.filter', context: 'inspector', default: ['f'], description: 'cycle filter' },
  { id: 'inspector.refresh', context: 'inspector', default: ['r'], description: 'refresh snapshot' },
  { id: 'inspector.compact', context: 'inspector', default: ['c'], description: 'run manual compaction' },
  { id: 'inspector.exclude', context: 'inspector', default: ['x'], description: 'toggle exclusion' },
  { id: 'inspector.pin', context: 'inspector', default: ['p'], description: 'toggle pin priority' },
  { id: 'inspector.search', context: 'inspector', default: ['/'], description: 'search memory' },
  { id: 'inspector.edit', context: 'inspector', default: ['e'], description: 'edit memory' },
  { id: 'inspector.delete', context: 'inspector', default: ['d'], description: 'retire memory' },
  { id: 'settings.up', context: 'settings', default: ['up'], description: 'the row above; above the first row, the tabs' },
  { id: 'settings.down', context: 'settings', default: ['down'], description: 'the row below; below the last row, the first row' },
  { id: 'settings.left', context: 'settings', default: ['left'], description: 'the previous value, or the previous tab on the tabs' },
  { id: 'settings.right', context: 'settings', default: ['right'], description: 'the next value, or the next tab on the tabs' },
  { id: 'settings.pageUp', context: 'settings', default: ['pageup'], description: 'move up by a page' },
  { id: 'settings.pageDown', context: 'settings', default: ['pagedown'], description: 'move down by a page' },
  { id: 'settings.first', context: 'settings', default: ['home'], description: 'move to the first row' },
  { id: 'settings.last', context: 'settings', default: ['end'], description: 'move to the last row' },
  { id: 'settings.decide', context: 'settings', default: ['enter'], description: 'the next value, or open the screen of the row' },
  { id: 'settings.escape', context: 'settings', default: ['escape'], description: 'clear the search, or close the settings screen' },
  { id: 'settings.interrupt', context: 'settings', default: ['ctrl+c'], description: 'interrupt' },
  { id: 'settings.deleteBack', context: 'settings', default: ['backspace'], description: 'delete the last character of the search' },
  { id: 'terminal.toggle', context: 'chat', also: ['terminal'], default: ['ctrl+x t'], description: 'Focus the terminal pane or return to the input' },
  { id: 'terminal.sendPrefix', context: 'terminal', default: ['ctrl+x ctrl+x'], description: 'Send ctrl+x to the terminal' },
  { id: 'terminal.copy', context: 'terminal', default: ['ctrl+x c'], description: "Copy the terminal pane's selection" },
  { id: 'screen.repaint', context: 'global', default: ['ctrl+l'], description: 'repaint the screen' },
  { id: 'screen.suspend', context: 'global', default: ['ctrl+z'], description: 'suspend' },
] as const satisfies readonly KeyRow[];

export type ActionId = (typeof KEYS)[number]['id'];

export type ActionRow = KeyRow & { readonly id: ActionId };

export type KeyStyle = 'macos' | 'standard';

const STANDARD_KEYS: Readonly<Record<string, readonly KeySpec[]>> = {
  'editor.lineStart': ['home'],
  'editor.selectAll': ['ctrl+a', 'cmd+a'],
  'editor.copy': ['ctrl+shift+c', 'cmd+c'],
  'editor.cut': ['ctrl+shift+x', 'cmd+x'],
};

export const keysForStyle = (style: KeyStyle): readonly ActionRow[] => (style === 'macos' ? KEYS : KEYS.map((row) => ({ ...row, default: STANDARD_KEYS[row.id] ?? row.default })));

export const RESERVED_KEYS: readonly KeySpec[] = ['ctrl+c', 'ctrl+d', 'ctrl+z', 'ctrl+m', 'ctrl+i', 'ctrl+['];

const SPACE = 'space';
const CHORD_JOIN = ' ';

const MODIFIER_WORDS = [
  ['super', 'cmd'],
  ['hyper', 'hyper'],
  ['meta', 'meta'],
  ['ctrl', 'ctrl'],
  ['alt', 'alt'],
  ['shift', 'shift'],
] as const satisfies readonly (readonly [keyof KeyModifiers, string])[];

export const MODIFIER_ORDER: readonly string[] = MODIFIER_WORDS.map(([, word]) => word);

const REPORTED_ONLY_BY_PROTOCOL: readonly string[] = ['cmd', 'hyper', 'meta'];

const typedTextOf = (event: KeyEvent): string | undefined => ('text' in event && !event.ctrl && !event.alt && !event.super && !event.hyper && !event.meta ? event.text : undefined);

export const keySpecOf = (event: KeyEvent): KeySpec | undefined => {
  if (typedTextOf(event) !== undefined) return undefined;
  const key = 'name' in event ? event.name : event.text === ' ' ? SPACE : event.text.toLowerCase();
  return `${MODIFIER_WORDS.map(([held, word]) => (event[held] ? `${word}+` : '')).join('')}${key}`;
};

export const pressedSpecOf = (event: KeyEvent): KeySpec => keySpecOf(event) ?? ('text' in event && event.text !== ' ' ? event.text : SPACE);

export const isPlainKey = (spec: KeySpec): boolean => !spec.includes('+') && [...spec].length === 1;

export const chordOf = (parts: readonly KeySpec[]): KeySpec => parts.join(CHORD_JOIN);

export const chordParts = (spec: KeySpec): KeySpec[] => spec.split(CHORD_JOIN);

const SHOWN_AS: Readonly<Record<string, string>> = { escape: 'esc' };

export const shownKey = (spec: KeySpec): string =>
  chordParts(spec)
    .map((part) =>
      part
        .split('+')
        .map((word) => SHOWN_AS[word] ?? word)
        .join('+'),
    )
    .join(CHORD_JOIN);

const HINT_JOIN = ' or ';

const LEGACY_NAMED = ['enter', 'tab', 'backspace', 'escape', 'space'];
const LEGACY_BACKTAB = 'shift+tab';

const partNeedsReport = (part: KeySpec): boolean => {
  const words = part.split('+');
  const key = words.at(-1) ?? '';
  const modifiers = words.slice(0, -1);
  if (modifiers.some((modifier) => REPORTED_ONLY_BY_PROTOCOL.includes(modifier))) return true;
  if (LEGACY_NAMED.includes(key)) return part !== LEGACY_BACKTAB && (modifiers.includes('ctrl') || modifiers.includes('shift'));
  return [...key].length === 1 && modifiers.includes('ctrl') && modifiers.includes('shift');
};

export const needsReport = (spec: KeySpec): boolean => chordParts(spec).some(partNeedsReport);

export const sentAsEscape = (spec: KeySpec): boolean => chordParts(spec).some((part) => part.split('+').slice(0, -1).includes('alt'));

export const reportsModifiedKeys = (negotiation: NegotiationState): boolean => needsReport(NEWLINE_HINT[negotiation]);

export const keyReported = (spec: KeySpec, negotiation: NegotiationState): boolean => !needsReport(spec) || reportsModifiedKeys(negotiation);

export type ChordStep = { readonly kind: 'none' } | { readonly kind: 'pending'; readonly prefix: KeySpec } | { readonly kind: 'action'; readonly id: ActionId } | { readonly kind: 'dropped' };

export type KeyTable = {
  rows(): readonly ActionRow[];
  keysFor(id: ActionId): readonly KeySpec[];
  hintFor(id: ActionId, reported?: (spec: KeySpec) => boolean): string;
  keyHint(id: ActionId): string;
  actionOf(contexts: readonly KeyContext[], event: KeyEvent, plain?: 'plain'): ActionId | undefined;
  typedOf(event: KeyEvent): string | undefined;
  chordStep(contexts: readonly KeyContext[], pending: KeySpec | undefined, event: KeyEvent): ChordStep;
  style(): KeyStyle;
  selectionActionOf(event: KeyEvent, facts: SelectionFacts): SelectionAction | undefined;
};

export type SelectionAction = 'editor.copy' | 'editor.cut';

export type SelectionFacts = { readonly selected: boolean; readonly busy: boolean };

export const contextsOfRow = (row: KeyRow): readonly KeyContext[] => [row.context, ...(row.also ?? [])];

export const readsIn = (row: KeyRow, context: string): boolean => contextsOfRow(row).some((own) => own === context);

export const createKeyTable = (rows: readonly ActionRow[] = KEYS, style: KeyStyle = 'macos'): KeyTable => {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const keysFor = (id: ActionId): readonly KeySpec[] => {
    const row = byId.get(id);
    if (row === undefined) throw new Error(`no key row ${id}`);
    return row.default;
  };
  const rowOf = (contexts: readonly KeyContext[], spec: KeySpec): ActionRow | undefined => {
    for (const context of contexts) {
      const row = rows.find((candidate) => contextsOfRow(candidate).includes(context) && candidate.default.includes(spec));
      if (row !== undefined) return row;
    }
    return undefined;
  };
  const startsWith = (contexts: readonly KeyContext[], prefix: KeySpec): boolean => rows.some((row) => contextsOfRow(row).some((context) => contexts.includes(context)) && row.default.some((spec) => spec.startsWith(`${prefix}${CHORD_JOIN}`)));
  const actionOf = (contexts: readonly KeyContext[], event: KeyEvent, plain?: 'plain'): ActionId | undefined => {
    const spec = plain === undefined ? keySpecOf(event) : pressedSpecOf(event);
    return spec === undefined ? undefined : rowOf(contexts, spec)?.id;
  };
  const selectionActionOf = (event: KeyEvent, facts: SelectionFacts): SelectionAction | undefined => {
    const action = actionOf(['chat'], event);
    if (action === 'editor.copy' || action === 'editor.cut') return action;
    if (style !== 'standard' || !facts.selected) return undefined;
    const spec = keySpecOf(event);
    if (spec === 'ctrl+c' && !facts.busy) return 'editor.copy';
    if (spec === 'ctrl+x') return 'editor.cut';
    return undefined;
  };
  return {
    rows: () => rows,
    keysFor,
    style: () => style,
    selectionActionOf,
    hintFor: (id, reported = () => true) => keysFor(id).filter(reported).map(shownKey).join(HINT_JOIN),
    keyHint: (id) => {
      const [first] = keysFor(id);
      return first === undefined ? '' : shownKey(first);
    },
    actionOf,
    typedOf: typedTextOf,
    chordStep: (contexts, pending, event) => {
      const pressed = pressedSpecOf(event);
      if (pending === undefined) return startsWith(contexts, pressed) ? { kind: 'pending', prefix: pressed } : { kind: 'none' };
      const whole = chordOf([pending, pressed]);
      const row = rowOf(contexts, whole);
      if (row !== undefined) return { kind: 'action', id: row.id };
      return startsWith(contexts, whole) ? { kind: 'pending', prefix: whole } : { kind: 'dropped' };
    },
  };
};

export const DEFAULT_KEY_TABLE: KeyTable = createKeyTable();

export const chordPressOf = (keys: KeyTable, id: ActionId): KeyTable => {
  const row = keys.rows().find((candidate) => candidate.id === id);
  const rowContexts = row === undefined ? [] : contextsOfRow(row);
  return { ...keys, actionOf: (contexts) => (rowContexts.some((context) => contexts.includes(context)) ? id : undefined), typedOf: () => undefined, selectionActionOf: () => undefined };
};

export const newlineKeyHint = (keys: KeyTable, negotiation: NegotiationState): string => {
  const acting = keys.keysFor('prompt.newline').find((spec) => !sentAsEscape(spec) && keyReported(spec, negotiation));
  return acting === undefined ? '' : shownKey(acting);
};
