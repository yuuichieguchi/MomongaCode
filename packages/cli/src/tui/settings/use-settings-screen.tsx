import { AsyncLocalStorage } from 'node:async_hooks';
import { Box, Text } from 'ink';
import type { ReactNode } from 'react';
import { useEffect, useReducer, useRef } from 'react';
import type { SettingsSnapshot } from '@momonga/config';
import { escapeTerminalLine } from '@momonga/protocol';
import type { SandboxKind, SandboxUsability, TuiBackend } from '../backend.ts';
import { isAbandoned } from '../flow-step.ts';
import type { ActionId, KeyContext, KeyTable } from '../keys/table.ts';
import type { Overlay } from '../picker.tsx';
import { WHEEL_ROWS } from '../screen/constants.ts';
import { styleOf } from '../screen/theme.ts';
import { joinHint } from '../select.tsx';
import { appliesLaterOf, openSettingTarget, saveSteppedValue } from '../settings-screen.tsx';
import type { LiveSetting, Outcome } from '../settings-screen.tsx';
import type { SlashContext } from '../slash.ts';
import type { KeyEvent, MouseEvent } from '../terminal/events.ts';
import { SETTINGS_TABS, listedItems, settingsEntries, valueColumnOf } from './entries.ts';
import type { ListedItem, SettingsEntry } from './entries.ts';
import { INITIAL_VIEW, SEARCH_PLACEHOLDER, TAB_NAMES, TITLE, TITLE_GAP, entriesOf, screenLayout, selectedEntry, tabAt } from './layout.ts';
import type { ScreenLayout, ScreenView } from './layout.ts';
import { stepValue } from './step-value.ts';

const outsideFlows = AsyncLocalStorage.snapshot();

const SETTINGS_CONTEXTS: readonly KeyContext[] = ['settings'];
const PRINTABLE = /^[^\p{Control}]+$/u;
const SANDBOX_KEY = 'sandbox';
const SANDBOX_KINDS = ['seatbelt', 'bubblewrap', 'mxc', 'none'] as const satisfies readonly SandboxKind[];
const ARROWS: Readonly<Record<string, string>> = { up: '↑', down: '↓', left: '←', right: '→' };

export type HeldInput = { readonly kind: 'key'; readonly event: KeyEvent; readonly pressed: KeyTable } | { readonly kind: 'paste'; readonly text: string } | { readonly kind: 'mouse'; readonly event: MouseEvent };

export type SettingsScreenHost = {
  readonly backend: TuiBackend;
  readonly keys: KeyTable;
  readonly screenReader: boolean;
  flow<T>(work: () => Promise<T>): Promise<T>;
  overlayKind(): Overlay['kind'] | undefined;
  deliver(input: HeldInput): void;
};

export type SettingsScreenController = {
  shown(): boolean;
  open(context: SlashContext, live: readonly LiveSetting[]): Promise<void>;
  takes(input: HeldInput): boolean;
  key(event: KeyEvent, pressed: KeyTable): void;
  paste(text: string): void;
  pointer(event: MouseEvent): void;
  hover(row: number): boolean;
  view(height: number, columns: number): ReactNode;
};

type Read = { readonly snapshot: SettingsSnapshot; readonly entries: readonly SettingsEntry[] };

type Opened = {
  readonly context: SlashContext;
  readonly live: readonly LiveSetting[];
  readonly closed: PromiseWithResolvers<void>;
  read: Read | undefined;
  usability: ReadonlyMap<string, SandboxUsability>;
  view: ScreenView;
  notice: string;
  checking: boolean;
  acting: Acting | 'no';
  saved: boolean;
};

type Acting = 'step' | 'editor' | 'link';

type Area ={ readonly height: number; readonly columns: number };

const shownKey = (keys: KeyTable, id: ActionId): string => {
  const key = keys.keyHint(id);
  return ARROWS[key] ?? key;
};

