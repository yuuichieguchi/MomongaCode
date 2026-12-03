import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { TERMINAL_SCROLLBACK_LINES, TerminalHostRequestError, createEmulator } from '@momonga/terminal';
import type { AttachmentMessage, AttachmentOwner, Emulator, TerminalAttachment } from '@momonga/terminal';
import { TERMINAL_START_FAILED_CODE, TERMINAL_UNSUPPORTED_PLATFORM_CODE } from '@momonga/protocol';
import type { TerminalPaneLocation, TuiBackend } from '../backend.ts';
import { PASTE_MAX_BYTES } from '../terminal/constants.ts';
import { encodeFocus } from '../terminal/pane-keys.ts';
import { PANE_BORDER_ROWS, paneFits, paneRowsOf } from './layout.ts';
import { borderRowOf, paneRunsOf } from './pane-rows.ts';
import type { PaneRun } from './pane-rows.ts';
import { afterTrim, toBottom, viewTopOf } from './pane-scroll.ts';
import type { PaneView } from './pane-scroll.ts';
import { paneSelectedRange, selectionAfterTrim } from './pane-selection.ts';
import type { PaneSelection } from './pane-selection.ts';
import { initialPaneState, paneAttached, paneFocused, paneStep } from './terminal-pane.ts';
import type { PaneEffect, PaneEnv, PaneInput, PaneOpenFailure, PaneState } from './terminal-pane.ts';
import { currentAppearance } from './theme.ts';

export type TerminalPaneHost = {
  backend: Pick<TuiBackend, 'terminal'>;
  sessionId(): string | undefined;
  fullscreen: boolean;
  screenReader: boolean;
  tooSmall: boolean;
  rows: number;
  columns: number;
  note(text: string): void;
  unprotectedWarning(reason: string): void;
  reportError(error: unknown): void;
  indicator: string | undefined;
  focusInput(): void;
};

export type TerminalPaneView = {
  state: PaneState;
  region: number;
  lines(): readonly (readonly PaneRun[])[];
  border: { left: string; right: string };
  cursorAt(paneTop: number, columnLeft: number): { x: number; y: number } | undefined;
  open(how: 'command' | 'chord'): void;
  focus(): void;
  unfocus(): void;
  close(): void;
  sessionShown(id: string, focused: boolean): void;
  sessionLeft(): void;
  focused(): boolean;
  attached(): boolean;
  live(): boolean;
  emulator(): Emulator | undefined;
  send(bytes: Uint8Array): void;
  userInput(): void;
  view(): PaneView;
  scrollTo(view: PaneView): void;
  selection(): PaneSelection | undefined;
  select(selection: PaneSelection | undefined): void;
};

type Generation = { token: number; controller: AbortController };

const SHOWN_KINDS: ReadonlySet<PaneState['kind']> = new Set(['shown-unfocused', 'shown-focused']);

const childSizeOf = (rows: number, columns: number): { cols: number; rows: number } => ({ cols: columns, rows: paneRowsOf(rows) - PANE_BORDER_ROWS });

const envOf = (host: TerminalPaneHost): PaneEnv => ({ fits: paneFits(host.rows) && !host.tooSmall, fullscreen: host.fullscreen, screenReader: host.screenReader, size: childSizeOf(host.rows, host.columns) });

const codeOf = (error: unknown): unknown => (typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined);

const reasonOf = (error: unknown): unknown => (typeof error === 'object' && error !== null && 'reason' in error ? error.reason : undefined);

const openFailureOf = (error: unknown): PaneOpenFailure => {
  const code = codeOf(error);
  if (code === TERMINAL_UNSUPPORTED_PLATFORM_CODE) return { kind: 'unsupported' };
  const reason = reasonOf(error);
  if (code === TERMINAL_START_FAILED_CODE && typeof reason === 'string') return { kind: 'start-failed', text: reason };
  return { kind: 'other', error };
};

const REDRAWN_BY: ReadonlySet<PaneEffect['kind']> = new Set(['reset-emulator', 'emulator-resize', 'scroll-to-bottom', 'clear-selection']);

const drawnKeyOf = (state: PaneState): string => (SHOWN_KINDS.has(state.kind) ? state.kind : 'undrawn');

