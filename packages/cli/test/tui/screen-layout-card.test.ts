import { describe, expect, it, vi } from 'vitest';
import { PROPERTY_TIMEOUT_MS } from '@momonga/testkit';
import { REGIONS, RESERVED_ROWS, allocate, regionAt } from '../../src/tui/screen/layout.ts';
import type { RowRequests } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS } from '../../src/tui/terminal/constants.ts';
import { seeded } from './screen-fakes.ts';

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT_MS });

const none: RowRequests = { header: 0, waiting: 0, inputRows: 1, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: 0, spacer: 0 };
const withChips: RowRequests = { ...none, chips: 1 };

const ZERO = { header: 0, viewport: 0, waiting: 0, invitation: 0, chips: 0, top: 0, menu: 0, lines: 0, input: 0, spacer: 0, info: 0, bottom: 0, footer: 0, subagents: 0, suggestionHint: 0 };
const rowsOf = (given: Partial<typeof ZERO>) => ({ ...ZERO, ...given });
const CARD = { top: 1, input: 1, info: 1, bottom: 1, footer: 1 };

describe('row allocation of the input card', () => {
  it('reserves four rows for the card (its top, one text row, the info row, its bottom), so the reserve is six rows and MIN_ROWS, with the row scrollback keeps for the cursor, seven', () => {
    expect(RESERVED_ROWS).toBe(6);
    expect(MIN_ROWS).toBe(RESERVED_ROWS + 1);
    expect(allocate(24, none)).toEqual(rowsOf({ ...CARD, viewport: 19 }));
    expect(allocate(RESERVED_ROWS, none)).toEqual(rowsOf({ ...CARD, viewport: 1 }));
  });

  it('gives the chips row its one row when the height has room', () => {
    expect(allocate(24, withChips)).toEqual(rowsOf({ ...CARD, viewport: 18, chips: 1 }));
  });

  it('drops the chips row first at RESERVED_ROWS', () => {
    expect(allocate(RESERVED_ROWS, withChips)).toEqual(rowsOf({ ...CARD, viewport: 1 }));
  });

  it('serves input rows, subagents, the second footer row, the invitation and the view header before the chips row', () => {
    expect(allocate(7, { ...withChips, inputRows: 2 })).toMatchObject({ chips: 0, input: 2, info: 1, viewport: 1 });
    expect(allocate(7, { ...withChips, subagents: 1 })).toMatchObject({ chips: 0, subagents: 1, viewport: 1 });
    expect(allocate(7, { ...withChips, footerSecond: 1 })).toMatchObject({ chips: 0, footer: 2, viewport: 1 });
    expect(allocate(7, { ...withChips, invitation: 1 })).toMatchObject({ chips: 0, invitation: 1, viewport: 1 });
    expect(allocate(7, { ...withChips, header: 1 })).toMatchObject({ chips: 0, header: 1, viewport: 1 });
  });

  it('serves the chips row before the waiting row, the menu and the lines', () => {
    expect(allocate(7, { ...withChips, waiting: 1 })).toMatchObject({ chips: 1, waiting: 0, viewport: 1 });
    expect(allocate(7, { ...withChips, menu: 3 })).toMatchObject({ chips: 1, menu: 0, viewport: 1 });
    expect(allocate(7, { ...withChips, lines: 2 })).toMatchObject({ chips: 1, lines: 0, viewport: 1 });
  });

  it('gives the chips row a top gap row when shown with viewport room, dropping the gap before waiting, menu, lines, and the chips row itself', () => {
    expect(allocate(24, { ...none, chips: 2 })).toEqual(rowsOf({ ...CARD, viewport: 17, chips: 2 }));
    expect(allocate(24, { ...none, chips: 2, waiting: 1 })).toEqual(rowsOf({ ...CARD, viewport: 16, waiting: 1, chips: 2 }));
    expect(allocate(24, { ...none, chips: 2, panel: 5 }).chips).toBe(0);
    expect(allocate(10, { ...none, chips: 2 })).toMatchObject({ chips: 1, viewport: 4 });
    expect(allocate(11, { ...none, chips: 2 })).toMatchObject({ chips: 2, viewport: 4 });
    expect(allocate(11, { ...none, chips: 2, waiting: 1 })).toMatchObject({ chips: 1, waiting: 1, viewport: 4 });
    expect(allocate(11, { ...none, chips: 2, menu: 1 })).toMatchObject({ chips: 1, menu: 1, viewport: 4 });
    expect(allocate(11, { ...none, chips: 2, lines: 1 })).toMatchObject({ chips: 1, lines: 1, viewport: 4 });
    expect(allocate(12, { ...none, chips: 2, waiting: 1 })).toMatchObject({ chips: 2, waiting: 1, viewport: 4 });
  });

  it('sums to the height and keeps the chips row within its request, for any height and requests', () => {
    const random = seeded(41);
    for (let round = 0; round < 2000; round += 1) {
      const height = RESERVED_ROWS + Math.floor(random() * 60);
      const asked: RowRequests = {
        header: Math.floor(random() * 2),
        waiting: Math.floor(random() * 2),
        inputRows: 1 + Math.floor(random() * 20),
        invitation: Math.floor(random() * 2),
        menu: Math.floor(random() * 20),
        subagents: Math.floor(random() * 8),
        footerSecond: Math.floor(random() * 2),
        suggestionHint: Math.floor(random() * 2),
        lines: Math.floor(random() * 6),
        panel: undefined,
        chips: Math.floor(random() * 2),
        spacer: 0,
      };
      const rows = allocate(height, asked);
      expect(Object.values(rows).reduce((total, value) => total + value, 0)).toBe(height);
      expect(rows.chips).toBeLessThanOrEqual(asked.chips);
      expect(rows.top + rows.input + rows.info + rows.bottom).toBeGreaterThanOrEqual(4);
      const more = allocate(height, { ...asked, waiting: 1, menu: asked.menu + 3, lines: asked.lines + 2 });
      expect(more.chips).toBe(rows.chips);
      expect(more.input).toBe(rows.input);
    }
  });
});

