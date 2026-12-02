import { describe, expect, it } from 'vitest';
import type { EmulatorModes } from '@momonga/terminal';
import { createMouseEncoder, mouseEncodingOf } from '../../src/tui/terminal/pane-mouse.ts';
import { createInputParser } from '../../src/tui/terminal/parser.ts';
import { MOUSE_BUTTONS, WHEEL_BUTTONS } from '../../src/tui/terminal/events.ts';
import type { MouseButton, MouseEvent } from '../../src/tui/terminal/events.ts';

const ESC = '\x1b';
const SIZE = { cols: 80, rows: 24 };
const TRACKINGS: readonly EmulatorModes['mouseTracking'][] = ['none', 'x10', 'vt200', 'drag', 'any'];
const ENCODINGS = ['default', 'sgr'] as const;
const KINDS: readonly MouseEvent['kind'][] = ['press', 'release', 'move', 'wheel'];
const BUTTONS: readonly MouseButton[] = [...MOUSE_BUTTONS, ...WHEEL_BUTTONS];
const MODIFIER_SETS = Array.from({ length: 8 }, (_, bits) => ({ shift: (bits & 1) !== 0, alt: (bits & 2) !== 0, ctrl: (bits & 4) !== 0 }));

const mouse = (kind: MouseEvent['kind'], button: MouseButton, held: Partial<Pick<MouseEvent, 'ctrl' | 'alt' | 'shift'>> = {}): MouseEvent => ({ type: 'mouse', kind, button, col: 500, row: 500, ctrl: false, alt: false, shift: false, ...held });

const bytesOf = (text: string): Uint8Array => Uint8Array.from([...text].map((character) => character.charCodeAt(0)));

const UP = 0;
const DOWN = 1;
const MOVE = 32;
const NONE = 3;
const WHEEL = 4;

const xtermButton = (button: MouseButton): number | undefined => ({ left: 0, middle: 1, right: 2, none: NONE, 'wheel-up': WHEEL, 'wheel-down': WHEEL, 'wheel-left': undefined, 'wheel-right': undefined })[button];

const xtermAction = (event: MouseEvent): number => {
  if (event.kind === 'wheel') return event.button === 'wheel-up' ? UP : DOWN;
  return { press: DOWN, release: UP, move: MOVE }[event.kind];
};

const xtermReport = (event: MouseEvent, col: number, row: number, tracking: EmulatorModes['mouseTracking'], encoding: 'default' | 'sgr'): Uint8Array | undefined => {
  if (tracking === 'none') return undefined;
  if (event.kind === 'wheel' && event.shift) return undefined;
  const button = xtermButton(event.button);
  if (button === undefined) return undefined;
  if ((button === WHEEL) !== (event.kind === 'wheel')) return undefined;
  const action = xtermAction(event);
  if (col < 1 || col > SIZE.cols || row < 1 || row > SIZE.rows) return undefined;
  if (button === NONE && action !== MOVE) return undefined;
  let { ctrl, alt, shift } = event;
  if (tracking === 'x10') {
    if (button === WHEEL || action !== DOWN) return undefined;
    ctrl = false;
    alt = false;
    shift = false;
  }
  if (tracking === 'vt200' && action === MOVE) return undefined;
  if (tracking === 'drag' && action === MOVE && button === NONE) return undefined;
  let code = (ctrl ? 16 : 0) | (shift ? 4 : 0) | (alt ? 8 : 0);
  if (button === WHEEL) code |= 64 | action;
  else {
    code |= button & 3;
    if (action === MOVE) code |= MOVE;
    else if (action === UP && encoding === 'default') code |= NONE;
  }
  if (encoding === 'sgr') return bytesOf(`${ESC}[<${code};${col};${row}${action === UP && button !== WHEEL ? 'm' : 'M'}`);
  if (code + 32 > 255 || col + 32 > 255 || row + 32 > 255) return undefined;
  return Uint8Array.from([0x1b, 0x5b, 0x4d, code + 32, col + 32, row + 32]);
};

