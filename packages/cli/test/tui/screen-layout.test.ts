import { describe, expect, it, vi } from 'vitest';
import { PROPERTY_TIMEOUT_MS } from '@momonga/testkit';
import { footerRow as footerRowWith, infoRow as infoRowWith, planBadgeOf } from '../../src/tui/screen/footer.tsx';
import { PANE_BASE_REQUESTS, PANE_BORDER_ROWS, PANE_MIN_CHILD_ROWS, RESERVED_ROWS, allocate, infoRowOf, inputTopOf, layoutRowsOf, naturalRows, paneBaseViewport, paneFits, paneRowsOf, panelRowsCap, regionAt } from '../../src/tui/screen/layout.ts';
import { MIN_ROWS } from '../../src/tui/terminal/constants.ts';
import type { RowRequests } from '../../src/tui/screen/layout.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import { seeded } from './screen-fakes.ts';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';

vi.setConfig({ testTimeout: PROPERTY_TIMEOUT_MS });

const footerRow = (facts: Parameters<typeof footerRowWith>[0], width: number) => footerRowWith(facts, width, DEFAULT_KEY_TABLE);
const infoRow = (facts: Parameters<typeof infoRowWith>[0], width: number) => infoRowWith(facts, width, DEFAULT_KEY_TABLE);

const none: RowRequests = { header: 0, waiting: 0, inputRows: 1, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: 0, spacer: 0 };

const sumOf = (rows: ReturnType<typeof allocate>): number => Object.values(rows).reduce((total, value) => total + value, 0);