const listHint = (keys: KeyTable, searching: boolean): string =>
  joinHint([
    `${shownKey(keys, 'settings.up')}/${shownKey(keys, 'settings.down')} to move`,
    `${shownKey(keys, 'settings.left')}/${shownKey(keys, 'settings.right')} to change`,
    `${shownKey(keys, 'settings.decide')} to change or open`,
    'type to search',
    `${shownKey(keys, 'settings.escape')}: ${searching ? 'clear the search' : 'close'}`,
  ]);

const tabsHint = (keys: KeyTable, searching: boolean): string =>
  joinHint([`${shownKey(keys, 'settings.left')}/${shownKey(keys, 'settings.right')} to switch tabs`, `${shownKey(keys, 'settings.down')} to the list`, `${shownKey(keys, 'settings.escape')}: ${searching ? 'clear the search' : 'close'}`]);

const noticeAfter = (outcome: Outcome | undefined, entry: SettingsEntry): string | undefined => {
  if (outcome === undefined || outcome.kind === 'left') return undefined;
  if (outcome.kind === 'refused') return outcome.sentence;
  return outcome.note ?? (entry.target.kind === 'setting' ? appliesLaterOf(entry.target.leaf.key) : undefined) ?? '';
};

const readSettings = async (backend: TuiBackend, context: SlashContext): Promise<Read> => {
  const snapshot = await backend.settings();
  const mandate = snapshot.targets.includes('project') ? await backend.projectMandate() : undefined;
  return { snapshot, entries: settingsEntries(snapshot, context.commands, mandate) };
};

const checkSandboxes = async (backend: TuiBackend, signal: AbortSignal): Promise<ReadonlyMap<string, SandboxUsability>> => {
  const found = await Promise.all(SANDBOX_KINDS.map(async (kind) => [kind, await backend.sandboxUsability(kind, signal)] as const));
  return new Map(found);
};

const unusableLines = (usability: ReadonlyMap<string, SandboxUsability>) => (entry: SettingsEntry): string[] =>
  entry.id !== SANDBOX_KEY ? [] : [...usability].flatMap(([kind, usable]) => (usable.usable ? [] : [`${kind} cannot be used here: ${usable.reason}`]));

function TitleRow({ view }: { view: ScreenView }) {
  const highlight = styleOf(['choice.selected']);
  return (
    <Text wrap="truncate">
      <Text bold>{TITLE}</Text>
      {SETTINGS_TABS.map((tab) => (
        <Text key={tab}>
          {TITLE_GAP}
          <Text {...(view.search === '' && view.tab === tab ? { ...highlight, inverse: view.focus === 'tabs' } : {})}>{TAB_NAMES[tab]}</Text>
        </Text>
      ))}
    </Text>
  );
}

function SettingsScreenView({ layout, view, columns, height }: { layout: ScreenLayout; view: ScreenView; columns: number; height: number }) {
  const selectedStyle = styleOf(['choice.selected']);
  return (
    <Box flexDirection="column" width={columns} height={height} flexShrink={0} overflow="hidden">
      <TitleRow view={view} />
      {layout.notice.length === 0 ? <Text> </Text> : layout.notice.map((line, index) => <Text key={`notice-${index}`} wrap="truncate">{line}</Text>)}
      <Box borderStyle="round" paddingX={1} width={columns} flexShrink={0}>
        {view.search === '' ? <Text dimColor wrap="truncate">{SEARCH_PLACEHOLDER}</Text> : <Text wrap="truncate">{escapeTerminalLine(view.search)}</Text>}
      </Box>
      {layout.spoken === undefined ? null : <Text wrap="truncate">{escapeTerminalLine(layout.spoken)}</Text>}
      <Box flexDirection="column" height={layout.listRows} flexShrink={0} overflow="hidden">
        {layout.lines.map((line, index) => (
          <Text key={`line-${index}`} wrap="truncate" {...(line.kind === 'selected' ? selectedStyle : line.kind === 'row' ? {} : { dimColor: true })}>
            {escapeTerminalLine(line.text)}
          </Text>
        ))}
      </Box>
      <Text> </Text>
      {layout.description.map((line, index) => (
        <Text key={`description-${index}`} dimColor wrap="truncate">
          {line}
        </Text>
      ))}
      {layout.hint.map((line, index) => (
        <Text key={`hint-${index}`} dimColor wrap="truncate">
          {line}
        </Text>
      ))}
    </Box>
  );
}

