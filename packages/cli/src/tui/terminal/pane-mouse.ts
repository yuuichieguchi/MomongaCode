import type { EmulatorModes, MouseEncoding } from '@momonga/terminal';
import type { MouseButton, MouseEvent } from './events.ts';

export type PaneCell = { col: number; row: number };

export type PaneMouseEncoding = 'default' | 'sgr';

export type MouseEncoder = {
  encode(event: MouseEvent, cell: PaneCell, tracking: EmulatorModes['mouseTracking'], encoding: PaneMouseEncoding, size: { cols: number; rows: number }): Uint8Array | undefined;
  reset(): void;
};

const ACTION = { up: 0, down: 1, move: 32 } as const;
const BUTTON = { left: 0, middle: 1, right: 2, none: 3, wheel: 4 } as const;
const MODIFIER_CODES = { shift: 4, alt: 8, ctrl: 16 } as const;
const WHEEL_CODE = 64;
const BUTTON_BITS = 3;
const DEFAULT_OFFSET = 32;
const DEFAULT_LIMIT = 255;
const DEFAULT_PREFIX = [0x1b, 0x5b, 0x4d] as const;

type Report = { col: number; row: number; button: number; action: number; ctrl: boolean; alt: boolean; shift: boolean };

const POINTER_BUTTONS: Readonly<Partial<Record<MouseButton, number>>> = { left: BUTTON.left, middle: BUTTON.middle, right: BUTTON.right, none: BUTTON.none };

const WHEEL_ACTIONS: Readonly<Partial<Record<MouseButton, number>>> = { 'wheel-up': ACTION.up, 'wheel-down': ACTION.down };

const POINTER_ACTIONS = { press: ACTION.down, release: ACTION.up, move: ACTION.move } as const;

const reportOf = (event: MouseEvent, cell: PaneCell): Report | undefined => {
  const held = { ctrl: event.ctrl, alt: event.alt, shift: event.shift };
  if (event.kind === 'wheel') {
    const action = WHEEL_ACTIONS[event.button];
    return action === undefined || event.shift ? undefined : { ...cell, button: BUTTON.wheel, action, ...held };
  }
  const button = POINTER_BUTTONS[event.button];
  return button === undefined ? undefined : { ...cell, button, action: POINTER_ACTIONS[event.kind], ...held };
};

const PROTOCOLS: Readonly<Record<Exclude<EmulatorModes['mouseTracking'], 'none'>, (report: Report) => Report | undefined>> = {
  x10: (report) => (report.button === BUTTON.wheel || report.action !== ACTION.down ? undefined : { ...report, ctrl: false, alt: false, shift: false }),
  vt200: (report) => (report.action === ACTION.move ? undefined : report),
  drag: (report) => (report.action === ACTION.move && report.button === BUTTON.none ? undefined : report),
  any: (report) => report,
};

const codeOf = (report: Report, encoding: PaneMouseEncoding): number => {
  const modifiers = (report.ctrl ? MODIFIER_CODES.ctrl : 0) | (report.shift ? MODIFIER_CODES.shift : 0) | (report.alt ? MODIFIER_CODES.alt : 0);
  if (report.button === BUTTON.wheel) return modifiers | WHEEL_CODE | report.action;
  if (report.action === ACTION.move) return modifiers | (report.button & BUTTON_BITS) | ACTION.move;
  if (report.action === ACTION.up && encoding === 'default') return modifiers | (report.button & BUTTON_BITS) | BUTTON.none;
  return modifiers | (report.button & BUTTON_BITS);
};

const written = (report: Report, encoding: PaneMouseEncoding): Uint8Array | undefined => {
  const code = codeOf(report, encoding);
  if (encoding === 'sgr') return new TextEncoder().encode(`\x1b[<${code};${report.col};${report.row}${report.action === ACTION.up && report.button !== BUTTON.wheel ? 'm' : 'M'}`);
  const values = [code + DEFAULT_OFFSET, report.col + DEFAULT_OFFSET, report.row + DEFAULT_OFFSET];
  return values.some((value) => value > DEFAULT_LIMIT) ? undefined : Uint8Array.from([...DEFAULT_PREFIX, ...values]);
};

const sameReport = (a: Report, b: Report): boolean => a.col === b.col && a.row === b.row && a.button === b.button && a.action === b.action && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;

export const createMouseEncoder = (): MouseEncoder => {
  let last: Report | undefined;
  return {
    encode: (event, cell, tracking, encoding, size) => {
      if (tracking === 'none') return undefined;
      const report = reportOf(event, cell);
      if (report === undefined) return undefined;
      if (report.col < 1 || report.col > size.cols || report.row < 1 || report.row > size.rows) return undefined;
      if (report.button === BUTTON.none && report.action !== ACTION.move) return undefined;
      if (report.action === ACTION.move && last !== undefined && sameReport(last, report)) return undefined;
      const allowed = PROTOCOLS[tracking](report);
      if (allowed === undefined) return undefined;
      last = allowed;
      return written(allowed, encoding);
    },
    reset: () => {
      last = undefined;
    },
  };
};

export const mouseEncodingOf = (encoding: MouseEncoding): PaneMouseEncoding => (encoding === 'sgr' ? 'sgr' : 'default');
