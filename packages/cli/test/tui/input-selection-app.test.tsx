import { stripVTControlCharacters } from 'node:util';
import { render } from 'ink-testing-library';
import { describe, expect, it, vi } from 'vitest';
import { ASK_USER_QUESTION_TOOL_NAME, USER_QUESTION_SERVER, userQuestionSchemaOf } from '@momonga/protocol';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { emptyEditor, insertText, selectAll, selectRange } from '../../src/tui/editor.ts';
import type { EditorState } from '../../src/tui/editor.ts';
import { createKeyTable, keysForStyle } from '../../src/tui/keys/table.ts';
import { fixedKeyBindings } from '../../src/tui/keys/store.ts';
import { CardText, EditorView, inputDragOffsetAt, inputOffsetAt } from '../../src/tui/screen/input-box.tsx';
import type { KeyName, TerminalEvent } from '../../src/tui/terminal/events.ts';
import { systemTiming } from '@momonga/foundation';
import { App } from '../../src/tui/app.tsx';
import { useCheckRow } from '../../src/tui/project-check.ts';
import { fakeBackend, runView } from '../fake-backend.ts';
import { fakeScreenTerminal } from './screen-fakes.ts';
import { startPlan, submitLine } from '../fake-plan-gateway.tsx';
import { KEYS, renderObservable, settleAtOnce, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start } from '../tui-harness.tsx';
import { freshPlace } from './settings-harness.tsx';
import { startAtRealTiming } from './keys-shown-screen.tsx';
import { API_LIST, CONNECT, NO_ACCOUNT, toRow } from './keys-shown-screen-cases.tsx';

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const plain = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const named = (name: KeyName, mods: Partial<typeof plain> = {}): TerminalEvent => ({ type: 'key', name, ...plain, ...mods });
const typed = (text: string, mods: Partial<typeof plain> = {}): TerminalEvent => ({ type: 'key', text, ...plain, ...mods });
const mouse = (kind: 'press' | 'release' | 'move', col: number, row: number): TerminalEvent => ({ type: 'mouse', kind, button: 'left', col, row, ...plain });
const pasted = (text: string): TerminalEvent => ({ type: 'paste', text, overflow: false });

const SIZE = { columns: 80, rows: 14 };
const READY = '◇ manual';
const PASTE_LABEL = 'On a remote machine? Paste the redirect URL here';
const IDLE = /^(?![\s\S]*esc to cancel)(?![\s\S]*enter: steer)[\s\S]*◇ manual/;

const standardKeys = fixedKeyBindings(createKeyTable(keysForStyle('standard'), 'standard'));

const linesOf = (app: Instance): string[] => stripVTControlCharacters(app.lastFrame() ?? '').split('\n');

const rowOf = (app: Instance, needle: string): number => {
  const index = linesOf(app).findIndex((line) => line.includes(needle));
  if (index < 0) throw new Error(`no row with ${needle} in:\n${linesOf(app).join('\n')}`);
  return index + 1;
};

const colOf = (app: Instance, needle: string, index = 0): number => (linesOf(app)[rowOf(app, needle) - 1] ?? '').indexOf(needle) + 1 + index;

const copies = (backend: { calls: string[] }): string[] => backend.calls.filter((call) => call.startsWith('copy:'));

const typing = async (app: Instance, terminal: { emit(event: TerminalEvent): boolean }, text: string): Promise<void> => {
  terminal.emit(typed(text));
  await untilFrame(app, text);
};

const startReady = async (extra: Parameters<typeof start>[1] = {}, options: Parameters<typeof start>[0] = {}) => {
  const started = await start(options, extra, SIZE);
  await untilFrame(started.app, READY);
  return started;
};

const startAnswered = async (text: string, extra: Parameters<typeof start>[1] = {}) => {
  const started = await startReady(extra);
  await runStarted(started.backend, started.app, 'go');
  started.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text }));
  started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  started.backend.finish(runView());
  await untilFrame(started.app, IDLE);
  return started;
};

const editorWith = (text: string, cursor = text.length): EditorState => ({ ...emptyEditor(), text, cursor });

