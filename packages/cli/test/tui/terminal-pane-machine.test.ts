import { describe, expect, it } from 'vitest';
import type { AttachmentMessage } from '@momonga/terminal';
import { paneStep } from '../../src/tui/screen/terminal-pane.ts';
import type { PaneEffect, PaneEnv, PaneInput, PaneLive, PaneOpening, PaneState } from '../../src/tui/screen/terminal-pane.ts';
import { NEEDS_SESSION_NOTE } from '../../src/tui/slash.ts';
import { PANE_TOO_SLOW_CAUSE, TERMINAL_ENDED_HOST_STOPPED, TERMINAL_NEEDS_FULLSCREEN, TERMINAL_NOT_IN_SCREEN_READER, TERMINAL_NOT_ON_WINDOWS, TERMINAL_RULES_NOTICE, TERMINAL_WINDOW_TOO_SMALL } from '../../src/tui/terminal-pane-texts.ts';

const SIZE = { cols: 80, rows: 9 };
const OTHER = { cols: 100, rows: 12 };
const ENV: PaneEnv = { fits: true, fullscreen: true, screenReader: false, size: SIZE };
const SMALL: PaneEnv = { ...ENV, fits: false };
const SCROLLBACK: PaneEnv = { ...ENV, fullscreen: false };
const READER: PaneEnv = { ...ENV, screenReader: true };
const BOTH: PaneEnv = { ...ENV, fullscreen: false, screenReader: true };

const NONE: PaneState = { kind: 'none', env: ENV };
const opening = (over: Partial<PaneOpening> = {}): PaneOpening => ({ kind: 'opening', env: ENV, intent: 'unfocused', step: 'attach', take: 'if-free', reattached: false, recovery: undefined, requested: false, ...over });
const live = (kind: PaneLive['kind'], over: Partial<PaneLive> = {}): PaneLive => ({ kind, env: ENV, attached: { controller: true, title: '', ptySize: SIZE }, reattached: false, recovery: undefined, ...over });
const UNFOCUSED = live('shown-unfocused');
const FOCUSED = live('shown-focused');
const HIDDEN_SIZE = live('hidden-size', { env: SMALL });
const HIDDEN_MODE = live('hidden-mode', { env: SCROLLBACK });
const LIVE_STATES = [UNFOCUSED, FOCUSED, HIDDEN_SIZE, HIDDEN_MODE] as const;

const message = (given: Exclude<AttachmentMessage, { op: 'error' }>): PaneInput => ({ type: 'message', message: given });
const ATTACHED = { op: 'attached', cols: 80, rows: 9, controller: true, title: 'sh', mouseEncoding: 'x10', cursorVisible: true } as const;
const info = (text: string): PaneEffect => ({ kind: 'info', text });
const FOCUS_INPUT: PaneEffect = { kind: 'focus-input' };
const DETACH: PaneEffect = { kind: 'detach' };
const leaving = (state: PaneState): PaneEffect[] => (state.kind === 'shown-focused' ? [FOCUS_INPUT] : []);

