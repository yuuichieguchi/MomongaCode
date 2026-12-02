import { describe, expect, it } from 'vitest';
import { TERMINAL_START_FAILED_CODE, TERMINAL_UNSUPPORTED_PLATFORM_CODE } from '@momonga/protocol';
import { RunApiError } from '../../src/client/runtime-client.ts';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';
import type { TuiMovePort, TuiSnapshot, TuiSurface } from '../../src/tui/handover.ts';
import { PANE_BORDER_ROWS, paneFits, paneRowsOf } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS } from '../../src/tui/terminal/constants.ts';
import { TERMINAL_NEEDS_FULLSCREEN, TERMINAL_NOT_ON_WINDOWS, TERMINAL_RULES_NOTICE, TERMINAL_WINDOW_TOO_SMALL } from '../../src/tui/terminal-pane-texts.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { runView } from '../fake-backend.ts';
import { terminalLocation } from '../fake-terminal-pane.ts';
import { NOTHING_HELD, hold, startAtRealTiming } from './keys-shown-screen.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';
import { PANE_ROWS_WINDOW, TOGGLE, attachedFor, attachmentAt, borderRowOf, focusPane, inputsOf, shownPane, startWithLivePane, takes } from './terminal-pane-harness.ts';

const OPENED = { location: terminalLocation('t9') };

const startWithout = (rows = PANE_ROWS_WINDOW): Promise<AtRealTiming> => startAtRealTiming({ screen: { rows, columns: 140 } });

const openedPane = async (started: AtRealTiming, index = 0): Promise<Awaited<ReturnType<typeof attachmentAt>>> => {
  const attachment = await attachmentAt(started, index);
  attachment.push(attachedFor(attachment));
  attachment.push({ op: 'output' }, 'OPENED-ZQ');
  await started.untilShown('OPENED-ZQ');
  await started.settled();
  return attachment;
};

const typedReachesChild = async (started: AtRealTiming, attachment: Awaited<ReturnType<typeof attachmentAt>>): Promise<void> => {
  started.app.stdin.write('k');
  await started.until(() => inputsOf(attachment).includes('k'), 'the key reaches the child');
};

const runtimeRefusal = (status: number, code: string, message: string): RunApiError => new RunApiError('POST /v1/sessions/session-1/terminal', status, JSON.stringify({ error: { type: 'server_error', code, message } }));

