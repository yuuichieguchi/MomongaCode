import { describe, expect, it } from 'vitest';
import { encodeFocus, encodeKey, encodePaste, encodeWheelArrows } from '../../src/tui/terminal/pane-keys.ts';
import type { PaneKeyResult } from '../../src/tui/terminal/pane-keys.ts';
import { KEY_NAMES } from '../../src/tui/terminal/events.ts';
import type { KeyEvent, KeyModifiers, KeyName } from '../../src/tui/terminal/events.ts';

const ESC = '\x1b';
const NONE: KeyModifiers = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };

type Held = { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };

const SUBSETS: readonly Held[] = Array.from({ length: 16 }, (_, bits) => ({ shift: (bits & 1) !== 0, alt: (bits & 2) !== 0, ctrl: (bits & 4) !== 0, meta: (bits & 8) !== 0 }));

const named = (name: KeyName, held: Partial<KeyModifiers> = {}): KeyEvent => ({ type: 'key', name, ...NONE, ...held });
const typed = (text: string, held: Partial<KeyModifiers> = {}): KeyEvent => ({ type: 'key', text, ...NONE, ...held });

const sent = (text: string): PaneKeyResult => ({ kind: 'send', bytes: new TextEncoder().encode(text) });
const NOTHING: PaneKeyResult = { kind: 'nothing' };

const KEY_CODES: Readonly<Record<KeyName, number>> = { enter: 13, tab: 9, backspace: 8, escape: 27, left: 37, up: 38, right: 39, down: 40, home: 36, end: 35, pageup: 33, pagedown: 34, insert: 45, delete: 46, f1: 112, f2: 113, f3: 114, f4: 115, f5: 116, f6: 117, f7: 118, f8: 119, f9: 120, f10: 121, f11: 122, f12: 123 };

const xtermNamedKey = (keyCode: number, ev: Held, applicationCursorMode: boolean): PaneKeyResult => {
  const modifiers = (ev.shift ? 1 : 0) | (ev.alt ? 2 : 0) | (ev.ctrl ? 4 : 0) | (ev.meta ? 8 : 0);
  const arrow = (final: string, hack: string): PaneKeyResult => {
    if (ev.meta) return NOTHING;
    if (modifiers) {
      const key = `${ESC}[1;${modifiers + 1}${final}`;
      return sent(key === `${ESC}[1;3${final}` ? hack : key);
    }
    return sent(applicationCursorMode ? `${ESC}O${final}` : `${ESC}[${final}`);
  };
  const homeEnd = (final: string): PaneKeyResult => sent(modifiers ? `${ESC}[1;${modifiers + 1}${final}` : applicationCursorMode ? `${ESC}O${final}` : `${ESC}[${final}`);
  const fourFunction = (final: string): PaneKeyResult => sent(modifiers ? `${ESC}[1;${modifiers + 1}${final}` : `${ESC}O${final}`);
  const tilde = (code: number): PaneKeyResult => sent(modifiers ? `${ESC}[${code};${modifiers + 1}~` : `${ESC}[${code}~`);
  const page = (code: number, direction: 'up' | 'down'): PaneKeyResult => {
    if (ev.shift) return { kind: 'scroll', direction };
    if (ev.ctrl) return sent(`${ESC}[${code};${modifiers + 1}~`);
    return sent(`${ESC}[${code}~`);
  };
  switch (keyCode) {
    case 8: {
      const key = ev.ctrl ? '\b' : '\x7f';
      return sent(ev.alt ? ESC + key : key);
    }
    case 9:
      return sent(ev.shift ? `${ESC}[Z` : '\t');
    case 13:
      return sent(ev.alt ? `${ESC}\r` : '\r');
    case 27:
      return sent(ev.alt ? ESC + ESC : ESC);
    case 37:
      return arrow('D', `${ESC}[1;5D`);
    case 39:
      return arrow('C', `${ESC}[1;5C`);
    case 38:
      return arrow('A', `${ESC}[1;5A`);
    case 40:
      return arrow('B', `${ESC}[1;5B`);
    case 45:
      return !ev.shift && !ev.ctrl ? sent(`${ESC}[2~`) : NOTHING;
    case 46:
      return tilde(3);
    case 36:
      return homeEnd('H');
    case 35:
      return homeEnd('F');
    case 33:
      return page(5, 'up');
    case 34:
      return page(6, 'down');
    case 112:
      return fourFunction('P');
    case 113:
      return fourFunction('Q');
    case 114:
      return fourFunction('R');
    case 115:
      return fourFunction('S');
    case 116:
      return tilde(15);
    case 117:
      return tilde(17);
    case 118:
      return tilde(18);
    case 119:
      return tilde(19);
    case 120:
      return tilde(20);
    case 121:
      return tilde(21);
    case 122:
      return tilde(23);
    case 123:
      return tilde(24);
    default:
      throw new Error(`no named key ${keyCode}`);
  }
};