describe('paneStep: /terminal and ctrl+x t (row 1, D9, D10)', () => {
  it.each([
    ['no session', NONE, false, [info(NEEDS_SESSION_NOTE)]],
    ['screen-reader mode', { kind: 'none', env: READER }, true, [info(TERMINAL_NOT_IN_SCREEN_READER)]],
    ['screen-reader and scrollback: only the screen-reader text', { kind: 'none', env: BOTH }, true, [info(TERMINAL_NOT_IN_SCREEN_READER)]],
    ['scrollback', { kind: 'none', env: SCROLLBACK }, true, [info(TERMINAL_NEEDS_FULLSCREEN)]],
    ['too small', { kind: 'none', env: SMALL }, true, [info(TERMINAL_WINDOW_TOO_SMALL)]],
    ['no session comes before screen-reader', { kind: 'none', env: BOTH }, false, [info(NEEDS_SESSION_NOTE)]],
  ] as const)('none, %s: stays none', (_name, state, session, effects) => {
    expect(paneStep(state, { type: 'request', how: 'command', session })).toEqual({ state, effects });
  });

  it.each(['command', 'chord'] as const)('none, %s: opening with focus, open with the pane size', (how) => {
    expect(paneStep(NONE, { type: 'request', how, session: true })).toEqual({ state: opening({ intent: 'focus', step: 'open', take: 'always', requested: true }), effects: [{ kind: 'open', size: SIZE }] });
  });

  it('opening: no second request; the pending open focuses on attached', () => {
    const pending = opening({ step: 'lookup' });
    expect(paneStep(pending, { type: 'request', how: 'command', session: true })).toEqual({ state: { ...pending, intent: 'focus', take: 'always', requested: true }, effects: [] });
    const sent = opening({ step: 'attach' });
    expect(paneStep(sent, { type: 'request', how: 'chord', session: true })).toEqual({ state: { ...sent, intent: 'focus', requested: true }, effects: [] });
  });

  it.each(['command', 'chord'] as const)('shown-unfocused, %s: take and focus', (how) => {
    expect(paneStep(UNFOCUSED, { type: 'request', how, session: true })).toEqual({ state: FOCUSED, effects: [{ kind: 'take', size: SIZE }, { kind: 'focus-report', direction: 'in' }] });
  });

  it('shown-focused: /terminal keeps the focus, ctrl+x t returns to the input', () => {
    expect(paneStep(FOCUSED, { type: 'request', how: 'command', session: true })).toEqual({ state: FOCUSED, effects: [] });
    expect(paneStep(FOCUSED, { type: 'request', how: 'chord', session: true })).toEqual({ state: UNFOCUSED, effects: [FOCUS_INPUT, { kind: 'focus-report', direction: 'out' }] });
  });

  it('hidden-size answers U4; hidden-mode answers the screen-reader text first', () => {
    expect(paneStep(HIDDEN_SIZE, { type: 'request', how: 'command', session: true })).toEqual({ state: HIDDEN_SIZE, effects: [info(TERMINAL_WINDOW_TOO_SMALL)] });
    expect(paneStep(HIDDEN_MODE, { type: 'request', how: 'command', session: true })).toEqual({ state: HIDDEN_MODE, effects: [info(TERMINAL_NEEDS_FULLSCREEN)] });
    const both = live('hidden-mode', { env: BOTH });
    expect(paneStep(both, { type: 'request', how: 'chord', session: true })).toEqual({ state: both, effects: [info(TERMINAL_NOT_IN_SCREEN_READER)] });
  });
});

describe('paneStep: the open answer (rows 17-20, D12, D23)', () => {
  const asked = opening({ intent: 'focus', step: 'open', take: 'always', requested: true });
  it('a created terminal prints the rules notice, and the unprotected warning when given, then attaches always', () => {
    expect(paneStep(asked, { type: 'open-answer', notices: { rules: true } })).toEqual({ state: { ...asked, step: 'attach' }, effects: [info(TERMINAL_RULES_NOTICE), { kind: 'attach', size: SIZE, take: 'always' }] });
    expect(paneStep(asked, { type: 'open-answer', notices: { rules: true, unprotected: 'no sandbox' } }).effects).toEqual([info(TERMINAL_RULES_NOTICE), { kind: 'unprotected', reason: 'no sandbox' }, { kind: 'attach', size: SIZE, take: 'always' }]);
  });
  it('an existing terminal prints nothing', () => {
    expect(paneStep(asked, { type: 'open-answer', notices: undefined }).effects).toEqual([{ kind: 'attach', size: SIZE, take: 'always' }]);
  });
  it.each([
    ['unsupported platform', { kind: 'unsupported' }, [info(TERMINAL_NOT_ON_WINDOWS)]],
    ['start failed', { kind: 'start-failed', text: 'Could not start a terminal: no pty' }, [info('Could not start a terminal: no pty')]],
  ] as const)('%s: none with its line', (_name, failure, effects) => {
    expect(paneStep(asked, { type: 'open-failed', failure })).toEqual({ state: NONE, effects });
  });
  it('any other failure: none and the error entry with its own cause', () => {
    const error = new Error('daemon gone');
    expect(paneStep(asked, { type: 'open-failed', failure: { kind: 'other', error } })).toEqual({ state: NONE, effects: [{ kind: 'error-entry', error }] });
  });
  it('the attach of an opened terminal fails: none and the error entry', () => {
    const error = new Error('dial refused');
    expect(paneStep({ ...asked, step: 'attach' }, { type: 'attach-failed', error })).toEqual({ state: NONE, effects: [DETACH, { kind: 'error-entry', error }] });
  });
});

