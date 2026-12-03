import type { AttachTake, AttachmentMessage } from '@momonga/terminal';
import { NEEDS_SESSION_NOTE } from '../slash.ts';
import { PANE_TOO_SLOW_CAUSE, TERMINAL_ENDED_HOST_STOPPED, TERMINAL_NEEDS_FULLSCREEN, TERMINAL_NOT_IN_SCREEN_READER, TERMINAL_NOT_ON_WINDOWS, TERMINAL_RULES_NOTICE, TERMINAL_WINDOW_TOO_SMALL, terminalEndedExit, terminalEndedSignal, terminalEndedUnexpectedly } from '../terminal-pane-texts.ts';

export type PaneSize = { cols: number; rows: number };

export type PaneEnv = { fits: boolean; fullscreen: boolean; screenReader: boolean; size: PaneSize };

export type PaneAttached = { controller: boolean; title: string; ptySize: PaneSize };

export type PaneRecovery = { cause: 'too-slow' | 'closed'; step: 'lookup' | 'attach'; error: unknown };

export type PaneIntent = 'focus' | 'unfocused';

export type PaneLive = {
  kind: 'shown-unfocused' | 'shown-focused' | 'hidden-size' | 'hidden-mode';
  env: PaneEnv;
  attached: PaneAttached;
  reattached: boolean;
  recovery: PaneRecovery | undefined;
};

export type PaneOpening = {
  kind: 'opening';
  env: PaneEnv;
  intent: PaneIntent;
  step: 'lookup' | 'open' | 'attach';
  take: AttachTake;
  reattached: boolean;
  recovery: PaneRecovery | undefined;
  requested: boolean;
};

export type PaneState = { kind: 'none'; env: PaneEnv } | { kind: 'deferred'; env: PaneEnv } | PaneOpening | PaneLive;

export type PaneOpenFailure = { kind: 'unsupported' } | { kind: 'start-failed'; text: string } | { kind: 'other'; error: unknown };

export type PaneInput =
  | { type: 'request'; how: 'command' | 'chord'; session: boolean }
  | { type: 'close-request' }
  | { type: 'session-shown'; focused: boolean }
  | { type: 'session-left' }
  | { type: 'lookup-answer'; found: boolean }
  | { type: 'lookup-failed'; error: unknown }
  | { type: 'open-answer'; notices: { rules: true; unprotected?: string } | undefined }
  | { type: 'open-failed'; failure: PaneOpenFailure }
  | { type: 'attach-failed'; error: unknown }
  | { type: 'message'; message: Exclude<AttachmentMessage, { op: 'error' }> }
  | { type: 'closed'; error: unknown }
  | { type: 'window'; fits: boolean; size: PaneSize }
  | { type: 'mode'; fullscreen: boolean; screenReader: boolean }
  | { type: 'user-input' };

export type PaneEffect =
  | { kind: 'open'; size: PaneSize }
  | { kind: 'lookup' }
  | { kind: 'attach'; size: PaneSize; take: AttachTake }
  | { kind: 'detach' }
  | { kind: 'resize'; size: PaneSize }
  | { kind: 'take'; size: PaneSize }
  | { kind: 'delete' }
  | { kind: 'info'; text: string }
  | { kind: 'unprotected'; reason: string }
  | { kind: 'error-entry'; error: unknown }
  | { kind: 'focus-input' }
  | { kind: 'focus-report'; direction: 'in' | 'out'; once?: 'snapshot-applied' }
  | { kind: 'scroll-to-bottom' }
  | { kind: 'clear-selection' }
  | { kind: 'reset-emulator'; message: Extract<AttachmentMessage, { op: 'attached' }> }
  | { kind: 'write' }
  | { kind: 'emulator-resize'; size: PaneSize };

export type PaneStep = { state: PaneState; effects: readonly PaneEffect[] };

const NO_EFFECTS: readonly PaneEffect[] = [];