const STYLE_SEQUENCE = /\u001b\[[0-9;]*m/g;

describe('the selection drawn in the input box', () => {
  it('draws the selected text in a style of its own and the same text without the style', () => {
    const base = editorWith('hello world');
    const marked = selectRange(base, 6, 11);
    const before = render(<CardText editor={base} columns={60} left={0} rows={undefined} top={0} mark="" />);
    const after = render(<CardText editor={marked} columns={60} left={0} rows={undefined} top={0} mark="" />);
    expect(after.lastFrame()).not.toBe(before.lastFrame());
    expect((after.lastFrame() ?? '').replaceAll(STYLE_SEQUENCE, '')).toBe((before.lastFrame() ?? '').replaceAll(STYLE_SEQUENCE, ''));
    before.unmount();
    after.unmount();
  });

  it('draws a selection across lines and a blank line inside it', () => {
    const marked = selectAll(editorWith('ab\n\ncd'));
    const { lastFrame, unmount } = render(<CardText editor={marked} columns={60} left={0} rows={undefined} top={0} mark="" />);
    const drawn = lastFrame() ?? '';
    expect(drawn.replaceAll(STYLE_SEQUENCE, '')).toBe('ab\n \ncd');
    expect(drawn.split('\n')[1]).toMatch(STYLE_SEQUENCE);
    unmount();
  });

  it('draws no ghost text over a selection', () => {
    const marked = selectRange(editorWith('he'), 0, 2);
    const { lastFrame, unmount } = render(<CardText editor={marked} columns={60} left={0} rows={undefined} top={0} mark="" ghost="llo" />);
    expect((lastFrame() ?? '').replaceAll(STYLE_SEQUENCE, '')).toBe('he');
    unmount();
  });

  it('draws the selection of an editor view with the caret on top, and never the value of a hidden one', () => {
    const marked = selectRange(editorWith('sk-secret'), 3, 9);
    const shown = render(<EditorView editor={marked} columns={60} rows={undefined} hidden={false} framed={false} />);
    const hidden = render(<EditorView editor={marked} columns={60} rows={undefined} hidden framed={false} />);
    expect((shown.lastFrame() ?? '').replaceAll(STYLE_SEQUENCE, '')).toContain('> sk-secret');
    expect(shown.lastFrame()).not.toBe(render(<EditorView editor={editorWith('sk-secret')} columns={60} rows={undefined} hidden={false} framed={false} />).lastFrame());
    const secret = (hidden.lastFrame() ?? '').replaceAll(STYLE_SEQUENCE, '');
    expect(secret).toContain('> •••••••••');
    expect(secret).not.toContain('secret');
    shown.unmount();
    hidden.unmount();
  });
});

describe('the offsets of a drag in the input box', () => {
  const editor = editorWith('abcdef\nあいう\nxyz');

  it('maps a column of a row to the character under it, and past the end to the end of the row', () => {
    expect(inputDragOffsetAt(editor, 40, 3, 0, 4)).toBe(1);
    expect(inputDragOffsetAt(editor, 40, 3, 0, 39)).toBe(6);
    expect(inputDragOffsetAt(editor, 40, 3, 1, 4)).toBe(7);
    expect(inputDragOffsetAt(editor, 40, 3, 1, 6)).toBe(8);
    expect(inputDragOffsetAt(editor, 40, 3, 2, 0)).toBe(11);
  });

  it('takes the start of the first shown row above the box, and the end of the last shown row below it', () => {
    expect(inputDragOffsetAt(editor, 40, 3, -2, 20)).toBe(0);
    expect(inputDragOffsetAt(editor, 40, 3, 3, 1)).toBe(editor.text.length);
    expect(inputDragOffsetAt(editor, 40, 3, 9, 1)).toBe(editor.text.length);
  });

  it('agrees with the offset of a click inside the box', () => {
    for (const row of [0, 1, 2]) for (const column of [1, 3, 5, 9, 30]) expect(inputDragOffsetAt(editor, 40, 3, row, column)).toBe(inputOffsetAt(editor, 40, 3, row, column));
  });

  it('shows the last rows of a draft taller than the box, and counts from the first shown row', () => {
    const tall = editorWith(Array.from({ length: 6 }, (_, index) => `line${index}`).join('\n'));
    expect(inputDragOffsetAt(tall, 40, 3, 0, 4)).toBe(tall.text.indexOf('line3') + 1);
    expect(inputDragOffsetAt(tall, 40, 3, -1, 3)).toBe(tall.text.indexOf('line3'));
    expect(insertText(tall, 'x').text.endsWith('x')).toBe(true);
  });
});

describe('selecting in the input box with the mouse', () => {
  it('copies the dragged text on release, and says so', async () => {
    const { app, terminal, backend } = await startReady();
    await typing(app, terminal, 'hello world');
    const row = rowOf(app, 'hello world');
    terminal.emit(mouse('press', colOf(app, 'hello world', 6), row));
    terminal.emit(mouse('move', colOf(app, 'hello world', 11), row));
    terminal.emit(mouse('release', colOf(app, 'hello world', 11), row));
    await backend.called('copy:world');
    await untilFrame(app, 'Copied 5 characters');
    app.unmount();
  });

  it('keeps the selection without copying when copying on selection is off, and copies it on cmd+c', async () => {
    const { app, terminal, backend } = await startReady({ copyOnSelect: false });
    await typing(app, terminal, 'hello world');
    const row = rowOf(app, 'hello world');
    terminal.emit(mouse('press', colOf(app, 'hello world', 0), row));
    terminal.emit(mouse('move', colOf(app, 'hello world', 5), row));
    terminal.emit(mouse('release', colOf(app, 'hello world', 5), row));
    expect(copies(backend)).toEqual([]);
    terminal.emit(typed('c', { super: true }));
    await backend.called('copy:hello');
    app.unmount();
  });

  it('extends a drag upward and downward past the box to the ends of the text', async () => {
    const { app, terminal, backend } = await startReady({ copyOnSelect: false });
    await typing(app, terminal, 'hello world');
    const row = rowOf(app, 'hello world');
    terminal.emit(mouse('press', colOf(app, 'hello world', 6), row));
    terminal.emit(mouse('move', colOf(app, 'hello world', 6), row + 6));
    terminal.emit(mouse('release', colOf(app, 'hello world', 6), row + 6));
    terminal.emit(typed('c', { super: true }));
    await backend.called('copy:world');
    terminal.emit(mouse('press', colOf(app, 'hello world', 7), row));
    terminal.emit(mouse('move', colOf(app, 'hello world', 7), 1));
    terminal.emit(mouse('release', colOf(app, 'hello world', 7), 1));
    terminal.emit(typed('c', { super: true }));
    await backend.called('copy:hello w');
    app.unmount();
  });

  it('selects the word under a double click and the line under a triple click', async () => {
    let now = 0;
    const { app, terminal, backend } = await startReady({ now: () => now });
    await typing(app, terminal, 'hello world');
    const row = rowOf(app, 'hello world');
    const col = colOf(app, 'hello world', 8);
    for (const kind of ['press', 'release', 'press', 'release'] as const) terminal.emit(mouse(kind, col, row));
    await backend.called('copy:world');
    now += 100;
    terminal.emit(mouse('press', col, row));
    terminal.emit(mouse('release', col, row));
    await backend.called('copy:hello world');
    app.unmount();
  });

  it('copies nothing on a plain click, and moves the caret there', async () => {
    const { app, terminal, backend } = await startReady();
    await typing(app, terminal, 'hello');
    const row = rowOf(app, 'hello');
    terminal.emit(mouse('press', colOf(app, 'hello', 2), row));
    terminal.emit(mouse('release', colOf(app, 'hello', 2), row));
    terminal.emit(typed('X'));
    await untilFrame(app, 'heXllo');
    expect(copies(backend)).toEqual([]);
    app.unmount();
  });

  it('clears a mouse selection and inserts pasted text at the pre-selection caret (start, middle, or end)', async () => {
    let now = 0;
    const { app, terminal, backend } = await startReady({ now: () => now });
    await typing(app, terminal, 'hello world');
    const row = rowOf(app, 'hello world');
    terminal.emit(mouse('press', colOf(app, 'hello world', 6), row));
    terminal.emit(mouse('move', colOf(app, 'hello world', 11), row));
    terminal.emit(mouse('release', colOf(app, 'hello world', 11), row));
    await backend.called('copy:world');
    terminal.emit(pasted('world'));
    await untilFrame(app, 'hello worldworld');

    const { app: app2, terminal: terminal2, backend: backend2 } = await startReady({ now: () => now });
    await typing(app2, terminal2, 'hello world');
    const row2 = rowOf(app2, 'hello world');
    terminal2.emit(mouse('press', colOf(app2, 'hello world', 0), row2));
    terminal2.emit(mouse('move', colOf(app2, 'hello world', 5), row2));
    terminal2.emit(mouse('release', colOf(app2, 'hello world', 5), row2));
    await backend2.called('copy:hello');
    terminal2.emit(pasted('hello'));
    await untilFrame(app2, 'hello worldhello');

    const { app: app3, terminal: terminal3, backend: backend3 } = await startReady({ now: () => now });
    await typing(app3, terminal3, 'hello world');
    const row3 = rowOf(app3, 'hello world');
    const doubleCol = colOf(app3, 'hello world', 1);
    for (const kind of ['press', 'release', 'press', 'release'] as const) terminal3.emit(mouse(kind, doubleCol, row3));
    await backend3.called('copy:hello');
    terminal3.emit(pasted('hello'));
    await untilFrame(app3, 'hello worldhello');

    const { app: app4, terminal: terminal4, backend: backend4 } = await startReady();
    await typing(app4, terminal4, 'hello world');
    const row4 = rowOf(app4, 'hello world');
    terminal4.emit(mouse('press', colOf(app4, 'hello world', 5), row4));
    terminal4.emit(mouse('release', colOf(app4, 'hello world', 5), row4));
    terminal4.emit(mouse('press', colOf(app4, 'hello world', 6), row4));
    terminal4.emit(mouse('move', colOf(app4, 'hello world', 11), row4));
    terminal4.emit(mouse('release', colOf(app4, 'hello world', 11), row4));
    await backend4.called('copy:world');
    terminal4.emit(pasted('world'));
    await untilFrame(app4, 'helloworld world');

    const { app: app5, terminal: terminal5, backend: backend5 } = await startReady();
    await typing(app5, terminal5, 'hello world');
    const row5 = rowOf(app5, 'hello world');
    terminal5.emit(mouse('press', colOf(app5, 'hello world', 0), row5));
    terminal5.emit(mouse('release', colOf(app5, 'hello world', 0), row5));
    terminal5.emit(mouse('press', colOf(app5, 'hello world', 6), row5));
    terminal5.emit(mouse('move', colOf(app5, 'hello world', 11), row5));
    terminal5.emit(mouse('release', colOf(app5, 'hello world', 11), row5));
    await backend5.called('copy:world');
    terminal5.emit(pasted('world'));
    await untilFrame(app5, 'worldhello world');

    app.unmount();
    app2.unmount();
    app3.unmount();
    app4.unmount();
    app5.unmount();
  });

  it('lets a selection of the input and a selection of the transcript replace each other', async () => {
    const { app, terminal, backend } = await startAnswered('alpha beta gamma', { copyOnSelect: false });
    await typing(app, terminal, 'hello world');
    const transcript = rowOf(app, 'alpha beta gamma');
    terminal.emit(mouse('press', colOf(app, 'alpha beta gamma', 1), transcript));
    terminal.emit(mouse('move', colOf(app, 'alpha beta gamma', 4), transcript));
    terminal.emit(mouse('release', colOf(app, 'alpha beta gamma', 4), transcript));
    const row = rowOf(app, 'hello world');
    terminal.emit(mouse('press', colOf(app, 'hello world', 6), row));
    terminal.emit(mouse('move', colOf(app, 'hello world', 11), row));
    terminal.emit(mouse('release', colOf(app, 'hello world', 11), row));
    terminal.emit(typed('c', { super: true }));
    await backend.called('copy:world');
    terminal.emit(typed('c', { ctrl: true, shift: true }));
    await vi.waitFor(() => expect(copies(backend)).toEqual(['copy:world']));
    terminal.emit(mouse('press', colOf(app, 'alpha beta gamma', 0), transcript));
    terminal.emit(mouse('move', colOf(app, 'alpha beta gamma', 4), transcript));
    terminal.emit(mouse('release', colOf(app, 'alpha beta gamma', 4), transcript));
    terminal.emit(typed('c', { super: true }));
    terminal.emit(typed('c', { ctrl: true, shift: true }));
    await backend.called('copy:alpha');
    expect(copies(backend)).toEqual(['copy:world', 'copy:alpha']);
    app.unmount();
  });
});

describe('the clipboard keys of the input on macOS', () => {
  it('selects all on cmd+a, cuts on cmd+x, and leaves the input empty', async () => {
    const { app, terminal, backend } = await startReady();
    await typing(app, terminal, 'hello world');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:hello world');
    await untilFrame(app, 'Ask anything');
    app.unmount();
  });

  it('puts the text back when the cut could not be copied', async () => {
    const { app, terminal, backend } = await startReady({}, { copyOutcome: { kind: 'failed', cause: 'no clipboard' } });
    await typing(app, terminal, 'hello world');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:hello world');
    await untilFrame(app, 'Could not copy: no clipboard');
    await untilFrame(app, 'hello world');
    app.unmount();
  });

  it('clears the selection and inserts a bracketed paste or clipboard paste at the pre-selection caret', async () => {
    const { app, terminal } = await startReady({}, { clipboard: { kind: 'text', text: ' again' } });
    await typing(app, terminal, 'hello world');
    terminal.emit(named('left', { alt: true, shift: true }));
    terminal.emit(pasted(' there'));
    await untilFrame(app, 'hello world there');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('v', { ctrl: true }));
    await untilFrame(app, 'hello world there again');
    app.unmount();
  });

  it('keeps ctrl+a at the line start, and ctrl+c as the clear of the input', async () => {
    const { app, terminal, backend } = await startReady();
    await typing(app, terminal, 'abc');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('X'));
    await untilFrame(app, 'Xabc');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('c', { ctrl: true }));
    await untilFrame(app, 'Ask anything');
    expect(copies(backend)).toEqual([]);
    app.unmount();
  });

  it('extends the selection with shift and replaces it by typing, and the undo brings the text back', async () => {
    const { app, terminal } = await startReady();
    await typing(app, terminal, 'abc');
    terminal.emit(named('left', { shift: true }));
    terminal.emit(named('left', { shift: true }));
    terminal.emit(typed('X'));
    await untilFrame(app, 'aX');
    terminal.emit(typed('_', { ctrl: true }));
    await untilFrame(app, 'abc');
    app.unmount();
  });

  it('copies the whole text behind a collapsed paste', async () => {
    const { app, terminal, backend } = await startReady();
    terminal.emit(pasted('a\nb\nc\nd\ne'));
    await untilFrame(app, '[Pasted text #1 +5 lines]');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('c', { super: true }));
    await backend.called('copy:a\nb\nc\nd\ne');
    app.unmount();
  });

  it('clears the selection on Esc before it stops a run, and stops the run on the next Esc', async () => {
    const { app, terminal, backend } = await startReady();
    await runStarted(backend, app, 'go');
    await untilFrame(app, 'esc to cancel');
    await typing(app, terminal, 'typed while it works');
    terminal.emit(named('home', { shift: true }));
    terminal.emit(named('escape'));
    expect(backend.calls.filter((call) => call.startsWith('cancel:'))).toEqual([]);
    terminal.emit(named('escape'));
    await backend.called('cancel:run-1');
    app.unmount();
  });

  it('cuts a selection while a run works, and leaves ctrl+x b to the sidebar chord', async () => {
    const { app, terminal, backend } = await startReady();
    await runStarted(backend, app, 'go');
    await untilFrame(app, 'esc to cancel');
    await typing(app, terminal, 'draft');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:draft');
    terminal.emit(typed('x', { ctrl: true }));
    terminal.emit(typed('b'));
    expect(copies(backend)).toEqual(['copy:draft']);
    app.unmount();
  });
});

