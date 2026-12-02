import { describe, expect, it } from 'vitest';
import { CLEAR_SCREEN_AND_HISTORY, SCROLLBACK_REPRINT_WAIT_MS } from '../../src/tui/screen/constants.ts';
import { handOut } from '../../src/tui/screen/history-feed.ts';
import * as layout from '../../src/tui/screen/layout.ts';
import { allocate, cutLive, panelRowsCap, REGIONS } from '../../src/tui/screen/layout.ts';
import type { RowAllocation, RowRequests } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS } from '../../src/tui/terminal/constants.ts';
import { finalRowsOf } from '../../src/tui/screen/row-cache.ts';

const SMALL = Array.from({ length: 9 }, (_, value) => value);
const POSITIVE = SMALL.filter((value) => value >= 1);

const cutByRule = (total: number, budget: number, markerRows: number): { first: number; earlier: number } => {
  if (total <= budget) return { first: 0, earlier: 0 };
  const listRows = budget - markerRows;
  if (listRows >= 1) return { first: total - listRows, earlier: total - listRows };
  return { first: total - budget, earlier: 0 };
};

const handOutByRule = (final: number, offset: number, room: number): { from: number; to: number } => {
  const from = Math.min(offset, final);
  return { from, to: Math.min(final, from + room) };
};

const shownRows = (total: number, budget: number, markerRows: number): number => {
  const { first, earlier } = cutLive(total, budget, markerRows);
  return total - first + (earlier === 0 ? 0 : markerRows);
};

describe('the cut of the live rows (cutLive, S3)', () => {
  it('keeps every row when the list fits, and cuts as hand-computed when it does not', () => {
    expect(cutLive(0, 1, 1)).toEqual({ first: 0, earlier: 0 });
    expect(cutLive(3, 3, 1)).toEqual({ first: 0, earlier: 0 });
    expect(cutLive(10, 4, 1)).toEqual({ first: 7, earlier: 7 });
    expect(cutLive(10, 3, 2)).toEqual({ first: 9, earlier: 9 });
    expect(cutLive(10, 2, 2)).toEqual({ first: 8, earlier: 0 });
    expect(cutLive(10, 1, 1)).toEqual({ first: 9, earlier: 0 });
    expect(cutLive(2, 1, 1)).toEqual({ first: 1, earlier: 0 });
    expect(cutLive(8, 7, 1)).toEqual({ first: 2, earlier: 2 });
  });

  it('follows the rule at every total in 0..8, budget and marker rows in 1..8', () => {
    const differing: string[] = [];
    for (const total of SMALL)
      for (const budget of POSITIVE)
        for (const markerRows of POSITIVE) {
          const got = cutLive(total, budget, markerRows);
          const want = cutByRule(total, budget, markerRows);
          if (got.first !== want.first || got.earlier !== want.earlier) differing.push(`cutLive(${total}, ${budget}, ${markerRows}) = ${JSON.stringify(got)}, the rule says ${JSON.stringify(want)}`);
        }
    expect(differing).toEqual([]);
  });

  it('never shows more rows than the budget, counting the rows of the earlier-lines row', () => {
    const over: string[] = [];
    for (const total of SMALL) for (const budget of POSITIVE) for (const markerRows of POSITIVE) if (shownRows(total, budget, markerRows) > budget) over.push(`${total}/${budget}/${markerRows}`);
    expect(over).toEqual([]);
  });

  it('shows the last rows of the list, at least one when there is one, and counts as earlier only all of the rows it leaves out or none', () => {
    const broken: string[] = [];
    for (const total of SMALL)
      for (const budget of POSITIVE)
        for (const markerRows of POSITIVE) {
          const { first, earlier } = cutLive(total, budget, markerRows);
          const shown = total - first;
          if (first < 0 || first > total) broken.push(`${total}/${budget}/${markerRows}: first ${first}`);
          if (total > 0 && shown < 1) broken.push(`${total}/${budget}/${markerRows}: no row shown`);
          if (earlier !== 0 && earlier !== first) broken.push(`${total}/${budget}/${markerRows}: earlier ${earlier}, first ${first}`);
          if (total > budget && shown + (earlier === 0 ? 0 : markerRows) !== budget) broken.push(`${total}/${budget}/${markerRows}: the cut list does not fill the budget`);
        }
    expect(broken).toEqual([]);
  });
});

