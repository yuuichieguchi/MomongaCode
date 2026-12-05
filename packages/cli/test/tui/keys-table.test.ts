import { describe, expect, it } from 'vitest';
import { EDITOR_ACTIONS } from '../../src/tui/editor.ts';
import { createKeyTable, DEFAULT_KEY_TABLE, KEYS, KEY_CONTEXTS, keySpecOf, keysForStyle, RESERVED_KEYS } from '../../src/tui/keys/table.ts';
import type { KeyRow } from '../../src/tui/keys/table.ts';
import type { KeyEvent, KeyName } from '../../src/tui/terminal/events.ts';
import { MENU_ACTIONS } from '../../src/tui/screen/menu.tsx';

const plain = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const named = (name: KeyName, mods: Partial<typeof plain> = {}): KeyEvent => ({ type: 'key', name, ...plain, ...mods });
const text = (value: string, mods: Partial<typeof plain> = {}): KeyEvent => ({ type: 'key', text: value, ...plain, ...mods });

describe('the key table', () => {
  it('names a key event the way the table writes it, and gives typed text no name', () => {
    expect(keySpecOf(named('enter', { shift: true }))).toBe('shift+enter');
    expect(keySpecOf(named('left', { ctrl: true }))).toBe('ctrl+left');
    expect(keySpecOf(text('K', { ctrl: true }))).toBe('ctrl+k');
    expect(keySpecOf(text('b', { alt: true }))).toBe('alt+b');
    expect(keySpecOf(text('_', { ctrl: true }))).toBe('ctrl+_');
    expect(keySpecOf(text('a'))).toBeUndefined();
    expect(keySpecOf(text(' '))).toBeUndefined();
  });

  it('names every modifier a terminal reports, cmd first', () => {
    expect(keySpecOf(text('z', { super: true }))).toBe('cmd+z');
    expect(keySpecOf(text('Z', { super: true, shift: true }))).toBe('cmd+shift+z');
    expect(keySpecOf(text('k', { hyper: true }))).toBe('hyper+k');
    expect(keySpecOf(text('k', { meta: true }))).toBe('meta+k');
    expect(keySpecOf(named('enter', { super: true, hyper: true, meta: true, ctrl: true, alt: true, shift: true }))).toBe('cmd+hyper+meta+ctrl+alt+shift+enter');
    expect(keySpecOf(named('enter', { ctrl: true }))).toBe('ctrl+enter');
  });

  it('never types a key pressed with cmd, hyper or meta, and gives it no action when no row binds it', () => {
    for (const modifier of ['super', 'hyper', 'meta'] as const) {
      const pressed = text('z', { [modifier]: true });
      expect(DEFAULT_KEY_TABLE.typedOf(pressed)).toBeUndefined();
      for (const context of KEY_CONTEXTS) {
        expect(DEFAULT_KEY_TABLE.actionOf([context], pressed)).toBeUndefined();
        expect(DEFAULT_KEY_TABLE.chordStep([context], undefined, pressed)).toEqual({ kind: 'none' });
      }
    }
    expect(DEFAULT_KEY_TABLE.typedOf(text('z'))).toBe('z');
    expect(DEFAULT_KEY_TABLE.typedOf(text('Z', { shift: true }))).toBe('Z');
  });

  it('gives a key pressed with cmd the action of the row that binds it', () => {
    const table = createKeyTable(KEYS.map((row) => (row.id === 'selection.copy' ? { ...row, default: ['cmd+c'] } : row)));
    expect(table.actionOf(['viewport'], text('c', { super: true }))).toBe('selection.copy');
    expect(table.actionOf(['viewport'], text('c'))).toBeUndefined();
    expect(table.actionOf(['viewport'], text('c', { ctrl: true, shift: true }))).toBeUndefined();
  });

  it.each<[KeyEvent, string]>([
    [named('enter'), 'prompt.submit'],
    [named('enter', { shift: true }), 'prompt.newline'],
    [named('enter', { alt: true }), 'prompt.newline'],
    [text('j', { ctrl: true }), 'prompt.newline'],
    [named('backspace'), 'editor.deleteBefore'],
    [named('delete'), 'editor.deleteAfter'],
    [text('a', { ctrl: true }), 'editor.lineStart'],
    [named('home'), 'editor.lineStart'],
    [text('e', { ctrl: true }), 'editor.lineEnd'],
    [named('end'), 'editor.lineEnd'],
    [named('left'), 'editor.left'],
    [named('right'), 'editor.right'],
    [named('left', { alt: true }), 'editor.wordLeft'],
    [text('b', { alt: true }), 'editor.wordLeft'],
    [named('left', { ctrl: true }), 'editor.wordLeft'],
    [named('right', { alt: true }), 'editor.wordRight'],
    [text('f', { alt: true }), 'editor.wordRight'],
    [named('right', { ctrl: true }), 'editor.wordRight'],
    [text('u', { ctrl: true }), 'editor.killLineStart'],
    [text('k', { ctrl: true }), 'editor.killLineEnd'],
    [text('w', { ctrl: true }), 'editor.killWordBefore'],
    [text('d', { alt: true }), 'editor.killWordAfter'],
    [text('y', { ctrl: true }), 'editor.yank'],
    [text('_', { ctrl: true }), 'editor.undo'],
    [named('up'), 'editor.up'],
    [named('down'), 'editor.down'],
    [text('r', { ctrl: true }), 'history.search'],
    [text('g', { ctrl: true }), 'editor.external'],
    [text('o', { ctrl: true }), 'transcript.detail'],
    [named('tab', { shift: true }), 'mode.cycle'],
    [named('escape'), 'run.stop'],
    [text('c', { ctrl: true }), 'prompt.interrupt'],
    [text('d', { ctrl: true }), 'prompt.exit'],
    [text('l', { ctrl: true }), 'screen.repaint'],
  ])('gives %j the editor action %s', (event, action) => {
    expect(DEFAULT_KEY_TABLE.actionOf(['chat', 'global'], event)).toBe(action);
  });

  it('gives Tab the queue action of a working run, and typed text no editor action', () => {
    expect(DEFAULT_KEY_TABLE.actionOf(['chat', 'global'], named('tab'))).toBe('prompt.queue');
    expect(DEFAULT_KEY_TABLE.actionOf(['chat', 'global'], text('x'))).toBeUndefined();
  });

  it.each<[KeyEvent, string]>([
    [named('up'), 'menu.up'],
    [named('down'), 'menu.down'],
    [named('tab'), 'menu.complete'],
    [named('enter'), 'menu.run'],
    [named('escape'), 'menu.close'],
    [text('c', { ctrl: true }), 'menu.close'],
  ])('gives %j the menu action %s', (event, action) => {
    expect(DEFAULT_KEY_TABLE.actionOf(['menu'], event)).toBe(action);
  });

  it('holds one row per action, each in a known context with at least one key', () => {
    expect(new Set(KEYS.map((row) => row.id)).size).toBe(KEYS.length);
    for (const row of KEYS) {
      expect(KEY_CONTEXTS).toContain(row.context);
      expect(row.default.length).toBeGreaterThan(0);
    }
  });

  it('binds no key to two actions of one context, except Enter, which submits when idle and steers while a run works', () => {
    expect(KEYS.find((row) => row.id === 'prompt.steer')).toMatchObject({ context: 'chat', default: KEYS.find((row) => row.id === 'prompt.submit')?.default });
    for (const context of KEY_CONTEXTS) {
      const keys = KEYS.filter((row) => row.context === context && row.id !== 'prompt.steer').flatMap((row) => [...row.default]);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('has a row for every action the editor and the menu act on', () => {
    const ids: readonly string[] = KEYS.map((row) => row.id);
    for (const action of [...EDITOR_ACTIONS, ...MENU_ACTIONS]) expect(ids).toContain(action);
  });

  it('names the keys in force in a hint, and a rebound table names the new key and not the old', () => {
    expect(DEFAULT_KEY_TABLE.hintFor('prompt.interrupt')).toBe('ctrl+c');
    expect(DEFAULT_KEY_TABLE.hintFor('run.stop')).toBe('esc');
    expect(DEFAULT_KEY_TABLE.hintFor('editor.lineStart')).toBe('ctrl+a or home');
    const rebound = createKeyTable(KEYS.map((row) => (row.id === 'history.search' ? { ...row, default: ['ctrl+s'] } : row)));
    expect(rebound.hintFor('history.search')).toBe('ctrl+s');
    expect(rebound.actionOf(['chat'], text('s', { ctrl: true }))).toBe('history.search');
    expect(rebound.actionOf(['chat'], text('r', { ctrl: true }))).toBeUndefined();
  });

  it('lists the keys whose meaning the terminal decides', () => {
    expect(RESERVED_KEYS).toEqual(['ctrl+c', 'ctrl+d', 'ctrl+z', 'ctrl+m', 'ctrl+i', 'ctrl+[']);
  });

  it.each<[KeyEvent, string]>([
    [named('tab'), 'inspector.tabNext'],
    [named('tab', { shift: true }), 'inspector.tabPrev'],
    [named('left'), 'inspector.left'],
    [named('right'), 'inspector.right'],
  ])('gives %j in inspector context the action %s', (event, action) => {
    expect(DEFAULT_KEY_TABLE.actionOf(['inspector'], event)).toBe(action);
  });
});

describe('the suggestion key context', () => {
  it('is a context of the key table', () => {
    expect(KEY_CONTEXTS).toContain('suggestion');
  });

  it('has the row suggestion.accept bound to right and tab', () => {
    expect(KEYS.find((row) => row.id === 'suggestion.accept')).toMatchObject({ context: 'suggestion', default: ['right', 'tab'] });
  });

  it('gives right and tab the accept action only while the suggestion context is in front of chat', () => {
    expect(DEFAULT_KEY_TABLE.actionOf(['suggestion', 'chat', 'global'], named('right'))).toBe('suggestion.accept');
    expect(DEFAULT_KEY_TABLE.actionOf(['suggestion', 'chat', 'global'], named('tab'))).toBe('suggestion.accept');
    expect(DEFAULT_KEY_TABLE.actionOf(['chat', 'global'], named('right'))).toBe('editor.right');
    expect(DEFAULT_KEY_TABLE.actionOf(['chat', 'global'], named('tab'))).toBe('prompt.queue');
    expect(DEFAULT_KEY_TABLE.actionOf(['suggestion', 'chat', 'global'], named('left'))).toBe(DEFAULT_KEY_TABLE.actionOf(['chat', 'global'], named('left')));
  });

  it('names both keys in its hint', () => {
    expect(DEFAULT_KEY_TABLE.hintFor('suggestion.accept')).toBe('right or tab');
  });
});

describe('the settings key context', () => {
  it('is a context of the key table', () => {
    expect(KEY_CONTEXTS).toContain('settings');
  });

  it.each<[string, KeyEvent]>([
    ['up', named('up')],
    ['down', named('down')],
    ['left', named('left')],
    ['right', named('right')],
    ['page up', named('pageup')],
    ['page down', named('pagedown')],
    ['first', named('home')],
    ['last', named('end')],
    ['decide', named('enter')],
    ['escape', named('escape')],
    ['interrupt', text('c', { ctrl: true })],
    ['delete back', named('backspace')],
  ])('binds the %s key in the settings context alone', (_name, event) => {
    expect(DEFAULT_KEY_TABLE.actionOf(['settings'], event)).toBeDefined();
  });

  it('gives left and right a different action from up and down, and Escape a different one from Ctrl+C', () => {
    const of = (event: KeyEvent): string | undefined => DEFAULT_KEY_TABLE.actionOf(['settings'], event);
    const actions = [of(named('up')), of(named('down')), of(named('left')), of(named('right'))];
    expect(new Set(actions).size).toBe(4);
    expect(of(named('escape'))).not.toBe(of(text('c', { ctrl: true })));
  });

  it('binds no printable key, so space, digits and letters such as j and k go to the search', () => {
    for (const typed of [' ', '3', 'j', 'k', 'a', 'q']) expect(DEFAULT_KEY_TABLE.actionOf(['settings'], text(typed)), typed).toBeUndefined();
  });
});

describe('the terminal pane rows', () => {
  it('has the context terminal', () => {
    expect(KEY_CONTEXTS).toContain('terminal');
  });

  it('has the three rows with their keys, contexts and descriptions (D20)', () => {
    expect(KEYS.filter((row) => row.id.startsWith('terminal.'))).toEqual([
      { id: 'terminal.toggle', context: 'chat', also: ['terminal'], default: ['ctrl+x t'], description: 'Focus the terminal pane or return to the input' },
      { id: 'terminal.sendPrefix', context: 'terminal', default: ['ctrl+x ctrl+x'], description: 'Send ctrl+x to the terminal' },
      { id: 'terminal.copy', context: 'terminal', default: ['ctrl+x c'], description: "Copy the terminal pane's selection" },
    ]);
  });

  it('binds no key twice among the rows read in a context, the rows of its also list included', () => {
    for (const context of KEY_CONTEXTS) {
      const rows: readonly KeyRow[] = KEYS;
      const keys = rows.filter((row) => (row.context === context || row.also?.includes(context) === true) && row.id !== 'prompt.steer').flatMap((row) => [...row.default]);
      expect(new Set(keys).size, context).toBe(keys.length);
    }
  });

  it('reads a row in each context of its also list, and no row of a context it is not in', () => {
    expect(DEFAULT_KEY_TABLE.actionOf(['terminal'], text('x', { ctrl: true }))).toBeUndefined();
    expect(DEFAULT_KEY_TABLE.actionOf(['terminal'], named('enter'))).toBeUndefined();
    expect(DEFAULT_KEY_TABLE.actionOf(['terminal'], text('c', { ctrl: true }))).toBeUndefined();
    expect(DEFAULT_KEY_TABLE.actionOf(['terminal'], text('z', { ctrl: true }))).toBeUndefined();
    expect(DEFAULT_KEY_TABLE.keyHint('terminal.toggle')).toBe('ctrl+x t');
  });
});

describe('the key style of the platform', () => {
  const macos = DEFAULT_KEY_TABLE;
  const standard = createKeyTable(keysForStyle('standard'), 'standard');
  const idle = { selected: false, busy: false };
  const selected = { selected: true, busy: false };
  const working = { selected: true, busy: true };

  it('keeps ctrl+a at the line start on macOS and puts select all, copy and cut on cmd', () => {
    expect(macos.style()).toBe('macos');
    expect(macos.actionOf(['chat'], text('a', { ctrl: true }))).toBe('editor.lineStart');
    expect(macos.actionOf(['chat'], text('a', { super: true }))).toBe('editor.selectAll');
    expect(macos.actionOf(['chat'], text('c', { super: true }))).toBe('editor.copy');
    expect(macos.actionOf(['chat'], text('x', { super: true }))).toBe('editor.cut');
    expect(macos.actionOf(['chat'], text('v', { super: true }))).toBe('prompt.pasteImage');
  });

  it('puts select all on ctrl+a elsewhere and leaves Home and ctrl+e at the line ends', () => {
    expect(standard.style()).toBe('standard');
    expect(standard.actionOf(['chat'], text('a', { ctrl: true }))).toBe('editor.selectAll');
    expect(standard.actionOf(['chat'], named('home'))).toBe('editor.lineStart');
    expect(standard.actionOf(['chat'], text('e', { ctrl: true }))).toBe('editor.lineEnd');
    expect(standard.actionOf(['chat'], text('v', { ctrl: true }))).toBe('prompt.pasteImage');
    expect(standard.hintFor('editor.lineStart')).toBe('home');
  });

  it('extends the selection with shift and the word keys', () => {
    expect(macos.actionOf(['chat'], named('left', { shift: true }))).toBe('editor.selectLeft');
    expect(macos.actionOf(['chat'], named('right', { shift: true }))).toBe('editor.selectRight');
    expect(macos.actionOf(['chat'], named('up', { shift: true }))).toBe('editor.selectUp');
    expect(macos.actionOf(['chat'], named('down', { shift: true }))).toBe('editor.selectDown');
    expect(macos.actionOf(['chat'], named('home', { shift: true }))).toBe('editor.selectLineStart');
    expect(macos.actionOf(['chat'], named('end', { shift: true }))).toBe('editor.selectLineEnd');
    expect(macos.actionOf(['chat'], named('left', { alt: true, shift: true }))).toBe('editor.selectWordLeft');
    expect(macos.actionOf(['chat'], named('right', { ctrl: true, shift: true }))).toBe('editor.selectWordRight');
  });

  it('never lets ctrl+c copy or ctrl+x cut on macOS', () => {
    expect(macos.selectionActionOf(text('c', { super: true }), idle)).toBe('editor.copy');
    expect(macos.selectionActionOf(text('x', { super: true }), idle)).toBe('editor.cut');
    expect(macos.selectionActionOf(text('c', { ctrl: true }), selected)).toBeUndefined();
    expect(macos.selectionActionOf(text('x', { ctrl: true }), selected)).toBeUndefined();
  });

  it('lets ctrl+c copy only a selection while idle, and ctrl+x cut only a selection, elsewhere', () => {
    expect(standard.selectionActionOf(text('c', { ctrl: true }), selected)).toBe('editor.copy');
    expect(standard.selectionActionOf(text('c', { ctrl: true }), idle)).toBeUndefined();
    expect(standard.selectionActionOf(text('c', { ctrl: true }), working)).toBeUndefined();
    expect(standard.selectionActionOf(text('x', { ctrl: true }), selected)).toBe('editor.cut');
    expect(standard.selectionActionOf(text('x', { ctrl: true }), working)).toBe('editor.cut');
    expect(standard.selectionActionOf(text('x', { ctrl: true }), idle)).toBeUndefined();
    expect(standard.selectionActionOf(text('c', { ctrl: true, shift: true }), idle)).toBe('editor.copy');
    expect(standard.selectionActionOf(text('x', { ctrl: true, shift: true }), idle)).toBe('editor.cut');
  });

  it('keeps ctrl+c an interrupt and ctrl+x the start of the chords in both styles', () => {
    for (const table of [macos, standard]) {
      expect(table.actionOf(['chat'], text('c', { ctrl: true }))).toBe('prompt.interrupt');
      expect(table.chordStep(['chat'], undefined, text('x', { ctrl: true }))).toEqual({ kind: 'pending', prefix: 'ctrl+x' });
    }
  });

  it('binds no key to two actions of one context in either style, and leaves no action without a key', () => {
    for (const rows of [KEYS, keysForStyle('standard')]) {
      for (const context of KEY_CONTEXTS) {
        const keys = rows.filter((row) => row.context === context && row.id !== 'prompt.steer').flatMap((row) => [...row.default]);
        expect(new Set(keys).size, context).toBe(keys.length);
      }
      for (const row of rows) expect(row.default.length, row.id).toBeGreaterThan(0);
    }
  });
});