const heldOf = (held: Held, meta: 'super' | 'meta'): Partial<KeyModifiers> => ({ shift: held.shift, alt: held.alt, ctrl: held.ctrl, [meta]: held.meta });

describe('encodeKey: named keys, as xterm.js 5.5.0 Keyboard.ts with isMac false', () => {
  for (const name of KEY_NAMES)
    for (const held of SUBSETS)
      for (const app of [false, true])
        for (const meta of ['super', 'meta'] as const)
          it(`${name} shift=${held.shift} alt=${held.alt} ctrl=${held.ctrl} ${meta}=${held.meta} app=${app}`, () => {
            expect(encodeKey(named(name, heldOf(held, meta)), { applicationCursorKeys: app })).toEqual(xtermNamedKey(KEY_CODES[name], held, app));
          });

  it('sends nothing for any key held with hyper', () => {
    for (const name of KEY_NAMES) for (const held of SUBSETS) expect(encodeKey(named(name, { ...heldOf(held, 'meta'), hyper: true }), { applicationCursorKeys: false })).toEqual(NOTHING);
    for (const text of ['a', 'A', ' ', '1', '_', 'é']) for (const held of SUBSETS) expect(encodeKey(typed(text, { ...heldOf(held, 'meta'), hyper: true }), { applicationCursorKeys: true })).toEqual(NOTHING);
  });

  it.each<[string, KeyEvent, string]>([
    ['Ctrl+Backspace (K:86)', named('backspace', { ctrl: true }), '\b'],
    ['Alt+Backspace (K:87-89)', named('backspace', { alt: true }), `${ESC}\x7f`],
    ['Shift+Tab (K:93-95)', named('tab', { shift: true }), `${ESC}[Z`],
    ['Ctrl+Tab and Alt+Tab (K:97)', named('tab', { ctrl: true, alt: true }), '\t'],
    ['Alt+Enter (K:102)', named('enter', { alt: true }), `${ESC}\r`],
    ['Shift+Enter and Ctrl+Enter (K:102)', named('enter', { shift: true, ctrl: true }), '\r'],
    ['Alt+Escape (K:108-110)', named('escape', { alt: true }), `${ESC}${ESC}`],
    ['Alt+Left as Ctrl+Left (K:123-125)', named('left', { alt: true }), `${ESC}[1;5D`],
    ['Alt+Right as Ctrl+Right (K:142-144)', named('right', { alt: true }), `${ESC}[1;5C`],
    ['Alt+Up as Ctrl+Up (K:161-163)', named('up', { alt: true }), `${ESC}[1;5A`],
    ['Alt+Down as Ctrl+Down (K:180-182)', named('down', { alt: true }), `${ESC}[1;5B`],
    ['Shift+Alt+Left (K:119)', named('left', { alt: true, shift: true }), `${ESC}[1;4D`],
    ['Meta+Home (K:207)', named('home', { meta: true }), `${ESC}[1;9H`],
    ['Insert with alt (K:191-194)', named('insert', { alt: true }), `${ESC}[2~`],
    ['Ctrl+Delete (K:199)', named('delete', { ctrl: true }), `${ESC}[3;5~`],
    ['Ctrl+Alt+PageUp (K:229-230)', named('pageup', { ctrl: true, alt: true }), `${ESC}[5;7~`],
    ['Alt+PageDown (K:241)', named('pagedown', { alt: true }), `${ESC}[6~`],
    ['Shift+F1 (K:247)', named('f1', { shift: true }), `${ESC}[1;2P`],
    ['F4 (K:271)', named('f4'), `${ESC}OS`],
    ['F5 (K:278)', named('f5'), `${ESC}[15~`],
    ['Ctrl+F12 (K:324)', named('f12', { ctrl: true }), `${ESC}[24;5~`],
  ])('%s', (_name, event, bytes) => {
    expect(encodeKey(event, { applicationCursorKeys: false })).toEqual(sent(bytes));
  });

  it.each<[string, KeyEvent]>([
    ['Meta+Left (K:115)', named('left', { meta: true })],
    ['Super+Up (K:153)', named('up', { super: true })],
    ['Shift+Insert (K:191)', named('insert', { shift: true })],
    ['Ctrl+Insert (K:191)', named('insert', { ctrl: true })],
  ])('sends nothing for %s', (_name, event) => {
    expect(encodeKey(event, { applicationCursorKeys: false })).toEqual(NOTHING);
  });

  it('scrolls and sends nothing for Shift+PageUp and Shift+PageDown with any other modifier (K:227-229, 237)', () => {
    for (const held of SUBSETS.filter((subset) => subset.shift)) {
      expect(encodeKey(named('pageup', heldOf(held, 'meta')), { applicationCursorKeys: false })).toEqual({ kind: 'scroll', direction: 'up' });
      expect(encodeKey(named('pagedown', heldOf(held, 'super')), { applicationCursorKeys: true })).toEqual({ kind: 'scroll', direction: 'down' });
    }
  });

  it('sends the cursor keys and Home/End in the application form only with no modifier (K:126-127, 209-210)', () => {
    expect(encodeKey(named('up'), { applicationCursorKeys: true })).toEqual(sent(`${ESC}OA`));
    expect(encodeKey(named('end'), { applicationCursorKeys: true })).toEqual(sent(`${ESC}OF`));
    expect(encodeKey(named('up', { shift: true }), { applicationCursorKeys: true })).toEqual(sent(`${ESC}[1;2A`));
    expect(encodeKey(named('down'), { applicationCursorKeys: false })).toEqual(sent(`${ESC}[B`));
  });
});

