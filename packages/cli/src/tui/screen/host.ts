import type { MouseEvent, TerminalEvent } from '../terminal/events.ts';
import type { TerminalState } from '../terminal/layer.ts';
import type { ClaimPriority, EventClaim, ScreenTerminal } from './input.ts';
import { SIDEBAR_MIN_COLUMNS, SIDEBAR_WIDTH, columnOffset, columnWidth, mainColumnWidth } from './surface.ts';

export type ScreenHost = 'conversation' | 'replacing';

export type HostPlace = {
  readonly sidebarWidth: number;
  readonly mainOffset: number;
  readonly mainWidth: number;
  readonly offset: number;
  readonly width: number;
};

type HostTerminal = Pick<TerminalState, 'size' | 'screen'>;

export const sidebarShownIn = (host: ScreenHost, terminal: HostTerminal, sidebarEnabled: boolean): boolean =>
  host === 'conversation' && terminal.screen === 'fullscreen' && sidebarEnabled && terminal.size.columns >= SIDEBAR_MIN_COLUMNS;

export const hostWidth = (host: ScreenHost, terminal: HostTerminal, sidebarEnabled = false): number => {
  if (host !== 'conversation') return terminal.size.columns;
  if (!sidebarShownIn(host, terminal, sidebarEnabled)) return columnWidth(terminal.size.columns, terminal.screen);
  return mainColumnWidth(Math.max(1, terminal.size.columns - SIDEBAR_WIDTH), terminal.screen, true);
};

export const hostPlace = (host: ScreenHost, terminal: HostTerminal, sidebarEnabled = false): HostPlace => {
  const hasSidebar = sidebarShownIn(host, terminal, sidebarEnabled);
  const sidebarWidth = hasSidebar ? SIDEBAR_WIDTH : 0;
  const mainOffset = sidebarWidth;
  const mainWidth = Math.max(1, terminal.size.columns - sidebarWidth);
  const width = hostWidth(host, terminal, sidebarEnabled);
  return { sidebarWidth, mainOffset, mainWidth, offset: mainOffset + columnOffset(mainWidth, width), width };
};

const FIRST_COLUMN = 1;

export type Gesture = 'free' | 'held';

const withinColumn = (event: MouseEvent, col: number, place: HostPlace): MouseEvent => ({ ...event, col: Math.min(Math.max(col, FIRST_COLUMN), place.width) });

const continuesGesture = (event: MouseEvent): boolean => event.kind === 'release' || (event.kind === 'move' && event.button !== 'none');

export const pointInColumn = (event: TerminalEvent, place: HostPlace, gesture: Gesture): TerminalEvent | undefined => {
  if (event.type !== 'mouse') return event;
  const col = event.col - place.offset;
  if (event.kind === 'wheel' || (gesture === 'held' && continuesGesture(event))) return withinColumn(event, col, place);
  if (col < FIRST_COLUMN || col > place.width) return undefined;
  if (continuesGesture(event) && gesture === 'free') return undefined;
  return { ...event, col };
};

const gestureAfter = (event: TerminalEvent, pointed: TerminalEvent | undefined, before: Gesture): Gesture => {
  if (event.type !== 'mouse') return before;
  if (event.kind === 'press') return pointed === undefined ? 'free' : 'held';
  return event.kind === 'release' ? 'free' : before;
};

export type ColumnPointer = (event: TerminalEvent) => TerminalEvent | undefined;

export const createColumnPointer = (place: () => HostPlace): ColumnPointer => {
  let gesture: Gesture = 'free';
  const pointed = new WeakMap<TerminalEvent, { readonly event: TerminalEvent | undefined }>();
  return (event) => {
    const known = pointed.get(event);
    if (known !== undefined) return known.event;
    const result = pointInColumn(event, place(), gesture);
    gesture = gestureAfter(event, result, gesture);
    pointed.set(event, { event: result });
    return result;
  };
};

export const inColumnTerminal = (terminal: ScreenTerminal, pointer: ColumnPointer): ScreenTerminal => ({
  ...terminal,
  input: {
    ...terminal.input,
    claim: (priority: ClaimPriority, handler: EventClaim) =>
      terminal.input.claim(priority, (event) => {
        const pointed = pointer(event);
        return pointed !== undefined && handler(pointed);
      }),
  },
});

export const screenHostOf = (settingsShown: boolean, inspectorShown: boolean): ScreenHost => (settingsShown || inspectorShown ? 'replacing' : 'conversation');