describe('row allocation', () => {
  it('gives the card its top, one text row, the info row and its bottom, the footer one and the rest to the viewport when nothing else asks', () => {
    expect(allocate(24, none)).toEqual({ header: 0, viewport: 19, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
    expect(allocate(RESERVED_ROWS, none)).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
  });

  it('serves the rows at and below the input first (input rows, subagents, second footer row), then the rows above it (waiting row, menu, lines)', () => {
    const asked: RowRequests = { header: 0, waiting: 1, inputRows: 9, invitation: 0, menu: 9, subagents: 9, footerSecond: 1, suggestionHint: 0, lines: 9, panel: undefined, chips: 0, spacer: 1 };
    expect(allocate(6, asked)).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
    expect(allocate(8, asked)).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 2, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 1, suggestionHint: 0 });
    expect(allocate(30, asked)).toEqual({ header: 0, viewport: 1, waiting: 1, invitation: 0, chips: 0, top: 1, menu: 8, lines: 0, input: 9, spacer: 1, info: 1, bottom: 1, footer: 2, subagents: 5, suggestionHint: 0 });
    expect(allocate(60, asked)).toEqual({ header: 0, viewport: 21, waiting: 1, invitation: 0, chips: 0, top: 1, menu: 9, lines: 9, input: 9, spacer: 1, info: 1, bottom: 1, footer: 2, subagents: 5, suggestionHint: 0 });
  });

  it('caps the input rows and the menu at a third of the height and the subagent rows at five or a sixth', () => {
    const asked: RowRequests = { ...none, inputRows: 100, menu: 100, subagents: 100 };
    const rows = allocate(24, asked);
    expect(rows.input).toBe(8);
    expect(rows.menu).toBeLessThanOrEqual(8);
    expect(rows.subagents).toBeLessThanOrEqual(4);
    expect(allocate(60, asked).subagents).toBe(5);
  });

  it('gives a prompt panel the place of the input and the menu, at most the height less four', () => {
    expect(allocate(24, { ...none, panel: 9, menu: 5, inputRows: 4 })).toEqual({ header: 0, viewport: 14, waiting: 0, invitation: 0, chips: 0, top: 0, menu: 0, lines: 0, input: 9, spacer: 0, info: 0, bottom: 0, footer: 1, subagents: 0, suggestionHint: 0 });
    expect(allocate(24, { ...none, panel: 90, waiting: 1 }).input).toBe(20);
    expect(allocate(24, { ...none, panel: 90, waiting: 1 }).viewport).toBe(2);
  });

  it('always leaves the viewport a row, sums to the height and keeps each part within its request, for any height and requests', () => {
    const random = seeded(23);
    for (let round = 0; round < 2000; round += 1) {
      const height = RESERVED_ROWS + Math.floor(random() * 80);
      const asked: RowRequests = {
        header: Math.floor(random() * 2),
        waiting: Math.floor(random() * 2),
        inputRows: 1 + Math.floor(random() * 30),
        invitation: Math.floor(random() * 2),
        menu: Math.floor(random() * 30),
        subagents: Math.floor(random() * 12),
        footerSecond: Math.floor(random() * 2),
        suggestionHint: Math.floor(random() * 2),
        lines: Math.floor(random() * 10),
        panel: random() < 0.3 ? 1 + Math.floor(random() * 100) : undefined,
        chips: 0,
        spacer: Math.floor(random() * 2),
      };
      const rows = allocate(height, asked);
      expect(sumOf(rows)).toBe(height);
      expect(rows.viewport).toBeGreaterThanOrEqual(1);
      expect(rows.header).toBeLessThanOrEqual(asked.header);
      expect(rows.waiting).toBeLessThanOrEqual(asked.waiting);
      expect(rows.menu).toBeLessThanOrEqual(asked.menu);
      expect(rows.invitation).toBeLessThanOrEqual(asked.invitation);
      if (asked.panel === undefined && (rows.waiting > 0 || rows.menu > 0 || rows.lines > 0)) expect(rows.invitation).toBe(asked.invitation);
      expect(rows.subagents).toBeLessThanOrEqual(asked.subagents);
      expect(rows.lines).toBeLessThanOrEqual(asked.lines);
      expect(rows.footer).toBeLessThanOrEqual(1 + asked.footerSecond);
      expect(rows.suggestionHint).toBeLessThanOrEqual(asked.suggestionHint);
      const more = allocate(height, { ...asked, waiting: 1, menu: asked.menu + 3 });
      expect([more.top, more.input, more.spacer, more.info, more.bottom, more.footer, more.subagents, more.suggestionHint]).toEqual([rows.top, rows.input, rows.spacer, rows.info, rows.bottom, rows.footer, rows.subagents, rows.suggestionHint]);
      expect(more.viewport + more.waiting + more.invitation + more.chips + more.menu + more.lines).toBe(rows.viewport + rows.waiting + rows.invitation + rows.chips + rows.menu + rows.lines);
    }
  });

  it('gives the line of an open invitation its own row between the card and the footer, at 15 rows and at the smallest height', () => {
    const crowded: RowRequests = { header: 0, waiting: 1, inputRows: 9, invitation: 1, menu: 0, subagents: 9, footerSecond: 1, suggestionHint: 0, lines: 9, panel: undefined, chips: 0, spacer: 0 };
    expect(allocate(15, crowded).invitation).toBe(1);
    expect(allocate(RESERVED_ROWS, crowded)).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
    expect(allocate(RESERVED_ROWS + 1, { ...crowded, inputRows: 1, subagents: 0, footerSecond: 0 })).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 1, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
    expect(allocate(RESERVED_ROWS + 1, { ...crowded, inputRows: 1, subagents: 0, footerSecond: 0, menu: 9 })).toMatchObject({ invitation: 1, menu: 0 });
    expect(allocate(24, { ...crowded, panel: 5 })).toMatchObject({ invitation: 0, menu: 0 });
  });

  it('gives the top row of the input from the rows above it, in the fullscreen allocation and in the natural rows of scrollback', () => {
    const rows = allocate(24, { ...none, waiting: 1, menu: 2, lines: 1 });
    expect(inputTopOf(rows, 0)).toBe(rows.viewport + 5);
    expect(regionAt(rows, inputTopOf(rows, 0) + 1, 0)).toEqual({ region: 'input', row: 0 });
    expect(inputTopOf(naturalRows(7, { header: 0, waiting: 1, menu: 0, lines: 2, chips: 0 }, 1), 0)).toBe(11);
    expect(inputTopOf(naturalRows(0, { header: 0, waiting: 0, menu: 30, lines: 0, chips: 0 }, 1), 0)).toBe(31);
  });

  it('pins the header row above the transcript, from the rows above the input, and moves the transcript and the input top down by it', () => {
    const rows = allocate(24, { ...none, header: 1, waiting: 1 });
    expect(rows).toEqual({ header: 1, viewport: 17, waiting: 1, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
    expect(regionAt(rows, 1, 0)).toEqual({ region: 'header', row: 0 });
    expect(regionAt(rows, 2, 0)).toEqual({ region: 'viewport', row: 0 });
    expect(inputTopOf(rows, 0)).toBe(20);
    expect(allocate(24, { ...none, header: 1 }).input).toBe(allocate(24, none).input);
    expect(inputTopOf(naturalRows(7, { header: 1, waiting: 0, menu: 0, lines: 0, chips: 0 }, 1), 0)).toBe(9);
  });

  it('gives the accept hint of a shown suggestion its row first from the rows left, so the viewport is one row shorter and the input keeps its rows', () => {
    expect(allocate(24, { ...none, suggestionHint: 1 })).toEqual({ header: 0, viewport: 18, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 1 });
    expect(allocate(24, { ...none, suggestionHint: 1, footerSecond: 1 })).toEqual({ header: 0, viewport: 17, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 2, subagents: 0, suggestionHint: 1 });
    expect(allocate(24, { ...none, suggestionHint: 1, inputRows: 3, footerSecond: 1 })).toEqual({ header: 0, viewport: 15, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 3, spacer: 0, info: 1, bottom: 1, footer: 2, subagents: 0, suggestionHint: 1 });
  });

  it('serves the accept hint before the input content rows, the subagents and the second footer row when one row is left', () => {
    const crowded: RowRequests = { header: 0, waiting: 1, inputRows: 9, invitation: 0, menu: 9, subagents: 9, footerSecond: 1, suggestionHint: 1, lines: 9, panel: undefined, chips: 0, spacer: 0 };
    expect(allocate(RESERVED_ROWS + 1, crowded)).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 1, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 1 });
    expect(allocate(RESERVED_ROWS + 1, { ...crowded, suggestionHint: 0 })).toEqual({ header: 0, viewport: 1, waiting: 0, invitation: 0, chips: 0, top: 1, menu: 0, lines: 0, input: 2, spacer: 0, info: 1, bottom: 1, footer: 1, subagents: 0, suggestionHint: 0 });
  });

  it('puts the accept hint on the last row of the screen, below the second footer row and the subagent rows', () => {
    const rows = allocate(24, { ...none, footerSecond: 1, subagents: 1, suggestionHint: 1 });
    expect(regionAt(rows, 21, 0)).toEqual({ region: 'footer', row: 0 });
    expect(regionAt(rows, 22, 0)).toEqual({ region: 'footer', row: 1 });
    expect(regionAt(rows, 23, 0)).toEqual({ region: 'subagents', row: 0 });
    expect(regionAt(rows, 24, 0)).toEqual({ region: 'suggestionHint', row: 0 });
    expect(regionAt(rows, 25, 0)).toBeUndefined();
  });

  it('names the region of a screen row from the allocation, top to bottom', () => {
    const rows = allocate(24, { ...none, waiting: 1, menu: 2, subagents: 1, suggestionHint: 0 });
    expect(regionAt(rows, 1, 0)).toEqual({ region: 'viewport', row: 0 });
    expect(regionAt(rows, rows.viewport, 0)).toEqual({ region: 'viewport', row: rows.viewport - 1 });
    expect(regionAt(rows, rows.viewport + 1, 0)).toEqual({ region: 'waiting', row: 0 });
    expect(regionAt(rows, rows.viewport + 2, 0)).toEqual({ region: 'top', row: 0 });
    expect(regionAt(rows, rows.viewport + 3, 0)).toEqual({ region: 'menu', row: 0 });
    expect(regionAt(rows, rows.viewport + 5, 0)).toEqual({ region: 'input', row: 0 });
    expect(regionAt(rows, rows.viewport + 6, 0)).toEqual({ region: 'info', row: 0 });
    expect(regionAt(rows, 23, 0)).toEqual({ region: 'footer', row: 0 });
    expect(regionAt(rows, 24, 0)).toEqual({ region: 'subagents', row: 0 });
    expect(regionAt(rows, 25, 0)).toBeUndefined();
  });
});