export const useSettingsScreen = (host: SettingsScreenHost): SettingsScreenController => {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const opened = useRef<Opened | undefined>(undefined);
  const held = useRef<HeldInput[]>([]);
  const pumping = useRef(false);
  const area = useRef<Area>({ height: 0, columns: 0 });
  const hostRef = useRef(host);
  hostRef.current = host;

  const itemsOf = (current: Opened): readonly ListedItem[] => (current.read === undefined ? [] : listedItems(current.read.entries, current.view.tab, current.view.search));

  const hintOf = (current: Opened): string => {
    const searching = current.view.search !== '';
    if (hostRef.current.overlayKind() !== undefined) return '';
    return current.view.focus === 'tabs' ? tabsHint(hostRef.current.keys, searching) : listHint(hostRef.current.keys, searching);
  };

  const layoutOf = (current: Opened): ScreenLayout =>
    screenLayout({
      items: itemsOf(current),
      view: current.view,
      width: area.current.columns,
      height: area.current.height,
      notice: current.notice,
      screenReader: hostRef.current.screenReader,
      valueColumn: valueColumnOf(current.read?.entries ?? []),
      hint: hintOf(current),
      unusable: unusableLines(current.usability),
    });

  const holds = (): boolean => {
    const current = opened.current;
    if (current === undefined) return false;
    if (current.checking) return true;
    const overlay = hostRef.current.overlayKind();
    return (current.acting === 'step' || current.acting === 'editor') && current.saved && (overlay === undefined || overlay === 'kept');
  };

  const between = (): boolean => {
    const current = opened.current;
    return current !== undefined && current.acting !== 'no' && hostRef.current.overlayKind() === undefined;
  };

  const pumpNow = (): void => {
    if (pumping.current) return;
    pumping.current = true;
    try {
      while (held.current.length > 0 && !holds()) {
        const next = held.current.shift();
        if (next !== undefined) hostRef.current.deliver(next);
      }
    } finally {
      pumping.current = false;
    }
  };

  const pump = (): void => outsideFlows(pumpNow);

  const settle = (current: Opened, view: ScreenView): void => {
    current.view = view;
    current.view = { ...view, top: layoutOf(current).top };
    redraw();
  };

  const close = (current: Opened): void => {
    if (opened.current !== current) return;
    opened.current = undefined;
    redraw();
    current.closed.resolve();
  };

  const fail = (current: Opened, error: unknown): void => {
    if (opened.current === current) {
      opened.current = undefined;
      redraw();
    }
    current.closed.reject(error);
  };

  const applyRead = (current: Opened, read: Read): void => {
    current.read = read;
    redraw();
  };

  const act = (current: Opened, entry: SettingsEntry, work: (context: SlashContext) => Promise<Outcome | undefined>, acting: Acting): void => {
    current.acting = acting;
    current.saved = acting === 'step';
    redraw();
    let said: string | undefined;
    const linked: SlashContext = {
      ...current.context,
      info: (text) => {
        said = text;
      },
    };
    const saving = <T,>(_label: string, save: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      current.saved = true;
      return save(new AbortController().signal);
    };
    const context: SlashContext = acting === 'link' ? linked : { ...linked, background: saving };
    const ended = async (outcome: Outcome | undefined): Promise<void> => {
      const read = await readSettings(hostRef.current.backend, current.context);
      if (opened.current !== current) return;
      const notice = noticeAfter(outcome, entry) ?? said;
      if (notice !== undefined) current.notice = notice;
      applyRead(current, read);
    };
    const run = async (): Promise<void> => {
      try {
        await hostRef.current.flow(async () => ended(await work(context)));
      } catch (error) {
        if (!isAbandoned(error)) throw error;
        await ended(undefined);
      }
      current.acting = 'no';
      redraw();
    };
    outsideFlows(run).then(pump, (error: unknown) => fail(current, error));
  };

  const step = (current: Opened, entry: SettingsEntry, direction: 1 | -1): void => {
    const { ring, target } = entry;
    const read = current.read;
    if (ring === undefined || target.kind !== 'setting' || read === undefined) return;
    const usable = (value: unknown): boolean => entry.id !== SANDBOX_KEY || current.usability.get(String(value))?.usable !== false;
    const next = stepValue(ring, entry.current, direction, usable);
    if (Object.is(next, entry.current)) return;
    act(current, entry, (context) => saveSteppedValue(context, read.snapshot, target.leaf, target.presentation, current.live, next), 'step');
  };

  const decide = (current: Opened, entry: SettingsEntry): void => {
    if (entry.disabled) return;
    if (entry.ring !== undefined) {
      step(current, entry, 1);
      return;
    }
    const read = current.read;
    if (read === undefined) return;
    act(current, entry, (context) => openSettingTarget(context, read.snapshot, entry.target, current.live), entry.target.kind === 'link' ? 'link' : 'editor');
  };

  const moveTo = (current: Opened, rows: readonly SettingsEntry[], index: number): void => {
    const entry = rows[index];
    if (entry !== undefined) settle(current, { ...current.view, focus: 'list', selected: entry.id, scrolled: false });
  };

  const onList = (current: Opened, action: ActionId | undefined): void => {
    const items = itemsOf(current);
    const rows = entriesOf(items);
    const entry = selectedEntry(items, current.view);
    const at = entry === undefined ? -1 : rows.indexOf(entry);
    const page = Math.max(1, layoutOf(current).listRows);
    switch (action) {
      case 'settings.up':
        if (at <= 0) settle(current, { ...current.view, focus: 'tabs', scrolled: false });
        else moveTo(current, rows, at - 1);
        return;
      case 'settings.down':
        moveTo(current, rows, rows.length === 0 ? 0 : (at + 1) % rows.length);
        return;
      case 'settings.pageUp':
        moveTo(current, rows, Math.max(0, at - page));
        return;
      case 'settings.pageDown':
        moveTo(current, rows, Math.min(rows.length - 1, at + page));
        return;
      case 'settings.first':
        moveTo(current, rows, 0);
        return;
      case 'settings.last':
        moveTo(current, rows, rows.length - 1);
        return;
      case 'settings.left':
      case 'settings.right':
        if (entry !== undefined) step(current, entry, action === 'settings.right' ? 1 : -1);
        return;
      case 'settings.decide':
        if (entry !== undefined) decide(current, entry);
        return;
      default:
        return;
    }
  };

  const onTabs = (current: Opened, action: ActionId | undefined): void => {
    const view = current.view;
    if (action === 'settings.down') {
      settle(current, { ...view, focus: 'list', selected: entriesOf(itemsOf(current))[0]?.id, top: 0, scrolled: false });
      return;
    }
    if ((action === 'settings.left' || action === 'settings.right') && view.search === '') {
      const at = SETTINGS_TABS.indexOf(view.tab);
      const tab = SETTINGS_TABS[(at + (action === 'settings.right' ? 1 : SETTINGS_TABS.length - 1)) % SETTINGS_TABS.length] ?? view.tab;
      const switched = { ...view, tab, top: 0, scrolled: false };
      settle(current, { ...switched, selected: entriesOf(listedItems(current.read?.entries ?? [], tab, '')).at(0)?.id });
    }
  };

  const searchFor = (current: Opened, search: string): void => {
    const view = { ...current.view, search, top: 0, scrolled: false };
    const first = entriesOf(listedItems(current.read?.entries ?? [], view.tab, search))[0];
    settle(current, { ...view, selected: first?.id });
  };

  const clearSearch = (current: Opened): void => {
    const view = { ...current.view, search: '', top: 0, scrolled: false };
    const rows = entriesOf(listedItems(current.read?.entries ?? [], view.tab, ''));
    settle(current, { ...view, selected: rows.find((entry) => entry.id === current.view.selected)?.id ?? rows[0]?.id });
  };

  const key = (event: KeyEvent, pressed: KeyTable): void => {
    const current = opened.current;
    if (current === undefined) return;
    const typed = pressed.typedOf(event);
    const action = pressed.actionOf(SETTINGS_CONTEXTS, event, 'plain');
    if (action === undefined) {
      if (typed !== undefined && PRINTABLE.test(typed)) searchFor(current, `${current.view.search}${typed}`);
      return;
    }
    if (action === 'settings.interrupt') close(current);
    else if (action === 'settings.escape') {
      if (current.view.search === '') close(current);
      else clearSearch(current);
    } else if (action === 'settings.deleteBack') {
      if (current.view.search !== '') searchFor(current, current.view.search.slice(0, -1));
    } else if (current.view.focus === 'tabs') onTabs(current, action);
    else onList(current, action);
  };

  const paste = (text: string): void => {
    const current = opened.current;
    if (current !== undefined && PRINTABLE.test(text)) searchFor(current, `${current.view.search}${text}`);
  };

  const entryAtRow = (current: Opened, row: number): string | undefined => {
    const layout = layoutOf(current);
    return layout.lines[row - 1 - layout.listTop]?.entry;
  };

  const pointer = (event: MouseEvent): void => {
    const current = opened.current;
    if (current === undefined) return;
    if (event.button === 'wheel-up' || event.button === 'wheel-down') {
      const layout = layoutOf(current);
      settle(current, { ...current.view, top: Math.max(0, layout.top + (event.button === 'wheel-down' ? WHEEL_ROWS : -WHEEL_ROWS)), scrolled: true });
      return;
    }
    if (event.kind !== 'press' || event.button !== 'left') return;
    if (event.row === 1) {
      const tab = tabAt(event.col - 1);
      if (tab !== undefined && current.view.search === '') settle(current, { ...current.view, tab, focus: 'list', selected: entriesOf(listedItems(current.read?.entries ?? [], tab, '')).at(0)?.id, top: 0, scrolled: false });
      return;
    }
    const id = entryAtRow(current, event.row);
    const entry = current.read?.entries.find((candidate) => candidate.id === id);
    if (entry === undefined) return;
    settle(current, { ...current.view, focus: 'list', selected: entry.id });
    decide(current, entry);
  };

  const hover = (row: number): boolean => {
    const current = opened.current;
    if (current === undefined || holds()) return false;
    const id = entryAtRow(current, row);
    if (id === undefined) return false;
    if (id !== current.view.selected || current.view.focus !== 'list') settle(current, { ...current.view, focus: 'list', selected: id, scrolled: current.view.scrolled });
    return true;
  };

  const open = (context: SlashContext, live: readonly LiveSetting[]): Promise<void> => {
    const current: Opened = { context, live, closed: Promise.withResolvers<void>(), read: undefined, usability: new Map(), view: INITIAL_VIEW, notice: '', checking: true, acting: 'no', saved: false };
    opened.current = current;
    redraw();
    const { backend } = hostRef.current;
    const start = async (): Promise<void> => {
      const shown = async (): Promise<void> => {
        const read = await readSettings(backend, context);
        if (opened.current === current) applyRead(current, read);
      };
      const [, usability] = await Promise.all([shown(), checkSandboxes(backend, new AbortController().signal)]);
      if (opened.current !== current) return;
      current.usability = usability;
      current.checking = false;
      redraw();
    };
    outsideFlows(start).then(pump, (error: unknown) => fail(current, error));
    return current.closed.promise;
  };

  const takes = (input: HeldInput): boolean => {
    if (held.current.length === 0 && !holds()) return between();
    held.current.push(input);
    pump();
    return true;
  };

  useEffect(() => {
    pump();
  });

  return {
    shown: () => opened.current !== undefined,
    open,
    takes,
    key,
    paste,
    pointer,
    hover,
    view: (height, columns) => {
      area.current = { height, columns };
      const current = opened.current;
      if (current?.read === undefined) return undefined;
      return <SettingsScreenView layout={layoutOf(current)} view={current.view} columns={columns} height={height} />;
    },
  };
};
