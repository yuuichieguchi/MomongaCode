import { describe, expect, it, vi } from 'vitest';
import { runView } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { DARK_REPLY, SURFACE_PAINT, TRUECOLOR, background, plainLinesOf, startSurfaces } from './surface-harness.tsx';
import { freshPlace } from './settings-harness.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';

import { columnOf } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const ESC = '\u001b';
const TOP_EDGE = /^ *▗▄+▖$/;
const BOTTOM_EDGE = /^ *▝▀+▘$/;
const SELECTION_ON_DARK = background(59, 74, 81);
const CONTROL_ON_DARK = background(127, 178, 201);

const indexOf = (lines: readonly string[], text: string): number => lines.findIndex((line) => line.includes(text));

const ready = (app: Instance): Promise<string> => untilFrame(app, '◇ manual');

const runningIn = async (started: ReturnType<typeof startSurfaces>): Promise<void> => {
  await ready(started.app);
  started.app.stdin.write('go');
  await untilFrame(started.app, (shown) => columnOf(shown, 100).some((row) => row.includes('go') && !row.includes('Ask anything')));
  started.app.stdin.write(KEYS.enter);
  await vi.waitFor(() => expect(started.backend.started).toHaveLength(1));
  await untilFrame(started.app, 'esc to cancel');
};

describe('P1: one card for composing with chips above it', () => {
  it('stands the waiting row and chips row above the card top, and the spacer and info row inside the card below text', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await runningIn(started);
    const shown = await untilFrame(started.app, 'esc to cancel');
    const lines = columnOf(plainLinesOf(shown).join('\n'), 100).map((line) => line.replace(/ *[│█]$/, ''));
    const waiting = indexOf(lines, 'esc to cancel');
    const chips = indexOf(lines, '▭ project');
    const draft = indexOf(lines, 'Ask anything');
    const top = lines.slice(0, draft).findLastIndex((line) => TOP_EDGE.test(line));
    expect(waiting).toBeLessThan(chips);
    expect(chips).toBe(top - 1);
    expect(top).toBe(draft - 1);
    expect(lines[draft + 1]?.trim()).toBe('');
    expect(lines[draft + 2]).toContain('◇ manual');
    expect(shown.split('\n')[chips]).toContain(SURFACE_PAINT.chip);
    expect(shown.split('\n')[chips]).not.toContain(SURFACE_PAINT.input);
    expect(shown.split('\n')[draft]).toContain(SURFACE_PAINT.input);
    started.app.unmount();
  });

  it('puts a queued message inside the card above the input text, while chips sit outside above the top edge', async () => {
    const started = startSurfaces({ reply: undefined });
    await runningIn(started);
    started.app.stdin.write('two');
    await untilFrame(started.app, 'two');
    started.app.stdin.write('\t');
    const lines = columnOf(plainLinesOf(await untilFrame(started.app, 'queued  two')).join('\n'), 100);
    const queued = indexOf(lines, 'queued  two');
    const top = lines.findIndex((line) => line.startsWith('╭'));
    const chips = lines.findIndex((line) => line.includes('▭ project'));
    expect(chips).toBe(top - 1);
    expect(top).toBeLessThan(queued);
    expect(lines[queued]?.startsWith('│')).toBe(true);
    started.app.unmount();
  });

  it('draws the chips row as dim text outside above the rounded border when outlined', async () => {
    const { app } = startSurfaces({ reply: undefined });
    const lines = columnOf(plainLinesOf(await ready(app)).join('\n'), 100);
    const top = lines.findIndex((line) => line.startsWith('╭'));
    expect(lines[top - 1]).toContain('▭ project');
    expect(lines[top + 1]).toContain('Ask anything');
    expect(lines[top + 2]?.trimEnd()).toMatch(/^│ +│$|^│$/);
    expect(lines[top + 3]).toContain('◇ manual');
    app.unmount();
  });

  it('replaces the whole card with a prompt panel: no chips row, no info row', async () => {
    const { app } = startSurfaces({ reply: undefined });
    await ready(app);
    app.stdin.write('/theme');
    await untilFrame(app, '/theme');
    app.stdin.write(KEYS.enter);
    const lines = columnOf(plainLinesOf(await untilFrame(app, '5. light-colorblind')).join('\n'), 100);
    expect(lines.some((line) => line.includes('◇ manual'))).toBe(false);
    expect(lines.some((line) => line.includes('▭ project'))).toBe(false);
    expect(lines.some((line) => line.includes('Ask anything'))).toBe(false);
    app.unmount();
  });
});

