import { describe, expect, it } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { runView } from '../fake-backend.ts';
import { terminalLocation } from '../fake-terminal-pane.ts';
import { account } from '../fake-plan-gateway.tsx';
import { freshPlace } from './settings-harness.tsx';
import type { FakePlanOptions } from '../fake-plan-gateway.tsx';
import type { FakeConversation } from '../fake-backend.ts';
import { RELAY_MAX_FRAME_BYTES } from '@momonga/terminal';
import { inputLineOf, startAtRealTiming } from './keys-shown-screen.tsx';
import { NEEDS_SESSION_NOTE } from '../../src/tui/slash.ts';
import { TERMINAL_NEEDS_FULLSCREEN, TERMINAL_NOT_IN_SCREEN_READER, TERMINAL_WINDOW_TOO_SMALL } from '../../src/tui/terminal-pane-texts.ts';
import { paneFits } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS, PASTE_MAX_BYTES } from '../../src/tui/terminal/constants.ts';
import { CTRL_X, ESC, KITTY_ESCAPE, TOGGLE, attachmentAt, attachedFor, borderCell, borderRowOf, childCell, childWrites, click, dragTo, focusPane, hover, inputsOf, paneLeftOf, press, release, sgr, shownPane, startWithLivePane, takes, wheelDown, wheelUp } from './terminal-pane-harness.ts';

const DA1_REPLY = `${ESC}[?1;2c`;
const ALLOW = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
const REJECT = { optionId: 'o3', name: 'Reject once', kind: 'reject_once' };

describe('the focused terminal pane: keys, chords and paste (cluster 3)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('typing echo and Enter while focused reaches the child as the bytes of table 4.1, in order, and the draft stays empty', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.app.stdin.write('echo');
    started.app.stdin.write(KEYS.enter);
    await started.until(() => inputsOf(attachment).length === 5, 'five inputs');
    expect(inputsOf(attachment)).toEqual(['e', 'c', 'h', 'o', '\r']);
    expect(inputLineOf(started.frameNow(), 140)).not.toContain('echo');
    started.app.unmount();
  });

  it('Enter then Esc in one write both reach the child, in that order', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.oneWrite(`\r${KITTY_ESCAPE}`);
    await started.until(() => inputsOf(attachment).length === 2, 'two inputs');
    await started.settled();
    expect(inputsOf(attachment)).toEqual(['\r', ESC]);
    started.app.unmount();
  });

  it('ctrl+x t focuses the shown pane with take always and returns to the input; typing then reaches the draft', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    expect(attachment.sent).toEqual([{ op: 'take', cols: attachment.request.cols, rows: attachment.request.rows }]);
    started.app.stdin.write(TOGGLE);
    await started.settled();
    await started.step('draftzq', 'draftzq');
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('ctrl+x ctrl+x sends ctrl+x; ctrl+x then another key sends nothing', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.app.stdin.write(`${CTRL_X}${CTRL_X}`);
    await started.until(() => inputsOf(attachment).length === 1, 'one input');
    started.app.stdin.write(`${CTRL_X}q`);
    await started.settled();
    started.app.stdin.write('z');
    await started.until(() => inputsOf(attachment).length === 2, 'two inputs');
    expect(inputsOf(attachment)).toEqual([CTRL_X, 'z']);
    started.app.unmount();
  });

  it('Ctrl+C sends \\x03 and Ctrl+Z sends \\x1a without suspending', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.app.stdin.write('\u0003');
    started.app.stdin.write('\u001a');
    await started.until(() => inputsOf(attachment).length === 2, 'two inputs');
    await started.settled();
    expect(inputsOf(attachment)).toEqual(['\u0003', '\u001a']);
    expect(started.terminal.kills).toEqual([]);
    expect(started.outcomes).toEqual([]);
    started.app.unmount();
  });

  it('unfocused, Ctrl+Z suspends as before and nothing reaches the child', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    started.oneWrite(DA1_REPLY);
    started.app.stdin.write('\u001a');
    await started.until(() => started.terminal.kills.length === 1, 'the stop');
    expect(started.terminal.kills).toEqual(['SIGSTOP']);
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('a paste reaches the child with \\n turned into \\r, bracketed when the child asked', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.oneWrite(`${ESC}[200~a\nb\r\nc${ESC}[201~`);
    await started.until(() => inputsOf(attachment).length === 1, 'the plain paste');
    await childWrites(started, attachment, `${ESC}[?2004h`, 'BRACKETS-ASKED');
    started.oneWrite(`${ESC}[200~x\ny${ESC}[201~`);
    await started.until(() => inputsOf(attachment).length === 2, 'the bracketed paste');
    expect(inputsOf(attachment)).toEqual(['a\rb\rc', `${ESC}[200~x\ry${ESC}[201~`]);
    started.app.unmount();
  });

  it('a paste over 1 MiB is not delivered by the layer (its notice is the layer\'s own, terminal-layer.test.ts) and nothing reaches the child', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.oneWrite(`${ESC}[200~${'a'.repeat(PASTE_MAX_BYTES + 1)}${ESC}[201~`);
    await started.settled();
    started.app.stdin.write('k');
    await started.until(() => inputsOf(attachment).length === 1, 'the next key');
    expect(inputsOf(attachment)).toEqual(['k']);
    started.app.unmount();
  });

  it('ctrl+x t with no terminal opens one, attaches it with take always and focuses it once attached', async () => {
    const started = await startWithLivePane();
    await started.settled();
    started.backend.terminal.answerOpen({ kind: 'opened', opened: { location: { terminalId: 't9', socket: '/run/t9.sock', version: '1.2.3' } } });
    const first = await attachmentAt(started, 0);
    first.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
    await started.untilShown('Terminal ended (exit 0)');
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.until(() => started.backend.terminal.opens.length === 1, 'the open');
    const attachment = await attachmentAt(started, 1);
    expect(attachment.request.take).toBe('always');
    attachment.push(attachedFor(attachment));
    attachment.push({ op: 'output' }, 'OPENED-ZQ');
    await started.untilShown('OPENED-ZQ');
    await started.settled();
    started.app.stdin.write('k');
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    expect(inputsOf(attachment)).toEqual(['k']);
    started.app.unmount();
  });
});

describe('ctrl+x t with no session (D9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('with no model connected ctrl+x t prints the needs-session note and opens nothing', async () => {
    const started = await startAtRealTiming({ options: { models: [], accounts: [], callbackArrives: false }, ready: 'Continue with ChatGPT' });
    started.app.stdin.write(KEYS.escape);
    await started.untilShown('/login');
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.untilShown(NEEDS_SESSION_NOTE);
    expect(started.backend.terminal.opens).toEqual([]);
    started.app.unmount();
  });
});