export const initialPaneState = (env: PaneEnv): PaneState => ({ kind: 'none', env });

const same = (state: PaneState): PaneStep => ({ state, effects: NO_EFFECTS });

const sameSize = (a: PaneSize, b: PaneSize): boolean => a.cols === b.cols && a.rows === b.rows;

const modeShows = (env: PaneEnv): boolean => env.fullscreen && !env.screenReader;

const liveKindOf = (env: PaneEnv, focused: boolean): PaneLive['kind'] => {
  if (!modeShows(env)) return 'hidden-mode';
  if (!env.fits) return 'hidden-size';
  return focused ? 'shown-focused' : 'shown-unfocused';
};

const isShown = (kind: PaneLive['kind']): boolean => kind === 'shown-focused' || kind === 'shown-unfocused';

const none = (env: PaneEnv): PaneState => ({ kind: 'none', env });

const deferred = (env: PaneEnv): PaneState => ({ kind: 'deferred', env });

const attachOrDefer = (state: PaneOpening | PaneLive, next: PaneOpening | PaneLive, take: AttachTake): PaneStep =>
  state.env.fits ? { state: next, effects: [{ kind: 'attach', size: state.env.size, take }] } : { state: deferred(state.env), effects: leavingFocus(state) };

const isFocused = (state: PaneState): boolean => state.kind === 'shown-focused';

const leavingFocus = (state: PaneState): readonly PaneEffect[] => (isFocused(state) ? [{ kind: 'focus-input' }] : NO_EFFECTS);

const ended = (state: PaneState, effects: readonly PaneEffect[]): PaneStep => ({ state: none(state.env), effects: [{ kind: 'detach' }, ...leavingFocus(state), ...effects] });

const refusedText = (env: PaneEnv): string | undefined => {
  if (env.screenReader) return TERMINAL_NOT_IN_SCREEN_READER;
  if (!env.fullscreen) return TERMINAL_NEEDS_FULLSCREEN;
  if (!env.fits) return TERMINAL_WINDOW_TOO_SMALL;
  return undefined;
};

const endedText = (message: Extract<AttachmentMessage, { op: 'ended' }>): string | undefined => {
  if (message.reason === 'exit') {
    if (message.signal !== null) return terminalEndedSignal(message.signal);
    if (message.code !== null) return terminalEndedExit(message.code);
    return undefined;
  }
  if (message.reason === 'failed') return terminalEndedUnexpectedly(message.cause);
  if (message.reason === 'host-stopped') return TERMINAL_ENDED_HOST_STOPPED;
  return undefined;
};

const resizedIfController = (live: PaneLive): readonly PaneEffect[] => (isShown(live.kind) && live.attached.controller && !sameSize(live.attached.ptySize, live.env.size) ? [{ kind: 'resize', size: live.env.size }] : NO_EFFECTS);

const withPtySize = (live: PaneLive, effects: readonly PaneEffect[]): PaneLive => (effects.some((effect) => effect.kind === 'resize') ? { ...live, attached: { ...live.attached, ptySize: live.env.size } } : live);

const reattachTake = (state: PaneOpening | PaneLive): AttachTake => {
  if (state.kind === 'opening') return state.take;
  return state.kind === 'shown-focused' ? 'always' : 'if-free';
};

const recoveryFailed = (state: PaneOpening | PaneLive, recovery: PaneRecovery, error: unknown): PaneStep =>
  recovery.cause === 'too-slow' ? ended(state, [{ kind: 'error-entry', error }]) : ended(state, [{ kind: 'info', text: TERMINAL_ENDED_HOST_STOPPED }]);

