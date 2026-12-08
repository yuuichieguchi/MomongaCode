import { describe, expect, it, vi } from 'vitest';
import { TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { startOnModedTerminal } from './terminal-app.tsx';
import { mainPaneOf } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const MODEL = 'ollama/qwen3.8:27b-instruct-q4km';
const REASONING = { [MODEL]: { control: 'reasoning_effort', lowest: 'low' } } as const;

const lastRowIs = (text: string, columns = 100) => (lines: string[]): boolean => mainPaneOf(lines.join('\n'), columns).at(-1)?.trim() === text;

describe('the model line under a panel that asks for the model, at narrow widths (3.2 forms)', () => {
  it('drops the effort first, then cuts the name with …, and never shows the effort without the name', async () => {
    const app = await startOnModedTerminal({ columns: 100, rows: 30, screen: 'fullscreen' }, { session: { model: MODEL }, models: [MODEL], reasoning: REASONING });
    await app.type('/model\r', (lines) => lines.some((line) => line.includes('Model settings')), 'the model list is open');
    await app.type('2', lastRowIs(`${MODEL} (effort: medium)`, 100), 'the hub names the model with its effort');
    const expected: readonly (readonly [number, string])[] = [
      [60, `${MODEL} (effort: medium)`],
      [49, `${MODEL} (effort: medium)`],
      [48, MODEL],
      [32, MODEL],
      [31, 'ollama/qwen3.8:27b-instruct-q4…'],
      [24, 'ollama/qwen3.8:27b-inst…'],
    ];
    for (const [columns, row] of expected) {
      await app.resize(columns, 30);
      const screen = await app.type('', lastRowIs(row, columns), `the model line at ${columns} columns`);
      const footer = mainPaneOf(screen.join('\n'), columns).at(-1)?.trim() ?? '';
      if (footer.includes('effort')) expect(footer).toContain(`${MODEL} (effort: medium)`);
    }
    app.close();
  });
});
