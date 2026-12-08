import { describe, expect, it } from 'vitest';
import { DEFAULT_KEY_TABLE, KEYS, createKeyTable } from '../../src/tui/keys/table.ts';
import { footerRow, infoRow, suggestionHintForms } from '../../src/tui/screen/footer.tsx';
import type { FooterFacts } from '../../src/tui/screen/footer.tsx';

const NEWLINE = 'ctrl+j: new line';
const facts: FooterFacts = {
  mode: 'acceptEdits',
  tokens: 6300,
  contextPercent: 12,
  answer: undefined,
  newline: undefined,
  model: { name: 'ollama/qwen3.8:27b', effort: 'effort: medium' },
};
const withSuggestion = (keys = DEFAULT_KEY_TABLE, overrides: Partial<FooterFacts> = {}): FooterFacts => ({
  ...facts,
  statusHint: suggestionHintForms(keys),
  ...overrides,
});
const row = (given: FooterFacts, width: number, keys = DEFAULT_KEY_TABLE) => footerRow(given, width, keys);
const info = (given: FooterFacts, width: number) => infoRow(given, width, DEFAULT_KEY_TABLE);
const FULL_MODEL = 'ollama/qwen3.8:27b (effort: medium)';

describe('the footer row while a suggestion is shown (single-line state-driven footer)', () => {
  it('renders the accept hint at the right end of the single footer row alongside tokens and context', () => {
    const shown = row(withSuggestion(), 80);
    expect(shown.startsWith('tokens: 6.3k · context: 12%')).toBe(true);
    expect(shown.endsWith('right or tab accept suggestion')).toBe(true);
  });

  it('falls back to a compact accept hint and drops context before dropping the accept hint when narrowing', () => {
    expect(row(withSuggestion(), 50)).toMatch(/^tokens: 6\.3k · context: 12% +right accept$/);
    expect(row(withSuggestion(), 35)).toMatch(/^tokens: 6\.3k +right accept$/);
    expect(row(withSuggestion(), 14)).toBe('right accept');
  });

  it('yields to temporary answer hints and update status, and overrides newline hint', () => {
    const answer = 'Copied 12 chars';
    expect(row(withSuggestion(DEFAULT_KEY_TABLE, { answer }), 100)).toContain(answer);
    expect(row(withSuggestion(DEFAULT_KEY_TABLE, { answer }), 100)).not.toContain('accept');

    expect(row(withSuggestion(DEFAULT_KEY_TABLE, { newline: NEWLINE }), 120)).toContain('accept suggestion');
    expect(row(withSuggestion(DEFAULT_KEY_TABLE, { newline: NEWLINE }), 120)).not.toContain(NEWLINE);
  });

  it('keeps the full model name and effort in the info row where it fits', () => {
    const mode = 'mode: acceptEdits (shift+tab)';
    expect(info(withSuggestion(), 120)).toBe(`${mode}${' '.repeat(120 - mode.length - FULL_MODEL.length)}${FULL_MODEL}`);
    expect(info(withSuggestion(), mode.length + 1 + FULL_MODEL.length)).toBe(`${mode} ${FULL_MODEL}`);
  });

  it('reflects key rebindings for suggestion.accept', () => {
    const rebound = createKeyTable(KEYS.map((key) => (key.id === 'suggestion.accept' ? { ...key, default: ['ctrl+f'] } : key)));
    expect(row(withSuggestion(rebound), 100)).toContain('ctrl+f accept suggestion');
    expect(row(withSuggestion(rebound), 40)).toContain('ctrl+f accept');
  });
});