describe('the clipboard keys of the input elsewhere', () => {
  it('selects all on ctrl+a, replaces the selection by typing, and keeps Home at the line start', async () => {
    const { app, terminal } = await startReady({ keyBindings: standardKeys });
    await typing(app, terminal, 'hello');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('Z'));
    await untilFrame(app, (shown) => !shown.includes('hello') && shown.includes('Z'));
    terminal.emit(typed('yz'));
    terminal.emit(named('home'));
    terminal.emit(typed('A'));
    await untilFrame(app, 'AZyz');
    app.unmount();
  });

  it('copies a selection on ctrl+c and keeps it, and clears the input on ctrl+c without one', async () => {
    const { app, terminal, backend } = await startReady({ keyBindings: standardKeys });
    await typing(app, terminal, 'hello');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('c', { ctrl: true }));
    await backend.called('copy:hello');
    await untilFrame(app, 'Copied 5 characters');
    terminal.emit(typed('Q'));
    await untilFrame(app, (shown) => !shown.includes('hello') && shown.includes('Q'));
    terminal.emit(typed('c', { ctrl: true }));
    await untilFrame(app, 'Ask anything');
    expect(copies(backend)).toEqual(['copy:hello']);
    app.unmount();
  });

  it('cuts a selection on ctrl+x, and leaves ctrl+x without a selection to the chords', async () => {
    const { app, terminal, backend } = await startReady({ keyBindings: standardKeys });
    await typing(app, terminal, 'hello');
    terminal.emit(typed('x', { ctrl: true }));
    terminal.emit(typed('q'));
    expect(copies(backend)).toEqual([]);
    await untilFrame(app, 'hello');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('x', { ctrl: true }));
    await backend.called('copy:hello');
    await untilFrame(app, 'Ask anything');
    app.unmount();
  });

  it('cancels the run on ctrl+c while it works instead of copying the selection', async () => {
    const { app, terminal, backend } = await startReady({ keyBindings: standardKeys });
    await runStarted(backend, app, 'go');
    await untilFrame(app, 'esc to cancel');
    await typing(app, terminal, 'draft');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('c', { ctrl: true }));
    await backend.called('cancel:run-1');
    expect(copies(backend)).toEqual([]);
    app.unmount();
  });

  it('clears the selection and inserts the clipboard at the pre-selection caret on ctrl+v', async () => {
    const { app, terminal } = await startReady({ keyBindings: standardKeys }, { clipboard: { kind: 'text', text: 'new' } });
    await typing(app, terminal, 'old');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('v', { ctrl: true }));
    await untilFrame(app, 'oldnew');
    app.unmount();
  });
});

