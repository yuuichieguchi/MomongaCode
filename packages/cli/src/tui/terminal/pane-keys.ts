import type { EmulatorModes } from '@momonga/terminal';
import type { KeyEvent, KeyName } from './events.ts';

export type PaneKeyResult = { kind: 'send'; bytes: Uint8Array } | { kind: 'scroll'; direction: 'up' | 'down' } | { kind: 'nothing' };

const ESC = '\x1b';
const DEL = '\x7f';
const NUL = '\x00';
const CONTROL_OFFSET = 64;

const utf8 = new TextEncoder();

const send = (text: string): PaneKeyResult => ({ kind: 'send', bytes: utf8.encode(text) });

const NOTHING: PaneKeyResult = { kind: 'nothing' };

type Held = { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };

const modifierParameter = (held: Held): number => ((held.shift ? 1 : 0) | (held.alt ? 2 : 0) | (held.ctrl ? 4 : 0) | (held.meta ? 8 : 0)) + 1;

const ALT_ONLY_PARAMETER = 3;
const CTRL_ONLY_PARAMETER = 5;

const ARROW_FINALS = { up: 'A', down: 'B', right: 'C', left: 'D' } as const;
const HOME_END_FINALS = { home: 'H', end: 'F' } as const;
const FIRST_FUNCTION_FINALS = { f1: 'P', f2: 'Q', f3: 'R', f4: 'S' } as const;
const TILDE_FUNCTION_CODES = { f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24 } as const;
const PAGE_KEYS = { pageup: { code: 5, direction: 'up' }, pagedown: { code: 6, direction: 'down' } } as const;

const isIn = <T extends object>(table: T, name: KeyName): name is Extract<keyof T, KeyName> => Object.hasOwn(table, name);

const cursorForm = (final: string, application: boolean): string => (application ? `${ESC}O${final}` : `${ESC}[${final}`);

const namedKey = (name: KeyName, held: Held, application: boolean): PaneKeyResult => {
  const parameter = modifierParameter(held);
  const modified = parameter > 1;
  if (name === 'backspace') return send(`${held.alt ? ESC : ''}${held.ctrl ? '\b' : DEL}`);
  if (name === 'tab') return send(held.shift ? `${ESC}[Z` : '\t');
  if (name === 'enter') return send(held.alt ? `${ESC}\r` : '\r');
  if (name === 'escape') return send(held.alt ? `${ESC}${ESC}` : ESC);
  if (name === 'insert') return held.shift || held.ctrl ? NOTHING : send(`${ESC}[2~`);
  if (name === 'delete') return send(modified ? `${ESC}[3;${parameter}~` : `${ESC}[3~`);
  if (isIn(ARROW_FINALS, name)) {
    if (held.meta) return NOTHING;
    if (!modified) return send(cursorForm(ARROW_FINALS[name], application));
    return send(`${ESC}[1;${parameter === ALT_ONLY_PARAMETER ? CTRL_ONLY_PARAMETER : parameter}${ARROW_FINALS[name]}`);
  }
  if (isIn(HOME_END_FINALS, name)) return send(modified ? `${ESC}[1;${parameter}${HOME_END_FINALS[name]}` : cursorForm(HOME_END_FINALS[name], application));
  if (isIn(PAGE_KEYS, name)) {
    const page = PAGE_KEYS[name];
    if (held.shift) return { kind: 'scroll', direction: page.direction };
    return send(held.ctrl ? `${ESC}[${page.code};${parameter}~` : `${ESC}[${page.code}~`);
  }
  if (isIn(FIRST_FUNCTION_FINALS, name)) return send(modified ? `${ESC}[1;${parameter}${FIRST_FUNCTION_FINALS[name]}` : `${ESC}O${FIRST_FUNCTION_FINALS[name]}`);
  const code = TILDE_FUNCTION_CODES[name];
  return send(modified ? `${ESC}[${code};${parameter}~` : `${ESC}[${code}~`);
};

const LETTER = /^[a-z]$/i;

const controlOfLetter = (letter: string): string => String.fromCharCode(letter.toUpperCase().charCodeAt(0) - CONTROL_OFFSET);