describe('the focused terminal pane: D1, one rule for every write', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('with unsent bytes such that the write would pass the paste cap, a key, a paste, a mouse report and a focus report are each discarded whole and nothing is shown; the next write that fits is sent', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1004h${ESC}[?1000h${ESC}[?1006h`, 'ALL-ASKED');
    await focusPane(started, attachment);
    const sentBefore = inputsOf(attachment);
    expect(sentBefore).toEqual([`${ESC}[I`]);
    attachment.unsent = PASTE_MAX_BYTES;
    const before = started.frameNow();
    started.app.stdin.write('a');
    started.oneWrite(`${ESC}[200~pasted${ESC}[201~`);
    await started.settled();
    started.oneWrite(press(childCell(started.frameNow(), 10, 2)));
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    expect(inputsOf(attachment)).toEqual(sentBefore);
    expect(started.frameNow().split('\n').filter((line) => !before.includes(line)).join('\n')).not.toMatch(/discard|not sent|could not/i);
    attachment.unsent = 0;
    await focusPane(started, attachment);
    started.app.stdin.write('b');
    await started.until(() => inputsOf(attachment).at(-1) === 'b', 'the next key');
    expect(inputsOf(attachment)).toEqual([...sentBefore, `${ESC}[I`, 'b']);
    started.app.unmount();
  });

  it('a write that fits beside the unsent bytes is sent', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    attachment.unsent = PASTE_MAX_BYTES - 1;
    started.app.stdin.write('a');
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    started.app.unmount();
  });

  it('with nothing unsent a bracketed paste of the full cap (12 bytes over one frame) is sent whole; with anything unsent the same paste is discarded', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?2004h`, 'BRACKETS-ASKED');
    await focusPane(started, attachment);
    const text = 'p'.repeat(PASTE_MAX_BYTES);
    started.oneWrite(`${ESC}[200~${text}${ESC}[201~`);
    await started.until(() => inputsOf(attachment).length === 1, 'the full paste');
    const sent = attachment.sent.find((each) => each.op === 'input');
    expect(sent?.op === 'input' ? sent.bytes.length : 0).toBe(RELAY_MAX_FRAME_BYTES + 12);
    attachment.unsent = 1;
    started.oneWrite(`${ESC}[200~${text}${ESC}[201~`);
    await started.settled();
    expect(inputsOf(attachment)).toHaveLength(1);
    started.app.unmount();
  });
});

describe('the focused terminal pane: focus reports (D18)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('ESC [ I and ESC [ O only when the pane gains and loses focus and the child asked; none when the window focus changes', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.app.stdin.write(TOGGLE);
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    await childWrites(started, attachment, `${ESC}[?1004h`, 'FOCUS-ASKED');
    await focusPane(started, attachment);
    started.oneWrite(`${ESC}[O${ESC}[I`);
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    expect(inputsOf(attachment)).toEqual([`${ESC}[I`, `${ESC}[O`]);
    started.app.unmount();
  });
});

describe('the focused terminal pane: keys pressed before it is drawn (D6, K10)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('ctrl+x t and text in one write: the text reaches neither the child nor the draft', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    started.oneWrite(`${TOGGLE}abc`);
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(inputLineOf(started.frameNow(), 140)).not.toContain('abc');
    started.app.stdin.write('d');
    await started.until(() => inputsOf(attachment).length === 1, 'the drawn key');
    expect(inputsOf(attachment)).toEqual(['d']);
    started.app.unmount();
  });

  it('ctrl+x t and Esc in one write: the Esc reaches neither the child nor the draft', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await started.step('keptzq', 'keptzq');
    started.oneWrite(`${TOGGLE}${KITTY_ESCAPE}`);
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(started.frameNow()).toContain('keptzq');
    started.app.unmount();
  });

  it('ctrl+x t, then text 0.1 s later once the pane is drawn focused: the text reaches the child', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    started.app.stdin.write(TOGGLE);
    await started.pause(100);
    started.app.stdin.write('abc');
    await started.until(() => inputsOf(attachment).length === 3, 'three keys');
    expect(inputsOf(attachment)).toEqual(['a', 'b', 'c']);
    started.app.unmount();
  });

  it('a paste in the same write as ctrl+x t reaches neither the child nor the draft', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    started.oneWrite(`${TOGGLE}${ESC}[200~pastedzq${ESC}[201~`);
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(started.frameNow()).not.toContain('pastedzq');
    started.app.unmount();
  });

  it('ctrl+x t back to the input and text in one write: the existing returning-to-prompt path puts the text in the draft, nothing reaches the child', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    started.oneWrite(`${TOGGLE}backzq`);
    await started.untilShown('backzq');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(inputLineOf(started.frameNow(), 140)).toContain('backzq');
    started.app.unmount();
  });
});

type Started = Awaited<ReturnType<typeof startWithLivePane>>;

