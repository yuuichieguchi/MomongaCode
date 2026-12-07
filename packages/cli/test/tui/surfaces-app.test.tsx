import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTempDir } from '@momonga/testkit';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { runView } from '../fake-backend.ts';
import { frame } from '../tui-harness.tsx';
import { DARK_REPLY, SURFACE_PAINT, background, plainLinesOf, startSurfaces } from './surface-harness.tsx';

import { columnOf, mainPaneOf } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const ANY_BACKGROUND = '\u001b[48;';
const TOP_EDGE = /^ *▗▄+▖$/;
const BOTTOM_EDGE = /^ *▝▀+▘$/;

const withoutScrollbar = (lines: readonly string[]): string[] => lines.map((line) => line.replace(/ *[│█]?$/, ''));
const indexOfLine = (lines: readonly string[], text: string): number => lines.findIndex((line) => line.includes(text));
const footerOf = (lines: readonly string[]): string => lines[lines.findLastIndex((line) => line.includes('tokens: 0'))] ?? '';

const ready = async (app: Instance): Promise<string[]> => plainLinesOf(await untilFrame(app, '◇ manual'));

const typed = async (app: Instance, text: string): Promise<string[]> => {
  app.stdin.write(text);
  return plainLinesOf(await untilFrame(app, (shown) => columnOf(shown, 100).some((row) => row.includes(text))));
};