describe('the clipboard keys of the shell draft', () => {
  it('cuts and replaces a selection, and clears it on Esc before leaving the shell', async () => {
    const { app, terminal, backend } = await startReady();
    terminal.emit(typed('!'));
    await untilFrame(app, '! shell: output goes to the model');
    await typing(app, terminal, 'ls -la');
    terminal.emit(named('home', { shift: true }));
    terminal.emit(named('escape'));
    await untilFrame(app, '! shell: output goes to the model');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:ls -la');
    await untilFrame(app, '! shell: output goes to the model');
    terminal.emit(named('escape'));
    await untilFrame(app, (shown) => !shown.includes('! shell: output goes to the model'));
    app.unmount();
  });
});

const eventFor = (seq: number, payload: Record<string, unknown>): RunEventFrame => ({
  id: seq,
  event: String(payload['type']),
  data: { runId: 'run-1', sessionId: 'session-1', step: 1, createdAt: seq, id: seq, seq, ...payload } as PublicRunEvent,
});

const QUESTION = {
  key: 'q0',
  mode: 'form' as const,
  message: 'Which storage backend?',
  requestedSchema: userQuestionSchemaOf({ header: 'Storage', question: 'Which storage backend?', options: [{ label: 'SQLite' }, { label: 'Postgres' }], multiSelect: false }),
};

