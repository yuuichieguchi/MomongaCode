import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SCRIPTED_MODEL, createTempDir } from '@momonga/testkit';
import { runView } from '../fake-backend.ts';
import { TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { DARK_REPLY, LIGHT_REPLY, TRUECOLOR, background } from './surface-harness.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const ESC = '\u001b';
const INVERSE = `${ESC}[7m`;
const at = (button: number, column: number, row: number, end: 'M' | 'm'): string => `${ESC}[<${button};${column + 1};${row + 1}${end}`;
const drag = (from: number, to: number, row: number): string => `${at(0, from, row, 'M')}${at(32, to, row, 'M')}${at(0, to, row, 'm')}`;
const click = (column: number, row: number): string => `${at(0, column, row, 'M')}${at(0, column, row, 'm')}`;
const hover = (column: number, row: number): string => at(35, column, row, 'M');
const wheelUp = `${ESC}[<64;1;1M`;

const SELECTION_ON_DARK = background(59, 74, 81);
const SELECTION_ON_LIGHT = background(187, 207, 220);

const rowOf = (lines: readonly string[], text: string): number => lines.findIndex((line) => line.includes(text));
const shownWith = (app: ModedTerminalApp, text: string): Promise<string[]> => app.type('', (lines) => lines.some((line) => line.includes(text)), `${text} is shown`);

const started = async (columns: number, reply: string | undefined, options: Parameters<typeof startOnModedTerminal>[1] = {}): Promise<ModedTerminalApp> =>
  startOnModedTerminal({ columns, rows: 24, screen: 'fullscreen' }, options, reply === undefined ? {} : { backgroundColor: reply, colour: TRUECOLOR });

const running = async (app: ModedTerminalApp): Promise<void> => {
  await app.type('go', (lines) => lines.some((line) => line.includes('go') && !line.includes('What shall we build')), 'the prompt is typed');
  await app.type('\r', () => true, 'the prompt is sent');
  await app.backend.called('openSession');
};

const answered = async (app: ModedTerminalApp, text: string, shownText: string = text.split('\n').at(-1) ?? text): Promise<string[]> => {
  await running(app);
  app.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text }));
  app.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  app.backend.finish(runView());
  return shownWith(app, shownText);
};

const writtenSince = async (app: ModedTerminalApp, mark: number): Promise<string> => {
  await app.settled();
  return app.bytes().slice(mark);
};

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('the selection token on a filled screen', () => {
  it('highlights a drag selection in the transcript with the accent blended over the background, never inverse', async () => {
    const app = await started(80, DARK_REPLY);
    const lines = await answered(app, 'alpha beta gamma');
    const row = rowOf(lines, 'alpha beta gamma');
    const start = lines[row]?.indexOf('alpha') ?? -1;
    const mark = app.bytes().length;
    await app.type(drag(start, start + 4, row), () => true, 'the word is dragged over');
    await app.backend.called('copy:alpha');
    const written = await writtenSince(app, mark);
    expect(written).toContain(SELECTION_ON_DARK);
    expect(written).not.toContain(INVERSE);
    app.close();
  });

  it('blends the light accent over a light background for a drag selection', async () => {
    const app = await started(80, LIGHT_REPLY);
    const lines = await answered(app, 'alpha beta gamma');
    const row = rowOf(lines, 'alpha beta gamma');
    const start = lines[row]?.indexOf('alpha') ?? -1;
    const mark = app.bytes().length;
    await app.type(drag(start, start + 4, row), () => true, 'the word is dragged over');
    await app.backend.called('copy:alpha');
    const written = await writtenSince(app, mark);
    expect(written).toContain(SELECTION_ON_LIGHT);
    expect(written).not.toContain(INVERSE);
    app.close();
  });

  it('highlights the hovered expand row of a tool over the terminal background and opens the viewer on click', async () => {
    const app = await started(80, DARK_REPLY);
    await running(app);
    app.backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p-c1', name: 'Bash', kind: 'execute', title: 'Bash seq', rawInput: {} }));
    app.backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: Array.from({ length: 30 }, (_, index) => `out ${index}`).join('\n') }));
    const lines = await shownWith(app, 'ctrl+o to expand');
    const row = rowOf(lines, 'ctrl+o to expand');
    const col = (lines[row]?.indexOf('lines') ?? 0) + 1;
    const mark = app.bytes().length;
    await app.type(hover(col, row), () => true, 'the pointer is on the expand row');
    const written = await writtenSince(app, mark);
    expect(written).toContain(SELECTION_ON_DARK);
    expect(written).not.toContain(INVERSE);
    await app.type(click(col, row), (shown) => shown.some((line) => line.includes('esc to return')), 'clicking the expand row opens the viewer');
    app.close();
  });

  it('highlights the hovered row of the list of views with the selection fill, never inverse', async () => {
    const app = await started(80, DARK_REPLY);
    await running(app);
    app.backend.following().onChildStarted?.('general-purpose', 'child-1', 0, SCRIPTED_MODEL, undefined);
    const lines = await shownWith(app, 'general-purpose · starting');
    const row = rowOf(lines, 'general-purpose · starting');
    const mark = app.bytes().length;
    await app.type(hover(5, row), () => app.bytes().slice(mark).includes(SELECTION_ON_DARK), 'the hovered agent row is drawn with the selection fill');
    const written = app.bytes().slice(mark);
    expect(written).toContain(SELECTION_ON_DARK);
    expect(written).not.toContain(INVERSE);
    app.close();
  });

  it('draws the jump to bottom marker with one space padding on each side and the selection fill, never inverse', async () => {
    const app = await started(80, DARK_REPLY);
    await answered(app, Array.from({ length: 80 }, (_, index) => `line ${index}`).join('\n'));
    const mark = app.bytes().length;
    await app.type(`${wheelUp}${wheelUp}${wheelUp}`, (lines) => lines.some((line) => line.includes(' jump to bottom ')), 'the marker is shown');
    const written = await writtenSince(app, mark);
    expect(written).toContain(`${SELECTION_ON_DARK} jump to bottom `);
    expect(written).not.toContain(INVERSE);
    app.close();
  });
});