describe('paneStep: /terminal close (U7, D21)', () => {
  it('none: delete; opening: abort and delete; live states: delete and wait for ended', () => {
    expect(paneStep(NONE, { type: 'close-request' })).toEqual({ state: NONE, effects: [{ kind: 'delete' }] });
    expect(paneStep(opening(), { type: 'close-request' })).toEqual({ state: NONE, effects: [DETACH, { kind: 'delete' }] });
    for (const state of LIVE_STATES) expect(paneStep(state, { type: 'close-request' })).toEqual({ state, effects: [{ kind: 'delete' }] });
  });
});

describe('paneStep: session open and switch (rows 8, 15, U6, D12c, D22)', () => {
  it('none: lookup, opening unfocused with take if-free', () => {
    expect(paneStep(NONE, { type: 'session-shown', focused: false })).toEqual({ state: opening({ step: 'lookup' }), effects: [{ kind: 'lookup' }] });
  });
  it('adoption with focused: opening with focus and take always', () => {
    expect(paneStep(NONE, { type: 'session-shown', focused: true })).toEqual({ state: opening({ step: 'lookup', intent: 'focus', take: 'always' }), effects: [{ kind: 'lookup' }] });
  });
  it.each([opening(), ...LIVE_STATES])('a switch from %o detaches first, focus returns to the input when it was focused', (state) => {
    expect(paneStep(state, { type: 'session-shown', focused: false })).toEqual({ state: opening({ step: 'lookup', env: state.env }), effects: [DETACH, ...leaving(state), { kind: 'lookup' }] });
  });
  it('lookup answers none: none; found: attach with the take of the opening', () => {
    expect(paneStep(opening({ step: 'lookup' }), { type: 'lookup-answer', found: false })).toEqual({ state: NONE, effects: [] });
    expect(paneStep(opening({ step: 'lookup' }), { type: 'lookup-answer', found: true })).toEqual({ state: opening(), effects: [{ kind: 'attach', size: SIZE, take: 'if-free' }] });
  });
  it('lookup fails at session open: none and the error entry; none stays none', () => {
    const error = new Error('lookup failed');
    expect(paneStep(opening({ step: 'lookup' }), { type: 'lookup-failed', error })).toEqual({ state: NONE, effects: [{ kind: 'error-entry', error }] });
    expect(paneStep(NONE, { type: 'lookup-failed', error })).toEqual({ state: NONE, effects: [] });
  });
  it('attach fails at session open: none and the error entry', () => {
    const error = new Error('dial failed');
    expect(paneStep(opening(), { type: 'attach-failed', error })).toEqual({ state: NONE, effects: [DETACH, { kind: 'error-entry', error }] });
  });
  it.each([opening(), ...LIVE_STATES])('leaving the session (exit, switch) detaches %o', (state) => {
    expect(paneStep(state, { type: 'session-left' })).toEqual({ state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state)] });
  });
  it('leaving with none does nothing', () => {
    expect(paneStep(NONE, { type: 'session-left' })).toEqual({ state: NONE, effects: [] });
  });
});

