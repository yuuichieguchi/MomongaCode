import { useCallback, useInsertionEffect, useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AttachmentMessage } from '@momonga/terminal';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { emptyInspectorSnapshot } from '@momonga/protocol';
import { terminalLocation } from '../fake-terminal-pane.ts';
import type { FakeTerminalAttachment } from '../fake-terminal-pane.ts';
import { PANE_BORDER_ROWS, paneFits, paneRowsOf } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS } from '../../src/tui/terminal/constants.ts';
import { PANE_TOO_SLOW_CAUSE, TERMINAL_ENDED_HOST_STOPPED } from '../../src/tui/terminal-pane-texts.ts';
import { startAtRealTiming } from './keys-shown-screen.tsx';
import { freshPlace } from './settings-harness.tsx';
import { frame as runFrame } from '../tui-harness.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';

type CaretPosition = { x: number; y: number } | undefined;

const caret = vi.hoisted(() => ({ latest: undefined as { x: number; y: number } | undefined }));

vi.mock('ink', async (original) => ({
  ...(await original<typeof import('ink')>()),
  useCursor: () => {
    const position = useRef<CaretPosition>(undefined);
    const setCursorPosition = useCallback((given: CaretPosition): void => {
      position.current = given;
    }, []);
    useInsertionEffect(() => {
      caret.latest = position.current;
      return () => {
        caret.latest = undefined;
      };
    });
    return { setCursorPosition };
  },
}));

const ROWS = 40;
const COLUMNS = 140;
const TITLE = 'pane-title-zq';
const READY = '◇ manual';
const SIDEBAR_TOGGLE = '\u0018b';

const borderRowOf = (frame: string): number => frame.split('\n').findIndex((line) => line.includes(`─ ${TITLE} ─`));
const readyRowOf = (frame: string): number => frame.split('\n').findIndex((line) => line.includes(READY));

const attachedFor = (attachment: FakeTerminalAttachment, over: Partial<Extract<AttachmentMessage, { op: 'attached' }>> = {}): AttachmentMessage => ({
  op: 'attached',
  cols: attachment.request.cols,
  rows: attachment.request.rows,
  controller: true,
  title: TITLE,
  mouseEncoding: 'x10',
  cursorVisible: true,
  ...over,
});

const startWithLive = async (screen: { rows?: number; columns?: number } = {}): Promise<AtRealTiming> =>
  startAtRealTiming({ screen: { rows: ROWS, columns: COLUMNS, ...screen }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });

const attachmentAt = async (started: AtRealTiming, index: number): Promise<FakeTerminalAttachment> => {
  await started.until(() => started.backend.terminal.attachments.length > index, `attachment ${index}`);
  return started.backend.terminal.attachment(index);
};

const shownPane = async (started: AtRealTiming, text = 'PANE-HELLO'): Promise<{ attachment: FakeTerminalAttachment; frame: string }> => {
  const attachment = await attachmentAt(started, 0);
  attachment.push(attachedFor(attachment));
  attachment.push({ op: 'output' }, text);
  const frame = await started.untilShown(text);
  return { attachment, frame };
};