describe('hit tests at 140 columns', () => {
  it('opens a web link clicked inside the centred column, and nothing at the same column without the offset', async () => {
    const app = await started(140, undefined);
    const url = 'https://example.com/a';
    const lines = await answered(app, `x ${url}`);
    const row = rowOf(lines, url);
    const target = (lines[row]?.indexOf(url) ?? 0) + 18;
    expect(target).toBeGreaterThanOrEqual(40);
    await app.type(click(target - 20, row), () => true, 'a click left of the column');
    await app.settled();
    expect(app.backend.openUrlCalls).toEqual([]);
    await app.type(click(target, row), () => true, 'a click on the link');
    await vi.waitFor(() => expect(app.backend.openUrlCalls.map((call) => ({ url: call.url.href, kind: call.kind }))).toEqual([{ url, kind: 'web' }]));
    app.close();
  });

  it('opens a file link clicked inside the centred column as a file, and nothing at the same column without the offset', async () => {
    const root = createTempDir();
    roots.push(root);
    const name = 'gomoku-board-file.html';
    fs.writeFileSync(path.join(root, name), '<html></html>');
    const url = pathToFileURL(path.join(fs.realpathSync(root), name)).href;
    const app = await started(140, undefined, { session: { cwd: root }, fileLinksIn: { home: root } });
    await answered(app, `x \`${name}\``, name);
    await app.type('', () => app.bytes().includes(`${ESC}]8;;${url}`), 'the file link is written');
    const lines = app.screen();
    const row = rowOf(lines, name);
    const target = (lines[row]?.indexOf(name) ?? 0) + 18;
    expect(target).toBeGreaterThanOrEqual(40);
    await app.type(click(target - 20, row), () => true, 'a click left of the column');
    await app.settled();
    expect(app.backend.openUrlCalls).toEqual([]);
    await app.type(click(target, row), () => true, 'a click on the link');
    await vi.waitFor(() => expect(app.backend.openUrlCalls.map((call) => ({ url: call.url.href, kind: call.kind }))).toEqual([{ url, kind: 'file' }]));
    app.close();
  });

  it('puts the hardware cursor after the typed text inside the centred card', async () => {
    const app = await started(140, undefined);
    const lines = await app.type('abc', (shown) => shown.some((line) => line.includes('abc')), 'the draft is shown');
    await app.settled();
    expect(app.cursor()).toEqual({ row: rowOf(lines, 'abc'), column: 42 });
    app.close();
  });
});

describe('the send mark on an empty draft', () => {
  it('sends nothing on a click while the draft is empty', async () => {
    const app = await started(80, undefined);
    const lines = app.screen();
    const row = lines.findIndex((line) => line.includes('◇ manual') && line.includes('↑'));
    expect(row).toBeGreaterThanOrEqual(0);
    await app.type(click(lines[row]?.lastIndexOf('↑') ?? 0, row), () => true, 'the send mark is clicked');
    await app.type('x', (shown) => shown.some((line) => line.includes('x') && !shown.some((l) => l.includes('Ask anything'))), 'a later key still reaches the draft');
    expect(app.backend.started).toEqual([]);
    app.close();
  });
});