describe('paneStep: attached (D13, design 7.5)', () => {
  it('stray after detach: ignored', () => {
    for (const each of [ATTACHED, { op: 'output' } as const, { op: 'size', cols: 3, rows: 3 } as const, { op: 'title', title: 't' } as const, { op: 'control', controller: false } as const, { op: 'ended', reason: 'host-stopped' } as const]) {
      expect(paneStep(NONE, message(each))).toEqual({ state: NONE, effects: [] });
    }
  });
  it('opening unfocused: shown-unfocused, the emulator reset', () => {
    expect(paneStep(opening(), message(ATTACHED))).toEqual({ state: live('shown-unfocused', { attached: { controller: true, title: 'sh', ptySize: SIZE } }), effects: [{ kind: 'reset-emulator', message: ATTACHED }] });
  });
  it('opening with focus: shown-focused with a focus report', () => {
    expect(paneStep(opening({ intent: 'focus', take: 'always' }), message(ATTACHED))).toEqual({ state: live('shown-focused', { attached: { controller: true, title: 'sh', ptySize: SIZE } }), effects: [{ kind: 'reset-emulator', message: ATTACHED }, { kind: 'focus-report', direction: 'in', once: 'snapshot-applied' }] });
  });
  it('opening with focus but attached if-free as a viewer: take', () => {
    const viewer = { ...ATTACHED, controller: false, cols: 40, rows: 5 };
    expect(paneStep(opening({ intent: 'focus' }), message(viewer)).effects).toEqual([{ kind: 'reset-emulator', message: viewer }, { kind: 'take', size: SIZE }, { kind: 'focus-report', direction: 'in', once: 'snapshot-applied' }]);
  });
  it('a controller whose PTY size differs resizes to the pane', () => {
    const other = { ...ATTACHED, cols: 40, rows: 5 };
    const stepped = paneStep(opening(), message(other));
    expect(stepped.effects).toEqual([{ kind: 'reset-emulator', message: other }, { kind: 'resize', size: SIZE }]);
    expect(stepped.state).toEqual(live('shown-unfocused', { attached: { controller: true, title: 'sh', ptySize: SIZE } }));
  });
  it('a viewer never resizes; it draws the PTY size', () => {
    const viewer = { ...ATTACHED, controller: false, cols: 40, rows: 5 };
    expect(paneStep(opening(), message(viewer))).toEqual({ state: live('shown-unfocused', { attached: { controller: false, title: 'sh', ptySize: { cols: 40, rows: 5 } } }), effects: [{ kind: 'reset-emulator', message: viewer }] });
  });
  it('opening when the pane does not fit or the mode hides it: hidden', () => {
    expect(paneStep(opening({ env: SMALL, intent: 'focus' }), message(ATTACHED)).state.kind).toBe('hidden-size');
    expect(paneStep(opening({ env: SCROLLBACK }), message(ATTACHED)).state.kind).toBe('hidden-mode');
    expect(paneStep(opening({ env: { ...SCROLLBACK, fits: false } }), message(ATTACHED)).state.kind).toBe('hidden-mode');
  });
  it.each(LIVE_STATES)('a re-attach resets and stays in %o', (state) => {
    const stepped = paneStep({ ...state, reattached: true, recovery: { cause: 'too-slow', step: 'attach', error: undefined } }, message(ATTACHED));
    expect(stepped.state.kind).toBe(state.kind);
    expect(stepped.state).toMatchObject({ reattached: true, recovery: undefined });
    expect(stepped.effects[0]).toEqual({ kind: 'reset-emulator', message: ATTACHED });
  });
});

describe('paneStep: snapshot, output, size, title, control', () => {
  it.each(LIVE_STATES)('snapshot and output write in %o (D14b: the view is not moved)', (state) => {
    expect(paneStep(state, message({ op: 'snapshot' }))).toEqual({ state, effects: [{ kind: 'write' }] });
    expect(paneStep(state, message({ op: 'output' }))).toEqual({ state, effects: [{ kind: 'write' }] });
  });
  it.each(LIVE_STATES)('size resizes the emulator in %o', (state) => {
    expect(paneStep(state, message({ op: 'size', cols: 100, rows: 12 }))).toEqual({ state: { ...state, attached: { ...state.attached, ptySize: OTHER } }, effects: [{ kind: 'emulator-resize', size: OTHER }] });
  });
  it.each(LIVE_STATES)('title is stored in %o', (state) => {
    expect(paneStep(state, message({ op: 'title', title: 'vim' }))).toEqual({ state: { ...state, attached: { ...state.attached, title: 'vim' } }, effects: [] });
  });
  it('control naming another viewer returns a focused pane to the input, no text (D13)', () => {
    expect(paneStep(FOCUSED, message({ op: 'control', controller: false }))).toEqual({ state: live('shown-unfocused', { attached: { controller: false, title: '', ptySize: SIZE } }), effects: [FOCUS_INPUT] });
  });
  it.each([UNFOCUSED, HIDDEN_SIZE, HIDDEN_MODE])('control false is stored in %o', (state) => {
    expect(paneStep(state, message({ op: 'control', controller: false }))).toEqual({ state: { ...state, attached: { ...state.attached, controller: false } }, effects: [] });
  });
  it.each(LIVE_STATES)('control true is stored in %o', (state) => {
    const viewer = { ...state, attached: { ...state.attached, controller: false } };
    expect(paneStep(viewer, message({ op: 'control', controller: true }))).toEqual({ state: { ...viewer, attached: { ...viewer.attached, controller: true } }, effects: [] });
  });
  it('focusing again after control moved takes control', () => {
    const viewer = live('shown-unfocused', { attached: { controller: false, title: '', ptySize: OTHER } });
    expect(paneStep(viewer, { type: 'request', how: 'chord', session: true }).effects).toEqual([{ kind: 'take', size: SIZE }, { kind: 'focus-report', direction: 'in' }]);
  });
});

