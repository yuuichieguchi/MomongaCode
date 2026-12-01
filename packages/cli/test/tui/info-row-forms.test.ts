import { describe, expect, it } from 'vitest';
import { infoRow as infoRowWith } from '../../src/tui/screen/footer.tsx';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';

const infoRow = (facts: Parameters<typeof infoRowWith>[0], width: number) => infoRowWith(facts, width, DEFAULT_KEY_TABLE);

const MODE = 'mode: manual (shift+tab)';
const facts = { mode: 'manual', tokens: 0, contextPercent: 0 as number | undefined, imageInput: false, answer: undefined as string | undefined, newline: 'ctrl+j: new line' as string | undefined };
const withModel = (name: string) => ({ ...facts, model: { name, effort: 'effort: high' } });

describe('the model and effort segment of the info row (3.2 forms)', () => {
  it('drops the effort and keeps the model name when the whole segment does not fit', () => {
    expect(infoRow(withModel('qwen3.8:27b'), 50)).toBe(`${MODE}${' '.repeat(50 - 24 - 11)}qwen3.8:27b`);
    expect(infoRow(withModel('qwen3.8:27b'), 36)).toBe(`${MODE} qwen3.8:27b`);
  });

  it('then cuts the name from its right end with …', () => {
    expect(infoRow(withModel('qwen3.8:27b'), 35)).toBe(`${MODE} qwen3.8:2…`);
    expect(infoRow(withModel('qwen3.8:27b'), 30)).toBe(`${MODE} qwen…`);
    expect(infoRow(withModel('qwen3.8:27b'), 27)).toBe(`${MODE} q…`);
  });

  it('removes the segment only when not even one character and … fit', () => {
    expect(infoRow(withModel('qwen3.8:27b'), 26)).toBe(MODE);
  });

  it('cuts by display width, never splitting a wide character', () => {
    expect(infoRow(withModel('qwen日本'), 31)).toBe(`${MODE}  qwen…`);
    expect(infoRow(withModel('qwen日本'), 32)).toBe(`${MODE} qwen日…`);
  });

  it('never shows the effort without its model, at any width', () => {
    for (let width = 1; width <= 120; width += 1) {
      const row = infoRow(withModel('qwen3.8:27b'), width);
      if (row.includes('effort')) expect(row).toContain('qwen3.8:27b (effort: high)');
    }
  });
});
