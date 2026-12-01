import { describe, expect, it } from 'vitest';
import { DEFAULT_KEY_TABLE, KEYS, createKeyTable } from '../../src/tui/keys/table.ts';
import { footerRow, footerSegments, infoRow } from '../../src/tui/screen/footer.tsx';
import type { FooterFacts } from '../../src/tui/screen/footer.tsx';

const NEWLINE = 'ctrl+j: new line';
const facts: FooterFacts = {
  mode: 'acceptEdits',
  tokens: 6300,
  contextPercent: 12,
  imageInput: false,
  answer: undefined,
  newline: NEWLINE,
  model: { name: 'ollama/qwen3.8:27b', effort: 'effort: medium' },
};
const withSuggestion = (overrides: Partial<FooterFacts> = {}): FooterFacts => ({ ...facts, ...overrides, suggestion: true }) as FooterFacts;
const row = (given: FooterFacts, width: number) => footerRow(given, width, DEFAULT_KEY_TABLE);
const info = (given: FooterFacts, width: number) => infoRow(given, width, DEFAULT_KEY_TABLE);
const FULL_MODEL = 'ollama/qwen3.8:27b (effort: medium)';

describe('the footer row while a suggestion is shown (1C: the accept hint has its own row)', () => {
  it('is the row it would be without a suggestion at every width from 1 to 200', () => {
    for (let width = 1; width <= 200; width += 1) expect(row(withSuggestion(), width), `width ${width}`).toBe(row(facts, width));
  });

  it('is the row it would be without a suggestion beside an answer to the last key', () => {
    const answer = 'Copied 12 chars';
    for (const width of [20, 60, 80, 120, 200]) expect(row(withSuggestion({ answer }), width), `width ${width}`).toBe(row({ ...facts, answer }, width));
  });

  it('keeps the full model name and effort in the info row where it fits, and the footer row as it is without a suggestion', () => {
    const mode = 'mode: acceptEdits (shift+tab)';
    expect(info(withSuggestion(), 120)).toBe(`${mode}${' '.repeat(120 - mode.length - FULL_MODEL.length)}${FULL_MODEL}`);
    expect(info(withSuggestion(), mode.length + 1 + FULL_MODEL.length)).toBe(`${mode} ${FULL_MODEL}`);
    expect(row(withSuggestion(), 120)).toBe(`tokens: 6.3k · context: 12%${' '.repeat(120 - 27 - NEWLINE.length)}${NEWLINE}`);
  });

  it('never carries the accept hint, at any width and after a rebinding', () => {
    const rebound = createKeyTable(KEYS.map((key) => (key.id === 'suggestion.accept' ? { ...key, default: ['ctrl+f'] } : key)));
    for (const keys of [DEFAULT_KEY_TABLE, rebound]) {
      expect(footerSegments(withSuggestion(), keys).flatMap((segment) => segment.forms).filter((form) => form.includes('accept suggestion'))).toEqual([]);
      for (let width = 1; width <= 200; width += 1) expect(footerRow(withSuggestion(), width, keys), `width ${width}`).not.toContain('accept suggestion');
    }
  });
});
