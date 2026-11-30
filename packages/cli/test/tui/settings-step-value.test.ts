import { describe, expect, it } from 'vitest';
import { stepValue } from '../../src/tui/settings/step-value.ts';

const LETTERS = ['a', 'b', 'c', 'd'] as const;
const every = (): boolean => true;
const only = (...allowed: string[]) => (value: string): boolean => allowed.includes(value);

describe('stepValue', () => {
  it.each([
    ['a', 1, 'b'],
    ['b', 1, 'c'],
    ['c', 1, 'd'],
    ['d', 1, 'a'],
    ['a', -1, 'd'],
    ['b', -1, 'a'],
    ['c', -1, 'b'],
    ['d', -1, 'c'],
  ] as const)('from %s in direction %i takes %s when every value is usable', (current, direction, expected) => {
    expect(stepValue(LETTERS, current, direction, every)).toBe(expected);
  });

  it.each([
    ['a', 1, 'd'],
    ['a', -1, 'd'],
    ['d', 1, 'a'],
    ['d', -1, 'a'],
  ] as const)('from %s in direction %i skips the unusable b and c and takes %s', (current, direction, expected) => {
    expect(stepValue(LETTERS, current, direction, only('a', 'd'))).toBe(expected);
  });

  it.each([
    ['b', 1, 'd'],
    ['b', -1, 'a'],
    ['c', 1, 'd'],
    ['c', -1, 'a'],
  ] as const)('starts from the unusable current %s in direction %i and takes %s', (current, direction, expected) => {
    expect(stepValue(LETTERS, current, direction, only('a', 'd'))).toBe(expected);
  });

  it('starts before the first value for +1 and after the last for -1 when the current value is not in the ring', () => {
    expect(stepValue(LETTERS, 'x', 1, every)).toBe('a');
    expect(stepValue(LETTERS, 'x', -1, every)).toBe('d');
    expect(stepValue(LETTERS, 'x', 1, only('c', 'd'))).toBe('c');
    expect(stepValue(LETTERS, 'x', -1, only('a', 'b'))).toBe('b');
  });

  it('keeps the current value when no other value is usable', () => {
    expect(stepValue(LETTERS, 'b', 1, only('b'))).toBe('b');
    expect(stepValue(LETTERS, 'b', -1, only('b'))).toBe('b');
    expect(stepValue(LETTERS, 'b', 1, () => false)).toBe('b');
    expect(stepValue(LETTERS, 'x', -1, () => false)).toBe('x');
    expect(stepValue(['only'], 'only', 1, every)).toBe('only');
  });

  it('turns an on/off pair over both ways', () => {
    expect(stepValue([false, true], false, 1, every)).toBe(true);
    expect(stepValue([false, true], true, 1, every)).toBe(false);
    expect(stepValue([false, true], false, -1, every)).toBe(true);
    expect(stepValue([false, true], true, -1, every)).toBe(false);
  });

  it('lands on none from seatbelt in both directions when only seatbelt and none are usable', () => {
    const kinds = ['seatbelt', 'bubblewrap', 'mxc', 'none'] as const;
    const usable = only('seatbelt', 'none');
    expect(stepValue(kinds, 'seatbelt', 1, usable)).toBe('none');
    expect(stepValue(kinds, 'seatbelt', -1, usable)).toBe('none');
    expect(stepValue(kinds, 'none', 1, usable)).toBe('seatbelt');
    expect(stepValue(kinds, 'bubblewrap', 1, usable)).toBe('none');
    expect(stepValue(kinds, 'bubblewrap', -1, usable)).toBe('seatbelt');
  });
});