describe('the clipboard keys of the other-answer of a question', () => {
  it('selects, replaces, cuts and clears the selection on Esc before leaving the answer', async () => {
    const place = freshPlace();
    const { app, terminal, backend } = await start({ settingsPlace: { home: place.home, projectDir: place.project } }, {}, { columns: 140, rows: 35 });
    await untilFrame(app, READY);
    await runStarted(backend, app, 'pick db');
    backend.emitFor('run-1', eventFor(1, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: ASK_USER_QUESTION_TOOL_NAME, kind: 'other', title: 'Question: Storage', rawInput: {} }));
    backend.emitFor('run-1', eventFor(2, { type: 'tool.elicitation.requested', inputId: 'in-1', callId: 'c1', server: USER_QUESTION_SERVER, requests: [QUESTION] }));
    await untilFrame(app, 'Which storage backend?');
    terminal.emit(typed('3'));
    await untilFrame(app, 'esc: back');
    terminal.emit(typed('hello world'));
    await untilFrame(app, 'hello world');
    terminal.emit(named('left', { alt: true, shift: true }));
    terminal.emit(pasted(' there'));
    await untilFrame(app, 'hello world there');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(named('escape'));
    await untilFrame(app, 'esc: back');
    expect(copies(backend)).toEqual([]);
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:hello world there');
    await untilFrame(app, (shown) => !shown.includes('hello world there'));
    terminal.emit(named('escape'));
    await untilFrame(app, (shown) => !shown.includes('esc: back'));
    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });
});

