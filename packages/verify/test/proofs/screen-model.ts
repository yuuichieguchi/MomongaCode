import type { ProofArith, ProofBool, ProofInt } from '../support/proofs/arith.ts';

const LAYOUT_CONSTANTS = {
  INPUT_BOX_FRAME_ROWS: 2,
  INPUT_CARD_INFO_ROWS: 1,
  INPUT_TEXT_ROWS_RESERVED: 1,
  SUBAGENT_ROWS_MAX: 5,
  FOOTER_ROWS: 1,
  VIEWPORT_ROWS: 1,
  PANEL_KEEPS_ROWS: 4,
  CHIPS_GAP_KEEPS_VIEWPORT: 4,
  OSC52_MAX_RAW_BYTES: 100_000,
  COPY_MAX_BYTES: 1024 * 1024,
} as const;

export const INPUT_CARD_ROWS = LAYOUT_CONSTANTS.INPUT_BOX_FRAME_ROWS + LAYOUT_CONSTANTS.INPUT_TEXT_ROWS_RESERVED + LAYOUT_CONSTANTS.INPUT_CARD_INFO_ROWS;

export const RESERVED_ROWS = LAYOUT_CONSTANTS.FOOTER_ROWS + INPUT_CARD_ROWS + LAYOUT_CONSTANTS.VIEWPORT_ROWS;

export const SCROLLBACK_CURSOR_ROWS = 1;

export const SCREEN_CONSTANTS = { ...LAYOUT_CONSTANTS, MIN_ROWS: RESERVED_ROWS + SCROLLBACK_CURSOR_ROWS } as const;

export type Ops<T> = {
  readonly lit: (value: number) => T;
  readonly add: (first: T, second: T) => T;
  readonly sub: (first: T, second: T) => T;
  readonly min: (first: T, second: T) => T;
  readonly max: (first: T, second: T) => T;
  readonly floorDiv: (value: T, divisor: number) => T;
};

export const NUMBER_OPS: Ops<number> = {
  lit: (value) => value,
  add: (first, second) => first + second,
  sub: (first, second) => first - second,
  min: Math.min,
  max: Math.max,
  floorDiv: (value, divisor) => Math.floor(value / divisor),
};

export type Requests<T> = { header: T; waiting: T; inputRows: T; invitation: T; menu: T; subagents: T; footerSecond: T; suggestionHint: T; lines: T; chips: T; spacer: T };

export const ALLOCATION_REGIONS = ['header', 'viewport', 'waiting', 'chips', 'top', 'menu', 'lines', 'input', 'spacer', 'info', 'bottom', 'invitation', 'footer', 'subagents', 'suggestionHint'] as const;

export type Allocation<T> = Record<(typeof ALLOCATION_REGIONS)[number], T>;

export const CARD_EDGE_ROWS = SCREEN_CONSTANTS.INPUT_BOX_FRAME_ROWS / 2;

export const CARD_INNER_ROWS = SCREEN_CONSTANTS.INPUT_TEXT_ROWS_RESERVED + SCREEN_CONSTANTS.INPUT_CARD_INFO_ROWS;

export const inputRowsCapOf = <T>(ops: Ops<T>, height: T): T => ops.max(ops.lit(1), ops.floorDiv(height, 3));

export const menuRowsCapOf = <T>(ops: Ops<T>, height: T): T => ops.floorDiv(height, 3);

export const subagentRowsCapOf = <T>(ops: Ops<T>, height: T): T => ops.min(ops.lit(SCREEN_CONSTANTS.SUBAGENT_ROWS_MAX), ops.floorDiv(height, 6));