describe('the terminal pane in the app: life (cluster 2)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a session open with a live terminal attaches if-free and shows the pane unfocused, the caret staying in the input', async () => {
    const started = await startWithLive();
    expect(started.backend.terminal.lookups).toEqual(['session-1']);
    const attachment = await attachmentAt(started, 0);
    expect(attachment.request).toEqual({ cols: attachment.request.cols, rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS, take: 'if-free' });
    expect(attachment.location).toEqual(terminalLocation('t1'));
    const { frame } = await shownPane(started);
    const border = borderRowOf(frame);
    expect(border).toBeGreaterThan(0);
    expect(frame.split('\n')[border + 1]).toContain('PANE-HELLO');
    expect(caret.latest).toBeDefined();
    expect(caret.latest?.y).toBeGreaterThan(border + paneRowsOf(ROWS));
    expect(attachment.sent).toEqual([]);
    started.app.unmount();
  });

  it('nothing is drawn and no rows are taken while opening, and the input does not move when the pane opens or closes', async () => {
    const plain = await startAtRealTiming({ screen: { rows: ROWS, columns: COLUMNS } });
    const without = readyRowOf(plain.frameNow());
    expect(plain.backend.terminal.attachments).toEqual([]);
    plain.app.unmount();
    const started = await startWithLive();
    await attachmentAt(started, 0);
    await started.settled();
    expect(borderRowOf(started.frameNow())).toBe(-1);
    expect(readyRowOf(started.frameNow())).toBe(without);
    const { attachment, frame } = await shownPane(started);
    expect(readyRowOf(frame)).toBe(without);
    attachment.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
    const closed = await started.untilShown('Terminal ended (exit 0)');
    expect(borderRowOf(closed)).toBe(-1);
    expect(readyRowOf(closed)).toBe(without);
    started.app.unmount();
  });

  it.each([
    [{ op: 'ended', reason: 'exit', code: 3, signal: null }, 'Terminal ended (exit 3)'],
    [{ op: 'ended', reason: 'exit', code: null, signal: 'SIGHUP' }, 'Terminal ended (signal SIGHUP)'],
    [{ op: 'ended', reason: 'exit', code: null, signal: '64' }, 'Terminal ended (signal 64)'],
    [{ op: 'ended', reason: 'failed', cause: 'the relay died' }, 'Terminal ended unexpectedly: the relay died'],
    [{ op: 'ended', reason: 'host-stopped' }, TERMINAL_ENDED_HOST_STOPPED],
  ] as const)('ended %o closes the pane and appends its line once', async (ended, text) => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    attachment.push(ended);
    const frame = await started.untilShown(text);
    await started.settled();
    expect(started.frameNow().split(text).length - 1).toBe(1);
    expect(borderRowOf(frame)).toBe(-1);
    expect(attachment.disposed()).toBe(true);
    expect(started.backend.terminal.attachments).toHaveLength(1);
    expect(started.backend.terminal.closes).toEqual([]);
    started.app.unmount();
  });

  it('a too-slow end re-attaches once with no line; a second one closes the pane with the error entry and leaves the terminal running', async () => {
    const started = await startWithLive();
    const { attachment: first } = await shownPane(started);
    first.push({ op: 'ended', reason: 'too-slow' });
    const second = await attachmentAt(started, 1);
    expect(first.disposed()).toBe(true);
    expect(second.request.take).toBe('if-free');
    second.push(attachedFor(second));
    second.push({ op: 'output' }, 'AGAIN-SHOWN');
    const again = await started.untilShown('AGAIN-SHOWN');
    expect(borderRowOf(again)).toBeGreaterThan(0);
    expect(again).not.toContain('Terminal ended');
    second.push({ op: 'ended', reason: 'too-slow' });
    const closed = await started.untilShown(PANE_TOO_SLOW_CAUSE);
    expect(borderRowOf(closed)).toBe(-1);
    expect(started.backend.terminal.attachments).toHaveLength(2);
    expect(started.backend.terminal.closes).toEqual([]);
    started.app.unmount();
  });

  it('a failed re-attach after too-slow closes the pane with its own cause', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    started.backend.terminal.failAttach(new Error('the dial was refused zq'));
    attachment.push({ op: 'ended', reason: 'too-slow' });
    const closed = await started.untilShown('the dial was refused zq');
    expect(borderRowOf(closed)).toBe(-1);
    started.app.unmount();
  });

  it('an error answer to the re-attach closes the pane with its own cause', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    attachment.push({ op: 'ended', reason: 'too-slow' });
    const second = await attachmentAt(started, 1);
    second.push({ op: 'error', cause: 'no such terminal zq' });
    const closed = await started.untilShown('no such terminal zq');
    expect(borderRowOf(closed)).toBe(-1);
    started.app.unmount();
  });

  it('a connection that closes with no ended is attached again once when the runtime still knows the terminal; the second close asks again and, the terminal still live, closes the pane with the error entry', async () => {
    const started = await startWithLive();
    const { attachment: first } = await shownPane(started);
    first.closeConnection();
    const second = await attachmentAt(started, 1);
    expect(started.backend.terminal.lookups).toEqual(['session-1', 'session-1']);
    second.push(attachedFor(second));
    second.push({ op: 'output' }, 'BACK-AGAIN');
    const back = await started.untilShown('BACK-AGAIN');
    expect(back).not.toContain('Terminal ended');
    second.closeConnection();
    const closed = await started.untilShown('the connection to the terminal host closed');
    expect(borderRowOf(closed)).toBe(-1);
    expect(closed).not.toContain(TERMINAL_ENDED_HOST_STOPPED);
    expect(started.backend.terminal.lookups).toEqual(['session-1', 'session-1', 'session-1']);
    expect(started.backend.terminal.attachments).toHaveLength(2);
    expect(started.backend.terminal.closes).toEqual([]);
    started.app.unmount();
  });

  it('a connection that closes when the runtime knows no terminal ends with the host line', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    started.backend.terminal.answerLookup('session-1', { kind: 'none' });
    attachment.closeConnection();
    const closed = await started.untilShown(TERMINAL_ENDED_HOST_STOPPED);
    expect(borderRowOf(closed)).toBe(-1);
    expect(started.backend.terminal.attachments).toHaveLength(1);
    started.app.unmount();
  });

  it('a lookup that fails at session open shows the error entry with its cause and no pane', async () => {
    const started = await startAtRealTiming({ screen: { rows: ROWS, columns: COLUMNS }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'fail', error: new Error('lookup refused zq') }) });
    const frame = await started.untilShown('lookup refused zq');
    expect(borderRowOf(frame)).toBe(-1);
    started.app.unmount();
  });

  it('output that arrives within one turn is drawn in one frame', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    const frames = started.mark();
    for (let line = 0; line < 4; line += 1) attachment.push({ op: 'output' }, `\r\nBATCH-${line}`);
    await started.untilShown('BATCH-3');
    const drawn = frames().filter((frame) => frame.includes('BATCH-'));
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).toContain('BATCH-0');
    started.app.unmount();
  });

  it('a window resize sends resize as the controller, and only then', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    started.terminal.resize(COLUMNS, ROWS + 10);
    await started.until(() => attachment.sent.length > 0, 'the resize is sent');
    expect(attachment.sent).toEqual([{ op: 'resize', cols: attachment.request.cols, rows: paneRowsOf(ROWS + 10) - PANE_BORDER_ROWS }]);
    attachment.push({ op: 'control', controller: false });
    started.terminal.resize(COLUMNS, ROWS);
    await started.untilShown((frame) => frame.split('\n').length <= ROWS + 1);
    await started.settled();
    expect(attachment.sent).toHaveLength(1);
    started.app.unmount();
  });

  it('the slash menu takes rows from the layout under the pane: no resize, the pane stays drawn', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    const frame = await started.step('/', '/help');
    expect(borderRowOf(frame)).toBeGreaterThan(0);
    expect(attachment.sent).toEqual([]);
    started.app.stdin.write(KEYS.escape);
    await started.settled();
    expect(attachment.sent).toEqual([]);
    started.app.unmount();
  });

  it('the pane hides while it does not fit and returns, unfocused and still attached, when it fits again', async () => {
    let small = MIN_ROWS;
    while (paneFits(small)) small += 1;
    while (!paneFits(small + 1) && small < ROWS) small += 1;
    expect(paneFits(small)).toBe(false);
    expect(small).toBeGreaterThanOrEqual(MIN_ROWS);
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    started.terminal.resize(COLUMNS, small);
    await started.until((frame) => borderRowOf(frame) === -1 && frame.includes(READY), 'the pane is hidden');
    expect(attachment.disposed()).toBe(false);
    started.terminal.resize(COLUMNS, ROWS);
    const back = await started.until((frame) => borderRowOf(frame) > 0, 'the pane returns');
    expect(back).not.toContain('Terminal ended');
    expect(attachment.disposed()).toBe(false);
    started.terminal.shrink(true);
    await started.until((frame) => borderRowOf(frame) === -1, 'the too-small screen');
    started.terminal.shrink(false);
    await started.until((frame) => borderRowOf(frame) > 0, 'the pane returns after the too-small screen');
    expect(started.backend.terminal.attachments).toHaveLength(1);
    started.app.unmount();
  });

  it('scrollback mode hides the pane and fullscreen shows it again', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    await started.submit('/tui scrollback');
    await started.until(() => started.terminal.state().screen === 'scrollback', 'scrollback mode');
    await started.settled();
    expect(borderRowOf(started.frameNow())).toBe(-1);
    await started.submit('/tui fullscreen');
    const back = await started.until((frame) => borderRowOf(frame) > 0, 'the pane is shown again');
    expect(back).toContain('PANE-HELLO');
    expect(attachment.disposed()).toBe(false);
    started.app.unmount();
  });

  it('a viewer draws the PTY screen from the top left, cut and padded to the pane', async () => {
    const started = await startWithLive();
    const attachment = await attachmentAt(started, 0);
    attachment.push(attachedFor(attachment, { controller: false, cols: 12, rows: 2 }));
    attachment.push({ op: 'output' }, 'ABCDEFGHIJKL\r\nSECOND');
    const frame = await started.untilShown('ABCDEFGHIJKL');
    const lines = frame.split('\n');
    const border = borderRowOf(frame);
    expect(lines[border + 1]).toContain('ABCDEFGHIJKL');
    expect(lines[border + 2]).toContain('SECOND');
    expect(attachment.sent).toEqual([]);
    started.app.unmount();
  });

  it('a press on the input with the pane shown still reaches the input below the pane', async () => {
    const started = await startWithLive();
    await shownPane(started);
    const typed = await started.step('helloq', 'helloq');
    const lines = typed.split('\n');
    const row = lines.findIndex((line) => line.includes('helloq'));
    expect(row).toBeGreaterThan(borderRowOf(typed));
    const col = lines[row]?.indexOf('helloq') ?? -1;
    started.oneWrite(`\u001b[<0;${col + 1};${row + 1}M\u001b[<0;${col + 1};${row + 1}m`);
    await started.settled();
    await started.step('X', 'Xhelloq');
    started.app.unmount();
  });

  it('output then an exit in the same turn: only the ended line, no error entry', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    attachment.push({ op: 'output' }, 'LAST-WORDS');
    attachment.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
    const frame = await started.untilShown('Terminal ended (exit 0)');
    await started.settled();
    expect(borderRowOf(frame)).toBe(-1);
    expect(started.frameNow()).not.toContain('✗');
    expect(started.frameNow()).not.toContain('dispose');
    started.app.unmount();
  });

  it('output across the reset of a too-slow re-attach raises no error entry', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    attachment.push({ op: 'output' }, 'BEFORE-RESET');
    attachment.push({ op: 'ended', reason: 'too-slow' });
    const second = await attachmentAt(started, 1);
    second.push(attachedFor(second));
    second.push({ op: 'snapshot' }, 'AFTER-RESET');
    const frame = await started.untilShown('AFTER-RESET');
    await started.settled();
    expect(frame).not.toContain('BEFORE-RESET');
    expect(started.frameNow()).not.toContain('✗');
    started.app.unmount();
  });

  it('unmounting with a live pane neither looks up nor attaches again', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    started.app.unmount();
    await started.pause(50);
    expect(attachment.disposed()).toBe(true);
    expect(started.backend.terminal.lookups).toHaveLength(1);
    expect(started.backend.terminal.attachments).toHaveLength(1);
  });

  it('a session opened in screen-reader mode attaches the live terminal and draws no pane', async () => {
    const reader = { initial: { theme: 'auto', notify: 'off', screenReader: true, reducedMotion: false, screen: 'scrollback', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true, sidebar: false }, save: async () => undefined } as const;
    const started = await startAtRealTiming({ screen: { rows: ROWS, columns: COLUMNS, screen: 'scrollback' }, ready: 'Ask anything', extra: { tuiSettings: reader }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    const attachment = await attachmentAt(started, 0);
    attachment.push(attachedFor(attachment));
    attachment.push({ op: 'output' }, 'READER-HIDDEN');
    await started.settled();
    expect(started.frameNow()).not.toContain('READER-HIDDEN');
    expect(borderRowOf(started.frameNow())).toBe(-1);
    expect(attachment.disposed()).toBe(false);
    started.app.unmount();
  });

  it('an approval panel is laid out in the rows the pane leaves: the pane stays drawn above it and no resize is sent', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    await started.submit('go');
    await started.until(() => started.backend.started.length > 0, 'the run starts');
    started.backend.emit(runFrame({ type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Bash', kind: 'execute', title: 'sleep 60', rawInput: { command: 'sleep 60' } }));
    started.backend.emit(runFrame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'asks', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }, { optionId: 'o3', name: 'Reject once', kind: 'reject_once' }], shown: { title: 'approval', input: {} } }));
    const frame = await started.untilShown('Permission requested: sleep 60');
    expect(borderRowOf(frame)).toBeGreaterThan(0);
    expect(frame.split('\n').length).toBeLessThanOrEqual(ROWS + 1);
    expect(attachment.sent).toEqual([]);
    expect(frame.split('\n').findIndex((line) => line.includes('Reject once'))).toBeGreaterThan(borderRowOf(frame));
    started.app.unmount();
  });

  it('the waiting row and a multi-line draft send no resize', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    await started.submit('go');
    await started.until(() => started.backend.started.length > 0, 'the run starts');
    await started.step('first\u001b[13;2usecond', 'second');
    await started.settled();
    expect(borderRowOf(started.frameNow())).toBeGreaterThan(0);
    expect(attachment.sent).toEqual([]);
    started.app.unmount();
  });

  it('a session opened while the pane does not fit attaches nothing until the window is larger, then shows it unfocused', async () => {
    let small = MIN_ROWS;
    while (paneFits(small)) small += 1;
    const started = await startAtRealTiming({ screen: { rows: small, columns: COLUMNS }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    await started.until(() => started.backend.terminal.lookups.length === 1, 'the session-open lookup');
    await started.settled();
    expect(started.backend.terminal.attachments).toEqual([]);
    expect(started.frameNow()).not.toContain('✗');
    started.terminal.resize(COLUMNS, ROWS);
    const attachment = await attachmentAt(started, 0);
    expect(started.backend.terminal.lookups).toEqual(['session-1', 'session-1']);
    expect(attachment.request).toEqual({ cols: attachment.request.cols, rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS, take: 'if-free' });
    attachment.push(attachedFor(attachment));
    attachment.push({ op: 'output' }, 'LATE-SHOWN');
    const frame = await started.untilShown('LATE-SHOWN');
    expect(borderRowOf(frame)).toBeGreaterThan(0);
    expect(caret.latest?.y).toBeGreaterThan(borderRowOf(frame) + paneRowsOf(ROWS) - 1);
    started.app.unmount();
  });

  it('the settings screen keeps the pane and its rows; its panel is laid out in the rows the pane leaves', async () => {
    const place = freshPlace();
    const started = await startAtRealTiming({ screen: { rows: ROWS, columns: COLUMNS }, options: { settingsPlace: { home: place.home, projectDir: place.project } }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    const { attachment } = await shownPane(started);
    await started.submit('/config');
    const frame = await started.until((shown) => borderRowOf(shown) > 0 && !shown.includes(READY), 'the settings screen with the pane');
    expect(frame.split('\n')[borderRowOf(frame) + 1]).toContain('PANE-HELLO');
    expect(frame.split('\n').length).toBeLessThanOrEqual(ROWS + 1);
    expect(attachment.sent).toEqual([]);
    started.app.unmount();
  });

  it('the pane keeps the main column width under the inspector, and the sidebar and the window width resize it once each', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    const width = attachment.request.cols;
    await started.submit('/inspect');
    const inspected = await started.untilShown('AGENT INSPECTOR');
    expect(borderRowOf(inspected)).toBeGreaterThan(0);
    started.app.stdin.write(KEYS.escape);
    await started.until((frame) => !frame.includes('AGENT INSPECTOR') && frame.includes(READY), 'the inspector is closed');
    await started.settled();
    expect(attachment.sent).toEqual([]);
    started.oneWrite(SIDEBAR_TOGGLE);
    await started.until(() => attachment.sent.length === 1, 'one resize for the hidden sidebar');
    const wider = attachment.sent[0];
    expect(wider).toMatchObject({ op: 'resize', rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS });
    expect(wider !== undefined && 'cols' in wider ? wider.cols : 0).toBeGreaterThan(width);
    started.oneWrite(SIDEBAR_TOGGLE);
    await started.until(() => attachment.sent.length === 2, 'one resize for the shown sidebar');
    expect(attachment.sent[1]).toEqual({ op: 'resize', cols: width, rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS });
    started.terminal.resize(COLUMNS - 20, ROWS);
    await started.until(() => attachment.sent.length === 3, 'one resize for the window width');
    await started.settled();
    expect(attachment.sent).toHaveLength(3);
    started.app.unmount();
  });

  it('the inspector lays out in the rows the pane leaves: its highlighted list row stays visible', async () => {
    const base = emptyInspectorSnapshot({ session: { id: 'session-1', cwd: '/repo', model: 'scripted/scripted-model', provider: 'scripted', permissionMode: 'manual', sandbox: 'seatbelt', contextWindow: 128000 }, now: 1000 });
    const items = Array.from({ length: 40 }, (_, index) => ({ id: `item-${index}`, category: 'history.user' as const, label: `user-row-${index}`, tokens: 100, share: 0.01, seq: index, source: 'user', cached: 'dynamic' as const, preview: 'p', excludable: false }));
    const inspectorSnapshot = { ...base, context: { ...base.context, currentTokens: 4000, categories: [{ key: 'history.user' as const, label: 'User Messages', tokens: 4000, share: 1 }], items } };
    const started = await startAtRealTiming({ screen: { rows: ROWS, columns: COLUMNS }, options: { inspectorSnapshot }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    await shownPane(started);
    await started.submit('/inspect');
    await started.untilShown('AGENT INSPECTOR');
    for (const key of ['2', KEYS.down, KEYS.right, KEYS.down]) {
      started.app.stdin.write(key);
      await started.settled();
    }
    for (let step = 0; step < 30; step += 1) {
      started.app.stdin.write(KEYS.down);
      await started.settled();
    }
    const frame = await started.until((shown) => /> history\.user .*user-row-30/.test(shown), 'the highlighted row is visible');
    const border = borderRowOf(frame);
    expect(border).toBeGreaterThan(0);
    expect(frame.split('\n').findIndex((line) => /> history\.user .*user-row-30/.test(line))).toBeLessThan(border);
    const lines = frame.split('\n').slice(0, border);
    expect(lines.some((line) => line.includes('MOMONGACODE / AGENT INSPECTOR'))).toBe(true);
    expect(lines.some((line) => line.includes('[up/down] Move'))).toBe(true);
    expect(lines.some((line) => line.includes('╰'))).toBe(true);
    started.app.unmount();
  });

  it('leaving a session detaches its terminal and looks up the next one', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    await started.submit('/clear');
    await started.until(() => started.backend.terminal.lookups.length === 2, 'the new session is looked up');
    expect(attachment.disposed()).toBe(true);
    expect(started.backend.terminal.closes).toEqual([]);
    await started.until((frame) => borderRowOf(frame) === -1, 'the pane of the left session is gone');
    started.app.unmount();
  });

  it('exit detaches the terminal and leaves it running', async () => {
    const started = await startWithLive();
    const { attachment } = await shownPane(started);
    await started.submit('/exit');
    await started.until(() => started.outcomes.length > 0, 'the app exits');
    expect(attachment.disposed()).toBe(true);
    expect(started.backend.terminal.closes).toEqual([]);
    started.app.unmount();
  });

  it('exit while opening aborts the open', async () => {
    const started = await startWithLive();
    await started.submit('/exit');
    await started.until(() => started.outcomes.length > 0, 'the app exits');
    await started.settled();
    expect(started.backend.terminal.attachments).toHaveLength(1);
    for (const attachment of started.backend.terminal.attachments) expect(attachment.disposed()).toBe(true);
    started.app.unmount();
  });
});
