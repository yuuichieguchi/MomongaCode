import { describe, expect, it } from 'vitest';
import { COPY_MAX_BYTES, INPUT_BOX_FRAME_ROWS, INPUT_CARD_INFO_ROWS, OSC52_MAX_RAW_BYTES, SUBAGENT_ROWS_MAX } from '../packages/cli/src/tui/screen/constants.ts';
import { contextPercentOf } from '../packages/cli/src/tui/screen/footer.tsx';
import { CHIPS_GAP_KEEPS_VIEWPORT, INPUT_CARD_ROWS, REGIONS, RESERVED_ROWS, VIEWPORT_ROWS, allocate, cutLive, panelRowsCap, scrollbackRows } from '../packages/cli/src/tui/screen/layout.ts';
import { handOut } from '../packages/cli/src/tui/screen/history-feed.ts';
import { osc52Of } from '../packages/cli/src/tui/screen/clipboard.ts';
import { createRowCache, finalRowsOf } from '../packages/cli/src/tui/screen/row-cache.ts';
import { extractSelection } from '../packages/cli/src/tui/screen/selection.ts';
import { createTranscriptStore } from '../packages/cli/src/tui/screen/store.ts';
import { sourceOf } from '../packages/cli/src/tui/screen/viewport.ts';
import { appendEntry } from '../packages/cli/src/tui/transcript.ts';
import { MIN_ROWS } from '../packages/cli/src/tui/terminal/constants.ts';
import { ROW_RENDERERS, ROW_SCHEDULE } from '../packages/cli/test/tui/screen-fakes.ts';
import { ALLOCATION_REGIONS, INPUT_CARD_ROWS as MODEL_INPUT_CARD_ROWS, RESERVED_ROWS as MODEL_RESERVED_ROWS, SCROLLBACK_CURSOR_ROWS, NUMBER_CHOICE, SCREEN_CONSTANTS, allocateWith, base64LengthWith, cutLiveWith, finalRowsOfWith, handOutWith, numberOps, scrollbackRowsWith } from '../packages/verify/test/proofs/screen-model.ts';

const REQUEST_VALUES = [0, 1, 2, 7] as const;

const SCROLLBACK_REQUEST_VALUES = [0, 1, 3] as const;

const REQUEST_NAMES = ['header', 'waiting', 'inputRows', 'invitation', 'menu', 'subagents', 'footerSecond', 'suggestionHint', 'lines', 'chips', 'spacer'] as const;

const PANEL_CHOICE_REQUEST_VALUES = [0, 2] as const;