describe('P2: one block for a sent message', () => {
  const attached = async (reply: string | undefined) => {
    const started = startSurfaces({ reply, backend: { promptAttachments: [{ type: 'attached_file', path: 'src/app.tsx', lines: 412 }] } });
    await ready(started.app);
    started.app.stdin.write('explain @src/app.tsx');
    await untilFrame(started.app, 'explain @src/app.tsx');
    started.app.stdin.write(KEYS.enter);
    await vi.waitFor(() => expect(started.backend.started).toHaveLength(1));
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    started.backend.finish(runView());
    const shown = await untilFrame(started.app, 'attached src/app.tsx (412 lines)');
    return { started, shown, lines: columnOf(plainLinesOf(shown).join('\n'), 100) };
  };

  it('draws the attachment row inside the bubble of its message, dim, before the bottom edge', async () => {
    const { started, shown, lines } = await attached(DARK_REPLY);
    const text = lines.findIndex((line, index) => index > 0 && line.trim() === 'explain @src/app.tsx');
    expect(text).toBeGreaterThan(0);
    expect(TOP_EDGE.test(lines[text - 1] ?? '')).toBe(true);
    expect(lines[text + 1]?.trim()).toBe('attached src/app.tsx (412 lines)');
    expect(BOTTOM_EDGE.test(lines[text + 2] ?? '')).toBe(true);
    const row = shown.split('\n')[text + 1] ?? '';
    expect(row).toContain(SURFACE_PAINT.user);
    expect(row).toContain('\u001b[2m');
    started.app.unmount();
  });

  it('draws the attachment row directly under > text in the same entry when outlined', async () => {
    const { started, lines } = await attached(undefined);
    const text = lines.findIndex((line, index) => index > 0 && line.startsWith('> explain @src/app.tsx'));
    expect(text).toBeGreaterThan(0);
    expect(lines[text + 1]?.trim()).toBe('attached src/app.tsx (412 lines)');
    started.app.unmount();
  });
});

const at = (button: number, column: number, row: number, end: 'M' | 'm'): string => `${ESC}[<${button};${column + 1};${row + 1}${end}`;
const click = (column: number, row: number): string => `${at(0, column, row, 'M')}${at(0, column, row, 'm')}`;
const hover = (column: number, row: number): string => at(35, column, row, 'M');
const drag = (from: number, to: number, row: number): string => `${at(0, from, row, 'M')}${at(32, to, row, 'M')}${at(0, to, row, 'm')}`;

const wide = (options: Parameters<typeof startOnModedTerminal>[1] = {}, reply?: string): Promise<ModedTerminalApp> =>
  startOnModedTerminal({ columns: 140, rows: 30, screen: 'fullscreen' }, options, reply === undefined ? {} : { backgroundColor: reply, colour: TRUECOLOR });

const shownOn = (app: ModedTerminalApp, text: string): Promise<string[]> => app.type('', (lines) => lines.some((line) => line.includes(text)), `${text} is shown`);
const typedOn = (app: ModedTerminalApp, text: string): Promise<string[]> => app.type(text, (lines) => lines.some((line) => line.includes(text) && !line.includes('Ask anything')), `the draft ${text}`);

const answeredOn = async (app: ModedTerminalApp, text: string): Promise<string[]> => {
  await typedOn(app, 'go');
  await app.type('\r', () => true, 'sent');
  await vi.waitFor(() => expect(app.backend.started).toHaveLength(1));
  app.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text }));
  app.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  app.backend.finish(runView());
  return shownOn(app, text.split('\n').at(-1) ?? text);
};

const OUTSIDE = 33;

