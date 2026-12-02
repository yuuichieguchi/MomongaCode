import { useCallback, useInsertionEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { Box } from 'ink';
import { render } from 'ink-testing-library';
import { afterMicrotasks, pollUntil } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import { TERMINAL_SCROLLBACK_LINES } from '@momonga/terminal';
import { emptyEditor } from '../../src/tui/editor.ts';
import { CardText } from '../../src/tui/screen/input-box.tsx';
import { PANE_BORDER_ROWS, paneFits, paneRowsOf } from '../../src/tui/screen/layout.ts';
import { PaneCursor, TerminalPaneRegion } from '../../src/tui/screen/terminal-pane.tsx';
import { useTerminalPane } from '../../src/tui/screen/use-terminal-pane.ts';
import type { TerminalPaneHost, TerminalPaneView } from '../../src/tui/screen/use-terminal-pane.ts';
import { PASTE_MAX_BYTES } from '../../src/tui/terminal/constants.ts';
import { fakeTerminalPane, terminalLocation } from '../fake-terminal-pane.ts';
import type { FakeTerminalAttachment, FakeTerminalPane } from '../fake-terminal-pane.ts';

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

const ROWS = 30;
const COLUMNS = 50;
const PANE_TOP = 4;
const LEFT = 3;
const CARD_TOP = 25;
const CARD = { x: 2, y: CARD_TOP };

type Given = { rows: number; tooSmall: boolean };

function Harness({ host, given, exposed }: { host: Omit<TerminalPaneHost, 'rows' | 'tooSmall'>; given: Given; exposed: RefObject<TerminalPaneView | undefined> }) {
  const pane = useTerminalPane({ ...host, rows: given.rows, tooSmall: given.tooSmall });
  exposed.current = pane;
  const at = pane.cursorAt(PANE_TOP, LEFT);
  return (
    <Box flexDirection="column">
      {pane.region > 0 ? <TerminalPaneRegion border={pane.border} lines={pane.lines()} /> : null}
      <CardText editor={emptyEditor()} columns={COLUMNS} left={0} top={CARD_TOP} rows={1} mark="" caret={!pane.focused()} />
      {at === undefined ? null : <PaneCursor at={at} />}
    </Box>
  );
}

const harness = async (indicator: string | undefined = undefined) => {
  const terminal: FakeTerminalPane = fakeTerminalPane(() => Promise.resolve());
  terminal.answerLookup('s1', { kind: 'live', location: terminalLocation('t1') });
  const notes: string[] = [];
  const errors: unknown[] = [];
  const exposed: RefObject<TerminalPaneView | undefined> = { current: undefined };
  const host = { backend: { terminal }, sessionId: () => 's1', fullscreen: true, screenReader: false, columns: COLUMNS, note: (text: string) => void notes.push(text), unprotectedWarning: (reason: string) => void notes.push(reason), reportError: (error: unknown) => void errors.push(error), indicator, focusInput: () => undefined };
  const app = render(<Harness host={host} given={{ rows: ROWS, tooSmall: false }} exposed={exposed} />);
  const view = (): TerminalPaneView => {
    if (exposed.current === undefined) throw new Error('the harness has not rendered');
    return exposed.current;
  };
  const until = (holds: () => boolean, description: string): Promise<void> =>
    pollUntil(async () => {
      await afterMicrotasks();
      return holds();
    }, { description, boundMs: 5_000 });
  view().sessionShown('s1', false);
  await until(() => terminal.attachments.length === 1, 'the attachment');
  const attachment = await terminal.attachment(0);
  attachment.push({ op: 'attached', cols: COLUMNS, rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS, controller: true, title: 'sh', mouseEncoding: 'x10', cursorVisible: true });
  const write = async (text: string): Promise<void> => {
    attachment.push({ op: 'output' }, text);
    await view().emulator()?.settled();
    await until(() => true, 'a turn');
  };
  const rerender = (given: Given): void => app.rerender(<Harness host={host} given={given} exposed={exposed} />);
  await until(() => view().region > 0, 'the pane is shown');
  return { app, view, attachment, write, until, notes, errors, rerender };
};

const childCell = (col: number, row: number) => ({ x: LEFT + col, y: PANE_TOP + PANE_BORDER_ROWS + row });

describe('the terminal pane hook: focus and the cursor (D3, D4, D13)', () => {
  it('an unfocused pane draws no child cursor; the caret stays in the input', async () => {
    const { app, view, write } = await harness();
    await write('ab');
    expect(view().focused()).toBe(false);
    expect(caret.latest).toEqual(CARD);
    app.unmount();
  });

  it('focusing takes control; the one cursor is on the child cell and the input caret is hidden; unfocusing gives it back', async () => {
    const { app, view, write, attachment, until } = await harness();
    await write('abc\r\nde');
    view().focus();
    await until(() => caret.latest?.y === childCell(2, 1).y, 'the cursor on the child cell');
    expect(attachment.sent).toEqual([{ op: 'take', cols: COLUMNS, rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS }]);
    expect(caret.latest).toEqual(childCell(2, 1));
    view().unfocus();
    await until(() => caret.latest?.y === CARD.y, 'the caret back in the input');
    expect(caret.latest).toEqual(CARD);
    app.unmount();
  });

  it('a child that hides its cursor shows none while focused', async () => {
    const { app, view, write, until } = await harness();
    view().focus();
    await write('x\u001b[?25l');
    await until(() => caret.latest === undefined, 'no cursor');
    await write('\u001b[?25h');
    await until(() => caret.latest !== undefined, 'the cursor again');
    expect(caret.latest).toEqual(childCell(1, 0));
    app.unmount();
  });

  it('a cursor outside the visible rows of a pane scrolled into history is hidden', async () => {
    const { app, view, write, until } = await harness();
    await write(Array.from({ length: 60 }, (_, index) => `L${index}`).join('\r\n'));
    view().focus();
    view().scrollTo({ viewTop: 0 });
    await until(() => caret.latest === undefined, 'no cursor while scrolled');
    expect(view().lines()[0]?.map((run) => run.text).join('')).toContain('L0');
    app.unmount();
  });

  it('control naming another viewer returns focus to the input, no text', async () => {
    const { app, view, attachment, until, notes } = await harness();
    view().focus();
    await until(() => view().focused(), 'focused');
    attachment.push({ op: 'control', controller: false });
    await until(() => !view().focused() && caret.latest?.y === CARD.y, 'focus back in the input');
    expect(notes).toEqual([]);
    view().focus();
    expect(attachment.sent.at(-1)).toEqual({ op: 'take', cols: COLUMNS, rows: paneRowsOf(ROWS) - PANE_BORDER_ROWS });
    app.unmount();
  });

  it('a focused pane that stops fitting is hidden and focus returns to the input; it returns unfocused', async () => {
    let small = 7;
    while (paneFits(small)) small += 1;
    const { app, view, until, rerender } = await harness();
    view().focus();
    await until(() => view().focused(), 'focused');
    rerender({ rows: small, tooSmall: false });
    await until(() => view().region === 0 && !view().focused(), 'hidden, unfocused');
    rerender({ rows: ROWS, tooSmall: false });
    await until(() => view().region > 0, 'shown again');
    expect(view().focused()).toBe(false);
    rerender({ rows: ROWS, tooSmall: true });
    await until(() => view().region === 0, 'hidden while too small');
    app.unmount();
  });
});

describe('the terminal pane hook: history trim and the one send rule', () => {
  it('a trim of the history keeps the scrolled view on the same lines and moves the selection with it (afterTrim, selectionAfterTrim)', async () => {
    const { app, view, write } = await harness();
    const childRows = paneRowsOf(ROWS) - PANE_BORDER_ROWS;
    await write(Array.from({ length: TERMINAL_SCROLLBACK_LINES + childRows }, (_, index) => `R${index}`).join('\r\n'));
    view().scrollTo({ viewTop: 10 });
    view().select({ anchor: { line: 10, col: 0 }, head: { line: 11, col: 2 } });
    const before = view().lines()[0]?.map((run) => run.text).join('');
    expect(before).toContain('R10');
    await write('\r\nT1\r\nT2\r\nT3');
    expect(view().lines()[0]?.map((run) => run.text).join('')).toBe(before);
    expect(view().selection()).toEqual({ anchor: { line: 7, col: 0 }, head: { line: 8, col: 2 } });
    view().select({ anchor: { line: 0, col: 0 }, head: { line: 1, col: 0 } });
    await write('\r\nU1\r\nU2\r\nU3');
    expect(view().selection()).toBeUndefined();
    app.unmount();
  });

  it('D1: a write is sent when nothing is unsent or it fits under the paste cap, else discarded whole', async () => {
    const { app, view, attachment } = await harness();
    const sentInputs = (given: FakeTerminalAttachment): number => given.sent.filter((each) => each.op === 'input').length;
    view().send(new Uint8Array(PASTE_MAX_BYTES + 12));
    expect(sentInputs(attachment)).toBe(1);
    attachment.unsent = PASTE_MAX_BYTES - 1;
    view().send(new Uint8Array(2));
    expect(sentInputs(attachment)).toBe(1);
    view().send(new Uint8Array(1));
    expect(sentInputs(attachment)).toBe(2);
    app.unmount();
  });
});

describe('the terminal pane hook: focus reports and the approval indicator (D18, D7)', () => {
  const ESC = '\u001b';
  const inputsOf = (attachment: FakeTerminalAttachment): string[] => attachment.sent.flatMap((each) => (each.op === 'input' ? [new TextDecoder().decode(each.bytes)] : []));

  it('a child that asked for focus reports gets ESC [ I when the pane gains focus and ESC [ O when it loses it, after the take', async () => {
    const { view, attachment, write, app } = await harness();
    await write(`${ESC}[?1004hFOCUS-ASKED`);
    view().focus();
    expect(attachment.sent[0]).toMatchObject({ op: 'take' });
    expect(inputsOf(attachment)).toEqual([`${ESC}[I`]);
    view().unfocus();
    expect(inputsOf(attachment)).toEqual([`${ESC}[I`, `${ESC}[O`]);
    app.unmount();
  });

  it('a child that did not ask gets no focus report', async () => {
    const { view, attachment, write, app } = await harness();
    await write('NOT-ASKED');
    view().focus();
    view().unfocus();
    expect(inputsOf(attachment)).toEqual([]);
    app.unmount();
  });

  it('a child that turned the reports off again gets none', async () => {
    const { view, attachment, write, app } = await harness();
    await write(`${ESC}[?1004h${ESC}[?1004lOFF-AGAIN`);
    view().focus();
    expect(inputsOf(attachment)).toEqual([]);
    app.unmount();
  });

  it('the indicator the host gives is on the border only while the pane is focused', async () => {
    const { view, app, until } = await harness('Approval waiting · ctrl+x t');
    expect(view().border.right).not.toContain('Approval waiting');
    view().focus();
    await until(() => view().border.right.includes('Approval waiting · ctrl+x t'), 'the indicator on the border');
    view().unfocus();
    await until(() => !view().border.right.includes('Approval waiting'), 'the indicator gone');
    app.unmount();
  });
});