const sent = async (started: ReturnType<typeof startSurfaces>, text: string): Promise<void> => {
  await typed(started.app, text);
  started.app.stdin.write(KEYS.enter);
  await started.backend.called('openSession');
};

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('the filled screen', () => {
  it('draws the input card filled between half-block edges on a dark reply, with the mode, the model and the send mark inside it', async () => {
    const { app } = startSurfaces({ reply: DARK_REPLY });
    const rawLines = await ready(app);
    const lines = columnOf(rawLines.join('\n'), 100);
    const pane = mainPaneOf(rawLines.join('\n'), 100);
    const written = app.lastFrame() ?? '';
    expect(written).toContain(SURFACE_PAINT.input);
    expect(written).toContain(SURFACE_PAINT.accentDark);
    expect(lines.some((line) => line.includes('╭') || line.includes('╰'))).toBe(false);
    expect(lines.some((line) => TOP_EDGE.test(line))).toBe(true);
    expect(lines.some((line) => BOTTOM_EDGE.test(line))).toBe(true);
    const info = lines[indexOfLine(lines, '◇ manual')] ?? '';
    expect(info).toContain('↑');
    expect(footerOf(pane)).toContain('tokens: 0 · context:');
    expect(footerOf(pane)).not.toContain('mode:');
    app.unmount();
  });

  it('draws the same card inside the rounded border with no background colour when the terminal gave no reply', async () => {
    const { app } = startSurfaces({ reply: undefined });
    const rawLines = await ready(app);
    const lines = columnOf(rawLines.join('\n'), 100);
    const pane = mainPaneOf(rawLines.join('\n'), 100);
    expect(app.frames.join('')).not.toContain(ANY_BACKGROUND);
    const info = lines[indexOfLine(lines, '◇ manual')] ?? '';
    expect(info.startsWith('│ ')).toBe(true);
    expect(info).toContain('↑');
    expect(lines[indexOfLine(lines, '◇ manual') + 1]?.startsWith('╰')).toBe(true);
    expect(footerOf(pane)).not.toContain('mode:');
    app.unmount();
  });

  it('keeps the card height and the caret column the same in the filled and the outlined form', async () => {
    const draftRows: number[] = [];
    for (const reply of [undefined, DARK_REPLY]) {
      const { app } = startSurfaces({ reply });
      await ready(app);
      const rawLines = await typed(app, 'hello');
      const lines = columnOf(rawLines.join('\n'), 100);
      const pane = mainPaneOf(rawLines.join('\n'), 100);
      const draft = indexOfLine(lines, 'hello');
      expect(lines[draft]?.indexOf('hello')).toBe(2);
      expect(lines[draft + 2]).toContain('◇ manual');
      expect(pane.findLastIndex((line) => line.includes('tokens: 0')) - draft).toBe(4);
      draftRows.push(draft);
      app.unmount();
    }
    expect(draftRows[0]).toBe(draftRows[1]);
  });

  it('turns filled when a focus-in reply arrives, without moving the input', async () => {
    const { app, report } = startSurfaces({ reply: undefined });
    await ready(app);
    const beforeRaw = await typed(app, 'hello');
    const before = columnOf(beforeRaw.join('\n'), 100);
    const beforePane = mainPaneOf(beforeRaw.join('\n'), 100);
    expect(before.some((line) => line.startsWith('╭'))).toBe(true);
    report(DARK_REPLY);
    const afterRaw = plainLinesOf(await untilFrame(app, (shown) => shown.includes(SURFACE_PAINT.input)));
    const after = columnOf(afterRaw.join('\n'), 100);
    const afterPane = mainPaneOf(afterRaw.join('\n'), 100);
    expect(after.some((line) => line.includes('╭'))).toBe(false);
    expect(indexOfLine(after, 'hello')).toBe(indexOfLine(before, 'hello'));
    expect(afterPane.findLastIndex((line) => line.includes('tokens: 0'))).toBe(beforePane.findLastIndex((line) => line.includes('tokens: 0')));
    app.unmount();
  });

  it.each([
    { why: 'NO_COLOR', colour: { noColor: true, level: 3 } as const },
    { why: '16 colours', colour: { noColor: false, level: 1 } as const },
  ])('stays outlined under $why even with a reply, with the mode inside the border', async ({ colour }) => {
    const { app } = startSurfaces({ reply: DARK_REPLY, colour });
    const rawLines = await ready(app);
    const lines = columnOf(rawLines.join('\n'), 100);
    const pane = mainPaneOf(rawLines.join('\n'), 100);
    expect(app.frames.join('')).not.toContain(ANY_BACKGROUND);
    expect(lines[indexOfLine(lines, '◇ manual')]?.startsWith('│ ')).toBe(true);
    expect(footerOf(pane)).not.toContain('mode:');
    app.unmount();
  });

  it('fills with the nearest xterm index at 256 colours, never a truecolor background', async () => {
    const { app } = startSurfaces({ reply: DARK_REPLY, colour: { noColor: false, level: 2 } });
    await ready(app);
    const written = app.lastFrame() ?? '';
    expect(written).toContain('\u001b[48;5;236m');
    expect(written).not.toContain('\u001b[48;2;');
    app.unmount();
  });

  it('draws the person message as a bubble on the right between edges, not as > text', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await ready(started.app);
    await sent(started, 'hello there');
    const shown = await untilFrame(started.app, (now) => withoutScrollbar(columnOf(plainLinesOf(now).join('\n'), 100)).some((line) => line.trim() === 'hello there'));
    const lines = withoutScrollbar(columnOf(plainLinesOf(shown).join('\n'), 100));
    expect(shown).toContain(SURFACE_PAINT.user);
    const row = lines.findIndex((line) => line.trim() === 'hello there');
    const textStart = lines[row]?.indexOf('hello there') ?? -1;
    expect(textStart).toBeGreaterThanOrEqual(45);
    expect(lines[row - 1]).toBe(`${' '.repeat(textStart - 2)}▗${'▄'.repeat(13)}▖`);
    expect(lines[row + 1]).toBe(`${' '.repeat(textStart - 2)}▝${'▀'.repeat(13)}▘`);
    expect(lines.slice(0, row).some((line) => line.includes('> hello there'))).toBe(false);
    started.app.unmount();
  });

  it('draws a tool entry without a tool fill or left bar, and keeps the diff added/removed row fills', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await ready(started.app);
    await sent(started, 'go');
    started.backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Edit', kind: 'edit', title: 'Edit src/a.ts', rawInput: { file_path: 'src/a.ts', old_string: 'line10', new_string: 'changed10' } }));
    started.backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'Updated', hunks: [{ oldStart: 9, newStart: 9, lines: [' line9', '-line10', '+changed10'] }], added: 1, removed: 1 }));
    const shown = await untilFrame(started.app, '+changed10');
    const lines = columnOf(plainLinesOf(shown).join('\n'), 100);
    const tool = indexOfLine(lines, '✓ Edit src/a.ts');
    expect(lines[tool]?.startsWith('✓ Edit src/a.ts')).toBe(true);
    expect(lines[tool + 1]?.startsWith('  ⎿ • Edited src/a.ts (+1 -1)')).toBe(true);
    expect(shown).not.toContain(background(37, 37, 37));
    expect(shown).toContain(background(43, 54, 43));
    expect(shown).toContain(background(60, 41, 40));
    started.app.unmount();
  });

  it('fills the diff rows from the blue and orange of a colour-blind set while /theme previews it, and back on esc', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await ready(started.app);
    await sent(started, 'go');
    started.backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Edit', kind: 'edit', title: 'Edit src/a.ts', rawInput: { file_path: 'src/a.ts', old_string: 'line10', new_string: 'changed10' } }));
    started.backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'Updated', hunks: [{ oldStart: 9, newStart: 9, lines: [' line9', '-line10', '+changed10'] }], added: 1, removed: 1 }));
    await untilFrame(started.app, '+changed10');
    started.backend.finish(runView());
    started.app.stdin.write('/theme');
    await untilFrame(started.app, '/theme');
    started.app.stdin.write(KEYS.enter);
    await untilFrame(started.app, '4. dark-colorblind');
    started.app.stdin.write('4');
    const preview = await untilFrame(started.app, (now) => now.includes(background(38, 51, 58)));
    expect(preview).toContain(background(58, 48, 26));
    expect(preview).not.toContain(background(43, 54, 43));
    started.app.stdin.write(KEYS.escape);
    await untilFrame(started.app, (now) => now.includes(background(43, 54, 43)));
    started.app.unmount();
  });
});