describe('P3: the column is the coordinate system', () => {
  it('ignores a press outside the column on a slash-menu row, and acts on the same row inside it', async () => {
    const app = await wide();
    const lines = await typedOn(app, '/the');
    const row = lines.findIndex((line) => line.includes('/theme') && line.includes('choose'));
    await app.type(click(OUTSIDE, row), () => true, 'a click left of the column');
    await app.type('x', (shown) => shown.some((line) => line.includes('/thex')), 'a later key still reaches the draft');
    await app.type('\u007f', (shown) => shown.some((line) => line.includes('/the') && !line.includes('/thex')), 'the x is removed');
    await app.type(click((lines[row]?.indexOf('/theme') ?? 0) + 1, row), (shown) => shown.some((line) => line.includes('light-colorblind')), 'a click inside opens /theme');
    app.close();
  });

  it('ignores a press outside the column on a panel row, and decides it inside', async () => {
    const app = await wide();
    await typedOn(app, '/theme');
    const lines = await app.type('\r', (shown) => shown.some((line) => line.includes('3. light')), 'the panel is open');
    const row = lines.findIndex((line) => line.includes('3. light'));
    await app.type(click(OUTSIDE, row), () => true, 'a click left of the column');
    await app.settled();
    expect(app.screen().some((line) => line.includes('› 1. auto'))).toBe(true);
    const col = (lines[row]?.indexOf('3. light') ?? 0) + 1;
    await app.type(click(col, row), (shown) => shown.some((line) => line.includes('› 3. light')), 'first click highlights the row');
    await app.type(click(col, row), (shown) => !shown.some((line) => line.includes('5. light-colorblind')), 'second click inside decides the row');
    app.close();
  });

  it('ignores a press outside the column on the send mark row, and sends inside', async () => {
    const app = await wide();
    const lines = await typedOn(app, 'hello');
    const row = lines.findIndex((line) => line.includes('◇ manual') && line.includes('↑'));
    await app.type(click(135, row), () => true, 'a click right of the column');
    await app.settled();
    expect(app.backend.started).toEqual([]);
    await app.type(click(lines[row]?.lastIndexOf('↑') ?? 0, row), () => true, 'a click on the mark');
    await vi.waitFor(() => expect(app.backend.started.map((run) => run.text)).toEqual(['hello']));
    app.close();
  });

  it('starts no selection on a press outside the column on a transcript row', async () => {
    const app = await wide();
    const lines = await answeredOn(app, 'alpha beta gamma');
    const row = lines.findIndex((line) => line.includes('alpha beta gamma'));
    const start = lines[row]?.indexOf('alpha') ?? 0;
    await app.type(drag(OUTSIDE, start + 4, row), () => true, 'a drag from outside the column');
    await app.settled();
    expect(app.backend.calls.filter((call) => call.startsWith('copy:'))).toEqual([]);
    app.close();
  });

  it('keeps the last position inside the column when a drag leaves it', async () => {
    const app = await wide();
    const lines = await answeredOn(app, 'alpha beta gamma');
    const row = lines.findIndex((line) => line.includes('alpha beta gamma'));
    const start = lines[row]?.indexOf('alpha') ?? 0;
    await app.type(drag(start, 135, row), () => true, 'a drag out of the column');
    await app.backend.called('copy:alpha beta gamma');
    app.close();
  });

  it('scrolls the transcript on a wheel turned outside the column', async () => {
    const app = await wide();
    await answeredOn(app, Array.from({ length: 80 }, (_, index) => `line ${index}`).join('\n'));
    await app.type(`${at(64, OUTSIDE, 3, 'M')}${at(64, OUTSIDE, 3, 'M')}${at(64, OUTSIDE, 3, 'M')}`, (shown) => shown.some((line) => line.includes('jump to bottom')), 'the transcript scrolls');
    app.close();
  });

  it('draws the inspector at the full width of a 140-column screen', async () => {
    const app = await wide();
    await typedOn(app, '/inspect');
    const lines = await app.type('\r', (shown) => shown.some((line) => line.includes('AGENT INSPECTOR')), 'the inspector is open');
    expect(lines.some((line) => line.length > 100)).toBe(true);
    expect(lines[indexOf(lines, 'AGENT INSPECTOR')]?.indexOf('MOMONGACODE')).toBeLessThan(20);
    app.close();
  });

  it('draws a panel opened from /config at the full width of a 140-column screen', async () => {
    const place = freshPlace();
    const app = await wide({ settingsPlace: { home: place.home, projectDir: place.project } });
    await typedOn(app, '/config');
    await app.type('\r', (shown) => shown.some((line) => line.includes('Search settings')), 'the settings screen is open');
    await app.type('Open the settings', (shown) => shown.some((line) => line.includes('Open the settings file')), 'the search shows the row');
    const settled = await app.type('\r', (shown) => shown.some((line) => line.includes('1. user')), 'the file panel is open');
    expect(settled[indexOf(settled, '1. user')]?.search(/\S/)).toBeLessThan(20);
    app.close();
  });
});

describe('P3: controls and chosen rows', () => {
  it('draws the send mark plain at rest and inverse when hovered on an outlined screen', async () => {
    const app = await wide();
    const lines = app.screen();
    const row = lines.findIndex((line) => line.includes('◇ manual') && line.includes('↑'));
    const column = lines[row]?.lastIndexOf('↑') ?? 0;
    expect(app.inverseAt(row, column)).toBe(false);
    await app.type(hover(column, row), () => app.inverseAt(row, column), 'the hovered mark is highlighted');
    app.close();
  });

  it('draws the send mark on fill.control at rest on a filled screen', async () => {
    const app = await wide({}, DARK_REPLY);
    await app.settled();
    expect(app.bytes()).toContain(CONTROL_ON_DARK);
    expect(app.bytes()).toContain(' ↑ ');
    app.close();
  });

  it('highlights the chosen row of a choice list through selection, keeping its mark, inverse when outlined', async () => {
    const app = await wide();
    await typedOn(app, '/theme');
    const lines = await app.type('\r', (shown) => shown.some((line) => line.includes('› 1. auto')), 'the panel is open');
    const row = indexOf(lines, '› 1. auto');
    const column = lines[row]?.indexOf('auto') ?? 0;
    expect(app.inverseAt(row, column)).toBe(true);
    app.close();
  });

  it('highlights the chosen row of a choice list with fill.selection on a filled screen, never the bold accent', async () => {
    const app = await wide({}, DARK_REPLY);
    await typedOn(app, '/theme');
    const mark = app.bytes().length;
    await app.type('\r', (shown) => shown.some((line) => line.includes('› 1. auto')), 'the panel is open');
    await app.settled();
    const written = app.bytes().slice(mark);
    expect(written).toContain(SELECTION_ON_DARK);
    expect(written).not.toContain(`${ESC}[1m${ESC}[38;2;127;178;201m`);
    app.close();
  });
});
