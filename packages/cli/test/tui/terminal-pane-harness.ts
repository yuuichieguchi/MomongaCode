import type { AttachmentMessage } from '@momonga/terminal';
import type { FakePlanOptions } from '../fake-plan-gateway.tsx';
import { terminalLocation } from '../fake-terminal-pane.ts';
import type { FakeTerminalAttachment } from '../fake-terminal-pane.ts';
import { startAtRealTiming } from './keys-shown-screen.tsx';
import type { AtRealTiming, StartGiven } from './keys-shown-screen.tsx';

export const PANE_ROWS_WINDOW = 40;
export const PANE_COLUMNS_WINDOW = 140;
export const PANE_TITLE = 'pane-title-zq';
export const ESC = '\u001b';
export const CTRL_X = '\u0018';
export const TOGGLE = `${CTRL_X}t`;
export const KITTY_ESCAPE = `${ESC}[27u`;

export const attachedFor = (attachment: FakeTerminalAttachment, over: Partial<Extract<AttachmentMessage, { op: 'attached' }>> = {}): AttachmentMessage => ({
  op: 'attached',
  cols: attachment.request.cols,
  rows: attachment.request.rows,
  controller: true,
  title: PANE_TITLE,
  mouseEncoding: 'x10',
  cursorVisible: true,
  ...over,
});

export const startWithLivePane = async (given: { options?: FakePlanOptions; extra?: StartGiven['extra']; ready?: StartGiven['ready']; rows?: number; columns?: number } = {}): Promise<AtRealTiming> =>
  startAtRealTiming({
    ...(given.options === undefined ? {} : { options: given.options }),
    ...(given.ready === undefined ? {} : { ready: given.ready }),
    ...(given.extra === undefined ? {} : { extra: given.extra }),
    screen: { rows: given.rows ?? PANE_ROWS_WINDOW, columns: given.columns ?? PANE_COLUMNS_WINDOW },
    prepare: (backend) => backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }),
  });

export const attachmentAt = async (started: AtRealTiming, index: number): Promise<FakeTerminalAttachment> => {
  await started.until(() => started.backend.terminal.attachments.length > index, `attachment ${index}`);
  return started.backend.terminal.attachment(index);
};

export const shownPane = async (started: AtRealTiming, text = 'PANE-HELLO'): Promise<FakeTerminalAttachment> => {
  const attachment = await attachmentAt(started, 0);
  attachment.push(attachedFor(attachment));
  attachment.push({ op: 'output' }, text);
  await started.untilShown(text);
  await started.settled();
  return attachment;
};

export const childWrites = async (started: AtRealTiming, attachment: FakeTerminalAttachment, bytes: string, shown: string): Promise<void> => {
  attachment.push({ op: 'output' }, `${bytes}${shown}`);
  await started.untilShown(shown);
  await started.settled();
};

export const takes = (attachment: FakeTerminalAttachment): number => attachment.sent.filter((each) => each.op === 'take').length;

export const focusPane = async (started: AtRealTiming, attachment: FakeTerminalAttachment): Promise<void> => {
  const before = takes(attachment);
  started.app.stdin.write(TOGGLE);
  await started.until(() => takes(attachment) > before, 'the pane takes control');
  await started.settled();
};

export const inputsOf = (attachment: FakeTerminalAttachment): string[] => attachment.sent.flatMap((each) => (each.op === 'input' ? [new TextDecoder().decode(each.bytes)] : []));

export const borderRowOf = (frame: string): number => frame.split('\n').findIndex((line) => line.includes(`─ ${PANE_TITLE} ─`));

export const paneLeftOf = (frame: string): number => (frame.split('\n')[borderRowOf(frame)] ?? '').indexOf('─');

export type ScreenCell = { col: number; row: number };

export const childCell = (frame: string, col: number, row: number): ScreenCell => ({ col: paneLeftOf(frame) + col, row: borderRowOf(frame) + 1 + row });

export const borderCell = (frame: string): ScreenCell => ({ col: paneLeftOf(frame) + 1, row: borderRowOf(frame) + 1 });

export const sgr = (code: number, at: ScreenCell, final: 'M' | 'm' = 'M'): string => `${ESC}[<${code};${at.col};${at.row}${final}`;

export const press = (at: ScreenCell): string => sgr(0, at);
export const release = (at: ScreenCell): string => sgr(0, at, 'm');
export const dragTo = (at: ScreenCell): string => sgr(32, at);
export const hover = (at: ScreenCell): string => sgr(35, at);
export const wheelUp = (at: ScreenCell): string => sgr(64, at);
export const wheelDown = (at: ScreenCell): string => sgr(65, at);
export const click = (at: ScreenCell): string => `${press(at)}${release(at)}`;