describe('the rows of one entry handed in one turn (handOut, S2)', () => {
  it('hands from the offset up to the final rows and the room, as hand-computed', () => {
    expect(handOut(10, 0, 200)).toEqual({ from: 0, to: 10 });
    expect(handOut(10, 4, 3)).toEqual({ from: 4, to: 7 });
    expect(handOut(10, 8, 5)).toEqual({ from: 8, to: 10 });
    expect(handOut(5, 5, 3)).toEqual({ from: 5, to: 5 });
    expect(handOut(3, 6, 4)).toEqual({ from: 3, to: 3 });
    expect(handOut(7, 2, 0)).toEqual({ from: 2, to: 2 });
    expect(handOut(0, 0, 8)).toEqual({ from: 0, to: 0 });
  });

  it('follows the rule at every final, offset and room in 0..8', () => {
    const differing: string[] = [];
    for (const final of SMALL)
      for (const offset of SMALL)
        for (const room of SMALL) {
          const got = handOut(final, offset, room);
          const want = handOutByRule(final, offset, room);
          if (got.from !== want.from || got.to !== want.to) differing.push(`handOut(${final}, ${offset}, ${room}) = ${JSON.stringify(got)}, the rule says ${JSON.stringify(want)}`);
        }
    expect(differing).toEqual([]);
  });

  it('never passes the final rows, never takes more than the room, never goes backwards, and hands nothing at or past the final rows', () => {
    const broken: string[] = [];
    for (const final of SMALL)
      for (const offset of SMALL)
        for (const room of SMALL) {
          const { from, to } = handOut(final, offset, room);
          if (to > final) broken.push(`${final}/${offset}/${room}: to ${to} passes final`);
          if (to - from > room) broken.push(`${final}/${offset}/${room}: ${to - from} rows for room ${room}`);
          if (from > to) broken.push(`${final}/${offset}/${room}: from ${from} > to ${to}`);
          if (offset >= final && to !== from) broken.push(`${final}/${offset}/${room}: rows handed at or past the final rows`);
          if (offset < final && room > 0 && from !== offset) broken.push(`${final}/${offset}/${room}: does not start at the offset`);
        }
    expect(broken).toEqual([]);
  });
});

describe('the final rows of an open answer (finalRowsOf, S2.2)', () => {
  it('counts the committed rows minus the open code block, never below zero, at every value in 0..8', () => {
    expect(finalRowsOf(5, 2)).toBe(3);
    expect(finalRowsOf(2, 5)).toBe(0);
    expect(finalRowsOf(0, 0)).toBe(0);
    const differing: string[] = [];
    for (const parsedRows of SMALL) for (const codeRows of SMALL) if (finalRowsOf(parsedRows, codeRows) !== Math.max(0, parsedRows - codeRows)) differing.push(`${parsedRows}/${codeRows}`);
    expect(differing).toEqual([]);
  });
});

describe('the constants of the scrollback reprint (S5)', () => {
  it('waits 120 ms and clears the screen, the history and homes the cursor', () => {
    expect(SCROLLBACK_REPRINT_WAIT_MS).toBe(120);
    expect(CLEAR_SCREEN_AND_HISTORY).toBe('\u001b[2J\u001b[3J\u001b[H');
  });
});

const REQUEST_VALUES = [0, 1, 2, 7] as const;

type ScrollbackRows = (rows: number, requests: RowRequests, panelRows: number | undefined) => RowAllocation;

const scrollbackRowsOf = (): ScrollbackRows => {
  const found = (layout as Record<string, unknown>)['scrollbackRows'];
  if (typeof found !== 'function') throw new Error('scrollbackRows is not exported by screen/layout.ts');
  return found as ScrollbackRows;
};

