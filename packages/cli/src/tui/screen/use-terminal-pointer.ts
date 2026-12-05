import { useEffect, useEffectEvent, useRef } from 'react';
import type { Emulator } from '@momonga/terminal';
import type { MouseEvent, TerminalEvent } from '../terminal/events.ts';
import { encodeWheelArrows } from '../terminal/pane-keys.ts';
import { createMouseEncoder, mouseEncodingOf } from '../terminal/pane-mouse.ts';
import type { PaneCell } from '../terminal/pane-mouse.ts';
import type { CopyOutcome } from './clipboard.ts';
import { copyMessage } from './clipboard.ts';
import { COPY_MAX_BYTES, WHEEL_ROWS } from './constants.ts';
import type { ScreenTerminal } from './input.ts';
import { PANE_BORDER_ROWS } from './layout.ts';
import { scrolledBy, viewTopOf } from './pane-scroll.ts';
import { paneLineSelection, paneSelectionText, paneWordSelection, samePanePoint } from './pane-selection.ts';
import type { PanePoint, PaneSelection } from './pane-selection.ts';
import { createClickCounter } from './selection.ts';
import type { TerminalPaneView } from './use-terminal-pane.ts';
import { parseWebUrl } from './wrap.ts';

export type TerminalPointerHost = {
  terminal: ScreenTerminal;
  pane: TerminalPaneView;
  paneTop: number;
  columns: number;
  fullscreen: boolean;
  copyOnSelect: boolean;
  dropUpOpen(): boolean;
  now(): number;
  copy(text: string): Promise<CopyOutcome>;
  openLink(url: URL): void;
  showToast(text: string): void;
  reportError(error: unknown): void;
  onSelect?(): void;
};

export type TerminalPointer = { selection: PaneSelection | undefined; copySelection(): boolean };

type Gesture = { kind: 'report'; emulator: Emulator } | { kind: 'select'; emulator: Emulator; anchor: PanePoint; selecting: boolean };

const isWheel = (event: MouseEvent): boolean => event.kind === 'wheel';

const isVerticalWheel = (event: MouseEvent): boolean => event.button === 'wheel-up' || event.button === 'wheel-down';