const CTRL_ALONE: Readonly<Record<string, string>> = {
  ' ': NUL,
  '3': '\x1b',
  '4': '\x1c',
  '5': '\x1d',
  '6': '\x1e',
  '7': '\x1f',
  '8': DEL,
  '[': ESC,
  '\\': '\x1c',
  ']': '\x1d',
  '^': '\x1e',
  _: '\x1f',
};

const CTRL_SHIFT: Readonly<Record<string, string>> = { _: '\x1f', '@': NUL };

const ALT_TABLE: readonly (readonly [string, string])[] = [
  ['0', ')'],
  ['1', '!'],
  ['2', '@'],
  ['3', '#'],
  ['4', '$'],
  ['5', '%'],
  ['6', '^'],
  ['7', '&'],
  ['8', '*'],
  ['9', '('],
  [';', ':'],
  ['=', '+'],
  [',', '<'],
  ['-', '_'],
  ['.', '>'],
  ['/', '?'],
  ['`', '~'],
  ['[', '{'],
  ['\\', '|'],
  [']', '}'],
  ["'", '"'],
];

const ctrlAlone = (text: string): PaneKeyResult => {
  if (LETTER.test(text)) return send(controlOfLetter(text));
  const control = CTRL_ALONE[text];
  return control === undefined ? NOTHING : send(control);
};

const withAlt = (text: string, held: Held): PaneKeyResult => {
  const pair = ALT_TABLE.find(([base, shifted]) => base === text || shifted === text);
  if (pair !== undefined) return send(`${ESC}${pair[0] === text && held.shift ? pair[1] : text}`);
  if (LETTER.test(text)) return send(`${ESC}${held.ctrl ? controlOfLetter(text) : held.shift ? text.toUpperCase() : text}`);
  if (text === ' ') return send(`${ESC}${held.ctrl ? NUL : ' '}`);
  return send(`${ESC}${text}`);
};

const controlWithShift = (text: string): PaneKeyResult => {
  const control = CTRL_SHIFT[text];
  return control === undefined ? NOTHING : send(control);
};

const textKey = (text: string, held: Held): PaneKeyResult => {
  if (held.meta) return held.ctrl ? controlWithShift(text) : NOTHING;
  if (held.alt) return withAlt(text, held);
  if (held.ctrl && !held.shift) return ctrlAlone(text);
  if (held.ctrl) return controlWithShift(text);
  return send(text);
};

export const encodeKey = (event: KeyEvent, modes: Pick<EmulatorModes, 'applicationCursorKeys'>): PaneKeyResult => {
  if (event.hyper) return NOTHING;
  const held: Held = { shift: event.shift, alt: event.alt, ctrl: event.ctrl, meta: event.super || event.meta };
  return 'name' in event ? namedKey(event.name, held, modes.applicationCursorKeys) : textKey(event.text, held);
};

const PASTE_NEWLINE = /\r?\n/g;
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
const PASTED_ESC = /\x1b/g;
const SHOWN_ESC = '\u241b';

export const encodePaste = (text: string, modes: Pick<EmulatorModes, 'bracketedPaste'>): Uint8Array => {
  const prepared = text.replace(PASTE_NEWLINE, '\r');
  return utf8.encode(modes.bracketedPaste ? `${PASTE_START}${prepared.replace(PASTED_ESC, SHOWN_ESC)}${PASTE_END}` : prepared);
};

export const SEND_PREFIX: KeyEvent = { type: 'key', text: 'x', ctrl: true, alt: false, shift: false, super: false, hyper: false, meta: false };

const FOCUS_REPORTS = { in: `${ESC}[I`, out: `${ESC}[O` } as const;

export const encodeFocus = (direction: 'in' | 'out'): Uint8Array => utf8.encode(FOCUS_REPORTS[direction]);

const WHEEL_FINALS = { up: 'A', down: 'B' } as const;

export const encodeWheelArrows = (direction: 'up' | 'down', lines: number, modes: Pick<EmulatorModes, 'applicationCursorKeys'>): Uint8Array => utf8.encode(cursorForm(WHEEL_FINALS[direction], modes.applicationCursorKeys).repeat(lines));