describe('paneStep: ended (row 5, K1, K2, U5)', () => {
  it.each([
    ['exit code', { op: 'ended', reason: 'exit', code: 3, signal: null }, 'Terminal ended (exit 3)'],
    ['named signal', { op: 'ended', reason: 'exit', code: null, signal: 'SIGHUP' }, 'Terminal ended (signal SIGHUP)'],
    ['signal with no name', { op: 'ended', reason: 'exit', code: null, signal: '64' }, 'Terminal ended (signal 64)'],
    ['failed', { op: 'ended', reason: 'failed', cause: 'relay died' }, 'Terminal ended unexpectedly: relay died'],
    ['host stopped', { op: 'ended', reason: 'host-stopped' }, TERMINAL_ENDED_HOST_STOPPED],
  ] as const)('%s: none with its line from every state, focus to the input when focused', (_name, ended, text) => {
    for (const state of [opening(), ...LIVE_STATES]) expect(paneStep(state, message(ended))).toEqual({ state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state), info(text)] });
  });
});

describe('paneStep: too-slow (row 9, D12a, D12b)', () => {
  it.each([
    [opening({ take: 'if-free' }), 'if-free'],
    [opening({ intent: 'focus', take: 'always' }), 'always'],
    [UNFOCUSED, 'if-free'],
    [FOCUSED, 'always'],
    [HIDDEN_MODE, 'if-free'],
  ] as const)('the first re-attaches once with no line: %o', (state, take) => {
    expect(paneStep(state, message({ op: 'ended', reason: 'too-slow' }))).toEqual({ state: { ...state, reattached: true, recovery: { cause: 'too-slow', step: 'attach', error: undefined } }, effects: [DETACH, { kind: 'attach', size: state.env.size, take }] });
  });
  it.each([opening(), ...LIVE_STATES])('the second closes with the error entry, the terminal keeps running: %o', (state) => {
    const stepped = paneStep({ ...state, reattached: true }, message({ op: 'ended', reason: 'too-slow' }));
    expect(stepped.state).toEqual({ kind: 'none', env: state.env });
    expect(stepped.effects.slice(0, -1)).toEqual([DETACH, ...leaving(state)]);
    expect(stepped.effects.at(-1)).toEqual({ kind: 'error-entry', error: new Error(PANE_TOO_SLOW_CAUSE) });
    expect(stepped.effects).not.toContainEqual({ kind: 'delete' });
  });
  it.each([opening(), ...LIVE_STATES])('the re-attach fails (an error answer, a dial failure, a close): none with its own cause: %o', (state) => {
    const recovering = { ...state, reattached: true, recovery: { cause: 'too-slow', step: 'attach', error: undefined } } as const;
    const error = new Error('the terminal host refused attach: gone');
    expect(paneStep(recovering, { type: 'attach-failed', error })).toEqual({ state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state), { kind: 'error-entry', error }] });
    expect(paneStep(recovering, { type: 'closed', error })).toEqual({ state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state), { kind: 'error-entry', error }] });
  });
});

