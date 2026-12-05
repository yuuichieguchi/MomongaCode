import { MIN_ROWS } from '../terminal/constants.ts';
import { INPUT_BOX_FRAME_ROWS, INPUT_CARD_INFO_ROWS, SUBAGENT_ROWS_MAX } from './constants.ts';

export type RowRequests = { header: number; waiting: number; inputRows: number; invitation: number; menu: number; subagents: number; footerSecond: number; suggestionHint: number; lines: number; panel: number | undefined; chips: number; spacer: number };

export const REGIONS = ['header', 'viewport', 'waiting', 'chips', 'top', 'menu', 'lines', 'input', 'spacer', 'info', 'bottom', 'invitation', 'footer', 'subagents', 'suggestionHint'] as const;

export type Region = (typeof REGIONS)[number];

export type RowAllocation = Readonly<Record<Region, number>>;

const FOOTER_ROWS = 1;
export const VIEWPORT_ROWS = 1;
const PANEL_KEEPS_ROWS = 4;
export const CHIPS_GAP_KEEPS_VIEWPORT = 4;
const INPUT_TEXT_ROWS_RESERVED = 1;
export const CARD_EDGE_ROWS = INPUT_BOX_FRAME_ROWS / 2;
export const INPUT_CARD_ROWS = INPUT_BOX_FRAME_ROWS + INPUT_TEXT_ROWS_RESERVED + INPUT_CARD_INFO_ROWS;
export const RESERVED_ROWS = FOOTER_ROWS + INPUT_CARD_ROWS + VIEWPORT_ROWS;

export const inputRowsCap = (height: number): number => Math.max(1, Math.floor(height / 3));

export const menuRowsCap = (height: number): number => Math.floor(height / 3);

export const subagentRowsCap = (height: number): number => Math.min(SUBAGENT_ROWS_MAX, Math.floor(height / 6));

export const panelRowsCap = (height: number): number => height - PANEL_KEEPS_ROWS;

export const allocate = (height: number, requests: RowRequests): RowAllocation => {
  const panel = requests.panel === undefined ? undefined : Math.min(requests.panel, panelRowsCap(height));
  const carded = panel === undefined;
  const edge = carded ? CARD_EDGE_ROWS : 0;
  const info = carded ? INPUT_CARD_INFO_ROWS : 0;
  const reservedInput = panel ?? INPUT_TEXT_ROWS_RESERVED;
  let left = height - FOOTER_ROWS - VIEWPORT_ROWS - reservedInput - info - 2 * edge;
  const take = (request: number): number => {
    const given = Math.max(0, Math.min(request, left));
    left -= given;
    return given;
  };
  const suggestionHint = take(requests.suggestionHint);
  const inputExtra = carded ? take(Math.min(requests.inputRows, inputRowsCap(height)) - 1) : 0;
  const subagents = take(Math.min(requests.subagents, subagentRowsCap(height)));
  const footerSecond = take(requests.footerSecond);
  const spacer = carded ? take(requests.spacer) : 0;
  const invitation = carded ? take(requests.invitation) : 0;
  const header = take(requests.header);
  const chipsBase = carded ? take(Math.min(requests.chips, 1)) : 0;
  const waiting = take(requests.waiting);
  const menu = carded ? take(Math.min(requests.menu, menuRowsCap(height))) : 0;
  const lines = take(requests.lines);
  const chipsGap = carded ? take(Math.min(Math.max(0, requests.chips - 1), Math.max(0, left - (CHIPS_GAP_KEEPS_VIEWPORT - VIEWPORT_ROWS)))) : 0;
  const chips = chipsBase + chipsGap;
  return { header, viewport: VIEWPORT_ROWS + left, waiting, invitation, chips, top: edge, menu, lines, input: reservedInput + inputExtra, spacer, info, bottom: edge, footer: FOOTER_ROWS + footerSecond, subagents, suggestionHint };
};

export const PANE_BORDER_ROWS = 1;

export const PANE_MIN_CHILD_ROWS = 3;

export const LAYOUT_CHIPS_ROWS = 2;
const LAYOUT_SPACER_ROWS = 1;

export const PANE_BASE_REQUESTS: RowRequests = { header: 0, waiting: 0, inputRows: 1, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: LAYOUT_CHIPS_ROWS, spacer: LAYOUT_SPACER_ROWS };

export const paneBaseViewport = (rows: number): number => allocate(rows, PANE_BASE_REQUESTS).viewport;

export const paneRowsOf = (rows: number): number => Math.floor(paneBaseViewport(rows) / 2);

export const paneFits = (rows: number): boolean => paneRowsOf(rows) - PANE_BORDER_ROWS >= PANE_MIN_CHILD_ROWS && rows - paneRowsOf(rows) >= MIN_ROWS;

export const layoutRowsOf = (rows: number, shown: boolean): number => (shown ? rows - paneRowsOf(rows) : rows);

export const cutLive = (total: number, budget: number, markerRows: number): { first: number; earlier: number } => {
  if (total <= budget) return { first: 0, earlier: 0 };
  const listRows = budget - markerRows;
  if (listRows >= 1) return { first: total - listRows, earlier: total - listRows };
  return { first: total - budget, earlier: 0 };
};


export const scrollbackRows = (rows: number, requests: RowRequests, panelRows: number | undefined): RowAllocation => allocate(rows - 1, { ...requests, panel: panelRows ?? requests.panel });

export const drawnTranscriptRows = (viewport: number, held: number): number => Math.max(VIEWPORT_ROWS, Math.min(viewport, held));

export type RowsAboveInput = Pick<RowAllocation, 'header' | 'viewport' | 'waiting' | 'top' | 'menu' | 'lines' | 'chips'>;

export const naturalRows = (transcript: number, requests: Pick<RowRequests, 'header' | 'waiting' | 'menu' | 'lines' | 'chips'>, top: number): RowsAboveInput => ({
  header: requests.header,
  viewport: transcript,
  waiting: requests.waiting,
  top,
  menu: requests.menu,
  lines: requests.lines,
  chips: requests.chips,
});

export const inputTopOf = (rows: RowsAboveInput, paneRows: number): number => rows.header + rows.viewport + paneRows + rows.waiting + rows.chips + rows.top + rows.menu + rows.lines;

export const inputTextRowAt = (rows: RowAllocation, screenRow: number, paneRows: number): number => screenRow - (inputTopOf(rows, paneRows) + 1);

export const infoRowOf = (rows: RowAllocation, paneRows: number): number =>
  rows.header + rows.viewport + paneRows + rows.waiting + rows.chips + rows.top + rows.menu + rows.lines + rows.input + rows.spacer + 1;

export const regionAt = (rows: RowAllocation, screenRow: number, paneRows: number): { region: Region; row: number } | undefined => {
  let top = 1;
  for (const region of REGIONS) {
    if (screenRow >= top && screenRow < top + rows[region]) return { region, row: screenRow - top };
    top += rows[region];
    if (region !== 'viewport') continue;
    if (screenRow >= top && screenRow < top + paneRows) return undefined;
    top += paneRows;
  }
  return undefined;
};