describe('the screen proofs of packages/verify/test/proofs describe the code of the screen (design/cli-tui.md section 15.6)', () => {
  it('reads the constants the models use from the one module of the code', () => {
    expect({
      MIN_ROWS,
      INPUT_BOX_FRAME_ROWS,
      INPUT_CARD_INFO_ROWS,
      INPUT_CARD_ROWS,
      RESERVED_ROWS,
      MIN_ROWS_IS_RESERVE_AND_CURSOR: MIN_ROWS === RESERVED_ROWS + SCROLLBACK_CURSOR_ROWS,
      SUBAGENT_ROWS_MAX,
      VIEWPORT_ROWS,
      PANEL_KEEPS_ROWS: 10 - panelRowsCap(10),
      CHIPS_GAP_KEEPS_VIEWPORT,
      OSC52_MAX_RAW_BYTES,
      COPY_MAX_BYTES,
    }).toEqual({
      MIN_ROWS: SCREEN_CONSTANTS.MIN_ROWS,
      INPUT_BOX_FRAME_ROWS: SCREEN_CONSTANTS.INPUT_BOX_FRAME_ROWS,
      INPUT_CARD_INFO_ROWS: SCREEN_CONSTANTS.INPUT_CARD_INFO_ROWS,
      INPUT_CARD_ROWS: MODEL_INPUT_CARD_ROWS,
      RESERVED_ROWS: MODEL_RESERVED_ROWS,
      MIN_ROWS_IS_RESERVE_AND_CURSOR: true,
      SUBAGENT_ROWS_MAX: SCREEN_CONSTANTS.SUBAGENT_ROWS_MAX,
      VIEWPORT_ROWS: SCREEN_CONSTANTS.VIEWPORT_ROWS,
      PANEL_KEEPS_ROWS: SCREEN_CONSTANTS.PANEL_KEEPS_ROWS,
      CHIPS_GAP_KEEPS_VIEWPORT: SCREEN_CONSTANTS.CHIPS_GAP_KEEPS_VIEWPORT,
      OSC52_MAX_RAW_BYTES: SCREEN_CONSTANTS.OSC52_MAX_RAW_BYTES,
      COPY_MAX_BYTES: SCREEN_CONSTANTS.COPY_MAX_BYTES,
    });
  });

  it('allocates the rows of the screen as the model of screen-rows does, at every sampled height and request vector', () => {
    for (let height = MIN_ROWS; height <= 40; height += 1) {
      for (const waiting of REQUEST_VALUES) {
        for (const inputRows of REQUEST_VALUES) {
          for (const menu of REQUEST_VALUES) {
            for (const subagents of REQUEST_VALUES) {
              for (const panel of [undefined, 0, 3, 50] as const) {
                const requests = { header: subagents % 2, waiting, inputRows, invitation: menu % 2, menu, subagents, footerSecond: waiting % 2, suggestionHint: menu % 2, lines: inputRows, chips: (waiting + menu) % 2, spacer: waiting % 2 };
                const allocation = allocate(height, { ...requests, panel });
                const modelled = allocateWith(numberOps, height, requests, panel);
                expect(allocation).toEqual(modelled);
              }
            }
          }
        }
      }
    }
  });

  it('allocates the rows of scrollback mode (height rows - 1, from MIN_ROWS - 1) as the model of screen-rows does, with every request varied on its own', () => {
    const differing: string[] = [];
    for (let height = MIN_ROWS - 1; height <= MIN_ROWS + 4; height += 1) {
      for (const panel of [undefined, 0, 2, 50] as const) {
        for (let code = 0; code < SCROLLBACK_REQUEST_VALUES.length ** REQUEST_NAMES.length; code += 1) {
          const base = SCROLLBACK_REQUEST_VALUES.length;
          const digit = (place: number): number => SCROLLBACK_REQUEST_VALUES[Math.floor(code / base ** place) % base] ?? 0;
          const requests = { header: digit(0), waiting: digit(1), inputRows: digit(2), invitation: digit(3), menu: digit(4), subagents: digit(5), footerSecond: digit(6), suggestionHint: digit(7), lines: digit(8), chips: digit(9), spacer: digit(10) };
          const allocation = allocate(height, { ...requests, panel });
          const modelled = allocateWith(numberOps, height, requests, panel);
          if (ALLOCATION_REGIONS.some((region) => allocation[region] !== modelled[region])) differing.push(`allocate(${height}, ${JSON.stringify({ ...requests, panel })})`);
        }
      }
    }
    expect(differing.slice(0, 5)).toEqual([]);
  }, 15_000);

  it('cuts the live rows as the model of screen-live does, at every total in 0..40, budget in 1..40 and marker rows in 1..12', () => {
    const differing: string[] = [];
    for (let total = 0; total <= 40; total += 1) {
      for (let budget = 1; budget <= 40; budget += 1) {
        for (let markerRows = 1; markerRows <= 12; markerRows += 1) {
          const cut = cutLive(total, budget, markerRows);
          const modelled = cutLiveWith(numberOps, NUMBER_CHOICE, total, budget, markerRows);
          if (cut.first !== modelled.first || cut.earlier !== modelled.earlier) differing.push(`cutLive(${total}, ${budget}, ${markerRows}) = ${JSON.stringify(cut)}, the model ${JSON.stringify(modelled)}`);
        }
      }
    }
    expect(differing.slice(0, 5)).toEqual([]);
  }, 15_000);

  it('hands out the rows of an entry as the model of screen-live does, at every final in 0..30, offset in 0..35 and room in 0..35 or Number.POSITIVE_INFINITY', () => {
    const differing: string[] = [];
    for (let final = 0; final <= 30; final += 1) {
      for (let offset = 0; offset <= 35; offset += 1) {
        for (const room of [...Array.from({ length: 36 }, (_, value) => value), Number.POSITIVE_INFINITY]) {
          const handed = handOut(final, offset, room);
          const modelled = handOutWith(numberOps, final, offset, room === Number.POSITIVE_INFINITY ? 'unlimited' : room);
          if (handed.from !== modelled.from || handed.to !== modelled.to) differing.push(`handOut(${final}, ${offset}, ${room}) = ${JSON.stringify(handed)}, the model ${JSON.stringify(modelled)}`);
        }
      }
    }
    expect(differing.slice(0, 5)).toEqual([]);
  }, 15_000);

  it('counts the final rows of an open answer as the model of screen-live does, at every committed rows and code-block rows in 0..60', () => {
    const differing: string[] = [];
    for (let parsedRows = 0; parsedRows <= 60; parsedRows += 1) {
      for (let codeRows = 0; codeRows <= 60; codeRows += 1) if (finalRowsOf(parsedRows, codeRows) !== finalRowsOfWith(numberOps, parsedRows, codeRows)) differing.push(`finalRowsOf(${parsedRows}, ${codeRows})`);
    }
    expect(differing.slice(0, 5)).toEqual([]);
  }, 15_000);

  it('allocates every region of scrollback mode as the model of screen-live does (scrollbackRows), at every rows from MIN_ROWS - 1 to MIN_ROWS + 5, request panel undefined, 0, 2 or 50 and panelRows undefined, 0, 2, panelRowsCap(rows - 1) or 50, and with neither panel it is allocate(rows - 1, requests)', () => {
    expect([...REGIONS].sort()).toEqual([...ALLOCATION_REGIONS].sort());
    const none = { header: 0, waiting: 0, inputRows: 0, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, chips: 0, spacer: 0 };
    expect(Object.keys(scrollbackRows(MIN_ROWS, { ...none, panel: undefined }, undefined)).sort()).toEqual([...REGIONS].sort());
    const differing: string[] = [];
    for (let rows = MIN_ROWS - 1; rows <= MIN_ROWS + 5; rows += 1) {
      for (const requestPanel of [undefined, 0, 2, 50] as const) {
        for (const panelRows of [undefined, 0, 2, panelRowsCap(rows - 1), 50]) {
          for (let code = 0; code < PANEL_CHOICE_REQUEST_VALUES.length ** REQUEST_NAMES.length; code += 1) {
            const requests = Object.fromEntries(REQUEST_NAMES.map((name, place) => [name, PANEL_CHOICE_REQUEST_VALUES[Math.floor(code / PANEL_CHOICE_REQUEST_VALUES.length ** place) % PANEL_CHOICE_REQUEST_VALUES.length] ?? 0])) as Record<(typeof REQUEST_NAMES)[number], number>;
            const allocation = scrollbackRows(rows, { ...requests, panel: requestPanel }, panelRows);
            const modelled = scrollbackRowsWith(numberOps, rows, requests, requestPanel, panelRows);
            if (ALLOCATION_REGIONS.some((region) => allocation[region] !== modelled[region])) differing.push(`scrollbackRows(${rows}, ${JSON.stringify({ ...requests, panel: requestPanel })}, ${panelRows})`);
            if (requestPanel === undefined && panelRows === undefined) {
              const plain = allocate(rows - 1, { ...requests, panel: undefined });
              if (ALLOCATION_REGIONS.some((region) => allocation[region] !== plain[region])) differing.push(`scrollbackRows(${rows}, ${JSON.stringify(requests)}, undefined) is not allocate(${rows - 1}, requests)`);
            }
          }
        }
      }
    }
    expect(differing.slice(0, 5)).toEqual([]);
  }, 15_000);

  it('rounds the context percent as footer-percent states: 0 exactly when tokens x 200 < window, 0 for 0 tokens, monotone in tokens', () => {
    const broken: string[] = [];
    for (let window = 1; window <= 600; window += 1) {
      let previous = 0;
      for (let tokens = 0; tokens <= window; tokens += 1) {
        const percent = contextPercentOf(tokens, window) ?? Number.NaN;
        if ((percent === 0) !== (tokens * 200 < window) || percent < previous) broken.push(`${tokens}/${window}: ${percent}`);
        previous = percent;
      }
    }
    expect(broken).toEqual([]);
    for (const tokens of [1, 7, 1_000, 123_457, 2 ** 20]) {
      for (const window of [200 * tokens - 1, 200 * tokens, 200 * tokens + 1]) expect(contextPercentOf(tokens, window) === 0).toBe(tokens * 200 < window);
    }
  });

  it('computes the context percent as the integer form footer-percent states, floor((200 t + w) / (2 w)), for every window up to 4000', () => {
    const broken: string[] = [];
    for (let window = 1; window <= 4000; window += 1) {
      for (let tokens = 0; tokens <= window; tokens += 1) {
        const exact = Number((200n * BigInt(tokens) + BigInt(window)) / (2n * BigInt(window)));
        const percent = contextPercentOf(tokens, window);
        if (percent !== exact) broken.push(`${tokens}/${window}: ${String(percent)} not ${exact}`);
      }
    }
    expect(broken.slice(0, 10)).toEqual([]);
    for (const [tokens, window] of [[2 ** 53 - 1, 2 ** 53 - 1], [2 ** 52 + 1, 2 ** 53 - 1], [1, 2 ** 53 - 1]] as const) {
      expect(contextPercentOf(tokens, window)).toBe(Number((200n * BigInt(tokens) + BigInt(window)) / (2n * BigInt(window))));
    }
  });

  it('keeps the card where it is when only the waiting row or the menu change (H = 6, one subagent asked, the waiting row from 0 to 1)', () => {
    const requests = { header: 1, waiting: 0, inputRows: 1, invitation: 0, menu: 0, subagents: 1, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: 0, spacer: 0 };
    const before = allocate(6, requests);
    const after = allocate(6, { ...requests, waiting: 1 });
    expect([after.top, after.input, after.spacer, after.info, after.bottom, after.footer, after.subagents]).toEqual([before.top, before.input, before.spacer, before.info, before.bottom, before.footer, before.subagents]);
  });

  it('writes an OSC 52 payload of the length copy-bounds states', () => {
    for (const size of [0, 1, 2, 3, 4, 100, OSC52_MAX_RAW_BYTES]) {
      const sequence = osc52Of('a'.repeat(size));
      expect(sequence.length - osc52Of('').length).toBe(base64LengthWith(numberOps, size));
    }
  });

  it('stops an extract at the cap and never returns more bytes of text than the cap, as copy-bounds states', () => {
    const store = createTranscriptStore();
    for (let index = 0; index < 40; index += 1) appendEntry(store, { kind: 'user', text: `line ${index} ${'x'.repeat(index * 3)}` });
    const source = sourceOf(store, createRowCache(ROW_RENDERERS, ROW_SCHEDULE), 30);
    const all = { anchor: { entryId: store.at(0).id, rowIndex: 0, col: 0 }, head: { entryId: store.at(39).id, rowIndex: 99, col: 99 } };
    for (const cap of [0, 1, 10, 100, 1_000, COPY_MAX_BYTES]) {
      const extract = extractSelection(source, all, cap);
      expect(Buffer.byteLength(extract.text, 'utf8')).toBeLessThanOrEqual(cap);
      if (!extract.complete) expect(extract.bytes).toBeGreaterThan(cap);
    }
  });
});