describe('the clipboard keys of the paste box of the sign-in screen', () => {
  it('selects, copies, cuts and replaces text, and clears the selection on Esc before cancelling the sign-in', async () => {
    const { app, backend, terminal } = await startPlan({ accounts: [], callbackArrives: false });
    await untilFrame(app, READY);
    await submitLine(app, '/login chatgpt');
    await untilFrame(app, PASTE_LABEL);
    terminal.emit(typed('abc def'));
    await untilFrame(app, '> abc def');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('c', { super: true }));
    await vi.waitFor(() => expect(backend.clipboard).toEqual(['abc def']));
    terminal.emit(pasted(' xyz'));
    await untilFrame(app, '> abc def xyz');
    terminal.emit(named('left', { alt: true, shift: true }));
    terminal.emit(named('escape'));
    await untilFrame(app, PASTE_LABEL);
    expect(backend.planCalls.map((call) => call.route)).not.toContain('sign-in/cancel');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await vi.waitFor(() => expect(backend.clipboard).toEqual(['abc def', 'abc def xyz']));
    await untilFrame(app, (shown) => !shown.includes('> abc def xyz'));
    app.unmount();
  });
});

const FIELDS_FORM = { key: 'profile', mode: 'form' as const, message: 'Tell me about you', requestedSchema: { type: 'object', properties: { name: { type: 'string', title: 'Your name' } }, required: ['name'] } };