const ask = (started: Started): void => {
  started.backend.emit(runFrame({ type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Write', kind: 'edit', title: 'Write out.txt', rawInput: { file_path: 'out.txt', content: 'x' } }));
  started.backend.emit(runFrame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'edits require approval', options: [ALLOW, REJECT], shown: { title: 'approval', input: {} } }));
};

const QWEN = 'ollama/qwen3.8:27b';
const PLAN_OPTIONS: FakePlanOptions = { session: { model: QWEN }, models: [QWEN], billing: { [QWEN]: 'local' }, accounts: [account()], dismissed: { 'invite:chatgpt': 'x' } };

const running = async (options?: FakePlanOptions): Promise<{ started: Started; attachment: Awaited<ReturnType<typeof shownPane>> }> => {
  const started = await startWithLivePane(options === undefined ? {} : { options });
  const attachment = await shownPane(started);
  await started.submit('long task');
  await started.until(() => started.backend.started.length === 1, 'the run started');
  await started.settled();
  return { started, attachment };
};

const INDICATOR = 'Approval waiting · ctrl+x t';

describe('the focused terminal pane: approvals and other screens (D7, row 4)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('an approval arriving while focused: the panel is drawn, the border shows the indicator, the next key reaches the child and does not answer it; after ctrl+x t the panel takes keys', async () => {
    const { started, attachment } = await running();
    await focusPane(started, attachment);
    ask(started);
    await started.untilShown('Permission requested: Write out.txt');
    const frame = await started.untilShown(INDICATOR);
    expect(frame.split('\n')[borderRowOf(frame)]).toContain(INDICATOR);
    await started.settled();
    started.app.stdin.write('1');
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    await started.settled();
    expect(inputsOf(attachment)).toEqual(['1']);
    expect(started.backend.calls.filter((call) => call.startsWith('approve:'))).toEqual([]);
    started.app.stdin.write(TOGGLE);
    await started.untilShown((shown) => !shown.includes('Approval waiting'));
    await started.settled();
    started.app.stdin.write('1');
    await started.until(() => started.backend.calls.some((call) => call.startsWith('approve:ap1')), 'the approval answered');
    expect(inputsOf(attachment)).toEqual(['1']);
    started.app.unmount();
  });

  it('the indicator is not shown while the pane is unfocused; while focused it disappears when the approval is withdrawn', async () => {
    const { started, attachment } = await running();
    ask(started);
    await started.untilShown('Permission requested: Write out.txt');
    await started.settled();
    expect(started.frameNow()).not.toContain('Approval waiting');
    started.oneWrite(click(childCell(started.frameNow(), 3, 3)));
    await started.untilShown(INDICATOR);
    expect(takes(attachment)).toBe(1);
    started.backend.emit(runFrame({ type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1' }));
    await started.untilShown((shown) => !shown.includes('Approval waiting') && !shown.includes('Permission requested'));
    expect(borderRowOf(started.frameNow())).toBeGreaterThan(0);
    started.app.unmount();
  });

  it("a subagent's approval while focused shows the indicator too, and the next key reaches the child", async () => {
    const { started, attachment } = await running();
    await focusPane(started, attachment);
    const follow = started.backend.following();
    follow.onChildStarted('reviewer', 'child-1', 0, 'scripted/scripted-model', undefined);
    follow.onChildEvent(runFrame({ runId: 'child-1', type: 'tool.call', callId: 'k1', providerCallId: 'p-k1', name: 'Bash', kind: 'execute', title: 'Bash make build', rawInput: {} }), 'reviewer');
    follow.onChildEvent(runFrame({ runId: 'child-1', type: 'tool.permission.requested', approvalId: 'ap1', callId: 'k1', subjectDigest: 'd', reason: 'asks', options: [ALLOW], shown: { title: 'Bash make build', input: {} } }), 'reviewer');
    await started.untilShown(INDICATOR);
    await started.settled();
    started.app.stdin.write('1');
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    expect(started.backend.calls.filter((call) => call.startsWith('approve:'))).toEqual([]);
    started.app.unmount();
  });

  it('another screen raised while focused (the usage-limit list at the end of the run) is drawn, takes no key while focused, and takes keys after ctrl+x t; no indicator', async () => {
    const { started, attachment } = await running(PLAN_OPTIONS);
    await focusPane(started, attachment);
    started.backend.finish(runView({ status: 'STOPPED', stopReason: 'usage_limit' as never, error: { code: 'plan_usage_limit', message: 'Manage usage', plan: { profile: 'chatgpt', account: 'chatgpt' } } as never }));
    await started.untilShown('Manage usage');
    await started.settled();
    expect(started.frameNow()).not.toContain('Approval waiting');
    started.app.stdin.write(KEYS.enter);
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    await started.settled();
    expect(started.backend.openedUrls).toEqual([]);
    started.app.stdin.write(TOGGLE);
    await started.settled();
    started.app.stdin.write(KEYS.enter);
    await started.until(() => started.backend.openedUrls.length === 1, 'the list took the key');
    expect(inputsOf(attachment)).toEqual(['\r']);
    started.app.unmount();
  });
});

const lines = (count: number): string => Array.from({ length: count }, (_, index) => `L${String(index + 1).padStart(3, '0')}`).join('\r\n');

const firstChildRow = (frame: string): string => (frame.split('\n')[borderRowOf(frame) + 1] ?? '').slice(paneLeftOf(frame)).trim();

const copies = (started: Started): readonly string[] => started.backend.clipboard;

const clickText = async (started: Started, text: string): Promise<void> => {
  const rows = started.frameNow().split('\n');
  const row = rows.findIndex((each) => each.includes(text));
  started.oneWrite(click({ col: (rows[row] ?? '').indexOf(text) + 2, row: row + 1 }));
  await started.settled();
};

const withHistory = async (extra: Parameters<typeof startWithLivePane>[0] = {}): Promise<{ started: Started; attachment: Awaited<ReturnType<typeof shownPane>> }> => {
  const started = await startWithLivePane(extra);
  const attachment = await shownPane(started);
  await childWrites(started, attachment, lines(60), '');
  await started.untilShown((frame) => firstChildRow(frame) === 'L046');
  return { started, attachment };
};

describe('the terminal pane: history, wheel, selection, copy and links with mouse tracking off (D14, U9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('the wheel over the unfocused pane scrolls its history WHEEL_ROWS lines per notch and sends nothing; shift+wheel does nothing', async () => {
    const { started, attachment } = await withHistory();
    started.oneWrite(wheelUp(childCell(started.frameNow(), 5, 5)));
    await started.untilShown((frame) => firstChildRow(frame) === 'L043');
    started.oneWrite(sgr(68, childCell(started.frameNow(), 5, 5)));
    await started.settled();
    expect(firstChildRow(started.frameNow())).toBe('L043');
    started.oneWrite(wheelDown(childCell(started.frameNow(), 5, 5)));
    await started.untilShown((frame) => firstChildRow(frame) === 'L046');
    expect(inputsOf(attachment)).toEqual([]);
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('Shift+PageUp and Shift+PageDown scroll the focused pane by rows - 1 and send nothing; a key returns it to the bottom', async () => {
    const { started, attachment } = await withHistory();
    await focusPane(started, attachment);
    started.app.stdin.write(`${ESC}[5;2~`);
    await started.untilShown((frame) => firstChildRow(frame) === 'L032');
    started.app.stdin.write(`${ESC}[6;2~`);
    await started.untilShown((frame) => firstChildRow(frame) === 'L046');
    started.app.stdin.write(`${ESC}[5;2~`);
    await started.untilShown((frame) => firstChildRow(frame) === 'L032');
    expect(inputsOf(attachment)).toEqual([]);
    started.app.stdin.write('k');
    await started.untilShown((frame) => firstChildRow(frame) === 'L046');
    expect(inputsOf(attachment)).toEqual(['k']);
    started.app.unmount();
  });

  it('output and a press do not return a scrolled pane to the bottom; it keeps showing the same lines', async () => {
    const { started, attachment } = await withHistory();
    started.oneWrite(wheelUp(childCell(started.frameNow(), 5, 5)));
    await started.untilShown((frame) => firstChildRow(frame) === 'L043');
    await childWrites(started, attachment, '\r\nMORE-OUTPUT', '');
    await started.settled();
    expect(firstChildRow(started.frameNow())).toBe('L043');
    started.oneWrite(click(childCell(started.frameNow(), 5, 5)));
    await started.settled();
    expect(firstChildRow(started.frameNow())).toBe('L043');
    started.app.unmount();
  });

  it('the wheel in the alternate buffer sends WHEEL_ROWS arrows per notch, in the application form when the child asked', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1049h`, 'ALT-SCREEN');
    started.oneWrite(wheelUp(childCell(started.frameNow(), 5, 5)));
    await started.until(() => inputsOf(attachment).length === 1, 'the arrows');
    await childWrites(started, attachment, `${ESC}[?1h`, 'APP-KEYS');
    started.oneWrite(wheelDown(childCell(started.frameNow(), 5, 5)));
    await started.until(() => inputsOf(attachment).length === 2, 'the application arrows');
    expect(inputsOf(attachment)).toEqual([`${ESC}[A`.repeat(3), `${ESC}OB`.repeat(3)]);
    started.app.unmount();
  });

  it('a press on the pane focuses it with take always; a press on the border row focuses it too', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    started.oneWrite(click(borderCell(started.frameNow())));
    await started.until(() => takes(attachment) === 1, 'the take');
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 2, 'the second take');
    await started.settled();
    started.app.stdin.write('k');
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    expect(inputsOf(attachment)).toEqual(['k']);
    started.app.unmount();
  });

  it('a drag selects and, with copyOnSelect, copies on release; a key then clears the selection', async () => {
    const started = await startWithLivePane({ extra: { copyOnSelect: true } });
    const attachment = await shownPane(started, 'alpha beta gamma');
    const frame = started.frameNow();
    started.oneWrite(`${press(childCell(frame, 1, 1))}${dragTo(childCell(frame, 3, 1))}${dragTo(childCell(frame, 10, 1))}${release(childCell(frame, 10, 1))}`);
    await started.until(() => copies(started).length === 1, 'the copy');
    expect(copies(started)).toEqual(['alpha beta']);
    await started.settled();
    started.app.stdin.write('k');
    await started.until(() => inputsOf(attachment).length === 1, 'the key');
    started.app.stdin.write(`${CTRL_X}c`);
    await started.settled();
    expect(copies(started)).toEqual(['alpha beta']);
    started.app.unmount();
  });

  it('with copyOnSelect off the selection stays after release and ctrl+x c copies it; without a selection ctrl+x c does nothing', async () => {
    const started = await startWithLivePane({ extra: { copyOnSelect: false } });
    const attachment = await shownPane(started, 'alpha beta gamma');
    await focusPane(started, attachment);
    started.app.stdin.write(`${CTRL_X}c`);
    await started.settled();
    expect(copies(started)).toEqual([]);
    const frame = started.frameNow();
    started.oneWrite(`${press(childCell(frame, 7, 1))}${dragTo(childCell(frame, 16, 1))}${release(childCell(frame, 16, 1))}`);
    await started.settled();
    expect(copies(started)).toEqual([]);
    await childWrites(started, attachment, '\r\nLATER-OUTPUT', '');
    await started.untilShown('LATER-OUTPUT');
    started.app.stdin.write(`${CTRL_X}c`);
    await started.until(() => copies(started).length === 1, 'the copy');
    expect(copies(started)).toEqual(['beta gamma']);
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('a double click selects the word and a triple click the logical line', async () => {
    const started = await startWithLivePane({ extra: { copyOnSelect: false } });
    const attachment = await shownPane(started, 'alpha beta gamma');
    await focusPane(started, attachment);
    const at = childCell(started.frameNow(), 8, 1);
    started.oneWrite(`${click(at)}${click(at)}`);
    await started.settled();
    started.app.stdin.write(`${CTRL_X}c`);
    await started.until(() => copies(started).length === 1, 'the word');
    await started.pause(1000);
    started.oneWrite(`${click(at)}${click(at)}${click(at)}`);
    await started.settled();
    started.app.stdin.write(`${CTRL_X}c`);
    await started.until(() => copies(started).length === 2, 'the line');
    expect(copies(started)).toEqual(['beta', 'alpha beta gamma']);
    started.app.unmount();
  });

  it('a drag beyond the pane scrolls its history one row per move event', async () => {
    const { started } = await withHistory({ extra: { copyOnSelect: false } });
    const frame = started.frameNow();
    started.oneWrite(wheelUp(childCell(frame, 5, 5)));
    await started.untilShown((shown) => firstChildRow(shown) === 'L043');
    const below = { col: childCell(frame, 5, 5).col, row: borderRowOf(frame) + 1 + 20 };
    started.oneWrite(`${press(childCell(frame, 2, 2))}${dragTo(below)}${dragTo({ ...below, row: below.row + 1 })}`);
    await started.untilShown((shown) => firstChildRow(shown) === 'L045');
    started.oneWrite(release(below));
    await started.settled();
    started.app.unmount();
  });

  it('a click on an OSC 8 link opens only an http: or https: link, through the open-URL port', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `\r\n${ESC}]8;;https://example.com/zq${ESC}\\WEBLINK${ESC}]8;;${ESC}\\ ${ESC}]8;;file:///etc/hosts${ESC}\\FILELINK${ESC}]8;;${ESC}\\`, '');
    await started.untilShown('FILELINK');
    const frame = started.frameNow();
    started.oneWrite(click(childCell(frame, 3, 2)));
    await started.until(() => started.backend.openUrlCalls.length === 1, 'the web link opened');
    await started.pause(1000);
    started.oneWrite(click(childCell(frame, 11, 2)));
    await started.settled();
    expect(started.backend.openUrlCalls.map((call) => call.url.href)).toEqual(['https://example.com/zq']);
    started.app.unmount();
  });
});

type Tracking = { name: string; mode: string; sgr: boolean; expected: (cell: { col: number; row: number }) => string[] };

const legacy = (code: number, cell: { col: number; row: number }): string => `${ESC}[M${String.fromCharCode(code + 32, cell.col + 32, cell.row + 32)}`;
const sgrReport = (code: number, cell: { col: number; row: number }, final = 'M'): string => `${ESC}[<${code};${cell.col};${cell.row}${final}`;