export const useTerminalPointer = (host: TerminalPointerHost): TerminalPointer => {
  const { pane } = host;
  const encoder = useRef(createMouseEncoder());
  const gesture = useRef<Gesture | undefined>(undefined);
  const clicks = useRef(createClickCounter<PanePoint>(() => host.now(), samePanePoint));

  const childRows = (): number => pane.region - PANE_BORDER_ROWS;

  const drawnEmulator = (): Emulator | undefined => (pane.region > 0 ? pane.emulator() : undefined);

  const emulatorOf = (): Emulator => {
    const emulator = pane.emulator();
    if (emulator === undefined) throw new Error('a drawn terminal pane has an emulator');
    return emulator;
  };

  const copySelection = (): boolean => {
    const selection = pane.selection();
    if (selection === undefined) return false;
    const extract = paneSelectionText(emulatorOf(), selection, COPY_MAX_BYTES);
    if (!extract.complete) {
      host.showToast(copyMessage({ kind: 'too-large', bytes: extract.bytes, through: 'any' }));
      return true;
    }
    if (extract.text === '') return true;
    host.copy(extract.text).then((outcome) => host.showToast(copyMessage(outcome)), host.reportError);
    return true;
  };

  const sendAsInput = (bytes: Uint8Array): void => {
    pane.send(bytes);
    pane.userInput();
  };

  const scrollHistory = (emulator: Emulator, lines: number): void => pane.scrollTo(scrolledBy(pane.view(), emulator, lines));

  const wheel = (event: MouseEvent, emulator: Emulator): void => {
    if (event.shift || !isVerticalWheel(event)) return;
    const direction = event.button === 'wheel-up' ? 'up' : 'down';
    if (emulator.hasScrollback()) scrollHistory(emulator, direction === 'up' ? -WHEEL_ROWS : WHEEL_ROWS);
    else sendAsInput(encodeWheelArrows(direction, WHEEL_ROWS, emulator.modes()));
  };

  const clampedCell = (event: MouseEvent, paneRow: number): PaneCell => ({ col: Math.min(Math.max(event.col, 1), host.columns), row: Math.min(Math.max(paneRow, 1), childRows()) });

  const report = (event: MouseEvent, cell: PaneCell, emulator: Emulator): void => {
    const encoding = mouseEncodingOf(emulator.mouseEncoding());
    const bytes = encoder.current.encode(event, cell, emulator.modes().mouseTracking, encoding, emulator.size());
    if (bytes === undefined) return;
    if (encoding === 'sgr') sendAsInput(bytes);
    else pane.send(bytes);
  };

  const pointOf = (cell: PaneCell, emulator: Emulator): PanePoint => ({ line: viewTopOf(pane.view(), emulator) + cell.row - 1, col: cell.col - 1 });

  const lastVisiblePoint = (emulator: Emulator): PanePoint => ({ line: viewTopOf(pane.view(), emulator) + childRows() - 1, col: host.columns - 1 });

  const press = (cell: PaneCell, emulator: Emulator): void => {
    const point = pointOf(cell, emulator);
    host.onSelect?.();
    const count = clicks.current(point);
    const selection = count === 1 ? undefined : count === 2 ? paneWordSelection(emulator, point) : paneLineSelection(emulator, point);
    pane.select(selection);
    gesture.current = { kind: 'select', emulator, anchor: selection?.anchor ?? point, selecting: selection !== undefined };
  };

  const drag = (event: MouseEvent, paneRow: number, held: Extract<Gesture, { kind: 'select' }>, emulator: Emulator): void => {
    const inside = paneRow >= 1 && paneRow <= childRows();
    if (!inside) scrollHistory(emulator, 1);
    const point = inside ? pointOf(clampedCell(event, paneRow), emulator) : lastVisiblePoint(emulator);
    if (!held.selecting && samePanePoint(point, held.anchor)) return;
    pane.select({ anchor: held.anchor, head: point });
    gesture.current = { ...held, selecting: true };
  };

  const release = (cell: PaneCell | undefined, held: Extract<Gesture, { kind: 'select' }>, emulator: Emulator): void => {
    gesture.current = undefined;
    const selection = pane.selection();
    if (held.selecting && selection !== undefined) {
      if (host.copyOnSelect) copySelection();
      return;
    }
    if (cell === undefined) return;
    const point = pointOf(cell, emulator);
    const link = emulator.line(point.line)?.cells[point.col]?.link;
    const url = link === undefined ? undefined : parseWebUrl(link);
    if (url !== undefined) host.openLink(url);
  };

  const onMouse = (event: MouseEvent): boolean => {
    const top = host.paneTop + 1;
    const insidePane = pane.region > 0 && event.row >= top && event.row < top + pane.region;
    const held = gesture.current;
    if (!insidePane && held === undefined) return false;
    if (held === undefined && (event.kind === 'release' || (event.kind === 'move' && event.button !== 'none'))) return false;
    const emulator = emulatorOf();
    const paneRow = event.row - top - PANE_BORDER_ROWS + 1;
    const onChild = insidePane && paneRow >= 1;
    if (event.kind === 'press' && insidePane && !pane.focused()) pane.focus();
    const tracking = emulator.modes().mouseTracking;
    const reports = tracking !== 'none' && !(isWheel(event) && tracking === 'x10');
    if (reports) {
      if (held === undefined && !onChild) return true;
      report(event, clampedCell(event, paneRow), emulator);
      if (event.kind === 'press' && held === undefined) gesture.current = { kind: 'report', emulator };
      if (event.kind === 'release') gesture.current = undefined;
      return true;
    }
    if (isWheel(event)) {
      if (onChild) wheel(event, emulator);
      return insidePane;
    }
    if (held?.kind === 'report') {
      if (event.kind === 'release') gesture.current = undefined;
      return true;
    }
    if (event.kind === 'press') {
      if (event.button === 'left' && onChild) press(clampedCell(event, paneRow), emulator);
      return true;
    }
    if (held === undefined) return true;
    if (event.kind === 'move' && event.button !== 'none') drag(event, paneRow, held, emulator);
    else if (event.kind === 'release') release(onChild ? clampedCell(event, paneRow) : undefined, held, emulator);
    return true;
  };

  const onEvent = useEffectEvent((event: TerminalEvent): boolean => {
    if (event.type !== 'mouse' || !host.fullscreen) return false;
    if (gesture.current !== undefined && gesture.current.emulator !== drawnEmulator()) gesture.current = undefined;
    if (host.dropUpOpen() && !(gesture.current !== undefined && (event.kind === 'move' || event.kind === 'release'))) return false;
    return onMouse(event);
  });

  useEffect(() => host.terminal.input.claim('terminal-pointer', (event) => onEvent(event)), [host.terminal]);

  return { selection: pane.selection(), copySelection };
};