describe('the mouse encoder: xterm.js 5.5.0 CoreMouseService', () => {
  it('reports every kind, button, modifier set, tracking mode and encoding as xterm.js does, for a fresh encoder', () => {
    let checked = 0;
    for (const kind of KINDS)
      for (const button of BUTTONS)
        for (const held of MODIFIER_SETS)
          for (const tracking of TRACKINGS)
            for (const encoding of ENCODINGS)
              for (const cell of [
                { col: 1, row: 1 },
                { col: 80, row: 24 },
                { col: 0, row: 3 },
                { col: 81, row: 3 },
                { col: 3, row: 25 },
              ]) {
                const event = mouse(kind, button, held);
                expect(createMouseEncoder().encode(event, cell, tracking, encoding, SIZE), JSON.stringify({ event, cell, tracking, encoding })).toEqual(xtermReport(event, cell.col, cell.row, tracking, encoding));
                checked += 1;
              }
    expect(checked).toBe(KINDS.length * BUTTONS.length * 8 * TRACKINGS.length * ENCODINGS.length * 5);
  });

  it.each<[string, MouseEvent, EmulatorModes['mouseTracking'], string | undefined]>([
    ['x10 press, modifiers cleared', mouse('press', 'left', { ctrl: true, shift: true, alt: true }), 'x10', `${ESC}[<0;5;6M`],
    ['x10 release not sent', mouse('release', 'left'), 'x10', undefined],
    ['x10 drag not sent', mouse('move', 'left'), 'x10', undefined],
    ['x10 wheel not sent', mouse('wheel', 'wheel-up'), 'x10', undefined],
    ['vt200 press of the right button', mouse('press', 'right'), 'vt200', `${ESC}[<2;5;6M`],
    ['vt200 release keeps the button in SGR', mouse('release', 'middle'), 'vt200', `${ESC}[<1;5;6m`],
    ['vt200 wheel up', mouse('wheel', 'wheel-up'), 'vt200', `${ESC}[<64;5;6M`],
    ['vt200 wheel down with ctrl', mouse('wheel', 'wheel-down', { ctrl: true }), 'vt200', `${ESC}[<81;5;6M`],
    ['vt200 drag not sent', mouse('move', 'left'), 'vt200', undefined],
    ['drag drag', mouse('move', 'left', { alt: true }), 'drag', `${ESC}[<40;5;6M`],
    ['drag hover not sent', mouse('move', 'none'), 'drag', undefined],
    ['any hover', mouse('move', 'none'), 'any', `${ESC}[<35;5;6M`],
    ['wheel left never sent', mouse('wheel', 'wheel-left'), 'any', undefined],
    ['wheel right never sent', mouse('wheel', 'wheel-right'), 'vt200', undefined],
    ['shift+wheel never sent', mouse('wheel', 'wheel-up', { shift: true }), 'any', undefined],
    ['press with no button not sent', mouse('press', 'none'), 'any', undefined],
  ])('%s (table 4.2)', (_name, event, tracking, report) => {
    const encoded = createMouseEncoder().encode(event, { col: 5, row: 6 }, tracking, 'sgr', SIZE);
    expect(encoded === undefined ? undefined : new TextDecoder().decode(encoded)).toBe(report);
  });

  it('writes the default encoding as single bytes, a release as button 3', () => {
    const encoder = createMouseEncoder();
    expect(encoder.encode(mouse('press', 'left'), { col: 1, row: 2 }, 'vt200', 'default', SIZE)).toEqual(Uint8Array.from([0x1b, 0x5b, 0x4d, 32, 33, 34]));
    expect(encoder.encode(mouse('release', 'right'), { col: 1, row: 2 }, 'vt200', 'default', SIZE)).toEqual(Uint8Array.from([0x1b, 0x5b, 0x4d, 35, 33, 34]));
  });

  it('sends nothing in the default encoding past column or row 223, and the SGR form there', () => {
    const wide = { cols: 300, rows: 300 };
    expect(createMouseEncoder().encode(mouse('press', 'left'), { col: 223, row: 223 }, 'vt200', 'default', wide)).toEqual(Uint8Array.from([0x1b, 0x5b, 0x4d, 32, 255, 255]));
    expect(createMouseEncoder().encode(mouse('press', 'left'), { col: 224, row: 1 }, 'vt200', 'default', wide)).toBeUndefined();
    expect(createMouseEncoder().encode(mouse('press', 'left'), { col: 1, row: 224 }, 'vt200', 'default', wide)).toBeUndefined();
    expect(new TextDecoder().decode(createMouseEncoder().encode(mouse('press', 'left'), { col: 224, row: 300 }, 'vt200', 'sgr', wide))).toBe(`${ESC}[<0;224;300M`);
  });

  it('drops a move equal to the previous event, and sends it again after another event or a reset (CoreMouseService.ts:265-270)', () => {
    const encoder = createMouseEncoder();
    const at = { col: 4, row: 4 };
    expect(encoder.encode(mouse('move', 'none'), at, 'any', 'sgr', SIZE)).toBeDefined();
    expect(encoder.encode(mouse('move', 'none'), at, 'any', 'sgr', SIZE)).toBeUndefined();
    expect(encoder.encode(mouse('move', 'none', { ctrl: true }), at, 'any', 'sgr', SIZE)).toBeDefined();
    expect(encoder.encode(mouse('move', 'none', { ctrl: true }), at, 'any', 'sgr', SIZE)).toBeUndefined();
    expect(encoder.encode(mouse('move', 'none', { ctrl: true }), { col: 5, row: 4 }, 'any', 'sgr', SIZE)).toBeDefined();
    expect(encoder.encode(mouse('press', 'left'), { col: 5, row: 4 }, 'any', 'sgr', SIZE)).toBeDefined();
    expect(encoder.encode(mouse('move', 'left'), { col: 5, row: 4 }, 'any', 'sgr', SIZE)).toBeDefined();
    expect(encoder.encode(mouse('move', 'left'), { col: 5, row: 4 }, 'any', 'sgr', SIZE)).toBeUndefined();
    encoder.reset();
    expect(encoder.encode(mouse('move', 'left'), { col: 5, row: 4 }, 'any', 'sgr', SIZE)).toBeDefined();
  });

  it('never drops a press or a wheel equal to the previous one', () => {
    const encoder = createMouseEncoder();
    const at = { col: 4, row: 4 };
    for (let repeat = 0; repeat < 3; repeat += 1) {
      expect(encoder.encode(mouse('press', 'left'), at, 'vt200', 'sgr', SIZE)).toBeDefined();
      expect(encoder.encode(mouse('wheel', 'wheel-down'), at, 'vt200', 'sgr', SIZE)).toBeDefined();
    }
  });

  it('keeps the last event that passed the mode, even when the default encoding could not write it', () => {
    const encoder = createMouseEncoder();
    const wide = { cols: 300, rows: 10 };
    expect(encoder.encode(mouse('move', 'none'), { col: 250, row: 1 }, 'any', 'default', wide)).toBeUndefined();
    expect(encoder.encode(mouse('move', 'none'), { col: 250, row: 1 }, 'any', 'sgr', wide)).toBeUndefined();
  });

  it('round-trips an SGR report through the parser of the TUI', () => {
    for (const kind of KINDS)
      for (const button of BUTTONS)
        for (const held of MODIFIER_SETS) {
          const event: MouseEvent = { ...mouse(kind, button, held), col: 7, row: 9 };
          const encoded = createMouseEncoder().encode(event, { col: 7, row: 9 }, 'any', 'sgr', SIZE);
          if (encoded === undefined) continue;
          expect(createInputParser().push(encoded), JSON.stringify(event)).toEqual([event]);
        }
  });

  it('writes a report only in SGR for 1006, and in the default form for x10, 1005 and 1015', () => {
    expect(mouseEncodingOf('sgr')).toBe('sgr');
    expect(mouseEncodingOf('x10')).toBe('default');
    expect(mouseEncodingOf('utf8')).toBe('default');
    expect(mouseEncodingOf('urxvt')).toBe('default');
  });
});