describe('paneStep: the connection closes with no ended (D11, R3)', () => {
  const error = new Error('the connection to the terminal host closed');
  it.each([opening(), ...LIVE_STATES])('first close: detach and ask the runtime: %o', (state) => {
    expect(paneStep(state, { type: 'closed', error })).toEqual({ state: { ...state, recovery: { cause: 'closed', step: 'lookup', error } }, effects: [DETACH, { kind: 'lookup' }] });
  });
  it.each([
    [UNFOCUSED, 'if-free'],
    [FOCUSED, 'always'],
    [HIDDEN_MODE, 'if-free'],
    [opening({ intent: 'focus', take: 'always' }), 'always'],
  ] as const)('a live terminal is attached again once: %o', (state, take) => {
    const asking = { ...state, recovery: { cause: 'closed', step: 'lookup', error } } as const;
    expect(paneStep(asking, { type: 'lookup-answer', found: true })).toEqual({ state: { ...state, reattached: true, recovery: { cause: 'closed', step: 'attach', error } }, effects: [{ kind: 'attach', size: SIZE, take }] });
  });
  it.each([opening(), ...LIVE_STATES])('none, a failed lookup or a failed re-attach: T-ENDED-HOST: %o', (state) => {
    const asking = { ...state, recovery: { cause: 'closed', step: 'lookup', error } } as const;
    const host = { state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state), info(TERMINAL_ENDED_HOST_STOPPED)] };
    expect(paneStep(asking, { type: 'lookup-answer', found: false })).toEqual(host);
    expect(paneStep(asking, { type: 'lookup-failed', error })).toEqual(host);
    const attaching = { ...state, reattached: true, recovery: { cause: 'closed', step: 'attach', error } } as const;
    expect(paneStep(attaching, { type: 'attach-failed', error })).toEqual(host);
    expect(paneStep(attaching, { type: 'closed', error })).toEqual(host);
  });
  it.each([opening(), ...LIVE_STATES])('the single re-attach already used: the runtime is asked as the first time: %o', (state) => {
    const used = { ...state, reattached: true };
    const asking = paneStep(used, { type: 'closed', error });
    expect(asking).toEqual({ state: { ...used, recovery: { cause: 'closed', step: 'lookup', error } }, effects: [DETACH, { kind: 'lookup' }] });
    const host = { state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state), info(TERMINAL_ENDED_HOST_STOPPED)] };
    expect(paneStep(asking.state, { type: 'lookup-answer', found: false })).toEqual(host);
    expect(paneStep(asking.state, { type: 'lookup-failed', error })).toEqual(host);
    expect(paneStep(asking.state, { type: 'lookup-answer', found: true })).toEqual({ state: { kind: 'none', env: state.env }, effects: [DETACH, ...leaving(state), { kind: 'error-entry', error }] });
  });
  it('a too-slow after a close re-attach is the second: the budget is one per lineage', () => {
    const stepped = paneStep({ ...UNFOCUSED, reattached: true }, message({ op: 'ended', reason: 'too-slow' }));
    expect(stepped.state.kind).toBe('none');
  });
  it('a new session lineage resets the budget', () => {
    expect(paneStep({ ...UNFOCUSED, reattached: true }, { type: 'session-shown', focused: false }).state).toMatchObject({ reattached: false });
  });
  it('closed with none: ignored', () => {
    expect(paneStep(NONE, { type: 'closed', error })).toEqual({ state: NONE, effects: [] });
  });
});

describe('paneStep: window size and mode (D8, U4, row 13)', () => {
  it('the pane size changes: a controller resizes, a viewer does not', () => {
    expect(paneStep(UNFOCUSED, { type: 'window', fits: true, size: OTHER })).toEqual({ state: { ...UNFOCUSED, env: { ...ENV, size: OTHER }, attached: { ...UNFOCUSED.attached, ptySize: OTHER } }, effects: [{ kind: 'resize', size: OTHER }] });
    expect(paneStep(FOCUSED, { type: 'window', fits: true, size: OTHER }).effects).toEqual([{ kind: 'resize', size: OTHER }]);
    const viewer = live('shown-unfocused', { attached: { controller: false, title: '', ptySize: SIZE } });
    expect(paneStep(viewer, { type: 'window', fits: true, size: OTHER }).effects).toEqual([]);
  });
  it('the same size sends nothing', () => {
    expect(paneStep(UNFOCUSED, { type: 'window', fits: true, size: SIZE })).toEqual({ state: UNFOCUSED, effects: [] });
  });
  it('the pane stops fitting: hidden-size, no text; focused returns to the input', () => {
    expect(paneStep(UNFOCUSED, { type: 'window', fits: false, size: SIZE })).toEqual({ state: live('hidden-size', { env: SMALL }), effects: [] });
    expect(paneStep(FOCUSED, { type: 'window', fits: false, size: SIZE })).toEqual({ state: live('hidden-size', { env: SMALL }), effects: [FOCUS_INPUT, { kind: 'focus-report', direction: 'out' }] });
    expect(paneStep(HIDDEN_SIZE, { type: 'window', fits: false, size: SIZE })).toEqual({ state: HIDDEN_SIZE, effects: [] });
  });
  it('hidden-size fits again: shown-unfocused, resized to the new size as controller', () => {
    expect(paneStep(HIDDEN_SIZE, { type: 'window', fits: true, size: OTHER })).toEqual({ state: live('shown-unfocused', { env: { ...ENV, size: OTHER }, attached: { controller: true, title: '', ptySize: OTHER } }), effects: [{ kind: 'resize', size: OTHER }] });
  });
  it('hidden-mode stays on a window change, both reasons recorded', () => {
    const stepped = paneStep(HIDDEN_MODE, { type: 'window', fits: false, size: OTHER });
    expect(stepped).toEqual({ state: { ...HIDDEN_MODE, env: { ...SCROLLBACK, fits: false, size: OTHER } }, effects: [] });
    expect(paneStep(stepped.state, { type: 'mode', fullscreen: true, screenReader: false }).state.kind).toBe('hidden-size');
  });
  it('scrollback or screen-reader: hidden-mode; focused returns to the input', () => {
    expect(paneStep(UNFOCUSED, { type: 'mode', fullscreen: false, screenReader: false })).toEqual({ state: live('hidden-mode', { env: SCROLLBACK }), effects: [] });
    expect(paneStep(FOCUSED, { type: 'mode', fullscreen: true, screenReader: true })).toEqual({ state: live('hidden-mode', { env: READER }), effects: [FOCUS_INPUT, { kind: 'focus-report', direction: 'out' }] });
    expect(paneStep(HIDDEN_SIZE, { type: 'mode', fullscreen: false, screenReader: false }).state.kind).toBe('hidden-mode');
  });
  it('back to fullscreen: shown-unfocused when it fits, else hidden-size', () => {
    expect(paneStep(HIDDEN_MODE, { type: 'mode', fullscreen: true, screenReader: false })).toEqual({ state: UNFOCUSED, effects: [] });
    expect(paneStep(live('hidden-mode', { env: { ...SCROLLBACK, fits: false } }), { type: 'mode', fullscreen: true, screenReader: false }).state.kind).toBe('hidden-size');
  });
  it('the facts are kept while none or opening, and used at attached', () => {
    const small = paneStep(opening(), { type: 'window', fits: false, size: SIZE }).state;
    expect(paneStep(small, message(ATTACHED)).state.kind).toBe('hidden-size');
    expect(paneStep(NONE, { type: 'mode', fullscreen: false, screenReader: false }).state).toEqual({ kind: 'none', env: SCROLLBACK });
  });
});

