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
import { SETTINGS_TITLE, appliesLaterOf, openSettingTarget, saveSteppedValue } from '../settings-screen.tsx';
import type { LiveSetting, Outcome } from '../settings-screen.tsx';
import type { SlashContext } from '../slash.ts';
import type { KeyEvent, MouseEvent } from '../terminal/events.ts';
import { SETTINGS_TABS, listedItems, settingsEntries, valueColumnOf } from './entries.ts';
import type { ListedItem, SettingsEntry, SettingsTab } from './entries.ts';
import { INITIAL_VIEW, SEARCH_PLACEHOLDER, TAB_NAMES, TITLE_GAP, entriesOf, screenLayout, selectedEntry, tabAt } from './layout.ts';
import type { ScreenLayout, ScreenView } from './layout.ts';
import { stepValue } from './step-value.ts';

const outsideFlows = AsyncLocalStorage.snapshot();

const SETTINGS_CONTEXTS: readonly KeyContext[] = ['settings'];
const PRINTABLE = /^[^\p{Control}]+$/u;
const SANDBOX_KEY = 'sandbox';
const SANDBOX_KINDS = ['seatbelt', 'bubblewrap', 'mxc', 'none'] as const satisfies readonly SandboxKind[];
const ARROWS: Readonly<Record<string, string>> = { up: '↑', down: '↓', left: '←', right: '→' };

export type KeptClick = { readonly kind: 'row'; readonly id: string } | { readonly kind: 'tab'; readonly tab: SettingsTab } | { readonly kind: 'wheel'; readonly rows: number };

export type KeptInput = { readonly kind: 'key'; readonly event: KeyEvent; readonly pressed: KeyTable } | { readonly kind: 'paste'; readonly text: string } | { readonly kind: 'click'; readonly target: KeptClick };

export type PaintedSize = { readonly columns: number; readonly rows: number };

export type SettingsScreenHost = {
  readonly backend: TuiBackend;
  readonly keys: KeyTable;
  readonly screenReader: boolean;
  flow<T>(work: () => Promise<T>): Promise<T>;
  overlayKind(): Overlay['kind'] | undefined;
  productPanel(): boolean;
  drawn(): boolean;
  handOver(input: KeptInput): void;
  size(): PaintedSize;
};

export type SettingsScreenController = {
  shown(): boolean;
  open(context: SlashContext, live: readonly LiveSetting[]): Promise<void>;
  joinsKept(input: KeptInput): boolean;
  key(event: KeyEvent, pressed: KeyTable): void;
  paste(text: string): void;
  pointer(event: MouseEvent): void;
  pointed(target: KeptClick): void;
  hover(row: number): boolean;
  framed(): void;
  paintedSize(): PaintedSize | undefined;
  paintedAt(size: PaintedSize): void;
  view(height: number, columns: number): ReactNode;
};

type Read = { readonly snapshot: SettingsSnapshot; readonly entries: readonly SettingsEntry[] };

type ActionKind = 'row' | 'link';

type Phase = { readonly kind: 'free' } | { readonly kind: 'checking' } | { readonly kind: 'opening'; readonly aside: KeptInput[] } | { readonly kind: 'saving' } | { readonly kind: 'reading' };

type Opened = {
  readonly context: SlashContext;
  readonly live: readonly LiveSetting[];
  readonly closed: PromiseWithResolvers<void>;
  read: Read | undefined;
  usability: ReadonlyMap<string, SandboxUsability>;
  view: ScreenView;
  notice: string;
  phase: Phase;
  paintedSize: PaintedSize;
};

type Area = { readonly height: number; readonly columns: number };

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

const appliesNoticeOf = (entry: SettingsEntry): string => (entry.target.kind === 'setting' ? appliesLaterOf(entry.target.leaf.key) : undefined) ?? '';