export const useTerminalPane = (host: TerminalPaneHost): TerminalPaneView => {
  const hostRef = useRef(host);
  hostRef.current = host;
  const stateRef = useRef<PaneState>(initialPaneState(envOf(host)));
  const generation = useRef<Generation>({ token: 0, controller: new AbortController() });
  const sessionRef = useRef<string | undefined>(undefined);
  const locationRef = useRef<TerminalPaneLocation | undefined>(undefined);
  const attachmentRef = useRef<TerminalAttachment | undefined>(undefined);
  const emulatorRef = useRef<{ emulator: Emulator; stop(): void; afterSnapshot: PaneEffect[] } | undefined>(undefined);
  const viewRef = useRef<PaneView>(toBottom());
  const selectionRef = useRef<PaneSelection | undefined>(undefined);
  const [, setDrawn] = useState(0);
  const redraw = (): void => setDrawn((count) => count + 1);

  const disposeEmulator = (): void => {
    emulatorRef.current?.stop();
    emulatorRef.current = undefined;
  };

  const detach = (): void => {
    const left = generation.current;
    generation.current = { token: left.token + 1, controller: new AbortController() };
    attachmentRef.current = undefined;
    left.controller.abort();
  };

  const resetEmulator = (message: Extract<AttachmentMessage, { op: 'attached' }>): void => {
    disposeEmulator();
    const emulator = createEmulator({ cols: message.cols, rows: message.rows, scrollback: TERMINAL_SCROLLBACK_LINES });
    emulator.setMouseEncoding(message.mouseEncoding);
    emulator.setCursorVisible(message.cursorVisible);
    const stopChange = emulator.onChange(redraw);
    const stopTrim = emulator.onTrim((lines) => {
      viewRef.current = afterTrim(viewRef.current, lines);
      const selected = selectionRef.current;
      selectionRef.current = selected === undefined ? undefined : selectionAfterTrim(selected, lines);
    });
    emulatorRef.current = {
      emulator,
      afterSnapshot: [],
      stop: () => {
        stopChange();
        stopTrim();
        emulator.dispose();
      },
    };
    viewRef.current = toBottom();
    selectionRef.current = undefined;
  };

  const ownerFor = (token: number): AttachmentOwner => ({
    onMessage: (message, bytes) => {
      if (token !== generation.current.token) return;
      if (message.op === 'error') {
        dispatch({ type: 'attach-failed', error: new TerminalHostRequestError('attach', message.cause) });
        return;
      }
      dispatch({ type: 'message', message }, bytes);
    },
    onClose: (error) => {
      if (token !== generation.current.token) return;
      dispatch({ type: 'closed', error });
    },
  });

  const reportFocus = (direction: 'in' | 'out'): void => {
    const shown = emulatorRef.current;
    if (shown !== undefined && shown.emulator.modes().sendFocus) send(encodeFocus(direction));
  };

  const run = (effect: PaneEffect, bytes: Uint8Array | undefined): void => {
    const own = generation.current;
    const current = (): boolean => own.token === generation.current.token;
    const sessionId = sessionRef.current;
    const { terminal } = hostRef.current.backend;
    switch (effect.kind) {
      case 'open':
        if (sessionId === undefined) throw new Error('the terminal pane opens only in a session');
        terminal.open(sessionId, effect.size, own.controller.signal).then(
          (opened) => {
            if (!current()) return;
            locationRef.current = opened.location;
            dispatch({ type: 'open-answer', notices: opened.notices });
          },
          (error: unknown) => {
            if (current()) dispatch({ type: 'open-failed', failure: openFailureOf(error) });
          },
        );
        return;
      case 'lookup':
        if (sessionId === undefined) throw new Error('the terminal pane looks up only in a session');
        terminal.lookup(sessionId, own.controller.signal).then(
          (found) => {
            if (!current()) return;
            locationRef.current = found;
            dispatch({ type: 'lookup-answer', found: found !== undefined });
          },
          (error: unknown) => {
            if (current()) dispatch({ type: 'lookup-failed', error });
          },
        );
        return;
      case 'attach': {
        const location = locationRef.current;
        if (location === undefined) throw new Error('the terminal pane attaches only to a terminal it found');
        terminal.attach(location, { cols: effect.size.cols, rows: effect.size.rows, take: effect.take }, ownerFor(own.token), own.controller.signal).then(
          (attachment) => {
            if (current()) attachmentRef.current = attachment;
          },
          (error: unknown) => {
            if (current()) dispatch({ type: 'attach-failed', error });
          },
        );
        return;
      }
      case 'detach':
        detach();
        return;
      case 'resize':
        attachmentRef.current?.resize(effect.size.cols, effect.size.rows);
        return;
      case 'take':
        attachmentRef.current?.take(effect.size.cols, effect.size.rows);
        return;
      case 'delete':
        if (sessionId === undefined) return;
        terminal.close(sessionId, own.controller.signal).then(
          () => undefined,
          (error: unknown) => {
            if (!own.controller.signal.aborted) hostRef.current.reportError(error);
          },
        );
        return;
      case 'info':
        hostRef.current.note(effect.text);
        return;
      case 'unprotected':
        hostRef.current.unprotectedWarning(effect.reason);
        return;
      case 'error-entry':
        hostRef.current.reportError(effect.error);
        return;
      case 'reset-emulator':
        resetEmulator(effect.message);
        return;
      case 'write': {
        const shown = emulatorRef.current;
        if (shown === undefined || bytes === undefined) return;
        shown.emulator.write(bytes).then(
          () => {
            if (emulatorRef.current !== shown) return;
            const due = shown.afterSnapshot;
            shown.afterSnapshot = [];
            for (const effect of due) run(effect, undefined);
          },
          (error: unknown) => hostRef.current.reportError(error),
        );
        return;
      }
      case 'emulator-resize':
        emulatorRef.current?.emulator.resize(effect.size.cols, effect.size.rows);
        return;
      case 'scroll-to-bottom':
        viewRef.current = toBottom();
        return;
      case 'clear-selection':
        selectionRef.current = undefined;
        return;
      case 'focus-report': {
        const shown = emulatorRef.current;
        if (shown === undefined) return;
        if (effect.once === 'snapshot-applied') {
          shown.afterSnapshot.push({ kind: 'focus-report', direction: effect.direction });
          return;
        }
        shown.afterSnapshot = shown.afterSnapshot.filter((waiting) => waiting.kind !== 'focus-report');
        reportFocus(effect.direction);
        return;
      }
      case 'focus-input':
        hostRef.current.focusInput();
        return;
    }
  };

  function send(bytes: Uint8Array): void {
    const attachment = attachmentRef.current;
    if (attachment === undefined) return;
    const unsent = attachment.unsentBytes();
    if (unsent === 0 || unsent + bytes.length <= PASTE_MAX_BYTES) attachment.input(bytes);
  }

  function dispatch(input: PaneInput, bytes?: Uint8Array): void {
    const before = stateRef.current;
    const stepped = paneStep(before, input);
    stateRef.current = stepped.state;
    for (const effect of stepped.effects) run(effect, bytes);
    if (stepped.state.kind === 'none') disposeEmulator();
    if (drawnKeyOf(before) !== drawnKeyOf(stepped.state) || paneAttached(before) !== paneAttached(stepped.state) || stepped.effects.some((effect) => REDRAWN_BY.has(effect.kind))) redraw();
  }

  const env = envOf(host);
  const syncEnv = useEffectEvent((): void => {
    const known = stateRef.current.env;
    if (known.fullscreen !== env.fullscreen || known.screenReader !== env.screenReader) dispatch({ type: 'mode', fullscreen: env.fullscreen, screenReader: env.screenReader });
    const now = stateRef.current.env;
    if (now.fits !== env.fits || now.size.cols !== env.size.cols || now.size.rows !== env.size.rows) dispatch({ type: 'window', fits: env.fits, size: env.size });
  });
  useEffect(() => syncEnv(), [env.fits, env.fullscreen, env.screenReader, env.size.cols, env.size.rows]);

  useEffect(
    () => () => {
      const left = generation.current;
      generation.current = { token: left.token + 1, controller: new AbortController() };
      left.controller.abort();
      emulatorRef.current?.stop();
      emulatorRef.current = undefined;
    },
    [],
  );

  const state = stateRef.current;
  const drawn = SHOWN_KINDS.has(state.kind) && env.fits && env.fullscreen && !env.screenReader;
  const region = drawn ? paneRowsOf(host.rows) : 0;
  const childRows = region - PANE_BORDER_ROWS;
  const attached = paneAttached(state);
  const focused = (): boolean => paneFocused(stateRef.current);

  return {
    state,
    region,
    lines: () => {
      const shown = emulatorRef.current?.emulator;
      if (shown === undefined || region === 0) return [];
      const top = viewTopOf(viewRef.current, shown);
      const appearance = currentAppearance();
      const selection = selectionRef.current;
      return Array.from({ length: childRows }, (_, offset) => paneRunsOf(shown.line(top + offset), host.columns, appearance, selection === undefined ? undefined : paneSelectedRange(selection, top + offset, host.columns)));
    },
    border: borderRowOf(attached?.title ?? '', state.kind === 'shown-focused' ? host.indicator : undefined, host.columns),
    cursorAt: (paneTop, columnLeft) => {
      const shown = emulatorRef.current?.emulator;
      if (!drawn || !focused() || shown === undefined) return undefined;
      const cursor = shown.cursor();
      if (!cursor.visible) return undefined;
      const offset = shown.screenTop() + cursor.row - viewTopOf(viewRef.current, shown);
      if (offset < 0 || offset >= childRows || cursor.col >= host.columns) return undefined;
      return { x: columnLeft + cursor.col, y: paneTop + PANE_BORDER_ROWS + offset };
    },
    open: (how) => dispatch({ type: 'request', how, session: hostRef.current.sessionId() !== undefined }),
    focus: () => {
      if (!focused()) dispatch({ type: 'request', how: 'command', session: hostRef.current.sessionId() !== undefined });
    },
    unfocus: () => {
      if (focused()) dispatch({ type: 'request', how: 'chord', session: true });
    },
    close: () => dispatch({ type: 'close-request' }),
    sessionShown: (id, focusedAtOpen) => {
      sessionRef.current = id;
      locationRef.current = undefined;
      dispatch({ type: 'session-shown', focused: focusedAtOpen });
    },
    sessionLeft: () => dispatch({ type: 'session-left' }),
    focused,
    attached: () => paneAttached(stateRef.current) !== undefined,
    live: () => paneAttached(stateRef.current) !== undefined || stateRef.current.kind === 'deferred',
    emulator: () => emulatorRef.current?.emulator,
    send,
    userInput: () => dispatch({ type: 'user-input' }),
    view: () => viewRef.current,
    scrollTo: (view) => {
      viewRef.current = view;
      redraw();
    },
    selection: () => selectionRef.current,
    select: (selection) => {
      selectionRef.current = selection;
      redraw();
    },
  };
};