describe('the clipboard keys of the fields of an MCP request', () => {
  it('selects, replaces, cuts and clears the selection on Esc before leaving the fields', async () => {
    const { app, terminal, backend } = await startReady();
    await runStarted(backend, app, 'ask');
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'mcp__calc__ask', kind: 'other', title: 'mcp__calc__ask {}', rawInput: {} }));
    backend.emit(frame({ type: 'tool.elicitation.requested', inputId: 'in1', callId: 'c1', server: 'calc', requests: [FIELDS_FORM] }));
    await untilFrame(app, 'MCP server calc asks for input');
    terminal.emit(typed('Ada Lovelace'));
    await untilFrame(app, 'Ada Lovelace');
    terminal.emit(named('left', { alt: true, shift: true }));
    terminal.emit(pasted(' King'));
    await untilFrame(app, 'Ada Lovelace King');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(named('escape'));
    await untilFrame(app, 'MCP server calc asks for input');
    expect(copies(backend)).toEqual([]);
    expect(backend.calls.some((call) => call.startsWith('elicit:'))).toBe(false);
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:Ada Lovelace King');
    await untilFrame(app, (shown) => !shown.includes('Ada Lovelace King'));
    app.unmount();
  });
});

describe('the clipboard keys of a text prompt', () => {
  const startPrompt = async (extra: Partial<Parameters<typeof App>[0]> = {}) => {
    const backend = fakeBackend({ checkProposal: { ask: true, checks: [{ source: 'package.json', command: 'npm test' }] } });
    const terminal = fakeScreenTerminal({ columns: 120, rows: 40 });
    const app = renderObservable(<App backend={backend} terminal={terminal} initialMode={undefined} now={Date.now} timers={settleAtOnce(systemTiming)} onExit={() => undefined} {...extra} />);
    await untilFrame(app, useCheckRow({ source: 'package.json', command: 'npm test' }));
    app.stdin.write(KEYS.down);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'The check command for this folder');
    return { app, terminal, backend };
  };

  it('inserts a paste at the pre-selection caret, cuts the whole value, and clears the selection on Esc before leaving the prompt', async () => {
    const { app, terminal, backend } = await startPrompt();
    await untilFrame(app, '> npm test');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(pasted(' extra'));
    await untilFrame(app, '> npm test extra');
    terminal.emit(typed('a', { super: true }));
    terminal.emit(typed('x', { super: true }));
    await backend.called('copy:npm test extra');
    await untilFrame(app, (shown) => !shown.includes('> npm test extra'));
    terminal.emit(pasted('yarn test'));
    await untilFrame(app, '> yarn test');
    terminal.emit(named('left', { alt: true, shift: true }));
    terminal.emit(named('escape'));
    await untilFrame(app, 'The check command for this folder');
    terminal.emit(named('escape'));
    await untilFrame(app, (shown) => !shown.includes('The check command for this folder'));
    app.unmount();
  });

  it('copies on ctrl+c and cuts on ctrl+x elsewhere, only while something is selected', async () => {
    const { app, terminal, backend } = await startPrompt({ keyBindings: standardKeys });
    await untilFrame(app, '> npm test');
    terminal.emit(typed('a', { ctrl: true }));
    terminal.emit(typed('c', { ctrl: true }));
    await backend.called('copy:npm test');
    await untilFrame(app, '> npm test');
    terminal.emit(typed('x', { ctrl: true }));
    await vi.waitFor(() => expect(copies(backend)).toEqual(['copy:npm test', 'copy:npm test']));
    await untilFrame(app, (shown) => !shown.includes('> npm test'));
    app.unmount();
  });
});