const TRACKING: readonly Tracking[] = [
  { name: 'x10 (9), default', mode: '?9h', sgr: false, expected: (cell) => [legacy(0, cell)] },
  { name: 'vt200 (1000), default', mode: '?1000h', sgr: false, expected: (cell) => [legacy(0, cell), legacy(3, cell), legacy(64, cell)] },
  { name: 'drag (1002), default', mode: '?1002h', sgr: false, expected: (cell) => [legacy(0, cell), legacy(32, { ...cell, col: cell.col + 1 }), legacy(3, cell), legacy(64, cell)] },
  { name: 'any (1003), default', mode: '?1003h', sgr: false, expected: (cell) => [legacy(0, cell), legacy(32, { ...cell, col: cell.col + 1 }), legacy(35, { ...cell, col: cell.col + 2 }), legacy(3, cell), legacy(64, cell)] },
  { name: 'x10 (9), SGR', mode: '?9h', sgr: true, expected: (cell) => [sgrReport(0, cell)] },
  { name: 'vt200 (1000), SGR', mode: '?1000h', sgr: true, expected: (cell) => [sgrReport(0, cell), sgrReport(0, cell, 'm'), sgrReport(64, cell)] },
  { name: 'drag (1002), SGR', mode: '?1002h', sgr: true, expected: (cell) => [sgrReport(0, cell), sgrReport(32, { ...cell, col: cell.col + 1 }), sgrReport(0, cell, 'm'), sgrReport(64, cell)] },
  { name: 'any (1003), SGR', mode: '?1003h', sgr: true, expected: (cell) => [sgrReport(0, cell), sgrReport(32, { ...cell, col: cell.col + 1 }), sgrReport(35, { ...cell, col: cell.col + 2 }), sgrReport(0, cell, 'm'), sgrReport(64, cell)] },
];

describe('the terminal pane: mouse reports to a child that asked (table 4.2)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  for (const tracking of TRACKING) {
    it(`${tracking.name}: press focuses first, then press, drag, hover, release and wheel are reported as xterm.js does`, async () => {
      const started = await startWithLivePane();
      const attachment = await shownPane(started);
      await childWrites(started, attachment, `${ESC}[${tracking.mode}${tracking.sgr ? `${ESC}[?1006h` : ''}`, 'MOUSE-ASKED');
      const frame = started.frameNow();
      const cell = { col: 5, row: 3 };
      const at = childCell(frame, cell.col, cell.row);
      started.oneWrite(press(at));
      await started.until(() => takes(attachment) === 1, 'focused');
      started.oneWrite(`${dragTo({ ...at, col: at.col + 1 })}${release(at)}${hover({ ...at, col: at.col + 2 })}`);
      await started.settled();
      started.oneWrite(wheelUp(at));
      await started.settled();
      expect(attachment.sent[0]).toMatchObject({ op: 'take' });
      const reports = inputsOf(attachment);
      const expected = tracking.expected(cell);
      expect([...reports].sort()).toEqual([...expected].sort());
      expect(reports[0]).toBe(expected[0]);
      started.app.unmount();
    });
  }

  it('a press on the border row is not reported to the child', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    started.oneWrite(click(borderCell(started.frameNow())));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });
});

describe('the terminal pane: gestures, cells and timing at the edges (cluster 3)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a gesture begun in the pane ends with the pane: a move, a release and a later press after the terminal ended reach the screen as before', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    const frame = started.frameNow();
    started.oneWrite(`${press(childCell(frame, 2, 2))}${dragTo(childCell(frame, 6, 2))}`);
    await started.settled();
    attachment.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
    await started.untilShown('Terminal ended (exit 0)');
    await started.settled();
    const after = started.frameNow();
    started.oneWrite(`${dragTo({ col: 50, row: 5 })}${release({ col: 50, row: 5 })}`);
    await started.settled();
    await started.step('afterzq', 'afterzq');
    const rows = started.frameNow().split('\n');
    const row = rows.findIndex((each) => each.includes('afterzq'));
    const col = (rows[row] ?? '').indexOf('afterzq');
    started.oneWrite(click({ col: col + 1, row: row + 1 }));
    await started.settled();
    await started.step('Y', 'Yafterzq');
    expect(borderRowOf(after)).toBe(-1);
    started.app.unmount();
  });

  it('with an approval panel open, a press on child cell (5,3) is reported as exactly that cell', async () => {
    const { started, attachment } = await running();
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    ask(started);
    await started.untilShown('Permission requested: Write out.txt');
    await started.settled();
    started.oneWrite(press(childCell(started.frameNow(), 5, 3)));
    await started.until(() => inputsOf(attachment).length === 1, 'the report');
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`]);
    started.app.unmount();
  });

  it('under /inspect, a press on child cell (5,3) is reported as exactly that cell', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    await started.submit('/inspect');
    await started.untilShown('AGENT INSPECTOR');
    await started.settled();
    started.oneWrite(press(childCell(started.frameNow(), 5, 3)));
    await started.until(() => inputsOf(attachment).length === 1, 'the report');
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`]);
    started.app.unmount();
  });

  it('an approval arriving while focused and a click on its row in the same turn, before the panel is drawn: the click does not answer it; once drawn, a click does', async () => {
    const { started, attachment } = await running();
    await focusPane(started, attachment);
    ask(started);
    await started.untilShown('Reject once');
    await started.settled();
    const rows = started.frameNow().split('\n');
    const row = rows.findIndex((each) => each.includes('Reject once'));
    const at = { col: (rows[row] ?? '').indexOf('Reject once') + 2, row: row + 1 };
    started.backend.emit(runFrame({ type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1' }));
    await started.untilShown((shown) => !shown.includes('Reject once'));
    await started.settled();
    started.backend.emit(runFrame({ type: 'tool.call', callId: 'c2', providerCallId: 'c2', name: 'Write', kind: 'edit', title: 'Write out.txt', rawInput: { file_path: 'out.txt', content: 'x' } }));
    started.backend.emit(runFrame({ type: 'tool.permission.requested', approvalId: 'ap2', callId: 'c2', subjectDigest: 'd', reason: 'edits require approval', options: [ALLOW, REJECT], shown: { title: 'approval', input: {} } }));
    started.oneWrite(click(at));
    await started.settled();
    expect(started.backend.calls.filter((call) => call.startsWith('approve:'))).toEqual([]);
    await started.untilShown('Reject once');
    await started.settled();
    started.oneWrite(click(at));
    await started.until(() => started.backend.calls.some((call) => call.startsWith('approve:ap2')), 'answered once drawn');
    expect(started.backend.calls.filter((call) => call.startsWith('approve:'))).toEqual(['approve:ap2:o3']);
    started.app.unmount();
  });

  for (const [asked, bytes, expected] of [['asks', `${ESC}[?1004h`, [`${ESC}[I`]], ['does not ask', '', []]] as const) {
    it(`a terminal attached focused whose snapshot ${asked} for focus reports gets ${expected.length === 1 ? 'ESC [ I once the snapshot is applied' : 'nothing'}`, async () => {
      const started = await startWithLivePane();
      const first = await attachmentAt(started, 0);
      first.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
      await started.untilShown('Terminal ended (exit 0)');
      await started.settled();
      started.backend.terminal.answerOpen({ kind: 'opened', opened: { location: { terminalId: 't9', socket: '/run/t9.sock', version: '1.2.3' } } });
      started.app.stdin.write(TOGGLE);
      const attachment = await attachmentAt(started, 1);
      attachment.push(attachedFor(attachment));
      attachment.push({ op: 'snapshot' }, `${bytes}SNAPSHOT-FOCUS`);
      await started.untilShown('SNAPSHOT-FOCUS');
      await started.settled();
      expect(inputsOf(attachment)).toEqual(expected);
      started.app.unmount();
    });
  }
});

describe('the terminal pane: user input by encoding and clamped gestures (D14b, 4.2)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  for (const [encoding, extra, backToBottom] of [['SGR', `${ESC}[?1006h`, true], ['default', '', false]] as const) {
    it(`a ${encoding} mouse report ${backToBottom ? 'returns' : 'does not return'} a pane scrolled with Shift+PageUp to the bottom`, async () => {
      const { started, attachment } = await withHistory();
      await childWrites(started, attachment, `${ESC}[?1000h${extra}`, '');
      await focusPane(started, attachment);
      started.app.stdin.write(`${ESC}[5;2~`);
      await started.untilShown((frame) => firstChildRow(frame) === 'L032');
      started.oneWrite(press(childCell(started.frameNow(), 5, 3)));
      await started.until(() => inputsOf(attachment).length === 1, 'the report');
      await started.settled();
      expect(firstChildRow(started.frameNow())).toBe(backToBottom ? 'L046' : 'L032');
      started.app.unmount();
    });
  }

  it('a reported gesture dragged and released below the pane is reported at the last child row; the draft and the transcript are untouched', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1002h${ESC}[?1006h`, 'DRAG-ASKED');
    await started.step('draftzq', 'draftzq');
    const frame = started.frameNow();
    const below = { col: childCell(frame, 5, 3).col, row: borderRowOf(frame) + 1 + attachment.request.rows + 3 };
    started.oneWrite(`${press(childCell(frame, 5, 3))}${dragTo(below)}${release(below)}`);
    await started.until(() => inputsOf(attachment).length === 3, 'three reports');
    const last = attachment.request.rows;
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`, `${ESC}[<32;5;${last}M`, `${ESC}[<0;5;${last}m`]);
    await started.settled();
    expect(inputLineOf(started.frameNow(), 140)).toContain('draftzq');
    expect(started.frameNow().split('\n').slice(0, borderRowOf(frame))).toEqual(frame.split('\n').slice(0, borderRowOf(frame)));
    started.app.unmount();
  });
});

