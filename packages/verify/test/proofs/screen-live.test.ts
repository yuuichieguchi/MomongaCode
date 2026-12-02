import { describe, expect, it } from 'vitest';
import { proofArith } from '../support/proofs/arith.ts';
import type { ProofArith, ProofInt } from '../support/proofs/arith.ts';
import { prove } from '../support/proofs/prove.ts';
import { SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS, useZ3 } from '../harness.ts';
import { ALLOCATION_REGIONS, CARD_EDGE_ROWS, CARD_INNER_ROWS, SCREEN_CONSTANTS, cutLiveWith, finalRowsOfWith, handOutWith, inputRowsCapOf, othersSumWith, proofChoice, proofOps, scrollbackRowsWith, subagentRowsCapOf } from './screen-model.ts';
import type { Allocation, Requests } from './screen-model.ts';

const REQUEST_NAMES = ['header', 'waiting', 'inputRows', 'invitation', 'menu', 'subagents', 'footerSecond', 'suggestionHint', 'lines', 'chips', 'spacer'] as const;

const requestsOf = (arith: ProofArith): Requests<ProofInt> => {
  const entries = REQUEST_NAMES.map((name) => {
    const request = arith.int(name);
    arith.given(request.ge(0));
    return [name, request] as const;
  });
  return Object.fromEntries(entries) as Requests<ProofInt>;
};

const total = (allocation: Allocation<ProofInt>): ProofInt => ALLOCATION_REGIONS.filter((region) => region !== 'viewport').reduce((sum, region) => sum.add(allocation[region]), allocation.viewport);

const PANEL_CASES = [
  { request: false, given: false, name: 'with no panel' },
  { request: true, given: false, name: "with the request's own panel" },
  { request: false, given: true, name: 'with panelRows' },
  { request: true, given: true, name: "with panelRows and the request's own panel (panelRows is taken)" },
] as const;