describe('the footer row', () => {
  const NEWLINE = 'ctrl+j: new line';
  const facts = { mode: 'manual', tokens: 0, contextPercent: 0 as number | undefined, answer: undefined as string | undefined, newline: NEWLINE as string | undefined };
  const TASK_RUNNING = 'A run is working. Esc stops it.';

  it('shows the tokens and the context share, and the newline hint at the right end', () => {
    const row = footerRow(facts, 80);
    expect(row.startsWith('tokens: 0 · context: 0%')).toBe(true);
    expect(row.endsWith('ctrl+j: new line')).toBe(true);
    expect(displayWidth(row)).toBe(80);
    expect(footerRow({ ...facts, tokens: 1600, contextPercent: 20, newline: 'shift+enter: new line' }, 80)).toMatch(/^tokens: 1\.6k · context: 20% +shift\+enter: new line$/);
  });

  it('names neither the mode nor the model, which the info row of the input card shows', () => {
    const row = footerRow({ ...facts, model: { name: 'qwen3.8:27b', effort: 'effort: high' } }, 160);
    expect(row).not.toContain('mode');
    expect(row).not.toContain('qwen3.8:27b');
    expect(row).not.toContain('effort');
  });

  it('says the context is unknown while the window is, never a guessed share', () => {
    expect(footerRow({ ...facts, contextPercent: undefined }, 80)).toContain('context: unknown');
  });

  it('shows the short plan badge on the left without a URL and normalizes planInUseLabel', () => {
    expect(planBadgeOf('Using Grok plan')).toBe('Grok plan');
    expect(planBadgeOf('Using ChatGPT plan')).toBe('ChatGPT plan');
    expect(planBadgeOf('Using Claude Code plan')).toBe('Claude Code plan');
    expect(planBadgeOf('Using Google Antigravity plan')).toBe('Google Antigravity plan');
    const row = footerRow({ ...facts, plan: 'Grok plan', newline: undefined }, 80);
    expect(row).toBe('tokens: 0 · context: 0% · Grok plan');
    expect(row).not.toContain('https://');
  });

  it('shows the answer to the last key in the place of the newline hint', () => {
    const row = footerRow({ ...facts, answer: 'Copied 120 characters' }, 80);
    expect(row.endsWith('Copied 120 characters')).toBe(true);
    expect(row).not.toContain('new line');
  });

  it('drops whole segments as the row narrows: the newline hint first, then the plan badge, then the context', () => {
    const withPlan = { ...facts, plan: 'Grok plan' };
    const full = 'tokens: 0 · context: 0% · Grok plan';
    expect(footerRow(withPlan, full.length + 1 + NEWLINE.length)).toBe(`${full} ${NEWLINE}`);
    expect(footerRow(withPlan, full.length + NEWLINE.length)).toBe(full);
    expect(footerRow({ ...withPlan, newline: undefined }, full.length - 1)).toBe('tokens: 0 · context: 0%');
    expect(footerRow(withPlan, 22)).toBe('tokens: 0');
    for (let width = 'tokens: 0'.length; width < 140; width += 1) expect(displayWidth(footerRow(withPlan, width))).toBeLessThanOrEqual(width);
  });

  it('selects progressive statusHint forms across widths without letting plan displace statusHint', () => {
    const busy = { ...facts, plan: 'Grok plan', newline: undefined, statusHint: ['enter: steer after the next tool call · tab: queue for after this run · esc: stop', 'enter: steer · tab: queue · esc: stop', 'esc: stop'] };
    expect(footerRow(busy, 130)).toBe(`tokens: 0 · context: 0% · Grok plan${' '.repeat(130 - 35 - 81)}enter: steer after the next tool call · tab: queue for after this run · esc: stop`);
    expect(footerRow(busy, 96)).toBe(`tokens: 0 · context: 0% · Grok plan${' '.repeat(96 - 35 - 'enter: steer · tab: queue · esc: stop'.length)}enter: steer · tab: queue · esc: stop`);
    expect(footerRow(busy, 60)).toBe(`tokens: 0 · context: 0% · Grok plan${' '.repeat(60 - 35 - 9)}esc: stop`);
    expect(footerRow(busy, 45)).toBe('tokens: 0 · context: 0% · Grok plan esc: stop');
    expect(footerRow(busy, 44)).toBe(`tokens: 0 · context: 0%${' '.repeat(44 - 23 - 9)}esc: stop`);
    expect(footerRow(busy, 25)).toBe(`tokens: 0${' '.repeat(25 - 9 - 9)}esc: stop`);
    expect(footerRow(busy, 12)).toBe('esc: stop');
  });

  it('keeps the answer to the last key while anything else can yield: the context share goes and the answer stays', () => {
    const row = footerRow({ ...facts, answer: TASK_RUNNING }, 50);
    expect(row.endsWith(TASK_RUNNING)).toBe(true);
    expect(row.startsWith('tokens: 0 ')).toBe(true);
    expect(row).not.toContain('context');
    expect(displayWidth(row)).toBe(50);
  });

  it('never cuts a word of the answer', () => {
    expect(footerRow({ ...facts, answer: 'Copied' }, 20)).toBe('tokens: 0     Copied');
    expect(footerRow({ ...facts, answer: TASK_RUNNING }, 41)).toBe(`tokens: 0 ${TASK_RUNNING}`);
    expect(footerRow({ ...facts, answer: TASK_RUNNING }, 33)).toBe(TASK_RUNNING);
    expect(footerRow({ ...facts, answer: TASK_RUNNING }, 20)).toBe(TASK_RUNNING);
  });
});