describe('paneStep: input sent to the child (D14b, D14e)', () => {
  it('a focused pane returns to the bottom and clears the selection', () => {
    expect(paneStep(FOCUSED, { type: 'user-input' })).toEqual({ state: FOCUSED, effects: [{ kind: 'scroll-to-bottom' }, { kind: 'clear-selection' }] });
  });
  it.each([NONE, opening(), UNFOCUSED, HIDDEN_SIZE, HIDDEN_MODE])('nothing elsewhere: %o', (state) => {
    expect(paneStep(state, { type: 'user-input' })).toEqual({ state, effects: [] });
  });
});

describe('paneStep: /terminal while the session-open lookup is pending (row 1)', () => {
  const pending = opening({ step: 'lookup', intent: 'focus', take: 'always', requested: true });
  it('the request while the lookup is pending is kept', () => {
    expect(paneStep(opening({ step: 'lookup' }), { type: 'request', how: 'chord', session: true }).state).toEqual(pending);
  });
  it('the lookup answering none goes on to the open', () => {
    expect(paneStep(pending, { type: 'lookup-answer', found: false })).toEqual({ state: { ...pending, step: 'open' }, effects: [{ kind: 'open', size: SIZE }] });
  });
  it('a live terminal is attached focused with take always', () => {
    expect(paneStep(pending, { type: 'lookup-answer', found: true })).toEqual({ state: { ...pending, step: 'attach' }, effects: [{ kind: 'attach', size: SIZE, take: 'always' }] });
    expect(paneStep({ ...pending, step: 'attach' }, message(ATTACHED)).state.kind).toBe('shown-focused');
  });
  it('the lookup failing reports its error and drops the pending open', () => {
    const error = new Error('lookup failed');
    expect(paneStep(pending, { type: 'lookup-failed', error })).toEqual({ state: NONE, effects: [{ kind: 'error-entry', error }] });
  });
  it('a request refused by the checks is answered with its text and not kept', () => {
    const reader = opening({ step: 'lookup', env: READER });
    expect(paneStep(reader, { type: 'request', how: 'command', session: true })).toEqual({ state: reader, effects: [info(TERMINAL_NOT_IN_SCREEN_READER)] });
  });
  it('an adopted focus without a request does not open when the lookup answers none', () => {
    expect(paneStep(opening({ step: 'lookup', intent: 'focus', take: 'always' }), { type: 'lookup-answer', found: false })).toEqual({ state: NONE, effects: [] });
  });
});