const LETTERS = [...'abcdefghijklmnopqrstuvwxyz', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

describe('encodeKey: text keys', () => {
  it('sends a letter with ctrl alone as its code minus 64, for all 52 letters (K:333-334)', () => {
    expect(LETTERS).toHaveLength(52);
    for (const letter of LETTERS) expect(encodeKey(typed(letter, { ctrl: true }), { applicationCursorKeys: false })).toEqual(sent(String.fromCharCode(letter.toUpperCase().charCodeAt(0) - 64)));
  });

  it.each<[string, string]>([
    ['c', '\x03'],
    ['z', '\x1a'],
    ['j', '\n'],
    [' ', '\x00'],
    ['3', '\x1b'],
    ['4', '\x1c'],
    ['5', '\x1d'],
    ['6', '\x1e'],
    ['7', '\x1f'],
    ['8', '\x7f'],
    ['[', '\x1b'],
    ['\\', '\x1c'],
    [']', '\x1d'],
    ['^', '\x1e'],
    ['_', '\x1f'],
  ])('sends Ctrl+%j alone as %j (K:332-348, and the legacy bytes 0x1e and 0x1f)', (text, bytes) => {
    expect(encodeKey(typed(text, { ctrl: true }), { applicationCursorKeys: false })).toEqual(sent(bytes));
  });

  it.each(['0', '1', '2', '9', '-', '=', ';', '/', '@', '.', 'é', '中'])('sends nothing for Ctrl+%j alone', (text) => {
    expect(encodeKey(typed(text, { ctrl: true }), { applicationCursorKeys: false })).toEqual(NOTHING);
  });

  it('sends with ctrl and shift only _ as 0x1f and @ as 0x00, and nothing for every other character (K:385-391)', () => {
    expect(encodeKey(typed('_', { ctrl: true, shift: true }), { applicationCursorKeys: false })).toEqual(sent('\x1f'));
    expect(encodeKey(typed('@', { ctrl: true, shift: true }), { applicationCursorKeys: false })).toEqual(sent('\x00'));
    for (const text of [...LETTERS, ' ', '1', '2', '6', '-', '^', '{', 'é']) expect(encodeKey(typed(text, { ctrl: true, shift: true }), { applicationCursorKeys: false }), text).toEqual(NOTHING);
  });

  it.each<[string, KeyEvent, string]>([
    ['Alt+1 from the table', typed('1', { alt: true }), `${ESC}1`],
    ['Alt+Shift+1 as the shifted form of the table', typed('1', { alt: true, shift: true }), `${ESC}!`],
    ['Alt+Shift+! as reported shifted', typed('!', { alt: true, shift: true }), `${ESC}!`],
    ['Alt+! with no shift flag, as a legacy terminal reports it', typed('!', { alt: true }), `${ESC}!`],
    ['Alt+; ', typed(';', { alt: true }), `${ESC};`],
    ['Alt+Shift+;', typed(';', { alt: true, shift: true }), `${ESC}:`],
    ['Alt+`', typed('`', { alt: true }), `${ESC}\``],
    ["Alt+'", typed("'", { alt: true }), `${ESC}'`],
    ['Alt+Shift+\\', typed('\\', { alt: true, shift: true }), `${ESC}|`],
    ['Ctrl+Alt+1, ctrl ignored for the table', typed('1', { alt: true, ctrl: true }), `${ESC}1`],
    ['Alt+b', typed('b', { alt: true }), `${ESC}b`],
    ['Alt+Shift+B', typed('B', { alt: true, shift: true }), `${ESC}B`],
    ['Alt+B with no shift flag, the upper case being the evidence of shift', typed('B', { alt: true }), `${ESC}B`],
    ['Alt+Shift+b', typed('b', { alt: true, shift: true }), `${ESC}B`],
    ['Ctrl+Alt+c', typed('c', { alt: true, ctrl: true }), `${ESC}\x03`],
    ['Ctrl+Alt+Shift+C', typed('C', { alt: true, ctrl: true, shift: true }), `${ESC}\x03`],
    ['Alt+space', typed(' ', { alt: true }), `${ESC} `],
    ['Ctrl+Alt+space', typed(' ', { alt: true, ctrl: true }), `${ESC}\x00`],
    ['Alt+é, outside the table', typed('é', { alt: true }), `${ESC}é`],
    ['Alt+中, outside the table', typed('中', { alt: true }), `${ESC}中`],
    ['Ctrl+Alt+é, outside the table', typed('é', { alt: true, ctrl: true }), `${ESC}é`],
  ])('sends %s (K:349-363, 11-36; design 7.3)', (_name, event, bytes) => {
    expect(encodeKey(event, { applicationCursorKeys: false })).toEqual(sent(bytes));
  });

  it.each<[string, KeyEvent, string]>([
    ['a', typed('a'), 'a'],
    ['A with shift', typed('A', { shift: true }), 'A'],
    ['space', typed(' '), ' '],
    ['shift+space', typed(' ', { shift: true }), ' '],
    ['é as UTF-8', typed('é'), 'é'],
    ['an emoji as UTF-8', typed('🐿️'), '🐿️'],
  ])('sends the plain text %s as UTF-8 (K:381-384)', (_name, event, bytes) => {
    expect(encodeKey(event, { applicationCursorKeys: true })).toEqual(sent(bytes));
  });

  it('sends nothing for text held with super or meta, with any other modifier (K:349, 377, 381)', () => {
    for (const held of SUBSETS.filter((subset) => subset.meta))
      for (const meta of ['super', 'meta'] as const) for (const text of ['a', 'Z', ' ', '1', '!', 'é', '[']) expect(encodeKey(typed(text, heldOf(held, meta)), { applicationCursorKeys: false }), `${text} ${JSON.stringify(held)} ${meta}`).toEqual(NOTHING);
  });

  it('sends _ as 0x1f and @ as 0x00 when ctrl and meta are held, with any other modifier (K:385-391)', () => {
    for (const held of SUBSETS.filter((subset) => subset.meta && subset.ctrl))
      for (const meta of ['super', 'meta'] as const) {
        expect(encodeKey(typed('_', heldOf(held, meta)), { applicationCursorKeys: false }), `_ ${JSON.stringify(held)} ${meta}`).toEqual(sent('\x1f'));
        expect(encodeKey(typed('@', heldOf(held, meta)), { applicationCursorKeys: false }), `@ ${JSON.stringify(held)} ${meta}`).toEqual(sent('\x00'));
      }
    expect(encodeKey(typed('_', { meta: true }), { applicationCursorKeys: false })).toEqual(NOTHING);
    expect(encodeKey(typed('@', { super: true, alt: true }), { applicationCursorKeys: false })).toEqual(NOTHING);
  });

  it('never throws for any printable ASCII character with any modifiers', () => {
    for (let code = 0x20; code < 0x7f; code += 1) for (const held of SUBSETS) expect(() => encodeKey(typed(String.fromCharCode(code), heldOf(held, 'meta')), { applicationCursorKeys: false })).not.toThrow();
  });
});

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('encodePaste: xterm.js 5.5.0 Clipboard.ts paste(), with the ESC replacement of its main branch inside a bracketed paste', () => {
  it.each<[string, string, boolean, string]>([
    ['CRLF to CR', 'a\r\nb', false, 'a\rb'],
    ['LF to CR', 'a\nb\n', false, 'a\rb\r'],
    ['a lone CR kept', 'a\rb', false, 'a\rb'],
    ['CR CR LF', 'a\r\r\nb', false, 'a\r\rb'],
    ['bracketed, with the conversion inside', 'a\nb\r\nc', true, `${ESC}[200~a\rb\rc${ESC}[201~`],
    ['bracketed, a text holding ESC[201~ cannot end the paste', `x${ESC}[201~y\x03`, true, `${ESC}[200~x\u241b[201~y\x03${ESC}[201~`],
    ['bracketed, a lone ESC', `a${ESC}b`, true, `${ESC}[200~a\u241bb${ESC}[201~`],
    ['bracketed, every ESC', `${ESC}${ESC}`, true, `${ESC}[200~\u241b\u241b${ESC}[201~`],
    ['bracketed, no ESC', 'plain text', true, `${ESC}[200~plain text${ESC}[201~`],
    ['unbracketed, unchanged', `x${ESC}[201~y`, false, `x${ESC}[201~y`],
    ['unbracketed, a lone ESC unchanged', `a${ESC}b`, false, `a${ESC}b`],
    ['empty bracketed', '', true, `${ESC}[200~${ESC}[201~`],
    ['UTF-8', 'é中', false, 'é中'],
  ])('%s', (_name, pasted, bracketedPaste, bytes) => {
    expect(text(encodePaste(pasted, { bracketedPaste }))).toBe(bytes);
  });
});

describe('encodeFocus and encodeWheelArrows', () => {
  it('reports focus in and out (Terminal.ts:270-271, 294-295)', () => {
    expect(text(encodeFocus('in'))).toBe(`${ESC}[I`);
    expect(text(encodeFocus('out'))).toBe(`${ESC}[O`);
  });

  it.each<[string, 'up' | 'down', number, boolean, string]>([
    ['three lines up', 'up', 3, false, `${ESC}[A${ESC}[A${ESC}[A`],
    ['two lines down', 'down', 2, false, `${ESC}[B${ESC}[B`],
    ['three lines up in application mode', 'up', 3, true, `${ESC}OA${ESC}OA${ESC}OA`],
    ['one line down in application mode', 'down', 1, true, `${ESC}OB`],
    ['no line', 'up', 0, false, ''],
  ])('sends %s as arrows (Terminal.ts:819-824)', (_name, direction, lines, applicationCursorKeys, bytes) => {
    expect(text(encodeWheelArrows(direction, lines, { applicationCursorKeys }))).toBe(bytes);
  });
});