export const allocateWith = <T>(ops: Ops<T>, height: T, requests: Requests<T>, panel: T | undefined): Allocation<T> => {
  const zero = ops.lit(0);
  const panelRows = panel === undefined ? undefined : ops.min(panel, ops.sub(height, ops.lit(SCREEN_CONSTANTS.PANEL_KEEPS_ROWS)));
  const carded = panelRows === undefined;
  const edge = ops.lit(carded ? CARD_EDGE_ROWS : 0);
  const info = ops.lit(carded ? SCREEN_CONSTANTS.INPUT_CARD_INFO_ROWS : 0);
  const reservedInput = panelRows ?? ops.lit(SCREEN_CONSTANTS.INPUT_TEXT_ROWS_RESERVED);
  let left = ops.sub(ops.sub(ops.sub(ops.sub(ops.sub(ops.sub(height, ops.lit(SCREEN_CONSTANTS.FOOTER_ROWS)), ops.lit(SCREEN_CONSTANTS.VIEWPORT_ROWS)), reservedInput), info), edge), edge);
  const take = (request: T): T => {
    const given = ops.max(zero, ops.min(request, left));
    left = ops.sub(left, given);
    return given;
  };
  const suggestionHint = take(requests.suggestionHint);
  const inputExtra = carded ? take(ops.sub(ops.min(requests.inputRows, inputRowsCapOf(ops, height)), ops.lit(1))) : zero;
  const subagents = take(ops.min(requests.subagents, subagentRowsCapOf(ops, height)));
  const footerSecond = take(requests.footerSecond);
  const spacer = carded ? take(requests.spacer) : zero;
  const invitation = carded ? take(requests.invitation) : zero;
  const header = take(requests.header);
  const chipsBase = carded ? take(ops.min(requests.chips, ops.lit(1))) : zero;
  const waiting = take(requests.waiting);
  const menu = carded ? take(ops.min(requests.menu, menuRowsCapOf(ops, height))) : zero;
  const lines = take(requests.lines);
  const chipsGap = carded
    ? take(ops.min(ops.max(zero, ops.sub(requests.chips, ops.lit(1))), ops.max(zero, ops.sub(left, ops.lit(SCREEN_CONSTANTS.CHIPS_GAP_KEEPS_VIEWPORT - SCREEN_CONSTANTS.VIEWPORT_ROWS)))))
    : zero;
  const chips = ops.add(chipsBase, chipsGap);
  return {
    header,
    viewport: ops.add(ops.lit(SCREEN_CONSTANTS.VIEWPORT_ROWS), left),
    waiting,
    invitation,
    chips,
    top: edge,
    menu,
    lines,
    input: ops.add(reservedInput, inputExtra),
    spacer,
    info,
    bottom: edge,
    footer: ops.add(ops.lit(SCREEN_CONSTANTS.FOOTER_ROWS), footerSecond),
    subagents,
    suggestionHint,
  };
};

export type Choice<T, B> = {
  readonly le: (first: T, second: T) => B;
  readonly ite: (condition: B, whenTrue: T, whenFalse: T) => T;
};

export const NUMBER_CHOICE: Choice<number, boolean> = { le: (first, second) => first <= second, ite: (condition, whenTrue, whenFalse) => (condition ? whenTrue : whenFalse) };

export const proofChoice = (arith: ProofArith): Choice<ProofInt, ProofBool> => ({ le: (first, second) => first.le(second), ite: (condition, whenTrue, whenFalse) => arith.ctx.If(condition, whenTrue, whenFalse) as ProofInt });

export const cutLiveWith = <T, B>(ops: Ops<T>, choice: Choice<T, B>, total: T, budget: T, markerRows: T): { first: T; earlier: T } => {
  const zero = ops.lit(0);
  const listRows = ops.sub(budget, markerRows);
  const fits = choice.le(total, budget);
  const marked = choice.le(ops.lit(1), listRows);
  return {
    first: choice.ite(fits, zero, choice.ite(marked, ops.sub(total, listRows), ops.sub(total, budget))),
    earlier: choice.ite(fits, zero, choice.ite(marked, ops.sub(total, listRows), zero)),
  };
};

export const handOutWith = <T>(ops: Ops<T>, final: T, offset: T, room: T | 'unlimited'): { from: T; to: T } => {
  const from = ops.min(offset, final);
  return { from, to: room === 'unlimited' ? final : ops.min(final, ops.add(from, room)) };
};

export const finalRowsOfWith = <T>(ops: Ops<T>, parsedRows: T, codeRows: T): T => ops.max(ops.lit(0), ops.sub(parsedRows, codeRows));

export const othersSumWith = <T>(ops: Ops<T>, drawn: Allocation<T>): T => ALLOCATION_REGIONS.filter((region) => region !== 'viewport').reduce((sum, region) => ops.add(sum, drawn[region]), ops.lit(0));

export const scrollbackRowsWith = <T>(ops: Ops<T>, rows: T, requests: Requests<T>, requestPanel: T | undefined, panelRows: T | undefined): Allocation<T> => allocateWith(ops, ops.sub(rows, ops.lit(1)), requests, panelRows ?? requestPanel);

export const base64LengthWith = <T>(ops: Ops<T> & { readonly mul: (value: T, factor: number) => T }, rawBytes: T): T => ops.mul(ops.floorDiv(ops.add(rawBytes, ops.lit(2)), 3), 4);

export const proofOps = (arith: ProofArith): Ops<ProofInt> & { readonly mul: (value: ProofInt, factor: number) => ProofInt } => ({
  lit: (value) => arith.ctx.Int.val(BigInt(value)),
  add: (first, second) => first.add(second),
  sub: (first, second) => first.sub(second),
  min: arith.min,
  max: arith.max,
  floorDiv: (value, divisor) => arith.floorDiv(value, BigInt(divisor)),
  mul: (value, factor) => value.mul(arith.ctx.Int.val(BigInt(factor))),
});

export const numberOps: Ops<number> & { readonly mul: (value: number, factor: number) => number } = { ...NUMBER_OPS, mul: (value, factor) => value * factor };