describe('one side for text and fills', () => {
  it('fills the card with the black blend on a reply whose exact luma is just above one half', async () => {
    const { app } = startSurfaces({ reply: 'rgb:0000/da0e/0000' });
    await ready(app);
    const written = app.lastFrame() ?? '';
    expect(written).toContain(background(0, 206, 0));
    expect(written).not.toContain(background(18, 220, 18));
    app.unmount();
  });
});

describe('the info row and the footer', () => {
  it('leaves the info row out while the trust question replaces the card, and shows it in the card once the folder is trusted', async () => {
    const { app } = startSurfaces({ reply: undefined, backend: { trust: { path: '/work/project', decision: null } } });
    const asking = columnOf(plainLinesOf(await untilFrame(app, 'Do you trust the files in /work/project?')).join('\n'), 100);
    expect(asking.some((line) => line.includes('◇ '))).toBe(false);
    app.stdin.write(KEYS.enter);
    const lines = columnOf((await ready(app)).join('\n'), 100);
    const info = lines[indexOfLine(lines, '◇ manual')] ?? '';
    expect(info.startsWith('│ ')).toBe(true);
    expect(info).toContain('↑');
    app.unmount();
  });

  it('keeps tokens, context and the newline hint in the footer and nothing of the mode or the model', async () => {
    const { app } = startSurfaces({ reply: DARK_REPLY });
    const readyLines = await ready(app);
    const lines = columnOf(readyLines.join('\n'), 100);
    const main = mainPaneOf(readyLines.join('\n'), 100);
    const info = lines[indexOfLine(lines, '◇ manual')] ?? '';
    const model = info.replace(/^.*◇ manual/, '').replace(/↑.*$/, '').trim();
    expect(model.length).toBeGreaterThan(0);
    const footer = footerOf(main);
    expect(footer).toMatch(/^ *tokens: 0 · context: /);
    expect(footer).not.toContain(model);
    app.unmount();
  });
});

describe('the chips above the card', () => {
  it('shows the folder and, only after the folder is trusted, its branch read from .git/HEAD', async () => {
    const root = createTempDir();
    roots.push(root);
    const project = path.join(root, 'chip-project');
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });
    fs.writeFileSync(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/feat/chip-test\n');
    const { app } = startSurfaces({ reply: DARK_REPLY, backend: { session: { cwd: project }, trust: { path: project, decision: null } } });
    const asking = columnOf(plainLinesOf(await untilFrame(app, 'Do you trust the files in')).join('\n'), 100);
    expect(asking.some((line) => line.includes('⑂ '))).toBe(false);
    app.stdin.write(KEYS.enter);
    const shown = await untilFrame(app, '⑂ feat/chip-test');
    const lines = columnOf(plainLinesOf(shown).join('\n'), 100);
    const row = indexOfLine(lines, '⑂ feat/chip-test');
    const chips = lines[row] ?? '';
    expect(chips).toContain('▭ chip-project');
    expect(chips).toContain('⑂ feat/chip-test');
    expect(shown).toContain(SURFACE_PAINT.chip);
    expect(TOP_EDGE.test(lines[row + 1] ?? '')).toBe(true);
    expect(lines[row + 2]).toContain('Ask anything');
    expect(shown.split('\n')[row + 2]).toContain(SURFACE_PAINT.input);
    app.unmount();
  });
});