describe('the hidden key prompt', () => {
  const reachKey = async (extra: Parameters<typeof startAtRealTiming>[0] extends infer Given ? (Given extends { extra?: infer Extra } ? Extra : never) : never = {}) => {
    const driver = await startAtRealTiming({ options: NO_ACCOUNT, extra });
    await driver.submit('/login');
    await driver.untilShown(CONNECT);
    await driver.settled();
    await toRow(driver, 'Add an API key');
    await driver.step(KEYS.enter, API_LIST);
    await toRow(driver, 'OpenAI-compatible API');
    await driver.step(KEYS.enter, 'Address');
    await driver.step(`http://127.0.0.1:9/v1${KEYS.enter}`, 'Read the key from an environment variable');
    await toRow(driver, 'Save the key in the system secret store');
    await driver.step(KEYS.enter, 'Key:');
    return driver;
  };

  const marks = (count: number): string => '•'.repeat(count);

  it('shows the key as marks, inserts a paste at the pre-selection caret, and never copies or cuts it on macOS', async () => {
    const driver = await reachKey();
    await driver.step('sk-secret-123', marks(13));
    expect(driver.frameNow()).not.toContain('sk-secret');
    for (const event of [typed('a', { super: true }), typed('c', { super: true }), typed('x', { super: true })]) {
      driver.terminal.emit(event);
      await driver.pause(50);
    }
    expect(driver.backend.clipboard).toEqual([]);
    expect(driver.frameNow()).toContain(marks(13));
    driver.terminal.emit(pasted('456'));
    await driver.untilShown((shown) => shown.includes(marks(16)) && !shown.includes(marks(17)));
    expect(driver.frameNow()).not.toContain('sk-secret');
    expect(driver.frameNow()).not.toContain('456');
    expect(driver.backend.clipboard).toEqual([]);
    driver.app.unmount();
  });

  it('never copies or cuts it on ctrl+c and ctrl+x elsewhere, and selects all on ctrl+a', async () => {
    const driver = await reachKey({ keyBindings: standardKeys });
    await driver.step('sk-secret-123', marks(13));
    for (const event of [typed('a', { ctrl: true }), typed('c', { ctrl: true }), typed('x', { ctrl: true })]) {
      driver.terminal.emit(event);
      await driver.pause(50);
    }
    expect(driver.backend.clipboard).toEqual([]);
    expect(driver.frameNow()).toContain(marks(13));
    driver.terminal.emit(typed('Z'));
    await driver.untilShown((shown) => shown.includes('Key:') && shown.includes(marks(1)) && !shown.includes(marks(2)));
    expect(driver.backend.clipboard).toEqual([]);
    driver.app.unmount();
  });
});