describe('regionAt with the chips row', () => {
  it('places the chips row above the card and the invitation below the bottom border', () => {
    expect(REGIONS).toEqual(['header', 'viewport', 'waiting', 'chips', 'top', 'menu', 'lines', 'input', 'spacer', 'info', 'bottom', 'invitation', 'footer', 'subagents', 'suggestionHint']);
  });

  it('finds the chips row, card top, the text and info rows and the card bottom in that order', () => {
    const rows = allocate(24, withChips);
    expect(regionAt(rows, 18, 0)).toEqual({ region: 'viewport', row: 17 });
    expect(regionAt(rows, 19, 0)).toEqual({ region: 'chips', row: 0 });
    expect(regionAt(rows, 20, 0)).toEqual({ region: 'top', row: 0 });
    expect(regionAt(rows, 21, 0)).toEqual({ region: 'input', row: 0 });
    expect(regionAt(rows, 22, 0)).toEqual({ region: 'info', row: 0 });
    expect(regionAt(rows, 23, 0)).toEqual({ region: 'bottom', row: 0 });
    expect(regionAt(rows, 24, 0)).toEqual({ region: 'footer', row: 0 });
    expect(regionAt(rows, 25, 0)).toBeUndefined();
  });
});

const regionsTopDown = (rows: ReturnType<typeof allocate>, height: number): string[] => {
  const seen: string[] = [];
  for (let row = 1; row <= height; row += 1) {
    const region = regionAt(rows, row, 0)?.region;
    if (region !== undefined && seen.at(-1) !== region) seen.push(region);
  }
  return seen;
};

const firstRowOf = (rows: ReturnType<typeof allocate>, height: number, region: string): number => {
  for (let row = 1; row <= height; row += 1) if (regionAt(rows, row, 0)?.region === region) return row;
  return -1;
};

describe('the card in the vertical order (P1)', () => {
  const everything = { ...none, waiting: 1, invitation: 1, menu: 2, lines: 1, chips: 1 } as RowRequests;

  it('gives the invitation line its own region, apart from the menu', () => {
    const rows = allocate(30, everything) as Record<string, number>;
    expect(rows['invitation']).toBe(1);
    expect(rows['menu']).toBe(2);
  });

  it('stands the waiting row and the chips above the card, the menu and lines inside it, and the invitation below its bottom border', () => {
    const order = regionsTopDown(allocate(30, everything), 30);
    expect(order).toEqual(['viewport', 'waiting', 'chips', 'top', 'menu', 'lines', 'input', 'info', 'bottom', 'invitation', 'footer']);
  });

  it('keeps the text rows where they are when only the waiting row, the menu, the lines or the chips change', () => {
    const base = firstRowOf(allocate(30, none), 30, 'input');
    for (const change of [{ waiting: 1 }, { menu: 4 }, { lines: 2 }, { chips: 1 }, { chips: 2 }, { waiting: 1, menu: 3, lines: 2, chips: 1 }, { waiting: 1, menu: 3, lines: 2, chips: 2 }]) {
      const rows = allocate(30, { ...none, ...change } as RowRequests);
      expect(firstRowOf(rows, 30, 'input')).toBe(base);
      expect(firstRowOf(rows, 30, 'top')).toBeGreaterThan(0);
    }
  });
});