const noticeAfter = (outcome: Outcome | undefined, entry: SettingsEntry): string | undefined => {
  if (outcome === undefined || outcome.kind === 'left') return undefined;
  if (outcome.kind === 'refused') return outcome.sentence;
  return outcome.note ?? appliesNoticeOf(entry);
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const holdsInputs = (phase: Phase): boolean => phase.kind === 'checking' || phase.kind === 'saving' || phase.kind === 'reading';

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
      <Text bold>{SETTINGS_TITLE}</Text>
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
  const kept = useRef<KeptInput[]>([]);
  const handing = useRef(false);
  const awaitingFrame = useRef(false);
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

  const mayHandOver = (): boolean => {
    const current = opened.current;
    const { overlayKind, productPanel, drawn } = hostRef.current;
    if (current !== undefined) {
      const { phase } = current;
      if (holdsInputs(phase)) return false;
      if (phase.kind === 'opening' && !productPanel()) {
        const top = overlayKind();
        if (top === undefined || top === 'kept') return false;
      }
    }
    return drawn();
  };

  const handOverNext = (): void => {
    if (handing.current || awaitingFrame.current) return;
    const next = kept.current[0];
    if (next === undefined || !mayHandOver()) return;
    kept.current.shift();
    awaitingFrame.current = true;
    handing.current = true;
    try {
      hostRef.current.handOver(next);
    } finally {
      handing.current = false;
    }
    redraw();
  };

  const offer = (): void => outsideFlows(handOverNext);

  const keep = (input: KeptInput): void => {
    kept.current.push(input);
  };

  const keepAside = (current: Opened): void => {
    if (current.phase.kind === 'opening') kept.current.push(...current.phase.aside.splice(0));
  };

  const enter = (current: Opened, phase: Phase): void => {
    keepAside(current);
    current.phase = phase;
    redraw();
    offer();
  };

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
    offer();
  };

  const fail = (current: Opened, error: unknown): void => {
    keepAside(current);
    if (opened.current === current) {
      opened.current = undefined;
      redraw();
    }
    current.closed.reject(error);
    offer();
  };

  const applyRead = (current: Opened, read: Read): void => {
    current.read = read;
    redraw();
  };

  const act = (current: Opened, entry: SettingsEntry, work: (context: SlashContext) => Promise<Outcome | undefined>, action: ActionKind): void => {
    enter(current, { kind: 'opening', aside: [] });
    const { backend } = hostRef.current;
    const failedSaves = new Set<unknown>();
    let said: string | undefined;
    const saveEnded = async (notice: string): Promise<void> => {
      if (opened.current !== current) return;
      current.notice = notice;
      const screenUp = hostRef.current.overlayKind() !== undefined && !hostRef.current.productPanel();
      if (!screenUp) enter(current, { kind: 'reading' });
      const read = await readSettings(backend, current.context);
      if (opened.current !== current) return;
      applyRead(current, read);
      if (!screenUp) enter(current, { kind: 'opening', aside: [] });
    };
    const rowBackground = async <T,>(_label: string, save: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      current.context.overlays.closeScreen();
      enter(current, { kind: 'saving' });
      let result: T;
      try {
        result = await save(new AbortController().signal);
      } catch (error) {
        failedSaves.add(error);
        await saveEnded(messageOf(error));
        throw error;
      }
      await saveEnded(appliesNoticeOf(entry));
      return result;
    };
    const linkBackground = async <T,>(label: string, save: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      let result: T;
      try {
        result = await current.context.background(label, save);
      } catch (error) {
        if (isAbandoned(error)) throw error;
        await saveEnded(messageOf(error));
        throw error;
      }
      await saveEnded('');
      return result;
    };
    const opens = <A extends unknown[], R>(open: (...given: A) => R) => (...given: A): R => {
      if (current.phase.kind === 'opening') current.phase.aside.splice(0);
      return open(...given);
    };
    const { overlays } = current.context;
    const context: SlashContext = {
      ...current.context,
      overlays: { ...overlays, choose: opens(overlays.choose), promptText: opens(overlays.promptText) },
      info: (text) => {
        said = text;
      },
      background: action === 'link' ? linkBackground : rowBackground,
    };
    const run = async (): Promise<void> => {
      let outcome: Outcome | undefined;
      try {
        outcome = await hostRef.current.flow(() => work(context));
      } catch (error) {
        if (!isAbandoned(error) && !failedSaves.has(error)) throw error;
      }
      if (opened.current !== current) return;
      enter(current, { kind: 'reading' });
      const read = await readSettings(backend, current.context);
      if (opened.current !== current) return;
      const notice = noticeAfter(outcome, entry) ?? said;
      if (notice !== undefined) current.notice = notice;
      applyRead(current, read);
      enter(current, { kind: 'free' });
    };
    outsideFlows(run).catch((error: unknown) => fail(current, error));
  };

  const step = (current: Opened, entry: SettingsEntry, direction: 1 | -1): void => {
    const { ring, target } = entry;
    const read = current.read;
    if (ring === undefined || target.kind !== 'setting' || read === undefined) return;
    const usable = (value: unknown): boolean => entry.id !== SANDBOX_KEY || current.usability.get(String(value))?.usable !== false;
    const next = stepValue(ring, entry.current, direction, usable);
    if (Object.is(next, entry.current)) return;
    act(current, entry, (context) => saveSteppedValue(context, read.snapshot, target.leaf, target.presentation, current.live, next), 'row');
  };

  const decide = (current: Opened, entry: SettingsEntry): void => {
    if (entry.disabled) return;
    if (entry.ring !== undefined) {
      step(current, entry, 1);
      return;
    }
    const read = current.read;
    if (read === undefined) return;
    act(current, entry, (context) => openSettingTarget(context, read.snapshot, entry.target, current.live), entry.target.kind === 'link' ? 'link' : 'row');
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

  const keyActs = (current: Opened, event: KeyEvent, pressed: KeyTable): void => {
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

  const pasteActs = (current: Opened, text: string): void => {
    if (PRINTABLE.test(text)) searchFor(current, `${current.view.search}${text}`);
  };

  const clickActs = (current: Opened, target: KeptClick): void => {
    if (target.kind === 'wheel') {
      settle(current, { ...current.view, top: Math.max(0, layoutOf(current).top + target.rows), scrolled: true });
      return;
    }
    if (target.kind === 'tab') {
      if (current.view.search === '') settle(current, { ...current.view, tab: target.tab, focus: 'list', selected: entriesOf(listedItems(current.read?.entries ?? [], target.tab, '')).at(0)?.id, top: 0, scrolled: false });
      return;
    }
    const entry = current.read?.entries.find((candidate) => candidate.id === target.id);
    if (entry === undefined) return;
    settle(current, { ...current.view, focus: 'list', selected: entry.id });
    decide(current, entry);
  };

  const sent = (input: KeptInput, acts: (current: Opened) => void): void => {
    const current = opened.current;
    if (current === undefined) return;
    if (holdsInputs(current.phase)) keep(input);
    else if (current.phase.kind === 'opening') current.phase.aside.push(input);
    else acts(current);
  };

  const key = (event: KeyEvent, pressed: KeyTable): void => sent({ kind: 'key', event, pressed }, (current) => keyActs(current, event, pressed));

  const paste = (text: string): void => sent({ kind: 'paste', text }, (current) => pasteActs(current, text));

  const entryAtRow = (current: Opened, row: number): string | undefined => {
    const layout = layoutOf(current);
    return layout.lines[row - 1 - layout.listTop]?.entry;
  };

  const clickOf = (current: Opened, event: MouseEvent): KeptClick | undefined => {
    if (event.button === 'wheel-up' || event.button === 'wheel-down') return { kind: 'wheel', rows: event.button === 'wheel-down' ? WHEEL_ROWS : -WHEEL_ROWS };
    if (event.kind !== 'press' || event.button !== 'left') return undefined;
    if (event.row === 1) {
      const tab = tabAt(event.col - 1);
      return tab === undefined ? undefined : { kind: 'tab', tab };
    }
    const id = entryAtRow(current, event.row);
    return id === undefined ? undefined : { kind: 'row', id };
  };

  const pointer = (event: MouseEvent): void => {
    const current = opened.current;
    if (current === undefined) return;
    const target = clickOf(current, event);
    if (target === undefined) return;
    if (kept.current.length > 0) keep({ kind: 'click', target });
    else sent({ kind: 'click', target }, (shown) => clickActs(shown, target));
  };

  const pointed = (target: KeptClick): void => {
    const current = opened.current;
    if (current?.phase.kind === 'free') clickActs(current, target);
  };

  const hover = (row: number): boolean => {
    const current = opened.current;
    if (current === undefined || current.phase.kind !== 'free' || kept.current.length > 0) return false;
    const id = entryAtRow(current, row);
    if (id === undefined) return false;
    if (id !== current.view.selected || current.view.focus !== 'list') settle(current, { ...current.view, focus: 'list', selected: id, scrolled: current.view.scrolled });
    return true;
  };

  const open = (context: SlashContext, live: readonly LiveSetting[]): Promise<void> => {
    const current: Opened = { context, live, closed: Promise.withResolvers<void>(), read: undefined, usability: new Map(), view: INITIAL_VIEW, notice: '', phase: { kind: 'checking' }, paintedSize: hostRef.current.size() };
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
      enter(current, { kind: 'free' });
    };
    outsideFlows(start).catch((error: unknown) => fail(current, error));
    return current.closed.promise;
  };

  const joinsKept = (input: KeptInput): boolean => {
    if (handing.current || kept.current.length === 0 || hostRef.current.productPanel()) return false;
    keep(input);
    return true;
  };

  const framed = (): void => {
    awaitingFrame.current = false;
    queueMicrotask(offer);
  };

  useEffect(
    () => () => {
      kept.current = [];
    },
    [],
  );

  return {
    shown: () => opened.current !== undefined,
    open,
    joinsKept,
    key,
    paste,
    pointer,
    pointed,
    hover,
    framed,
    paintedSize: () => opened.current?.paintedSize,
    paintedAt: (size) => {
      const current = opened.current;
      if (current === undefined) return;
      current.paintedSize = size;
      redraw();
    },
    view: (height, columns) => {
      area.current = { height, columns };
      const current = opened.current;
      if (current?.read === undefined) return undefined;
      return <SettingsScreenView layout={layoutOf(current)} view={current.view} columns={columns} height={height} />;
    },
  };
};