describe('the live rows of scrollback mode (design/scrollback-live-region.md S1, S3, S4 and section 4 item 6): cutLive, handOut, finalRowsOf and scrollbackRows, tied to layout.ts, history-feed.ts and row-cache.ts by test/screen-proofs-drift.test.ts', () => {
  const z3 = useZ3();

  it(
    'cuts the live list to at most the budget, keeps its last rows, at least one when it has one, fills the budget when it does not fit, and counts as earlier exactly the rows it leaves out, or 0 when the marker has no room',
    async () => {
      const arith = proofArith(z3.engine().api, 'screen-live-cut');
      const { ctx } = arith;
      const total = arith.int('total');
      const budget = arith.int('budget');
      const markerRows = arith.int('markerRows');
      arith.given(total.ge(0), budget.ge(1), markerRows.ge(1));
      const { first, earlier } = cutLiveWith(proofOps(arith), proofChoice(arith), total, budget, markerRows);
      const drawn = (ctx.If(earlier.gt(0), markerRows, ctx.Int.val(0)) as ProofInt).add(total.sub(first));
      const goal = ctx.And(
        first.ge(0),
        first.le(total),
        drawn.le(budget),
        ctx.Implies(total.ge(1), ctx.And(drawn.ge(1), total.sub(first).ge(1))),
        ctx.Implies(total.gt(budget), drawn.eq(budget)),
        ctx.Implies(total.le(budget), ctx.And(first.eq(0), earlier.eq(0))),
        ctx.Or(earlier.eq(0), earlier.eq(first)),
        ctx.Iff(earlier.gt(0), ctx.And(total.gt(budget), budget.sub(markerRows).ge(1))),
      );
      expect(await prove(arith, goal)).toEqual({ status: 'proved' });
    },
    SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
  );

  it(
    'hands, with a room of rows, from the offset to at most the final rows and the room, nothing at or past the final rows, and the next hand-out from offset = to starts there and moves on while rows remain',
    async () => {
      const arith = proofArith(z3.engine().api, 'screen-live-hand-room');
      const { ctx } = arith;
      const ops = proofOps(arith);
      const final = arith.int('final');
      const offset = arith.int('offset');
      const room = arith.int('room');
      arith.given(final.ge(0), offset.ge(0), room.ge(0));
      const { from, to } = handOutWith(ops, final, offset, room);
      const next = handOutWith(ops, final, to, room);
      const goal = ctx.And(
        from.ge(0),
        from.le(to),
        to.le(final),
        to.sub(from).le(room),
        ctx.Implies(offset.ge(final), ctx.And(from.eq(final), to.eq(final))),
        ctx.Implies(offset.lt(final), from.eq(offset)),
        next.from.eq(to),
        ctx.Implies(ctx.And(room.ge(1), offset.lt(final)), ctx.And(to.gt(from), final.sub(to).lt(final.sub(offset)))),
      );
      expect(await prove(arith, goal)).toEqual({ status: 'proved' });
    },
    SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
  );

  it(
    'hands, with no limit (Number.POSITIVE_INFINITY), every final row from the offset in one hand-out and nothing after it',
    async () => {
      const arith = proofArith(z3.engine().api, 'screen-live-hand-unlimited');
      const { ctx } = arith;
      const ops = proofOps(arith);
      const final = arith.int('final');
      const offset = arith.int('offset');
      arith.given(final.ge(0), offset.ge(0));
      const { from, to } = handOutWith(ops, final, offset, 'unlimited');
      const next = handOutWith(ops, final, to, 'unlimited');
      const goal = ctx.And(from.ge(0), from.le(to), to.eq(final), ctx.Implies(offset.lt(final), from.eq(offset)), next.from.eq(to), next.to.eq(to));
      expect(await prove(arith, goal)).toEqual({ status: 'proved' });
    },
    SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
  );

  it(
    'counts as final the committed rows minus the open code block, between 0 and the committed rows, all of them with no code block',
    async () => {
      const arith = proofArith(z3.engine().api, 'screen-live-final');
      const { ctx } = arith;
      const parsedRows = arith.int('parsedRows');
      const codeRows = arith.int('codeRows');
      arith.given(parsedRows.ge(0), codeRows.ge(0));
      const final = finalRowsOfWith(proofOps(arith), parsedRows, codeRows);
      const goal = ctx.And(final.ge(0), final.le(parsedRows), ctx.Implies(codeRows.eq(0), final.eq(parsedRows)), ctx.Implies(codeRows.le(parsedRows), final.add(codeRows).eq(parsedRows)));
      expect(await prove(arith, goal)).toEqual({ status: 'proved' });
    },
    SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
  );

  for (const panelCase of PANEL_CASES) {
    it(
      `allocates every region of scrollback mode at every rows >= MIN_ROWS ${panelCase.name}: together exactly rows - 1, the live rows at least one, no region below 0, the chosen panel cut to panelRowsCap(rows - 1) in the input box's place, and the live list cut to the live rows with the other regions within rows - 1`,
      async () => {
        const arith = proofArith(z3.engine().api, `screen-live-scrollback-rows-${panelCase.request ? 'request' : 'none'}-${panelCase.given ? 'given' : 'none'}`);
        const { ctx } = arith;
        const ops = proofOps(arith);
        const rows = arith.int('rows');
        arith.given(rows.ge(SCREEN_CONSTANTS.MIN_ROWS));
        const requests = requestsOf(arith);
        const requestPanel = panelCase.request ? arith.int('requestPanel') : undefined;
        const panelRows = panelCase.given ? arith.int('panelRows') : undefined;
        if (requestPanel !== undefined) arith.given(requestPanel.ge(0));
        if (panelRows !== undefined) arith.given(panelRows.ge(0));
        const allocation = scrollbackRowsWith(ops, rows, requests, requestPanel, panelRows);
        const chosen = panelRows ?? requestPanel;
        const height = rows.sub(1);
        const listRows = arith.int('listRows');
        const markerRows = arith.int('markerRows');
        arith.given(listRows.ge(0), markerRows.ge(1));
        const { first, earlier } = cutLiveWith(ops, proofChoice(arith), listRows, allocation.viewport, markerRows);
        const liveDrawn = (ctx.If(earlier.gt(0), markerRows, ctx.Int.val(0)) as ProofInt).add(listRows.sub(first));
        const goal = ctx.And(
          total(allocation).eq(height),
          allocation.viewport.ge(SCREEN_CONSTANTS.VIEWPORT_ROWS),
          ...ALLOCATION_REGIONS.map((region) => allocation[region].ge(0)),
          allocation.footer.ge(SCREEN_CONSTANTS.FOOTER_ROWS),
          chosen === undefined
            ? ctx.And(allocation.top.eq(CARD_EDGE_ROWS), allocation.bottom.eq(CARD_EDGE_ROWS), allocation.info.eq(SCREEN_CONSTANTS.INPUT_CARD_INFO_ROWS), allocation.input.ge(SCREEN_CONSTANTS.INPUT_TEXT_ROWS_RESERVED), allocation.input.le(inputRowsCapOf(ops, height)))
            : allocation.input.eq(arith.min(chosen, height.sub(SCREEN_CONSTANTS.PANEL_KEEPS_ROWS))),
          liveDrawn.add(othersSumWith(ops, allocation)).le(height),
        );
        expect(await prove(arith, goal)).toEqual({ status: 'proved' });
      },
      SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
    );
  }

  for (const withRequestPanel of [false, true]) {
    it(
      `gives the inspector in the input box's place (app.tsx: slotRows is panelRowsCap(rows - 1) while the inspector is shown) exactly rows - 5 rows, at least one, at every rows >= MIN_ROWS, the regions together rows - 1, the live rows at least one, ${withRequestPanel ? 'with' : 'without'} a request panel`,
      async () => {
        const arith = proofArith(z3.engine().api, `screen-live-inspector-${withRequestPanel ? 'request' : 'none'}`);
        const { ctx } = arith;
        const ops = proofOps(arith);
        const rows = arith.int('rows');
        arith.given(rows.ge(SCREEN_CONSTANTS.MIN_ROWS));
        const requests = requestsOf(arith);
        const requestPanel = withRequestPanel ? arith.int('requestPanel') : undefined;
        if (requestPanel !== undefined) arith.given(requestPanel.ge(0));
        const cap = rows.sub(1).sub(SCREEN_CONSTANTS.PANEL_KEEPS_ROWS);
        const allocation = scrollbackRowsWith(ops, rows, requests, requestPanel, cap);
        const goal = ctx.And(allocation.input.eq(cap), cap.eq(rows.sub(5)), cap.ge(1), allocation.viewport.ge(SCREEN_CONSTANTS.VIEWPORT_ROWS), total(allocation).eq(rows.sub(1)));
        expect(await prove(arith, goal)).toEqual({ status: 'proved' });
      },
      SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
    );

    it(
      `gives a tool's view of v rows drawn, 1 <= v <= panelRowsCap(rows - 1), in the input box's place (app.tsx: slotRows is toolViewWindow(...).rows) exactly v rows, at every rows >= MIN_ROWS, the regions together rows - 1, the live rows at least one, no region below 0, the menu none, and every other region its full request (the subagent rows cut to subagentRowsCap(rows - 1)) exactly when those requests together are at most rows - 3 - v, the live rows then rows - 2 - v minus them, ${withRequestPanel ? 'with' : 'without'} a request panel`,
      async () => {
        const arith = proofArith(z3.engine().api, `screen-live-tool-view-${withRequestPanel ? 'request' : 'none'}`);
        const { ctx } = arith;
        const ops = proofOps(arith);
        const rows = arith.int('rows');
        arith.given(rows.ge(SCREEN_CONSTANTS.MIN_ROWS));
        const requests = requestsOf(arith);
        const requestPanel = withRequestPanel ? arith.int('requestPanel') : undefined;
        if (requestPanel !== undefined) arith.given(requestPanel.ge(0));
        const toolRows = arith.int('toolRows');
        arith.given(toolRows.ge(1), toolRows.le(rows.sub(1).sub(SCREEN_CONSTANTS.PANEL_KEEPS_ROWS)));
        const allocation = scrollbackRowsWith(ops, rows, requests, requestPanel, toolRows);
        const subagentRows = arith.min(requests.subagents, subagentRowsCapOf(ops, rows.sub(1)));
        const requested = requests.suggestionHint.add(subagentRows).add(requests.footerSecond).add(requests.header).add(requests.waiting).add(requests.lines);
        const full = ctx.And(
          allocation.suggestionHint.eq(requests.suggestionHint),
          allocation.subagents.eq(subagentRows),
          allocation.footer.eq(requests.footerSecond.add(SCREEN_CONSTANTS.FOOTER_ROWS)),
          allocation.header.eq(requests.header),
          allocation.waiting.eq(requests.waiting),
          allocation.lines.eq(requests.lines),
        );
        const room = rows.sub(3).sub(toolRows);
        const goal = ctx.And(
          allocation.input.eq(toolRows),
          total(allocation).eq(rows.sub(1)),
          allocation.viewport.ge(SCREEN_CONSTANTS.VIEWPORT_ROWS),
          ...ALLOCATION_REGIONS.map((region) => allocation[region].ge(0)),
          allocation.footer.ge(SCREEN_CONSTANTS.FOOTER_ROWS),
          allocation.menu.eq(0),
          ctx.Iff(full, requested.le(room)),
          ctx.Implies(requested.le(room), allocation.viewport.eq(rows.sub(2).sub(toolRows).sub(requested))),
        );
        expect(await prove(arith, goal)).toEqual({ status: 'proved' });
      },
      SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
    );

    it(
      `gives every region beside a tool's view of v rows, 1 <= v <= panelRowsCap(rows - 1), and the live rows at least what they get beside the inspector, and the panelRowsCap(rows - 1) - v rows the view does not draw to them, at every rows >= MIN_ROWS, ${withRequestPanel ? 'with' : 'without'} a request panel`,
      async () => {
        const arith = proofArith(z3.engine().api, `screen-live-tool-view-beside-${withRequestPanel ? 'request' : 'none'}`);
        const { ctx } = arith;
        const ops = proofOps(arith);
        const rows = arith.int('rows');
        arith.given(rows.ge(SCREEN_CONSTANTS.MIN_ROWS));
        const requests = requestsOf(arith);
        const requestPanel = withRequestPanel ? arith.int('requestPanel') : undefined;
        if (requestPanel !== undefined) arith.given(requestPanel.ge(0));
        const cap = rows.sub(1).sub(SCREEN_CONSTANTS.PANEL_KEEPS_ROWS);
        const toolRows = arith.int('toolRows');
        arith.given(toolRows.ge(1), toolRows.le(cap));
        const beside = scrollbackRowsWith(ops, rows, requests, requestPanel, toolRows);
        const besideInspector = scrollbackRowsWith(ops, rows, requests, requestPanel, cap);
        const others = (allocation: Allocation<ProofInt>): ProofInt => total(allocation).sub(allocation.input);
        const goal = ctx.And(
          ...ALLOCATION_REGIONS.filter((region) => region !== 'input').map((region) => beside[region].ge(besideInspector[region])),
          others(beside).eq(others(besideInspector).add(cap.sub(toolRows))),
        );
        expect(await prove(arith, goal)).toEqual({ status: 'proved' });
      },
      SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
    );
  }
});