describe('a release is reported only for a press the pane took (xterm.js 5.5.0 Terminal.ts 773-797, 693-702)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('a press outside the pane dragged into the pane and released there: nothing is reported and nothing starts', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1002h${ESC}[?1006h`, 'DRAG-ASKED');
    const frame = started.frameNow();
    const outside = { col: childCell(frame, 5, 1).col, row: 3 };
    started.oneWrite(`${press(outside)}${dragTo(childCell(frame, 5, 3))}${dragTo(childCell(frame, 6, 3))}${release(childCell(frame, 6, 3))}`);
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('a press in the pane released outside it: the release is reported once', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'PRESS-ASKED');
    const frame = started.frameNow();
    started.oneWrite(`${press(childCell(frame, 5, 3))}${release({ col: childCell(frame, 5, 1).col, row: 3 })}`);
    await started.until(() => inputsOf(attachment).length === 2, 'press and release');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`, `${ESC}[<0;5;1m`]);
    started.app.unmount();
  });
});

describe('ctrl+x t refused by the mode or the size (row 13, D10, U4)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  it('in scrollback mode: the fullscreen text, nothing opened', async () => {
    const started = await startWithLivePane();
    await shownPane(started);
    await started.submit('/tui scrollback');
    await started.untilShown((frame) => borderRowOf(frame) === -1);
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.untilShown(TERMINAL_NEEDS_FULLSCREEN);
    expect(started.backend.terminal.opens).toEqual([]);
    started.app.unmount();
  });

  it('in screen-reader mode, also with scrollback: only the screen-reader text, nothing opened', async () => {
    const reader = { initial: { theme: 'auto', notify: 'off', screenReader: true, reducedMotion: false, screen: 'scrollback', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true, sidebar: false }, save: async () => undefined } as const;
    const started = await startAtRealTiming({ screen: { rows: 40, columns: 140, screen: 'scrollback' }, ready: 'Ask anything', extra: { tuiSettings: reader }, prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }) });
    await attachmentAt(started, 0);
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.untilShown(TERMINAL_NOT_IN_SCREEN_READER);
    await started.settled();
    expect(started.frameNow()).not.toContain(TERMINAL_NEEDS_FULLSCREEN);
    expect(started.backend.terminal.opens).toEqual([]);
    started.app.unmount();
  });

  it('at a window height where the pane does not fit: the too-small text, nothing opened', async () => {
    const rows = Array.from({ length: 40 }, (_, index) => 40 - index).find((height) => height >= MIN_ROWS && !paneFits(height));
    if (rows === undefined) throw new Error('no window height between MIN_ROWS and 40 leaves the pane out');
    const started = await startAtRealTiming({ screen: { rows, columns: 140 } });
    started.app.stdin.write(TOGGLE);
    await started.untilShown(TERMINAL_WINDOW_TOO_SMALL);
    expect(started.backend.terminal.opens).toEqual([]);
    started.app.unmount();
  });
});

const toolRow = async (started: Started): Promise<void> => {
  started.backend.emit(runFrame({ type: 'tool.call', callId: 'c9', providerCallId: 'c9', name: 'Bash', kind: 'execute', title: 'Bash printf toolrowzq', rawInput: { command: 'printf toolrowzq' } }));
  started.backend.emit(runFrame({ type: 'tool.completed', callId: 'c9', status: 'completed', output: Array.from({ length: 30 }, (_, index) => `toolout ${index}`).join('\n') }));
  await started.untilShown('toolout 29');
  await started.settled();
};

const transcriptRows = (frame: string): string[] => frame.split('\n').slice(0, borderRowOf(frame));

const transcriptWithSelectionAndToast = async (): Promise<{ started: Started; attachment: Awaited<ReturnType<typeof shownPane>> }> => {
  const started = await startWithLivePane({ extra: { copyOnSelect: true } });
  const attachment = await shownPane(started);
  await started.submit('long task');
  await started.until(() => started.backend.started.length === 1, 'the run started');
  started.backend.emit(runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: Array.from({ length: 60 }, (_, index) => `transcript-row-${index}`).join('\n\n') }));
  await started.untilShown('transcript-row-59');
  await started.settled();
  const scrolledFrom = started.frameNow();
  const left = childCell(scrolledFrom, 4, 1).col;
  started.oneWrite(wheelUp({ col: left, row: 5 }));
  await started.untilShown((frame) => transcriptRows(frame).join('\n') !== transcriptRows(scrolledFrom).join('\n'));
  await started.settled();
  started.oneWrite(`${press({ col: left, row: 3 })}${dragTo({ col: left + 10, row: 4 })}${release({ col: left + 10, row: 4 })}`);
  await started.untilShown('Copied');
  await started.settled();
  return { started, attachment };
};

const TRANSCRIPT_KEYS: readonly (readonly [string, string, readonly string[]])[] = [
  ['PageUp', `${ESC}[5~`, [`${ESC}[5~`]],
  ['PageDown', `${ESC}[6~`, [`${ESC}[6~`]],
  ['Home', `${ESC}[H`, [`${ESC}[H`]],
  ['End', `${ESC}[F`, [`${ESC}[F`]],
  ['Ctrl+Home', `${ESC}[1;5H`, [`${ESC}[1;5H`]],
  ['Esc', KITTY_ESCAPE, [ESC]],
  ['Ctrl+Shift+C', `${ESC}[99;6u`, []],
];

describe('the focused pane owns the keyboard: no claim between the chord and the typing path sees its keys (section 9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  for (const [name, bytes, sent] of TRANSCRIPT_KEYS) {
    it(`${name} while focused reaches the child encoded (${sent.length === 0 ? 'xterm.js sends nothing' : 'sent'}); the transcript's scroll, selection and toast do not change`, async () => {
      const { started, attachment } = await transcriptWithSelectionAndToast();
      started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
      await started.until(() => takes(attachment) === 1, 'focused');
      await started.settled();
      const before = transcriptRows(started.frameNow());
      const copied = copies(started).length;
      started.app.stdin.write(bytes);
      started.app.stdin.write('k');
      await started.until(() => inputsOf(attachment).at(-1) === 'k', 'the marker key');
      await started.settled();
      expect(inputsOf(attachment)).toEqual([...sent, 'k']);
      expect(transcriptRows(started.frameNow())).toEqual(before);
      expect(started.frameNow()).toContain('Copied');
      expect(copies(started)).toHaveLength(copied);
      started.app.stdin.write(`${CTRL_X}${CTRL_X}`);
      await started.until(() => inputsOf(attachment).at(-1) === CTRL_X, 'the chord');
      started.app.unmount();
    });
  }

  it('unfocused, PageUp scrolls the transcript, Ctrl+Shift+C copies its selection and Esc clears it, as before; nothing reaches the child', async () => {
    const { started, attachment } = await transcriptWithSelectionAndToast();
    const copied = copies(started).length;
    started.app.stdin.write(`${ESC}[99;6u`);
    await started.until(() => copies(started).length === copied + 1, 'copied again');
    const before = transcriptRows(started.frameNow());
    started.app.stdin.write(KEYS.escape);
    await started.settled();
    started.app.stdin.write(`${ESC}[99;6u`);
    await started.settled();
    expect(copies(started)).toHaveLength(copied + 1);
    started.app.stdin.write(`${ESC}[5~`);
    await started.untilShown((frame) => transcriptRows(frame).join('\n') !== before.join('\n'));
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });
});

describe('the pane pointer above every claim that takes all mouse events (section 9, row 18, U9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  const settingsOptions = (): FakePlanOptions => {
    const place = freshPlace();
    return { settingsPlace: { home: place.home, projectDir: place.project } };
  };

  it('under /config: a press in the pane focuses it, the wheel scrolls its history, a press outside the pane reaches the settings screen', async () => {
    const { started, attachment } = await withHistory({ options: settingsOptions() });
    await started.submit('/config');
    await started.untilShown('Settings   General   Advanced');
    await started.settled();
    started.oneWrite(wheelUp(childCell(started.frameNow(), 5, 5)));
    await started.untilShown((frame) => firstChildRow(frame) === 'L043');
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    await clickText(started, 'Advanced');
    await started.settled();
    expect(takes(attachment)).toBe(1);
    expect(started.frameNow()).toContain('Settings   General   Advanced');
    started.app.unmount();
  });

  it('under the tool viewer: a press in the pane focuses it, the wheel scrolls the pane and not the viewer, the wheel outside scrolls the viewer', async () => {
    const { started, attachment } = await withHistory();
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    await toolRow(started);
    started.app.stdin.write(KEYS.ctrlO);
    await started.untilShown((frame) => frame.includes('toolout 0') && !frame.includes('· Bash printf toolrowzq'));
    await started.settled();
    const viewer = transcriptRows(started.frameNow());
    started.oneWrite(wheelUp(childCell(started.frameNow(), 5, 5)));
    await started.untilShown((frame) => firstChildRow(frame) === 'L043');
    expect(transcriptRows(started.frameNow())).toEqual(viewer);
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    started.oneWrite(wheelDown({ col: childCell(started.frameNow(), 5, 5).col, row: 3 }));
    await started.untilShown((frame) => !frame.includes('toolout 0'));
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('under the tool viewer with a child that asked for the mouse, the wheel in the pane goes to the child', async () => {
    const started = await startWithLivePane();
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    await started.submit('long task');
    await started.until(() => started.backend.started.length === 1, 'the run started');
    await toolRow(started);
    started.app.stdin.write(KEYS.ctrlO);
    await started.untilShown('toolout 0');
    await started.settled();
    started.oneWrite(wheelUp(childCell(started.frameNow(), 5, 3)));
    await started.until(() => inputsOf(attachment).length === 1, 'the report');
    expect(inputsOf(attachment)).toEqual([`${ESC}[<64;5;3M`]);
    started.app.unmount();
  });
});

describe('leaving the pane gives the keys to the draft (rows 2 and 5)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  const LIST_CHOSEN = 'up or down: move · enter: open';

  const withChosenRow = async (): Promise<{ started: Started; attachment: Awaited<ReturnType<typeof shownPane>> }> => {
    const { started, attachment } = await running();
    started.backend.following().onChildStarted('reviewer', 'child-1', 0, 'scripted/scripted-model', undefined);
    started.app.stdin.write(`${CTRL_X}b`);
    await started.untilShown('reviewer · starting');
    await started.settled();
    started.app.stdin.write(KEYS.down);
    await started.untilShown(LIST_CHOSEN);
    await started.settled();
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    return { started, attachment };
  };

  it('with a row of the list of views chosen before, ctrl+x t back gives typed text to the draft and no row stays chosen', async () => {
    const { started, attachment } = await withChosenRow();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    expect(started.frameNow()).not.toContain(LIST_CHOSEN);
    await started.step('draftzq', 'draftzq');
    expect(inputLineOf(started.frameNow(), 140, 'fullscreen', false)).toContain('draftzq');
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('with a row of the list of views chosen before, the end of the terminal gives the keys to the draft', async () => {
    const { started, attachment } = await withChosenRow();
    attachment.push({ op: 'ended', reason: 'exit', code: 0, signal: null });
    await started.untilShown('Terminal ended (exit 0)');
    await started.settled();
    expect(started.frameNow()).not.toContain(LIST_CHOSEN);
    started.app.stdin.write(KEYS.down);
    await started.settled();
    expect(started.frameNow()).not.toContain('Subagent reviewer');
    started.app.unmount();
  });

  it('with a sidebar row focused before, ctrl+x t back leaves the sidebar row and gives typed text to the draft', async () => {
    const place = freshPlace();
    const started = await startWithLivePane({ options: { settingsPlace: { home: place.home, projectDir: place.project } } });
    const attachment = await shownPane(started);
    started.app.stdin.write(`${CTRL_X}s`);
    started.app.stdin.write(KEYS.down);
    started.app.stdin.write(KEYS.down);
    await started.settled();
    started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
    await started.until(() => takes(attachment) === 1, 'focused');
    await started.settled();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    started.app.stdin.write(KEYS.enter);
    await started.pause(300);
    expect(started.frameNow()).not.toContain('Search settings…');
    await started.step('draftzq', 'draftzq');
    expect(inputLineOf(started.frameNow(), 140)).toContain('draftzq');
    started.app.unmount();
  });
});

describe('the sidebar pointer stands above the pane pointer (section 10, U9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  const taskTitle = (index: number): string => `task ${String(index).padStart(2, '0')}`;
  const TASKS: FakeConversation[] = Array.from({ length: 40 }, (_, index) => ({
    session: { id: `sess-${String(index).padStart(2, '0')}`, createdAt: 10_000 - index },
    firstPrompt: taskTitle(index),
    runs: [{ id: `r-${index}`, frames: [runFrame({ type: 'user.message', text: taskTitle(index) }), runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: `answer ${String(index).padStart(2, '0')}` }), runFrame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' })] }],
  }));
  const OTHER = 'ollama/otherzq:1b';

  const withSidebar = async (extra: Partial<FakePlanOptions> = {}): Promise<{ started: Started; attachment: Awaited<ReturnType<typeof shownPane>> }> => {
    const place = freshPlace();
    const started = await startWithLivePane({ options: { settingsPlace: { home: place.home, projectDir: place.project }, conversations: TASKS, ...extra } as FakePlanOptions });
    const attachment = await shownPane(started);
    await started.untilShown((shown) => /more above\s/.test(shown) && /task \d\d/.test(shown));
    await started.settled();
    return { started, attachment };
  };

  const sidebarTaskInPaneRows = (frame: string): { col: number; row: number; title: string } => {
    const rows = frame.split('\n');
    const border = borderRowOf(frame);
    const left = paneLeftOf(frame);
    for (let row = border + 2; row <= border + 4; row += 1) {
      const sidebar = (rows[row] ?? '').slice(0, left);
      const title = sidebar.match(/task \d\d/)?.[0];
      if (title !== undefined) return { col: sidebar.indexOf(title) + 2, row: row + 1, title };
    }
    throw new Error('no sidebar session row inside the pane rows');
  };

  for (const asked of [true, false]) {
    it(`a wheel at a sidebar column over the Sessions section on a row of the pane scrolls the section and sends nothing to the pane or the child (child ${asked ? 'asking for the mouse' : 'not asking for the mouse; the pane view stays'})`, async () => {
      const { started, attachment } = await withSidebar();
      if (asked) await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
      else {
        await childWrites(started, attachment, lines(60), '');
        await started.untilShown((frame) => firstChildRow(frame) === 'L046');
      }
      const before = started.frameNow();
      const over = sidebarTaskInPaneRows(before);
      started.oneWrite(wheelUp(over));
      await started.untilShown((shown) => !(shown.split('\n')[over.row - 1] ?? '').includes(over.title));
      await started.settled();
      expect(inputsOf(attachment)).toEqual([]);
      expect(takes(attachment)).toBe(0);
      if (!asked) expect(firstChildRow(started.frameNow())).toBe('L046');
      started.app.unmount();
    });
  }

  it('a pane drag that passes over the sidebar keeps its move and release', async () => {
    const { started, attachment } = await withSidebar();
    await childWrites(started, attachment, `${ESC}[?1002h${ESC}[?1006h`, 'DRAG-ASKED');
    const frame = started.frameNow();
    const over = sidebarTaskInPaneRows(frame);
    started.oneWrite(`${press(childCell(frame, 5, 3))}${dragTo(over)}${release(over)}`);
    await started.until(() => inputsOf(attachment).length === 3, 'press, drag and release reported');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`, `${ESC}[<32;1;${over.row - borderRowOf(frame) - 1}M`, `${ESC}[<0;1;${over.row - borderRowOf(frame) - 1}m`]);
    expect(started.frameNow().split('\n')[over.row - 1]).toContain(over.title);
    started.app.unmount();
  });

  it('a press on a sidebar session inside the pane rows reaches the sidebar and opens that session; nothing reaches the pane or the child', async () => {
    const { started, attachment } = await withSidebar();
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    const over = sidebarTaskInPaneRows(started.frameNow());
    started.oneWrite(click(over));
    await started.untilShown(`answer ${over.title.slice(-2)}`);
    expect(inputsOf(attachment)).toEqual([]);
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('with a drop-up open, a left press at a sidebar column on a row of the pane closes the drop-up and reaches neither the pane nor the child', async () => {
    const { started, attachment } = await withSidebar({ session: { model: QWEN, effort: 'medium' }, models: [QWEN, OTHER], billing: { [QWEN]: 'local', [OTHER]: 'local' } } as Partial<FakePlanOptions>);
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    const frame = started.frameNow();
    const row = frame.split('\n').findIndex((line) => line.includes('◇ manual'));
    started.oneWrite(click({ col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 }));
    await started.untilShown('✓ Ollama');
    await started.settled();
    const over = sidebarTaskInPaneRows(started.frameNow());
    started.oneWrite(click({ col: 1, row: over.row }));
    await started.untilShown((shown) => !shown.includes('✓ Ollama'));
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(takes(attachment)).toBe(0);
    expect(started.frameNow()).not.toContain(`answer ${over.title.slice(-2)}`);
    started.app.unmount();
  });
});

describe('a drop-up keeps its rule beside the pane: a press anywhere closes it and does nothing else (section 9)', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  const OTHER = 'ollama/otherzq:1b';
  const DROP_OPTIONS: FakePlanOptions = { session: { model: QWEN, effort: 'medium' }, models: [QWEN, OTHER], billing: { [QWEN]: 'local', [OTHER]: 'local' }, reasoning: { [QWEN]: { control: 'reasoning_effort', lowest: 'low' } }, accounts: [account()], dismissed: { 'invite:chatgpt': 'x' } } as FakePlanOptions;
  const infoRow = (frame: string): number => frame.split('\n').findIndex((line) => line.includes('◇ manual'));

  const openModelDropUp = async (started: Started): Promise<void> => {
    const frame = started.frameNow();
    const row = infoRow(frame);
    started.oneWrite(click({ col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 }));
    await started.untilShown('✓ Ollama');
    started.oneWrite(click(at(started, '✓ Ollama')));
    await started.untilShown('otherzq');
    await started.settled();
  };

  const at = (started: Started, text: string): { col: number; row: number } => {
    const rows = started.frameNow().split('\n');
    const row = rows.findIndex((each) => each.includes(text));
    return { col: (rows[row] ?? '').indexOf(text) + 2, row: row + 1 };
  };

  it('a press on a drop-up item chooses it, as before', async () => {
    const started = await startWithLivePane({ options: DROP_OPTIONS });
    const attachment = await shownPane(started);
    await openModelDropUp(started);
    started.oneWrite(click(at(started, 'otherzq')));
    await started.untilShown((shown) => (shown.split('\n')[infoRow(shown)] ?? '').includes('otherzq'));
    await started.settled();
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('a tall model drop-up drawn over the pane rows: a press on its topmost item chooses it, as before', async () => {
    const started = await startWithLivePane({ options: tallOptions() });
    const attachment = await shownPane(started);
    const frame = started.frameNow();
    const row = infoRow(frame);
    started.oneWrite(click({ col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 }));
    await started.untilShown('✓ Ollama');
    started.oneWrite(click(at(started, '✓ Ollama')));
    await started.untilShown('manyzq');
    await started.settled();
    const rows = started.frameNow().split('\n');
    const top = rows.findIndex((each) => each.includes('manyzq'));
    const border = borderRowOf(started.frameNow());
    expect(top).toBeLessThanOrEqual(border + attachment.request.rows);
    const name = (rows[top] ?? '').match(/manyzq\d+/)?.[0] ?? 'none';
    started.oneWrite(click({ col: (rows[top] ?? '').indexOf(name) + 2, row: top + 1 }));
    await started.untilShown((shown) => (shown.split('\n')[infoRow(shown)] ?? '').includes(name));
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  const tallOptions = (): FakePlanOptions => {
    const many = Array.from({ length: 30 }, (_, index) => `ollama/manyzq${String(index).padStart(2, '0')}:1b`);
    return { ...DROP_OPTIONS, models: [QWEN, ...many], billing: Object.fromEntries([QWEN, ...many].map((model) => [model, 'local'])) } as FakePlanOptions;
  };

  const openTall = async (started: Started): Promise<number> => {
    const frame = started.frameNow();
    const row = infoRow(frame);
    started.oneWrite(click({ col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 }));
    await started.untilShown('✓ Ollama');
    started.oneWrite(click(at(started, '✓ Ollama')));
    await started.untilShown('manyzq');
    await started.settled();
    return started.frameNow().split('\n').findIndex((each) => each.includes('manyzq'));
  };

  it('the wheel over a drop-up drawn over the pane rows scrolls the drop-up and sends nothing to the pane or the child', async () => {
    const { started, attachment } = await withHistory({ options: tallOptions() });
    await childWrites(started, attachment, `${ESC}[?1049h${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    const top = await openTall(started);
    const border = borderRowOf(started.frameNow());
    expect(top).toBeLessThanOrEqual(border + attachment.request.rows);
    const before = started.frameNow();
    const col = (before.split('\n')[top] ?? '').indexOf('manyzq') + 2;
    started.oneWrite(wheelUp({ col, row: top + 1 }));
    await started.untilShown((frame) => frame !== before && frame.includes('manyzq25'));
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('a child that asked for the mouse gets no report while a drop-up is open; the press in the pane closes the drop-up, and its release over the pane reaches the child neither', async () => {
    const started = await startWithLivePane({ options: DROP_OPTIONS });
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1003h${ESC}[?1006h`, 'MOUSE-ASKED');
    await openModelDropUp(started);
    const cell = childCell(started.frameNow(), 4, 4);
    started.oneWrite(`${hover(cell)}${wheelUp(cell)}${press(cell)}`);
    await started.untilShown((shown) => !shown.includes('otherzq'));
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    expect(takes(attachment)).toBe(0);
    started.oneWrite(release(cell));
    await started.settled();
    expect(inputsOf(attachment)).toEqual([]);
    started.app.unmount();
  });

  it('a gesture begun in the pane ends with its release wherever it falls: a release on the model control belongs to the gesture and opens no drop-up; a click on the control then opens it', async () => {
    const started = await startWithLivePane({ options: DROP_OPTIONS });
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1002h${ESC}[?1006h`, 'MOUSE-ASKED');
    const frame = started.frameNow();
    const row = infoRow(frame);
    const control = { col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 };
    started.oneWrite(`${press(childCell(frame, 5, 3))}${release(control)}`);
    await started.until(() => inputsOf(attachment).length === 2, 'press and release reported');
    await started.settled();
    expect(started.frameNow()).not.toContain('✓ Ollama');
    started.oneWrite(click(control));
    await started.untilShown('✓ Ollama');
    expect(inputsOf(attachment)).toHaveLength(2);
    started.app.unmount();
  });

  it('a drop-up that opens while the pane holds a press: the release still reaches the child once and the gesture is over', async () => {
    const started = await startWithLivePane({ options: DROP_OPTIONS });
    const attachment = await shownPane(started);
    await childWrites(started, attachment, `${ESC}[?1000h${ESC}[?1006h`, 'MOUSE-ASKED');
    const frame = started.frameNow();
    const row = infoRow(frame);
    const control = { col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 };
    const cell = childCell(frame, 5, 3);
    started.oneWrite(`${click(control)}${press(cell)}`);
    await started.untilShown('✓ Ollama');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`]);
    started.oneWrite(release(cell));
    await started.until(() => inputsOf(attachment).length === 2, 'the release reported');
    await started.settled();
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`, `${ESC}[<0;5;3m`]);
    const outside = { col: childCell(frame, 5, 1).col, row: 3 };
    started.oneWrite(click(outside));
    await started.untilShown((shown) => !shown.includes('✓ Ollama'));
    await started.settled();
    started.oneWrite(click(outside));
    await started.settled();
    expect(inputsOf(attachment)).toEqual([`${ESC}[<0;5;3M`, `${ESC}[<0;5;3m`]);
    started.app.unmount();
  });

  it('a model drop-up that opens after its availability read while the pane is focused takes no key: typed keys reach the child and the pointer chooses in it', async () => {
    const started = await startWithLivePane({ options: DROP_OPTIONS });
    const attachment = await shownPane(started);
    await focusPane(started, attachment);
    const frame = started.frameNow();
    const row = infoRow(frame);
    started.oneWrite(click({ col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 }));
    await started.untilShown('✓ Ollama');
    await started.settled();
    expect(takes(attachment)).toBe(1);
    started.app.stdin.write('j');
    await started.until(() => inputsOf(attachment).includes('j'), 'the key reaches the child');
    await started.settled();
    expect(started.frameNow()).toContain('✓ Ollama');
    started.oneWrite(click(at(started, '✓ Ollama')));
    await started.untilShown('otherzq');
    started.oneWrite(click(at(started, 'otherzq')));
    await started.untilShown((shown) => (shown.split('\n')[infoRow(shown)] ?? '').includes('otherzq'));
    await started.settled();
    expect(inputsOf(attachment)).toEqual(['j']);
    started.app.unmount();
  });

  it('a press on the info-row model control again closes the drop-up, as before', async () => {
    const started = await startWithLivePane({ options: DROP_OPTIONS });
    await shownPane(started);
    await openModelDropUp(started);
    const frame = started.frameNow();
    const row = infoRow(frame);
    started.oneWrite(click({ col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 }));
    await started.untilShown((shown) => !shown.includes('otherzq'));
    started.app.unmount();
  });

  for (const [place, target] of [['the input rows', 'Ask anything'], ['the transcript', 'transcript-top']] as const) {
    it(`a press in ${place} closes the drop-up, as before`, async () => {
      const started = await startWithLivePane({ options: DROP_OPTIONS });
      await shownPane(started);
      const point = place === 'the transcript' ? { col: childCell(started.frameNow(), 4, 1).col, row: 3 } : at(started, target);
      await openModelDropUp(started);
      started.oneWrite(click(point));
      await started.untilShown((shown) => !shown.includes('otherzq'));
      started.app.unmount();
    });
  }

  it('with an approval panel open, a press outside the drop-up and the panel leaves the drop-up open, as before (the panel guard)', async () => {
    const { started, attachment } = await running(DROP_OPTIONS);
    await openModelDropUp(started);
    ask(started);
    await started.untilShown('Permission requested: Write out.txt');
    await started.settled();
    const shown = started.frameNow().includes('otherzq');
    started.oneWrite(click({ col: childCell(started.frameNow(), 4, 1).col, row: 2 }));
    await started.settled();
    expect(started.frameNow().includes('otherzq')).toBe(shown);
    expect(takes(attachment)).toBe(0);
    started.app.unmount();
  });

  it('with the list of views drawn, a press on its row closes the drop-up and opens no view, as before (input-caret stands above agent-list)', async () => {
    const { started } = await running(DROP_OPTIONS);
    started.backend.following().onChildStarted('reviewer', 'child-1', 0, 'scripted/scripted-model', undefined);
    started.app.stdin.write(`${CTRL_X}b`);
    await started.untilShown('reviewer · starting');
    await started.settled();
    await openModelDropUp(started);
    started.oneWrite(click(at(started, 'reviewer · starting')));
    await started.untilShown((shown) => !shown.includes('otherzq'));
    await started.settled();
    expect(started.frameNow()).not.toContain('Subagent reviewer');
    started.app.unmount();
  });

  for (const [name, label, item] of [['model', 'qwen3.8:27b', '✓ Ollama'], ['effort', 'medium', 'high'], ['mode', 'manual', 'acceptEdits']] as const) {
    it(`with the ${name} drop-up open, a press inside the pane closes it and does not focus the pane; the next press focuses it`, async () => {
      const started = await startWithLivePane({ options: DROP_OPTIONS });
      const attachment = await shownPane(started);
      const frame = started.frameNow();
      const row = infoRow(frame);
      const col = (frame.split('\n')[row] ?? '').lastIndexOf(label);
      started.oneWrite(click({ col: col + 2, row: row + 1 }));
      await started.untilShown(item);
      await started.settled();
      started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
      await started.untilShown((shown) => !shown.includes(item));
      await started.settled();
      expect(takes(attachment)).toBe(0);
      started.oneWrite(click(childCell(started.frameNow(), 4, 4)));
      await started.until(() => takes(attachment) === 1, 'focused by the next press');
      started.app.unmount();
    });
  }
});

describe('review findings: no focus report on a re-attach; a gesture lives only with its drawn pane', { timeout: TUI_TEST_TIMEOUT_MS }, () => {
  for (const [name, end] of [['too-slow', 'too-slow'], ['a silent close', 'closed']] as const) {
    it(`a focused pane whose child set ?1004h, re-attached after ${name}: the child receives no second ESC [ I`, async () => {
      const started = await startWithLivePane();
      const first = await shownPane(started);
      await childWrites(started, first, `${ESC}[?1004h`, 'FOCUS-ASKED');
      await focusPane(started, first);
      expect(inputsOf(first)).toEqual([`${ESC}[I`]);
      if (end === 'too-slow') first.push({ op: 'ended', reason: 'too-slow' });
      else first.closeConnection();
      const second = await attachmentAt(started, 1);
      second.push(attachedFor(second));
      second.push({ op: 'snapshot' }, `${ESC}[?1004hREATTACHED-ZQ`);
      await started.untilShown('REATTACHED-ZQ');
      await started.settled();
      expect(inputsOf(second)).toEqual([]);
      started.app.unmount();
    });
  }

  const dragging = async (): Promise<{ started: Started; attachment: Awaited<ReturnType<typeof shownPane>>; frame: string }> => {
    const started = await startWithLivePane({ extra: { copyOnSelect: true } });
    const attachment = await shownPane(started, 'alpha beta gamma');
    const frame = started.frameNow();
    started.oneWrite(`${press(childCell(frame, 1, 1))}${dragTo(childCell(frame, 5, 1))}`);
    await started.settled();
    return { started, attachment, frame };
  };

  it('a drag in progress when the window shrinks below the pane\'s size: later moves and the release copy nothing, no toast; drawn again, a new press starts a new gesture', async () => {
    const { started, frame } = await dragging();
    started.terminal.resize(140, 12);
    await started.untilShown((shown) => borderRowOf(shown) === -1);
    await started.settled();
    started.oneWrite(`${dragTo(childCell(frame, 10, 1))}${release(childCell(frame, 10, 1))}`);
    await started.settled();
    expect(copies(started)).toEqual([]);
    expect(started.frameNow()).not.toContain('Copied');
    started.terminal.resize(140, 40);
    await started.untilShown((shown) => borderRowOf(shown) > 0);
    await started.settled();
    const again = started.frameNow();
    started.oneWrite(`${press(childCell(again, 1, 1))}${dragTo(childCell(again, 5, 1))}${release(childCell(again, 5, 1))}`);
    await started.until(() => copies(started).length === 1, 'the new gesture copies');
    expect(copies(started)).toEqual(['alpha']);
    started.app.unmount();
  });

  it('a press held while the pane is re-attached and a drop-up opens: the held gesture is over, and a move without a button in the pane reaches no child', async () => {
    const OTHER = 'ollama/otherzq:1b';
    const started = await startWithLivePane({ options: { session: { model: QWEN, effort: 'medium' }, models: [QWEN, OTHER], billing: { [QWEN]: 'local', [OTHER]: 'local' }, accounts: [account()], dismissed: { 'invite:chatgpt': 'x' } } as FakePlanOptions });
    const first = await shownPane(started);
    await childWrites(started, first, `${ESC}[?1003h${ESC}[?1006h`, 'MOTION-ASKED');
    const frame = started.frameNow();
    const row = frame.split('\n').findIndex((line) => line.includes('◇ manual'));
    const control = { col: (frame.split('\n')[row] ?? '').lastIndexOf('qwen3.8:27b') + 2, row: row + 1 };
    started.oneWrite(`${click(control)}${press(childCell(frame, 5, 3))}`);
    await started.untilShown('✓ Ollama');
    await started.settled();
    expect(inputsOf(first).filter((input) => input.endsWith('M') || input.endsWith('m'))).toContain(`${ESC}[<0;5;3M`);
    first.push({ op: 'ended', reason: 'too-slow' });
    const second = await attachmentAt(started, 1);
    second.push(attachedFor(second));
    second.push({ op: 'snapshot' }, `${ESC}[?1003h${ESC}[?1006hREATTACHED-ZQ`);
    await started.untilShown('REATTACHED-ZQ');
    await started.settled();
    expect(started.frameNow()).toContain('✓ Ollama');
    const cell = childCell(started.frameNow(), 6, 3);
    started.oneWrite(hover(cell));
    await started.settled();
    started.oneWrite(release(cell));
    await started.settled();
    expect(inputsOf(second)).toEqual([]);
    started.app.unmount();
  });

  it('a drag in progress when the screen mode hides the pane: later moves and the release copy nothing, no toast', async () => {
    const { started, frame } = await dragging();
    started.app.stdin.write(TOGGLE);
    await started.settled();
    await started.submit('/tui scrollback');
    await started.untilShown((shown) => borderRowOf(shown) === -1);
    await started.settled();
    started.oneWrite(`${dragTo(childCell(frame, 10, 1))}${release(childCell(frame, 10, 1))}`);
    await started.settled();
    expect(copies(started)).toEqual([]);
    expect(started.frameNow()).not.toContain('Copied');
    started.app.unmount();
  });
});