describe('the info row of the input card', () => {
  const facts = { mode: 'manual', tokens: 0, contextPercent: 0 as number | undefined, answer: undefined as string | undefined, newline: 'ctrl+j: new line' as string | undefined };

  it('shows the mode with its key on the left and nothing of the footer', () => {
    expect(infoRow(facts, 80)).toBe('mode: manual (shift+tab)');
  });

  it('names the model and the effort it runs at on the right, drops the effort before it cuts the name', () => {
    const withModel = { ...facts, model: { name: 'qwen3.8:27b', effort: 'effort: high' } };
    expect(infoRow(withModel, 80)).toBe(`mode: manual (shift+tab)${' '.repeat(80 - 24 - 26)}qwen3.8:27b (effort: high)`);
    expect(infoRow(withModel, 50)).toBe(`mode: manual (shift+tab)${' '.repeat(50 - 24 - 11)}qwen3.8:27b`);
    expect(infoRow(withModel, 24)).toBe('mode: manual (shift+tab)');
  });

  it('shortens the mode: it loses its key, then its label (P10)', () => {
    expect(infoRow(facts, 23)).toBe('mode: manual');
    expect(infoRow(facts, 11)).toBe('manual');
    for (let width = 6; width < 140; width += 1) expect(displayWidth(infoRow({ ...facts, model: { name: 'qwen3.8:27b', effort: 'effort: high' } }, width))).toBeLessThanOrEqual(width);
  });
});