const sampledRequests = (): RowRequests[] => {
  const sampled: RowRequests[] = [];
  for (const waiting of REQUEST_VALUES) {
    for (const inputRows of REQUEST_VALUES) {
      for (const menu of REQUEST_VALUES) {
        for (const subagents of REQUEST_VALUES) {
          for (const footerSecond of [0, 1, 2]) {
            sampled.push({ header: subagents % 2, waiting: waiting === 0 ? 0 : 1, inputRows, invitation: menu % 2, menu, subagents, footerSecond, suggestionHint: menu % 2, lines: inputRows, panel: undefined, chips: (waiting + menu) % 2, spacer: 0 });
          }
        }
      }
    }
  }
  return sampled;
};

const sumOf = (allocation: RowAllocation): number => REGIONS.reduce((sum, region) => sum + allocation[region], 0);

describe('the rows the scrollback view draws (scrollbackRows, S1, S4)', () => {
  it('the reviewer\'s case: 24 rows, waiting 1, lines 1, three subagents, two footer rows and the tool view in the input slot fit in 23 rows', () => {
    const requests: RowRequests = { header: 0, waiting: 1, inputRows: 1, invitation: 0, menu: 0, subagents: 3, footerSecond: 2, suggestionHint: 0, lines: 1, panel: undefined, chips: 1, spacer: 0 };
    const allocation = scrollbackRowsOf()(24, requests, panelRowsCap(23));
    expect(allocation.viewport).toBeGreaterThanOrEqual(1);
    expect(sumOf(allocation)).toBeLessThanOrEqual(23);
  });

  it('with a panel-like view (tool view, inspector) in the input slot, every region together is at most rows − 1 and the live rows keep at least one row, at every height from MIN_ROWS to 40', () => {
    const scrollbackRows = scrollbackRowsOf();
    const broken: string[] = [];
    for (let rows = MIN_ROWS; rows <= 40; rows += 1) {
      for (const requests of sampledRequests()) {
        for (const panelRows of [1, 3, panelRowsCap(rows - 1), rows, 500]) {
          const allocation = scrollbackRows(rows, requests, panelRows);
          if (allocation.viewport < 1 || sumOf(allocation) > rows - 1) broken.push(`rows ${rows}, panel ${panelRows}, ${JSON.stringify(requests)}: ${JSON.stringify(allocation)}`);
        }
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
  });

  it('with no panel it is allocate(rows − 1) with the live rows taking the rest, at every height from MIN_ROWS to 40', () => {
    const scrollbackRows = scrollbackRowsOf();
    const broken: string[] = [];
    for (let rows = MIN_ROWS; rows <= 40; rows += 1) {
      for (const requests of sampledRequests()) {
        const allocated = allocate(rows - 1, requests);
        const others = sumOf(allocated) - allocated.viewport;
        const expected = { ...allocated, viewport: Math.max(1, rows - 1 - others) };
        const allocation = scrollbackRows(rows, requests, undefined);
        if (JSON.stringify(allocation) !== JSON.stringify(expected) || sumOf(allocation) > rows - 1 || allocation.viewport < 1) broken.push(`rows ${rows}, ${JSON.stringify(requests)}: ${JSON.stringify(allocation)} not ${JSON.stringify(expected)}`);
      }
    }
    expect(broken.slice(0, 5)).toEqual([]);
  });

  it('allocate(rows − 1) alone already keeps the live rows at one row or more and the sum at rows − 1, so the contract can hold at every sampled input (guard, passes today)', () => {
    for (let rows = MIN_ROWS; rows <= 40; rows += 1) {
      for (const requests of sampledRequests()) {
        for (const panel of [undefined, 1, panelRowsCap(rows - 1)]) {
          const allocated = allocate(rows - 1, { ...requests, panel });
          expect(allocated.viewport).toBeGreaterThanOrEqual(1);
          expect(sumOf(allocated)).toBe(rows - 1);
        }
      }
    }
  });
});