describe('/terminal opens or focuses the pane (row 1, U8, D23)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('with no terminal it asks the runtime for one at the pane size, prints the rules notice of the create, attaches with take always and focuses the pane', async () => {
    const started = await startWithout();
    started.backend.terminal.answerOpen({ kind: 'opened', opened: { ...OPENED, notices: { rules: true } } });
    await started.submit('/terminal');
    await started.untilShown(TERMINAL_RULES_NOTICE);
    expect(started.backend.terminal.opens).toEqual([{ sessionId: 'session-1', size: { cols: expect.any(Number), rows: paneRowsOf(PANE_ROWS_WINDOW) - PANE_BORDER_ROWS } }]);
    const attachment = await openedPane(started);
    expect(attachment.request.take).toBe('always');
    expect(attachment.location).toEqual(OPENED.location);
    await typedReachesChild(started, attachment);
    started.app.unmount();
  });

  it('prints the unprotected warning after the rules notice when the runtime gives one', async () => {
    const started = await startWithout();
    started.backend.terminal.answerOpen({ kind: 'opened', opened: { ...OPENED, notices: { rules: true, unprotected: 'UNPROTECTED-REASON-ZQ' } } });
    await started.submit('/terminal');
    await started.untilShown(TERMINAL_RULES_NOTICE);
    const frame = await started.untilShown('UNPROTECTED-REASON-ZQ');
    expect(frame.indexOf('Your permission rules do not apply')).toBeGreaterThanOrEqual(0);
    expect(frame.indexOf('Your permission rules do not apply')).toBeLessThan(frame.indexOf('UNPROTECTED-REASON-ZQ'));
    started.app.unmount();
  });

  it('an existing terminal the runtime returns prints neither notice', async () => {
    const started = await startWithout();
    started.backend.terminal.answerOpen({ kind: 'opened', opened: OPENED });
    await started.submit('/terminal');
    const attachment = await openedPane(started);
    expect(started.frameNow()).not.toContain(TERMINAL_RULES_NOTICE);
    await typedReachesChild(started, attachment);
    started.app.unmount();
  });

  it('a pane shown unfocused is focused with take and no request to the runtime', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    expect(takes(attachment)).toBe(0);
    await started.submit('/terminal');
    await started.until(() => takes(attachment) === 1, 'the take of /terminal');
    await started.settled();
    expect(started.backend.terminal.opens).toEqual([]);
    await typedReachesChild(started, attachment);
    started.app.unmount();
  });

  it.each([
    ['the platform has no terminal pane', runtimeRefusal(501, TERMINAL_UNSUPPORTED_PLATFORM_CODE, 'The terminal pane is not available on Windows yet'), TERMINAL_NOT_ON_WINDOWS],
    ['the pseudo-terminal cannot be made', runtimeRefusal(502, TERMINAL_START_FAILED_CODE, 'Could not start a terminal: no ptys left'), 'Could not start a terminal: no ptys left'],
  ])('when %s: its one line and no pane', async (_name, error, text) => {
    const started = await startWithout();
    started.backend.terminal.answerOpen({ kind: 'fail', error });
    await started.submit('/terminal');
    const frame = await started.untilShown(text);
    await started.settled();
    expect(borderRowOf(frame)).toBe(-1);
    expect(started.backend.terminal.attachments).toEqual([]);
    started.app.unmount();
  });

  it('in scrollback mode: the fullscreen text, nothing opened', async () => {
    const started = await startWithout();
    await started.submit('/tui scrollback');
    await started.until(() => started.terminal.state().screen === 'scrollback', 'the scrollback screen');
    await started.settled();
    const printed = started.mark();
    await started.submit('/terminal');
    await started.until(() => printed().some((frame) => frame.includes(TERMINAL_NEEDS_FULLSCREEN)), 'the fullscreen text printed');
    expect(started.backend.terminal.opens).toEqual([]);
    started.app.unmount();
  });

  it('at a window height where the pane does not fit: the too-small text, nothing opened', async () => {
    const rows = Array.from({ length: 40 }, (_, index) => 40 - index).find((height) => height >= MIN_ROWS && !paneFits(height));
    if (rows === undefined) throw new Error('no window height between MIN_ROWS and 40 leaves the pane out');
    const started = await startWithout(rows);
    await started.submit('/terminal');
    await started.untilShown(TERMINAL_WINDOW_TOO_SMALL);
    expect(started.backend.terminal.opens).toEqual([]);
    started.app.unmount();
  });
});

describe('/terminal close (U7, D21)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('ends the session\'s terminal without asking; the pane closes with the line of its end', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await started.submit('/terminal close');
    await started.until(() => started.backend.terminal.closes.length === 1, 'the DELETE');
    expect(started.backend.terminal.closes).toEqual(['session-1']);
    attachment.push({ op: 'ended', reason: 'exit', code: null, signal: 'SIGHUP' });
    const frame = await started.untilShown('Terminal ended (signal SIGHUP)');
    expect(borderRowOf(frame)).toBe(-1);
    started.app.unmount();
  });

  it('with no terminal prints nothing', async () => {
    const started = await startWithout();
    started.app.stdin.write(KEYS.escape);
    await started.until((frame) => !frame.includes('/login connects it'), 'the invitation line hidden');
    await started.settled();
    const before = started.frameNow();
    await started.submit('/terminal close');
    await started.until(() => started.backend.terminal.closes.length === 1, 'the DELETE');
    await started.until((frame) => !frame.includes('/terminal close'), 'the draft is cleared');
    await started.settled();
    expect(started.frameNow()).toBe(before);
    started.app.unmount();
  });
});

const moving = (): { port: TuiMovePort; surface(): TuiSurface } => {
  const surfaces: TuiSurface[] = [];
  return {
    port: { attach: (surface) => (surfaces.push(surface), () => undefined), check: () => undefined, probe: () => undefined },
    surface: () => {
      const found = surfaces.at(-1);
      if (found === undefined) throw new Error('the app attached no surface');
      return found;
    },
  };
};

