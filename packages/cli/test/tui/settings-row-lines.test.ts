import { describe, expect, it } from 'vitest';
import { rowLines } from '../../src/tui/settings/row-lines.ts';

describe('rowLines', () => {
  it('puts the value at the value column on the label line when both fit', () => {
    expect(rowLines('Theme', 'auto', 10, 20)).toEqual(['Theme     auto']);
    expect(rowLines('Mouse', 'on', 12, 80)).toEqual(['Mouse       on']);
  });

  it('keeps the value at the column when the label leaves exactly two cells before it', () => {
    expect(rowLines('abcdefgh', 'on', 10, 20)).toEqual(['abcdefgh  on']);
  });

  it('starts the value two cells after a label that reaches closer than two cells to the column', () => {
    expect(rowLines('abcdefghi', 'on', 10, 20)).toEqual(['abcdefghi  on']);
    expect(rowLines('abcdefghij', 'on', 10, 20)).toEqual(['abcdefghij  on']);
    expect(rowLines('abcdefghijklm', 'on', 10, 20)).toEqual(['abcdefghijklm  on']);
  });

  it('keeps the value at the column when it ends exactly at the last cell', () => {
    expect(rowLines('Theme', '0123456789', 10, 20)).toEqual(['Theme     0123456789']);
  });

  it('starts the value two cells after the label when it would pass the width from the column', () => {
    expect(rowLines('Theme', '01234567890', 10, 20)).toEqual(['Theme  01234567890']);
    expect(rowLines('abcd', '12345', 10, 11)).toEqual(['abcd  12345']);
  });

  it('puts the value on a second line, four spaces in, when label, two spaces and value do not fit', () => {
    expect(rowLines('abcd', '12345', 10, 10)).toEqual(['abcd', '    12345']);
    expect(rowLines('Theme', '0123456789abcd', 10, 20)).toEqual(['Theme', '    0123456789abcd']);
    expect(rowLines('Notify when a run ends or needs you', 'auto', 47, 40)).toEqual(['Notify when a run ends or needs you', '    auto']);
  });

  it('measures wide characters by their cells', () => {
    expect(rowLines('設定', 'オン', 10, 20)).toEqual(['設定      オン']);
    expect(rowLines('あいうえお', 'オン', 10, 16)).toEqual(['あいうえお  オン']);
    expect(rowLines('あいうえお', 'オン', 10, 15)).toEqual(['あいうえお', '    オン']);
    expect(rowLines('ab', '日本語', 10, 15)).toEqual(['ab  日本語']);
  });

  it('gives one line with the label alone for an empty value', () => {
    expect(rowLines('Models ›', '', 10, 20)).toEqual(['Models ›']);
    expect(rowLines('a label longer than the value column', '', 10, 20)).toEqual(['a label longer than the value column']);
  });
});
