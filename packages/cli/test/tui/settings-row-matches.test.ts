import { describe, expect, it } from 'vitest';
import { rowMatches } from '../../src/tui/settings/row-matches.ts';

const ROW = { label: 'Screen mode at start', value: 'fullscreen', description: 'Chooses whether the terminal UI fills the screen.', section: 'Display' } as const;

describe('rowMatches', () => {
  it('matches every row with an empty query', () => {
    expect(rowMatches(ROW, '')).toBe(true);
    expect(rowMatches({ label: '', value: '', description: '', section: '' }, '')).toBe(true);
  });

  it.each([
    ['mode', 'the label'],
    ['FULLSCREEN', 'the value, ignoring case'],
    ['terminal ui', 'the description, ignoring case'],
    ['displ', 'the section'],
    ['DISPLAY', 'the section, ignoring case'],
    ['Screen mode at start', 'the whole label'],
  ])('matches %j in %s', (query) => {
    expect(rowMatches(ROW, query)).toBe(true);
  });

  it.each(['zq7', 'mode at  start', 'Display Screen', 'fullscreenx', 'startfull'])('does not match %j, which no single field contains', (query) => {
    expect(rowMatches(ROW, query)).toBe(false);
  });

  it('matches each field on its own and not the others', () => {
    const empty = { label: '', value: '', description: '', section: '' };
    for (const field of ['label', 'value', 'description', 'section'] as const) {
      expect(rowMatches({ ...empty, [field]: 'Alpha' }, 'alp'), field).toBe(true);
      expect(rowMatches({ ...empty, [field]: 'Alpha' }, 'beta'), field).toBe(false);
    }
  });

  it('treats a space in the query as a character to find', () => {
    expect(rowMatches(ROW, ' ')).toBe(true);
    expect(rowMatches({ label: 'Mouse', value: 'on', description: 'x', section: 'Display' }, ' ')).toBe(false);
  });
});
