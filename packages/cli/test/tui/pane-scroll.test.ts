import { afterEach, describe, expect, it } from 'vitest';
import { createEmulator } from '@momonga/terminal';
import type { Emulator } from '@momonga/terminal';
import { afterTrim, scrolledBy, toBottom, viewTopOf } from '../../src/tui/screen/pane-scroll.ts';
import type { PaneView } from '../../src/tui/screen/pane-scroll.ts';

const ROWS = 4;

describe('the history view of the pane: xterm.js ydisp and isUserScrolling (BufferService.ts:90-150)', () => {
  let made: Emulator[] = [];

  afterEach(() => {
    for (const emulator of made) emulator.dispose();
    made = [];
  });

  const filled = async (lines: number, scrollback = 100): Promise<Emulator> => {
    const emulator = createEmulator({ cols: 20, rows: ROWS, scrollback });
    made.push(emulator);
    await emulator.write(Array.from({ length: lines }, (_, index) => `line-${index}`).join('\r\n'));
    return emulator;
  };

  const topText = (emulator: Emulator, view: PaneView): string => (emulator.line(viewTopOf(view, emulator))?.cells ?? []).map((cell) => cell.chars).join('').trim();

  it('starts at the bottom, which is the first screen line', async () => {
    const emulator = await filled(10);
    expect(viewTopOf(toBottom(), emulator)).toBe(emulator.screenTop());
    expect(emulator.screenTop()).toBe(6);
  });

  it('scrolls up into the history and stops at its top', async () => {
    const emulator = await filled(10);
    expect(scrolledBy(toBottom(), emulator, -2)).toEqual({ viewTop: 4 });
    expect(scrolledBy(toBottom(), emulator, -6)).toEqual({ viewTop: 0 });
    expect(scrolledBy(toBottom(), emulator, -60)).toEqual({ viewTop: 0 });
    expect(scrolledBy({ viewTop: 0 }, emulator, -1)).toEqual({ viewTop: 0 });
  });

  it('gives the bottom when a scroll down reaches or passes it, and stays at the bottom when scrolled down there', async () => {
    const emulator = await filled(10);
    expect(scrolledBy({ viewTop: 4 }, emulator, 1)).toEqual({ viewTop: 5 });
    expect(scrolledBy({ viewTop: 4 }, emulator, 2)).toEqual({ viewTop: 'bottom' });
    expect(scrolledBy({ viewTop: 4 }, emulator, 50)).toEqual({ viewTop: 'bottom' });
    expect(scrolledBy(toBottom(), emulator, 3)).toEqual({ viewTop: 'bottom' });
    expect(scrolledBy(toBottom(), emulator, 0)).toEqual({ viewTop: 'bottom' });
  });

  it('has nothing to scroll with no history', async () => {
    const emulator = await filled(2);
    expect(scrolledBy(toBottom(), emulator, -3)).toEqual({ viewTop: 'bottom' });
  });

  it('keeps showing the same lines while output arrives, and follows the output at the bottom', async () => {
    const emulator = await filled(10);
    const scrolled = scrolledBy(toBottom(), emulator, -3);
    const before = topText(emulator, scrolled);
    await emulator.write('\r\nmore-1\r\nmore-2');
    expect(topText(emulator, scrolled)).toBe(before);
    expect(topText(emulator, toBottom())).toBe('line-8');
  });

  it('lowers the view by the lines dropped at the top, so it keeps showing the same lines, and not below the top', async () => {
    const emulator = await filled(10, 6);
    const trims: number[] = [];
    emulator.onTrim((lines) => trims.push(lines));
    let view = scrolledBy(toBottom(), emulator, -3);
    expect(view).toEqual({ viewTop: 3 });
    const before = topText(emulator, view);
    await emulator.write('\r\nmore-1\r\nmore-2');
    view = trims.reduce((current, lines) => afterTrim(current, lines), view);
    expect(trims.reduce((sum, lines) => sum + lines, 0)).toBe(2);
    expect(view).toEqual({ viewTop: 1 });
    expect(topText(emulator, view)).toBe(before);
    expect(afterTrim({ viewTop: 1 }, 5)).toEqual({ viewTop: 0 });
    expect(afterTrim(toBottom(), 5)).toEqual({ viewTop: 'bottom' });
  });

  it('returns to the bottom for a key or a paste sent to the child', async () => {
    const emulator = await filled(10);
    expect(viewTopOf(toBottom(), emulator)).toBe(emulator.screenTop());
    expect(toBottom()).toEqual({ viewTop: 'bottom' });
  });

  it('never shows a view below the first screen line when the history shrank', async () => {
    const emulator = await filled(10);
    await emulator.write('\x1bc');
    expect(viewTopOf({ viewTop: 5 }, emulator)).toBe(emulator.screenTop());
  });
});