const onRequest = (state: PaneState, how: 'command' | 'chord', session: boolean): PaneStep => {
  switch (state.kind) {
    case 'none': {
      if (!session) return { state, effects: [{ kind: 'info', text: NEEDS_SESSION_NOTE }] };
      const refused = refusedText(state.env);
      if (refused !== undefined) return { state, effects: [{ kind: 'info', text: refused }] };
      return { state: { kind: 'opening', env: state.env, intent: 'focus', step: 'open', take: 'always', reattached: false, recovery: undefined, requested: true }, effects: [{ kind: 'open', size: state.env.size }] };
    }
    case 'opening': {
      const refused = refusedText(state.env);
      if (refused !== undefined) return { state, effects: [{ kind: 'info', text: refused }] };
      return same({ ...state, intent: 'focus', take: state.step === 'attach' ? state.take : 'always', requested: true });
    }
    case 'deferred':
      return { state, effects: [{ kind: 'info', text: TERMINAL_WINDOW_TOO_SMALL }] };
    case 'shown-unfocused':
      return { state: { ...state, kind: 'shown-focused', attached: { ...state.attached, ptySize: state.env.size } }, effects: [{ kind: 'take', size: state.env.size }, { kind: 'focus-report', direction: 'in' }] };
    case 'shown-focused':
      if (how === 'command') return same(state);
      return { state: { ...state, kind: 'shown-unfocused' }, effects: [{ kind: 'focus-input' }, { kind: 'focus-report', direction: 'out' }] };
    case 'hidden-size':
      return { state, effects: [{ kind: 'info', text: TERMINAL_WINDOW_TOO_SMALL }] };
    case 'hidden-mode':
      return { state, effects: [{ kind: 'info', text: state.env.screenReader ? TERMINAL_NOT_IN_SCREEN_READER : TERMINAL_NEEDS_FULLSCREEN }] };
  }
};

const onCloseRequest = (state: PaneState): PaneStep => {
  if (state.kind === 'opening') return { state: none(state.env), effects: [{ kind: 'detach' }, { kind: 'delete' }] };
  if (state.kind === 'deferred') return { state: none(state.env), effects: [{ kind: 'delete' }] };
  return { state, effects: [{ kind: 'delete' }] };
};

const onAttached = (state: PaneOpening | PaneLive, message: Extract<AttachmentMessage, { op: 'attached' }>): PaneStep => {
  const focused = state.kind === 'opening' ? state.intent === 'focus' : state.kind === 'shown-focused';
  const kind = liveKindOf(state.env, focused);
  const reset: PaneEffect = { kind: 'reset-emulator', message };
  const live: PaneLive = { kind, env: state.env, attached: { controller: message.controller, title: message.title, ptySize: { cols: message.cols, rows: message.rows } }, reattached: state.reattached, recovery: undefined };
  const resized = resizedIfController(live);
  const opened = state.kind === 'opening' && kind === 'shown-focused';
  const taken: readonly PaneEffect[] = opened && !message.controller ? [{ kind: 'take', size: state.env.size }] : NO_EFFECTS;
  const reported: readonly PaneEffect[] = opened ? [{ kind: 'focus-report', direction: 'in', once: 'snapshot-applied' }] : NO_EFFECTS;
  const next = taken.length > 0 ? { ...live, attached: { ...live.attached, ptySize: state.env.size } } : withPtySize(live, resized);
  return { state: next, effects: [reset, ...resized, ...taken, ...reported] };
};

const onTooSlow = (state: PaneOpening | PaneLive): PaneStep => {
  if (state.reattached) return ended(state, [{ kind: 'error-entry', error: new Error(PANE_TOO_SLOW_CAUSE) }]);
  const take = reattachTake(state);
  if (!state.env.fits) return { state: deferred(state.env), effects: [{ kind: 'detach' }, ...leavingFocus(state)] };
  return { state: { ...state, reattached: true, recovery: { cause: 'too-slow', step: 'attach', error: undefined } }, effects: [{ kind: 'detach' }, { kind: 'attach', size: state.env.size, take }] };
};

