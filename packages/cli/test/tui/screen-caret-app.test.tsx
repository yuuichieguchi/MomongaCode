import { describe, expect, it, vi } from 'vitest';
import { KEYS, untilFrame } from '../ink-helpers.ts';
import { start, type } from '../tui-harness.tsx';

type CaretPosition = { x: number; y: number } | undefined;

const caret = vi.hoisted(() => ({ latest: undefined as { x: number; y: number } | undefined }));

vi.mock('ink', async (original) => ({
  ...(await original<typeof import('ink')>()),
  useCursor: () => ({
    setCursorPosition: (position: CaretPosition): void => {
      caret.latest = position;
    },
  }),
}));

const INPUT_ROW = /(?:Ask anything|esc to return|^│ \/)/;
const BOX_TOP_ROWS = 1;

const inputRowOf = (frame: string): number => frame.split('\n').findLastIndex((line) => INPUT_ROW.test(line) && !line.includes('› '));

describe('the caret of the input in scrollback mode (P-199)', () => {
  it('is on the row of the input in every frame, also in the frame that puts the command menu above the input', async () => {
    const { app } = await start({}, {}, { columns: 80, rows: 24, screen: 'scrollback' });
    const settled = await untilFrame(app, '◇ manual');
    const offset = inputRowOf(settled) - ((caret.latest?.y ?? Number.NaN) - BOX_TOP_ROWS);
    const seen: { row: number; caretRow: number | undefined; frame: string }[] = [];
    app.stdout.on('write', (frame: string) => {
      const row = inputRowOf(frame);
      if (row >= 0) seen.push({ row, caretRow: caret.latest === undefined ? undefined : caret.latest.y - BOX_TOP_ROWS + offset, frame });
    });
    app.stdin.write('/');
    const menu = await untilFrame(app, '/help');
    expect(inputRowOf(menu)).toBeGreaterThan(inputRowOf(settled));
    expect(seen.length).toBeGreaterThan(0);
    for (const { row, caretRow, frame } of seen) expect(caretRow, frame).toBe(row);
    app.unmount();
  });

  it('keeps InputBox visible with a return hint and clears caret position when Agent Inspector opens in fullscreen, and restores both on close', async () => {
    const { app } = await start({}, {}, { columns: 100, rows: 30, screen: 'fullscreen' });
    const settled = await untilFrame(app, '◇ manual');
    expect(inputRowOf(settled)).toBeGreaterThanOrEqual(0);
    expect(caret.latest).toBeDefined();

    await type(app, '/inspect', '/inspect');
    app.stdin.write(KEYS.enter);
    const openFrame = await untilFrame(app, 'MOMONGACODE / AGENT INSPECTOR');
    expect(inputRowOf(openFrame)).toBeGreaterThanOrEqual(0);
    expect(openFrame).toContain('esc to return');
    expect(caret.latest).toBeUndefined();

    app.stdin.write(KEYS.escape);
    const closedFrame = await untilFrame(app, (text) => !text.includes('MOMONGACODE / AGENT INSPECTOR') && text.includes('◇ manual'));
    expect(inputRowOf(closedFrame)).toBeGreaterThanOrEqual(0);
    expect(closedFrame).not.toContain('esc to return');
    expect(caret.latest).toBeDefined();
    app.unmount();
  });
});