describe('the rows of the terminal pane (D8, U4)', () => {
  it('has one border row, at least three child rows, and a base of a one-line draft with no transient row', () => {
    expect(PANE_BORDER_ROWS).toBe(1);
    expect(PANE_MIN_CHILD_ROWS).toBe(3);
    expect(PANE_BASE_REQUESTS).toEqual({ header: 0, waiting: 0, inputRows: 1, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: 2, spacer: 1 });
  });

  it('takes half of the conversation rows of the base layout, rounded down', () => {
    for (let rows = 0; rows <= 60; rows += 1) {
      expect(paneBaseViewport(rows)).toBe(allocate(rows, PANE_BASE_REQUESTS).viewport);
      expect(paneRowsOf(rows)).toBe(Math.floor(paneBaseViewport(rows) / 2));
    }
    expect(paneBaseViewport(24)).toBe(16);
    expect(paneRowsOf(24)).toBe(8);
    expect(paneRowsOf(40)).toBe(16);
  });

  it('fits at every window height where three child rows remain and the rest keeps MIN_ROWS, from 0 to 60', () => {
    for (let rows = 0; rows <= 60; rows += 1) expect(paneFits(rows), `${rows}`).toBe(paneRowsOf(rows) - PANE_BORDER_ROWS >= PANE_MIN_CHILD_ROWS && rows - paneRowsOf(rows) >= MIN_ROWS);
    expect(paneFits(15)).toBe(false);
    expect(paneFits(16)).toBe(true);
    expect(paneRowsOf(16) - PANE_BORDER_ROWS).toBe(3);
    expect(paneRowsOf(15) - PANE_BORDER_ROWS).toBe(2);
  });

  it('lays everything else out in the rows the pane leaves, and only while the pane is shown', () => {
    for (let rows = 0; rows <= 60; rows += 1) {
      expect(layoutRowsOf(rows, false)).toBe(rows);
      expect(layoutRowsOf(rows, true)).toBe(rows - paneRowsOf(rows));
    }
  });

  it('keeps the pane rows whatever a menu, the waiting row, a multi-line draft, the invitation, the second footer row or a panel ask, and the conversation part and the pane add up to the window', () => {
    const transient: RowRequests[] = [
      PANE_BASE_REQUESTS,
      { ...PANE_BASE_REQUESTS, menu: 9 },
      { ...PANE_BASE_REQUESTS, waiting: 1 },
      { ...PANE_BASE_REQUESTS, inputRows: 6 },
      { ...PANE_BASE_REQUESTS, invitation: 2 },
      { ...PANE_BASE_REQUESTS, footerSecond: 1 },
      { ...PANE_BASE_REQUESTS, panel: 40 },
      { ...PANE_BASE_REQUESTS, header: 1, lines: 3, subagents: 4, suggestionHint: 1, menu: 5, waiting: 1, inputRows: 4, panel: 2 },
    ];
    for (let rows = 16; rows <= 60; rows += 1) {
      const paneRows = paneRowsOf(rows);
      for (const requests of transient) {
        expect(paneFits(rows)).toBe(true);
        expect(paneRowsOf(rows)).toBe(paneRows);
        expect(sumOf(allocate(layoutRowsOf(rows, true), requests)) + paneRows).toBe(rows);
      }
    }
  });

  it('places the pane rows right after the conversation: the regions below move down by them and the pane rows belong to no region', () => {
    for (let rows = 16; rows <= 60; rows += 1) {
      const paneRows = paneRowsOf(rows);
      const allocation = allocate(layoutRowsOf(rows, true), { ...PANE_BASE_REQUESTS, header: 1, waiting: 1 });
      const firstPaneRow = allocation.header + allocation.viewport + 1;
      expect(regionAt(allocation, firstPaneRow - 1, paneRows)).toEqual({ region: 'viewport', row: allocation.viewport - 1 });
      for (let row = firstPaneRow; row < firstPaneRow + paneRows; row += 1) expect(regionAt(allocation, row, paneRows)).toBeUndefined();
      expect(regionAt(allocation, firstPaneRow + paneRows, paneRows)).toEqual({ region: 'waiting', row: 0 });
      expect(inputTopOf(allocation, paneRows)).toBe(inputTopOf(allocation, 0) + paneRows);
      expect(regionAt(allocation, inputTopOf(allocation, paneRows) + 1, paneRows)).toEqual({ region: 'input', row: 0 });
      expect(infoRowOf(allocation, paneRows)).toBe(infoRowOf(allocation, 0) + paneRows);
      expect(regionAt(allocation, infoRowOf(allocation, paneRows), paneRows)).toEqual({ region: 'info', row: 0 });
      expect(regionAt(allocation, rows, paneRows)?.region).toBe('footer');
      expect(regionAt(allocation, rows + 1, paneRows)).toBeUndefined();
    }
  });

  it('caps a panel by the rows the pane leaves, as a small window caps it', () => {
    for (let rows = 16; rows <= 60; rows += 1) {
      const layoutRows = layoutRowsOf(rows, true);
      expect(allocate(layoutRows, { ...PANE_BASE_REQUESTS, panel: 1000 }).input).toBe(panelRowsCap(layoutRows));
    }
  });
});