const onMessage = (state: PaneState, message: Exclude<AttachmentMessage, { op: 'error' }>): PaneStep => {
  if (state.kind === 'none' || state.kind === 'deferred') return same(state);
  if (message.op === 'attached') return onAttached(state, message);
  if (message.op === 'ended') {
    if (message.reason === 'too-slow') return onTooSlow(state);
    const text = endedText(message);
    return ended(state, text === undefined ? NO_EFFECTS : [{ kind: 'info', text }]);
  }
  if (state.kind === 'opening') return same(state);
  switch (message.op) {
    case 'snapshot':
    case 'output':
      return { state, effects: [{ kind: 'write' }] };
    case 'size':
      return { state: { ...state, attached: { ...state.attached, ptySize: { cols: message.cols, rows: message.rows } } }, effects: [{ kind: 'emulator-resize', size: { cols: message.cols, rows: message.rows } }] };
    case 'title':
      return same({ ...state, attached: { ...state.attached, title: message.title } });
    case 'control': {
      const attached = { ...state.attached, controller: message.controller };
      if (!message.controller && state.kind === 'shown-focused') return { state: { ...state, kind: 'shown-unfocused', attached }, effects: [{ kind: 'focus-input' }] };
      return same({ ...state, attached });
    }
  }
};

const onClosed = (state: PaneState, error: unknown): PaneStep => {
  if (state.kind === 'none' || state.kind === 'deferred') return same(state);
  if (state.recovery?.step === 'attach') return recoveryFailed(state, state.recovery, error);
  return { state: { ...state, recovery: { cause: 'closed', step: 'lookup', error } }, effects: [{ kind: 'detach' }, { kind: 'lookup' }] };
};

const onLookupAnswer = (state: PaneState, found: boolean): PaneStep => {
  if (state.kind === 'none' || state.kind === 'deferred') return same(state);
  if (state.recovery?.step === 'lookup') {
    if (!found) return ended(state, [{ kind: 'info', text: TERMINAL_ENDED_HOST_STOPPED }]);
    if (state.reattached) return ended(state, [{ kind: 'error-entry', error: state.recovery.error }]);
    return attachOrDefer(state, { ...state, reattached: true, recovery: { ...state.recovery, step: 'attach' } }, reattachTake(state));
  }
  if (state.kind !== 'opening' || state.step !== 'lookup') return same(state);
  if (!found && state.requested) return { state: { ...state, step: 'open' }, effects: [{ kind: 'open', size: state.env.size }] };
  if (!found) return { state: none(state.env), effects: NO_EFFECTS };
  return attachOrDefer(state, { ...state, step: 'attach' }, state.take);
};

const onLookupFailed = (state: PaneState, error: unknown): PaneStep => {
  if (state.kind === 'none' || state.kind === 'deferred') return same(state);
  if (state.recovery?.step === 'lookup') return ended(state, [{ kind: 'info', text: TERMINAL_ENDED_HOST_STOPPED }]);
  return { state: none(state.env), effects: [{ kind: 'error-entry', error }] };
};

const onOpenAnswer = (state: PaneState, notices: { rules: true; unprotected?: string } | undefined): PaneStep => {
  if (state.kind !== 'opening' || state.step !== 'open') return same(state);
  const told: PaneEffect[] = notices === undefined ? [] : [{ kind: 'info', text: TERMINAL_RULES_NOTICE }, ...(notices.unprotected === undefined ? [] : [{ kind: 'unprotected', reason: notices.unprotected } as const])];
  if (!state.env.fits) return { state: deferred(state.env), effects: told };
  return { state: { ...state, step: 'attach' }, effects: [...told, { kind: 'attach', size: state.env.size, take: state.take }] };
};

const onOpenFailed = (state: PaneState, failure: PaneOpenFailure): PaneStep => {
  if (state.kind !== 'opening') return same(state);
  if (failure.kind === 'unsupported') return { state: none(state.env), effects: [{ kind: 'info', text: TERMINAL_NOT_ON_WINDOWS }] };
  if (failure.kind === 'start-failed') return { state: none(state.env), effects: [{ kind: 'info', text: failure.text }] };
  return { state: none(state.env), effects: [{ kind: 'error-entry', error: failure.error }] };
};