describe('paneStep: an attach is never sent while the pane does not fit (U4)', () => {
  const DEFERRED: PaneState = { kind: 'deferred', env: SMALL };
  it('session open: a live terminal found while the pane does not fit is deferred, hidden by size with no attachment', () => {
    expect(paneStep(opening({ step: 'lookup', env: SMALL }), { type: 'lookup-answer', found: true })).toEqual({ state: DEFERRED, effects: [] });
  });
  it('an opened terminal whose answer arrives when the pane no longer fits is deferred', () => {
    expect(paneStep(opening({ step: 'open', env: SMALL, intent: 'focus', take: 'always', requested: true }), { type: 'open-answer', notices: { rules: true } })).toEqual({ state: DEFERRED, effects: [info(TERMINAL_RULES_NOTICE)] });
  });
  it.each([HIDDEN_SIZE, opening({ env: SMALL })])('a too-slow while the pane does not fit detaches and defers: %o', (state) => {
    expect(paneStep(state, message({ op: 'ended', reason: 'too-slow' }))).toEqual({ state: DEFERRED, effects: [DETACH] });
  });
  it('a silent close while the pane does not fit asks the runtime and defers a live terminal', () => {
    const error = new Error('closed');
    const asking = paneStep(HIDDEN_SIZE, { type: 'closed', error }).state;
    expect(paneStep(asking, { type: 'lookup-answer', found: true })).toEqual({ state: DEFERRED, effects: [] });
  });
  it('when the pane fits again the runtime is asked; a live terminal is attached if-free and shown unfocused; none shows nothing', () => {
    const asked = paneStep(DEFERRED, { type: 'window', fits: true, size: SIZE });
    expect(asked).toEqual({ state: opening({ step: 'lookup' }), effects: [{ kind: 'lookup' }] });
    expect(paneStep(asked.state, { type: 'lookup-answer', found: true }).effects).toEqual([{ kind: 'attach', size: SIZE, take: 'if-free' }]);
    expect(paneStep(asked.state, { type: 'lookup-answer', found: false })).toEqual({ state: NONE, effects: [] });
  });
  it('deferred stays deferred while the pane still does not fit and through a mode change', () => {
    expect(paneStep(DEFERRED, { type: 'window', fits: false, size: OTHER })).toEqual({ state: { kind: 'deferred', env: { ...SMALL, size: OTHER } }, effects: [] });
    expect(paneStep(DEFERRED, { type: 'mode', fullscreen: false, screenReader: false })).toEqual({ state: { kind: 'deferred', env: { ...SMALL, fullscreen: false } }, effects: [] });
  });
  it('deferred answers /terminal with U4, closes with delete, and leaves with the session', () => {
    expect(paneStep(DEFERRED, { type: 'request', how: 'command', session: true })).toEqual({ state: DEFERRED, effects: [info(TERMINAL_WINDOW_TOO_SMALL)] });
    expect(paneStep(DEFERRED, { type: 'close-request' })).toEqual({ state: { kind: 'none', env: SMALL }, effects: [{ kind: 'delete' }] });
    expect(paneStep(DEFERRED, { type: 'session-left' })).toEqual({ state: { kind: 'none', env: SMALL }, effects: [] });
    expect(paneStep(DEFERRED, { type: 'session-shown', focused: false })).toEqual({ state: opening({ step: 'lookup', env: SMALL }), effects: [{ kind: 'lookup' }] });
  });
  it('a pane already attached that stops fitting stays attached', () => {
    expect(paneStep(UNFOCUSED, { type: 'window', fits: false, size: SIZE }).effects).not.toContainEqual(DETACH);
  });
});

describe('paneStep: a focus-in report is due only when a pane becomes focused (review finding 1)', () => {
  const reportsOf = (effects: readonly PaneEffect[]): PaneEffect[] => effects.filter((effect) => effect.kind === 'focus-report');

  it('a pane opened focused at attached emits the report to run once the snapshot is applied', () => {
    expect(reportsOf(paneStep(opening({ intent: 'focus', take: 'always' }), message(ATTACHED)).effects)).toEqual([{ kind: 'focus-report', direction: 'in', once: 'snapshot-applied' }]);
  });

  it('a pane focused while shown emits the report to run now', () => {
    expect(reportsOf(paneStep(UNFOCUSED, { type: 'request', how: 'chord', session: true }).effects)).toEqual([{ kind: 'focus-report', direction: 'in' }]);
  });

  it.each([
    ['too-slow', { cause: 'too-slow', step: 'attach', error: undefined }],
    ['a silent close', { cause: 'closed', step: 'attach', error: new Error('closed') }],
  ] as const)('a focused pane re-attached after %s emits no focus report', (_name, recovery) => {
    expect(reportsOf(paneStep({ ...FOCUSED, reattached: true, recovery }, message(ATTACHED)).effects)).toEqual([]);
  });
});