const snapshotOf = (move: ReturnType<typeof moving>): TuiSnapshot => {
  const taken = move.surface().snapshot();
  if (taken === undefined) throw new Error('the app gave no snapshot');
  return taken;
};

describe('the handover record and the terminal pane (rows 10, 15; design 7.6)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a session with no terminal writes no terminal field', async () => {
    const move = moving();
    const started = await startAtRealTiming({ screen: { rows: PANE_ROWS_WINDOW, columns: 140 }, extra: { move: move.port } });
    expect(snapshotOf(move)).not.toHaveProperty('terminal');
    started.app.unmount();
  });

  it('a shown pane is written with its focus, and the TUI stays quiet for a move while the pane is focused', async () => {
    const move = moving();
    const started = await startWithLivePane({ extra: { move: move.port } });
    const attachment = await shownPane(started);
    expect(snapshotOf(move).terminal).toEqual({ focused: false });
    await focusPane(started, attachment);
    expect(snapshotOf(move).terminal).toEqual({ focused: true });
    expect(move.surface().quiet('live')).toBe(true);
    started.app.stdin.write(TOGGLE);
    await started.until(() => snapshotOf(move).terminal?.focused === false, 'the focus returns to the input');
    started.app.unmount();
  });

  it('a record taken right after the end, before the next draw, has no terminal field', async () => {
    const move = moving();
    const started = await startWithLivePane({ extra: { move: move.port } });
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    attachment.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
    expect(snapshotOf(move)).not.toHaveProperty('terminal');
    started.app.unmount();
  });

  it('a record taken right after a focused open is attached, before the next draw, says focused', async () => {
    const move = moving();
    const started = await startAtRealTiming({ screen: { rows: PANE_ROWS_WINDOW, columns: 140 }, extra: { move: move.port } });
    started.backend.terminal.answerOpen({ kind: 'opened', opened: OPENED });
    await started.submit('/terminal');
    const attachment = await attachmentAt(started, 0);
    attachment.push(attachedFor(attachment));
    expect(snapshotOf(move).terminal).toEqual({ focused: true });
    started.app.unmount();
  });

  it('a pane still opening is not written', async () => {
    const move = moving();
    let held = NOTHING_HELD;
    const started = await startAtRealTiming({
      screen: { rows: PANE_ROWS_WINDOW, columns: 140 },
      extra: { move: move.port },
      prepare: (backend) => {
        backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') });
        held = hold(backend.terminal, 'attach');
      },
    });
    await started.until(() => held.calls() === 1, 'the attach in flight');
    expect(snapshotOf(move)).not.toHaveProperty('terminal');
    started.app.unmount();
  });
});

const recordFor = (terminal: TuiRecord['terminal'] | undefined): TuiRecord => ({
  format: HANDOVER_FORMAT,
  fromVersion: '1.2.3',
  toVersion: '1.2.4',
  kind: 'tui',
  session: 'session-1',
  lastSeq: {},
  neg: 'unknown',
  hint: 'ctrl+j',
  size: { columns: 140, rows: PANE_ROWS_WINDOW },
  view: { key: null, rowOffset: 0, following: true },
  toggles: { thoughts: {} },
  input: { text: '', cursor: 0, historyIndex: null, draft: '', pastes: [], pasteCount: 0 },
  attachments: [],
  notes: [],
  ...(terminal === undefined ? {} : { terminal }),
});

const adopted = (terminal: TuiRecord['terminal'] | undefined): Promise<AtRealTiming> => startWithLivePane({ options: { conversations: [{ session: { id: 'session-1', createdAt: 1 }, firstPrompt: '', runs: [] }] }, extra: { adoption: { record: recordFor(terminal), attached: () => undefined } } });