const onAttachFailed = (state: PaneState, error: unknown): PaneStep => {
  if (state.kind === 'none' || state.kind === 'deferred') return same(state);
  if (state.recovery !== undefined) return recoveryFailed(state, state.recovery, error);
  return ended(state, [{ kind: 'error-entry', error }]);
};

const onSessionShown = (state: PaneState, focused: boolean): PaneStep => {
  const left: readonly PaneEffect[] = state.kind === 'none' || state.kind === 'deferred' ? NO_EFFECTS : [{ kind: 'detach' }, ...leavingFocus(state)];
  const opening: PaneOpening = { kind: 'opening', env: state.env, intent: focused ? 'focus' : 'unfocused', step: 'lookup', take: focused ? 'always' : 'if-free', reattached: false, recovery: undefined, requested: false };
  return { state: opening, effects: [...left, { kind: 'lookup' }] };
};

const onSessionLeft = (state: PaneState): PaneStep => {
  if (state.kind === 'none') return same(state);
  if (state.kind === 'deferred') return { state: none(state.env), effects: NO_EFFECTS };
  return ended(state, NO_EFFECTS);
};

const onEnv = (state: PaneState, env: PaneEnv): PaneStep => {
  if (state.kind === 'deferred') {
    if (!env.fits) return same(deferred(env));
    return { state: { kind: 'opening', env, intent: 'unfocused', step: 'lookup', take: 'if-free', reattached: false, recovery: undefined, requested: false }, effects: [{ kind: 'lookup' }] };
  }
  if (state.kind === 'none' || state.kind === 'opening') return same({ ...state, env });
  const kind = liveKindOf(env, state.kind === 'shown-focused');
  const moved: PaneLive = { ...state, kind, env };
  const resized = resizedIfController(moved);
  const left: readonly PaneEffect[] = state.kind === 'shown-focused' && kind !== 'shown-focused' ? [{ kind: 'focus-input' }, { kind: 'focus-report', direction: 'out' }] : NO_EFFECTS;
  return { state: withPtySize(moved, resized), effects: [...left, ...resized] };
};

const onUserInput = (state: PaneState): PaneStep => (state.kind === 'shown-focused' ? { state, effects: [{ kind: 'scroll-to-bottom' }, { kind: 'clear-selection' }] } : same(state));

export const paneStep = (state: PaneState, input: PaneInput): PaneStep => {
  switch (input.type) {
    case 'request':
      return onRequest(state, input.how, input.session);
    case 'close-request':
      return onCloseRequest(state);
    case 'session-shown':
      return onSessionShown(state, input.focused);
    case 'session-left':
      return onSessionLeft(state);
    case 'lookup-answer':
      return onLookupAnswer(state, input.found);
    case 'lookup-failed':
      return onLookupFailed(state, input.error);
    case 'open-answer':
      return onOpenAnswer(state, input.notices);
    case 'open-failed':
      return onOpenFailed(state, input.failure);
    case 'attach-failed':
      return onAttachFailed(state, input.error);
    case 'message':
      return onMessage(state, input.message);
    case 'closed':
      return onClosed(state, input.error);
    case 'window':
      return onEnv(state, { ...state.env, fits: input.fits, size: input.size });
    case 'mode':
      return onEnv(state, { ...state.env, fullscreen: input.fullscreen, screenReader: input.screenReader });
    case 'user-input':
      return onUserInput(state);
  }
};

export const paneFocused = (state: PaneState): boolean => state.kind === 'shown-focused';

export const paneAttached = (state: PaneState): PaneAttached | undefined => (state.kind === 'none' || state.kind === 'opening' || state.kind === 'deferred' ? undefined : state.attached);