describe('adoption after a handover (row 15)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a record that says the pane was focused attaches with take always and focuses the pane', async () => {
    const started = await adopted({ focused: true });
    const attachment = await shownPane(started);
    expect(attachment.request.take).toBe('always');
    await typedReachesChild(started, attachment);
    started.app.unmount();
  });

  it.each([
    ['says the pane was not focused', { focused: false }],
    ['is older and has no terminal field', undefined],
  ] as const)('a record that %s attaches if-free and leaves the pane unfocused', async (_name, terminal) => {
    const started = await adopted(terminal);
    const attachment = await shownPane(started);
    expect(attachment.request.take).toBe('if-free');
    started.app.stdin.write('k');
    await started.untilShown((frame) => (frame.split('\n').find((line) => line.includes('│ k')) ?? '') !== '');
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('a later session switch shows the next session\'s terminal unfocused, whatever the record said', async () => {
    const started = await adopted({ focused: true });
    const attachment = await shownPane(started);
    await typedReachesChild(started, attachment);
    started.app.stdin.write(TOGGLE);
    await started.settled();
    started.backend.terminal.answerLookup('session-2', { kind: 'live', location: terminalLocation('t2') });
    await started.submit('/clear');
    const next = await attachmentAt(started, 1);
    expect(next.request.take).toBe('if-free');
    started.app.unmount();
  });
});

const exited = async (started: AtRealTiming): Promise<NonNullable<AtRealTiming['outcomes'][number]>> => {
  await started.submit('/exit');
  await started.until(() => started.outcomes.length > 0, 'the exit');
  const [outcome] = started.outcomes;
  if (outcome === undefined) throw new Error('no outcome');
  return outcome;
};

const deferredRows = (): number => {
  const rows = Array.from({ length: 40 }, (_, index) => 40 - index).find((height) => height >= MIN_ROWS && !paneFits(height));
  if (rows === undefined) throw new Error('no window height between MIN_ROWS and 40 leaves the pane out');
  return rows;
};

const startDeferred = (extra: { move?: TuiMovePort } = {}): Promise<AtRealTiming> =>
  startAtRealTiming({ screen: { rows: deferredRows(), columns: 140 }, extra, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });

describe('a live terminal whose pane the window size defers (terminal-pane-tui 9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a session with no run is reopenable and its terminal is said to be still running', async () => {
    const started = await startDeferred();
    await started.until(() => started.backend.terminal.lookups.length === 1, 'the lookup');
    await started.settled();
    expect(started.backend.terminal.attachments).toEqual([]);
    expect(await exited(started)).toEqual({ reopen: 'session-1', terminalLive: true });
    started.app.unmount();
  });

  it('a session with a run gives both', async () => {
    const started = await startDeferred();
    await started.until(() => started.backend.terminal.lookups.length === 1, 'the lookup');
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    started.backend.finish(runView());
    await started.settled();
    expect(started.backend.terminal.attachments).toEqual([]);
    expect(await exited(started)).toEqual({ reopen: 'session-1', terminalLive: true });
    started.app.unmount();
  });

  it('writes no terminal field into the handover record', async () => {
    const move = moving();
    const started = await startDeferred({ move: move.port });
    await started.until(() => started.backend.terminal.lookups.length === 1, 'the lookup');
    await started.settled();
    expect(snapshotOf(move)).not.toHaveProperty('terminal');
    started.app.unmount();
  });
});

describe('exit with a terminal (row 7, H3, D24)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a session with no run and a live terminal is reopenable and its terminal is said to be still running', async () => {
    const started = await startWithLivePane();
    await shownPane(started);
    expect(await exited(started)).toEqual({ reopen: 'session-1', terminalLive: true });
    started.app.unmount();
  });

  it('a session with a run and a live terminal gives both', async () => {
    const started = await startWithLivePane();
    await shownPane(started);
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    started.backend.finish(runView());
    await started.settled();
    expect(await exited(started)).toEqual({ reopen: 'session-1', terminalLive: true });
    started.app.unmount();
  });

  it('a session with no run and no terminal gives neither', async () => {
    const started = await startWithout();
    expect(await exited(started)).toEqual({});
    started.app.unmount();
  });

  it('an exit while the pane is opening aborts it and gives no terminal line', async () => {
    let held = NOTHING_HELD;
    const started = await startAtRealTiming({
      screen: { rows: PANE_ROWS_WINDOW, columns: 140 },
      prepare: (backend) => {
        backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') });
        held = hold(backend.terminal, 'attach');
      },
    });
    await started.until(() => held.calls() === 1, 'the attach in flight');
    expect(await exited(started)).toEqual({});
    held.release();
    await started.settled();
    expect(started.backend.terminal.attachments).toEqual([]);
    started.app.unmount();
  });
});
