import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { TERMINAL_SCROLLBACK_LINES, createEmulator } from '@momonga/terminal';
import type { Emulator, EmulatorCell, Snapshot } from '@momonga/terminal';

const COLS = 40;
const ROWS = 10;

describe('the emulator wraps a headless terminal whose state survives a snapshot', () => {
  let made: Emulator[] = [];

  afterEach(() => {
    for (const emulator of made) emulator.dispose();
    made = [];
  });

  const emulator = (cols = COLS, rows = ROWS): Emulator => {
    const created = createEmulator({ cols, rows, scrollback: TERMINAL_SCROLLBACK_LINES });
    made.push(created);
    return created;
  };

  const snapshotOf = async (text: string): Promise<Snapshot> => {
    const source = emulator();
    void source.write(text);
    return source.snapshot();
  };

  const restored = async (snapshot: Snapshot): Promise<Emulator> => {
    const target = emulator(snapshot.cols, snapshot.rows);
    await target.restore(snapshot);
    return target;
  };

  const roundTrips = async (text: string): Promise<void> => {
    const original = await snapshotOf(text);
    const again = await (await restored(original)).snapshot();
    expect(again).toEqual(original);
  };

  it('keeps 1000 lines of scrollback', () => {
    expect(TERMINAL_SCROLLBACK_LINES).toBe(1000);
  });

  it('takes a snapshot that contains everything written just before it, with no wait between', async () => {
    const source = emulator();
    void source.write('before-barrier');
    void source.write(new TextEncoder().encode(' bytes-too'));
    const snapshot = await source.snapshot();
    expect(snapshot.bytes).toContain('before-barrier bytes-too');
  });

  it('takes a snapshot that holds no bytes written after it was asked for in the same tick', async () => {
    const source = emulator();
    void source.write('written-before');
    const snapshot = source.snapshot();
    void source.write(' written-after');
    const taken = await snapshot;
    expect(taken.bytes).toContain('written-before');
    expect(taken.bytes).not.toContain('written-after');
  });

  it('lets a title written after a restore win over the restored title', async () => {
    const source = emulator();
    void source.write('\x1b]2;restored-title\x07');
    const snapshot = await source.snapshot();
    const target = emulator();
    const restoring = target.restore(snapshot);
    const later = target.write('\x1b]2;later-title\x07');
    await restoring;
    await later;
    expect(target.title()).toBe('later-title');
  });

  it('tells every title listener each title the child sets, and stops telling one that was removed', async () => {
    const source = emulator();
    const seen: string[] = [];
    const removed: string[] = [];
    if (source.onTitleChange === undefined) throw new Error('the emulator has no title event');
    source.onTitleChange((title) => seen.push(title));
    const remove = source.onTitleChange((title) => removed.push(title));
    await source.write('\x1b]0;first\x07');
    remove();
    await source.write('\x1b]2;second\x1b\\');
    expect(seen).toEqual(['first', 'second']);
    expect(removed).toEqual(['first']);
  });

  it('resolves a write only once xterm has parsed those bytes', async () => {
    const source = emulator();
    let resolved = false;
    const written = source.write('\x1b]2;parsed-title\x07').then(() => {
      resolved = true;
      return source.title();
    });
    expect(resolved).toBe(false);
    expect(await written).toBe('parsed-title');
  });

  it('restores into an emulator of another size at the size of the snapshot', async () => {
    const lines = Array.from({ length: 3 * ROWS }, (_, index) => `wide-line-${index}-${'x'.repeat(20)}`).join('\r\n');
    const snapshot = await snapshotOf(`${lines}\x1b[4;7H`);
    const target = emulator(2 * COLS + 3, 2 * ROWS + 1);
    await target.restore(snapshot);
    expect(await target.snapshot()).toEqual(snapshot);
  });

  it('restores after a resize queued before it', async () => {
    const snapshot = await snapshotOf('restored-text');
    const target = emulator(2 * COLS, 2 * ROWS);
    target.resize(COLS + 5, ROWS + 5);
    await target.restore(snapshot);
    expect(await target.snapshot()).toEqual(snapshot);
  });

  it('settles once every write is parsed', async () => {
    const source = emulator();
    void source.write('\x1b]2;settled-title\x07');
    await source.settled();
    expect(source.title()).toBe('settled-title');
  });

  it('carries the size in the snapshot, and the size after a resize', async () => {
    const source = emulator(COLS, ROWS);
    expect((await source.snapshot()).cols).toBe(COLS);
    expect((await source.snapshot()).rows).toBe(ROWS);
    source.resize(100, 30);
    const resized = await source.snapshot();
    expect([resized.cols, resized.rows]).toEqual([100, 30]);
  });

  it('restores the normal buffer with its scrollback and the cursor', async () => {
    const lines = Array.from({ length: 3 * ROWS }, (_, index) => `line-${index}`).join('\r\n');
    const text = `${lines}\r\npartial\x1b[3;5H`;
    const snapshot = await snapshotOf(text);
    expect(snapshot.bytes).toContain('line-0');
    expect(snapshot.bytes).toContain(`line-${3 * ROWS - 1}`);
    await roundTrips(text);
    const typedAfter = async (target: Emulator): Promise<string> => {
      void target.write('Z');
      return (await target.snapshot()).bytes;
    };
    const direct = emulator();
    void direct.write(text);
    expect(await typedAfter(await restored(snapshot))).toBe(await typedAfter(direct));
  });

  it('restores the alternate buffer, the normal one behind it, and which one is active', async () => {
    const text = 'normal-text\r\n\x1b[?1049halt-text\x1b[2;3H';
    const snapshot = await snapshotOf(text);
    expect(snapshot.bytes).toContain('normal-text');
    expect(snapshot.bytes).toContain('alt-text');
    await roundTrips(text);
    const leftAlternate = async (target: Emulator): Promise<string> => {
      void target.write('\x1b[?1049lback');
      return (await target.snapshot()).bytes;
    };
    const direct = emulator();
    void direct.write(text);
    const restoredLeft = await leftAlternate(await restored(snapshot));
    expect(restoredLeft).toBe(await leftAlternate(direct));
    expect(restoredLeft).not.toContain('alt-text');
  });

  it.each([
    ['SGR 31', '\x1b[31m'],
    ['SGR 38;5;208', '\x1b[38;5;208m'],
    ['SGR 38;2;10;200;30', '\x1b[38;2;10;200;30m'],
    ['bold', '\x1b[1m'],
    ['italic', '\x1b[3m'],
    ['underline', '\x1b[4m'],
    ['inverse', '\x1b[7m'],
  ])('restores the cell attribute %s', async (_name, sgr) => {
    const plain = await snapshotOf('cell\x1b[0m end');
    const styled = await snapshotOf(`${sgr}cell\x1b[0m end`);
    expect(styled.bytes).not.toBe(plain.bytes);
    await roundTrips(`${sgr}cell\x1b[0m end`);
  });

  it.each([
    ['DECCKM', '\x1b[?1h'],
    ['bracketed paste 2004', '\x1b[?2004h'],
    ['focus reporting 1004', '\x1b[?1004h'],
    ['mouse tracking 1000', '\x1b[?1000h'],
    ['mouse tracking 1002', '\x1b[?1002h'],
    ['mouse tracking 1003', '\x1b[?1003h'],
  ])('restores the mode %s', async (_name, mode) => {
    const plain = await snapshotOf('text');
    const withMode = await snapshotOf(`${mode}text`);
    expect(withMode.bytes).not.toBe(plain.bytes);
    await roundTrips(`${mode}text`);
  });

  it.each([
    ['OSC 0', '\x1b]0;zero-title\x07', 'zero-title'],
    ['OSC 2', '\x1b]2;two-title\x1b\\', 'two-title'],
  ])('keeps and restores the title set by %s', async (_name, sequence, title) => {
    const snapshot = await snapshotOf(`${sequence}text`);
    expect(snapshot.title).toBe(title);
    const target = await restored(snapshot);
    expect(target.title()).toBe(title);
    expect((await target.snapshot()).title).toBe(title);
  });

  it('has an empty title before any is set', async () => {
    const source = emulator();
    expect(source.title()).toBe('');
    expect((await source.snapshot()).title).toBe('');
  });

  it.each([
    ['no encoding mode', '', 'x10'],
    ['1006', '\x1b[?1000h\x1b[?1006h', 'sgr'],
    ['1015', '\x1b[?1000h\x1b[?1015h', 'urxvt'],
    ['1005', '\x1b[?1000h\x1b[?1005h', 'utf8'],
    ['1006 reset with l', '\x1b[?1000h\x1b[?1006h\x1b[?1006l', 'x10'],
    ['1015 reset with l', '\x1b[?1015h\x1b[?1015l', 'x10'],
    ['1006 then RIS', '\x1b[?1000;1006h\x1bc', 'x10'],
    ['1015 then RIS', '\x1b[?1000h\x1b[?1015h\x1bc', 'x10'],
    ['1005 then RIS', '\x1b[?1005h\x1bc', 'x10'],
    ['RIS then 1006', '\x1bc\x1b[?1006h', 'sgr'],
    ['1006 then DECSTR, which keeps the encoding', '\x1b[?1000;1006h\x1b[!p', 'sgr'],
    ['1016, which is ignored', '\x1b[?1000h\x1b[?1016h', 'x10'],
    ['1006 then 1016, which is ignored', '\x1b[?1006h\x1b[?1016h', 'sgr'],
    ['1006 then 1016 reset, which is ignored', '\x1b[?1006h\x1b[?1016l', 'sgr'],
  ] as const)('tracks the mouse encoding after %s and restores it', async (_name, sequence, encoding) => {
    const source = emulator();
    void source.write(sequence);
    const snapshot = await source.snapshot();
    expect(snapshot.mouseEncoding).toBe(encoding);
    expect(source.mouseEncoding()).toBe(encoding);
    const target = await restored(snapshot);
    expect(target.mouseEncoding()).toBe(encoding);
    expect((await target.snapshot()).mouseEncoding).toBe(encoding);
  });

  it('answers a device attributes query through onReply', async () => {
    const source = emulator();
    const replies: string[] = [];
    source.onReply((reply) => replies.push(reply));
    void source.write('\x1b[c');
    await source.settled();
    expect(replies.join('')).toBe('\x1b[?1;2c');
  });

  it('stops giving replies to a removed listener', async () => {
    const source = emulator();
    const replies: string[] = [];
    const remove = source.onReply((reply) => replies.push(reply));
    remove();
    void source.write('\x1b[c');
    await source.settled();
    expect(replies).toEqual([]);
  });

  it('ignores an OSC 52 clipboard write: no reply, no title, no change in the snapshot', async () => {
    const blank = await emulator().snapshot();
    const source = emulator();
    const replies: string[] = [];
    source.onReply((reply) => replies.push(reply));
    void source.write('\x1b]52;c;aGk=\x07');
    await source.settled();
    expect(replies).toEqual([]);
    expect(source.title()).toBe('');
    expect(await source.snapshot()).toEqual(blank);
  });
});

describe('the emulator gives the TUI what it draws and encodes', () => {
  let made: Emulator[] = [];

  afterEach(() => {
    for (const emulator of made) emulator.dispose();
    made = [];
  });

  const emulator = (cols = COLS, rows = ROWS, scrollback = TERMINAL_SCROLLBACK_LINES): Emulator => {
    const created = createEmulator({ cols, rows, scrollback });
    made.push(created);
    return created;
  };

  const written = async (text: string, cols = COLS, rows = ROWS): Promise<Emulator> => {
    const source = emulator(cols, rows);
    await source.write(text);
    return source;
  };

  const cellAt = (source: Emulator, line: number, col: number): EmulatorCell => {
    const cell = source.line(line)?.cells[col];
    if (cell === undefined) throw new Error(`no cell at ${line}:${col}`);
    return cell;
  };

  const textOf = (source: Emulator, line: number): string => (source.line(line)?.cells ?? []).map((cell) => cell.chars).join('');

  it('pins @xterm/headless to 5.5.0, whose internal OSC 8 link store and buffer lines the emulator reads', () => {
    const require = createRequire(import.meta.url);
    const manifest: unknown = JSON.parse(readFileSync(require.resolve('@xterm/headless/package.json'), 'utf8'));
    expect(manifest).toMatchObject({ version: '5.5.0' });
  });

  it.each([
    ['nothing', '', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'none' }],
    ['DECCKM', '\x1b[?1h', { applicationCursorKeys: true, bracketedPaste: false, sendFocus: false, mouseTracking: 'none' }],
    ['DECCKM reset', '\x1b[?1h\x1b[?1l', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'none' }],
    ['2004', '\x1b[?2004h', { applicationCursorKeys: false, bracketedPaste: true, sendFocus: false, mouseTracking: 'none' }],
    ['1004', '\x1b[?1004h', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: true, mouseTracking: 'none' }],
    ['9', '\x1b[?9h', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'x10' }],
    ['1000', '\x1b[?1000h', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'vt200' }],
    ['1002', '\x1b[?1002h', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'drag' }],
    ['1003', '\x1b[?1003h', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'any' }],
    ['1003 reset', '\x1b[?1003h\x1b[?1003l', { applicationCursorKeys: false, bracketedPaste: false, sendFocus: false, mouseTracking: 'none' }],
  ] as const)('reads the modes after %s', async (_name, sequence, modes) => {
    expect((await written(sequence)).modes()).toEqual(modes);
  });

  it('reads the modes a snapshot carries after a restore', async () => {
    const source = await written('\x1b[?1h\x1b[?2004h\x1b[?1004h\x1b[?1002h');
    const target = emulator();
    await target.restore(await source.snapshot());
    expect(target.modes()).toEqual({ applicationCursorKeys: true, bracketedPaste: true, sendFocus: true, mouseTracking: 'drag' });
  });

  it('reads every attribute of a cell', async () => {
    const source = await written('\x1b[1;2;3;4;5;7;8;9;53mA\x1b[0mB');
    expect(cellAt(source, 0, 0)).toEqual({ chars: 'A', width: 1, fg: { mode: 'default' }, bg: { mode: 'default' }, bold: true, dim: true, italic: true, underline: true, strikethrough: true, inverse: true, invisible: true, blink: true, overline: true, link: undefined });
    expect(cellAt(source, 0, 1)).toEqual({ chars: 'B', width: 1, fg: { mode: 'default' }, bg: { mode: 'default' }, bold: false, dim: false, italic: false, underline: false, strikethrough: false, inverse: false, invisible: false, blink: false, overline: false, link: undefined });
  });

  it.each([
    ['every underline style as underline', '\x1b[4:3mA', { underline: true }],
    ['a palette foreground', '\x1b[31mA', { fg: { mode: 'palette', index: 1 } }],
    ['a bright palette foreground', '\x1b[95mA', { fg: { mode: 'palette', index: 13 } }],
    ['a 256 palette background', '\x1b[48;5;208mA', { bg: { mode: 'palette', index: 208 } }],
    ['an rgb foreground', '\x1b[38;2;10;200;30mA', { fg: { mode: 'rgb', rgb: 0x0ac81e } }],
    ['an rgb background', '\x1b[48;2;255;0;128mA', { bg: { mode: 'rgb', rgb: 0xff0080 } }],
  ] as const)('reads %s', async (_name, sequence, part) => {
    expect(cellAt(await written(sequence), 0, 0)).toMatchObject(part);
  });

  it('reads a wide character as a width 2 cell followed by a width 0 cell, and an empty cell as no characters', async () => {
    const source = await written('中x');
    expect(cellAt(source, 0, 0)).toMatchObject({ chars: '中', width: 2 });
    expect(cellAt(source, 0, 1)).toMatchObject({ chars: '', width: 0 });
    expect(cellAt(source, 0, 2)).toMatchObject({ chars: 'x', width: 1 });
    expect(cellAt(source, 0, 3)).toMatchObject({ chars: '', width: 1 });
    expect(source.line(0)?.cells).toHaveLength(COLS);
  });

  it('marks a line that continues the one above as wrapped', async () => {
    const source = await written(`${'a'.repeat(COLS)}b\r\nc`);
    expect(source.line(0)?.wrapped).toBe(false);
    expect(source.line(1)?.wrapped).toBe(true);
    expect(source.line(2)?.wrapped).toBe(false);
    expect(textOf(source, 1).startsWith('b')).toBe(true);
  });

  it('has no line past the end of the buffer', async () => {
    const source = await written('x');
    expect(source.line(source.lineCount())).toBeUndefined();
  });

  it('counts the lines, the history above the screen, and gives the size', async () => {
    const source = await written(Array.from({ length: ROWS + 4 }, (_, index) => `line-${index}`).join('\r\n'));
    expect(source.size()).toEqual({ cols: COLS, rows: ROWS });
    expect(source.lineCount()).toBe(ROWS + 4);
    expect(source.screenTop()).toBe(4);
    expect(textOf(source, source.screenTop()).startsWith('line-4')).toBe(true);
    source.resize(COLS + 2, ROWS);
    await source.settled();
    expect(source.size()).toEqual({ cols: COLS + 2, rows: ROWS });
  });

  it('gives the cursor on the screen, 0-based', async () => {
    const source = await written(`${Array.from({ length: ROWS + 2 }, () => 'x').join('\r\n')}\x1b[3;5H`);
    expect(source.cursor()).toEqual({ col: 4, row: 2, visible: true });
  });

  it('tells which buffer is active, and has no history in the alternate buffer', async () => {
    const source = await written('normal');
    expect(source.activeBuffer()).toBe('normal');
    expect(source.hasScrollback()).toBe(true);
    await source.write('\x1b[?1049h');
    expect(source.activeBuffer()).toBe('alternate');
    expect(source.hasScrollback()).toBe(false);
    await source.write('\x1b[?1049l');
    expect(source.hasScrollback()).toBe(true);
  });

  it('reads the URL of an OSC 8 link written to it, on every cell of the link and on no other', async () => {
    const source = await written('\x1b]8;;https://example.com/a\x07ab\x1b]8;;\x07c\x1b]8;id=x;http://example.org/\x1b\\d\x1b]8;;\x1b\\');
    expect(cellAt(source, 0, 0).link).toBe('https://example.com/a');
    expect(cellAt(source, 0, 1).link).toBe('https://example.com/a');
    expect(cellAt(source, 0, 2).link).toBeUndefined();
    expect(cellAt(source, 0, 3).link).toBe('http://example.org/');
    expect(cellAt(source, 0, 4).link).toBeUndefined();
  });

  it('has no link on the cells of a link that came in a snapshot', async () => {
    const source = await written('\x1b]8;;https://example.com/\x07ab\x1b]8;;\x07');
    const target = emulator();
    await target.restore(await source.snapshot());
    expect(cellAt(target, 0, 0)).toMatchObject({ chars: 'a', link: undefined });
    await target.write('\r\n\x1b]8;;https://example.com/later\x07z\x1b]8;;\x07');
    expect(cellAt(target, 1, 0)).toMatchObject({ chars: 'z', link: 'https://example.com/later' });
  });

  it('takes the mouse encoding it is given, until the child sets another', async () => {
    const source = emulator();
    source.setMouseEncoding('sgr');
    expect(source.mouseEncoding()).toBe('sgr');
    expect((await source.snapshot()).mouseEncoding).toBe('sgr');
    await source.write('\x1b[?1006l');
    expect(source.mouseEncoding()).toBe('x10');
    source.setMouseEncoding('urxvt');
    expect(source.mouseEncoding()).toBe('urxvt');
  });

  it.each([
    ['nothing', '', true],
    ['?25l', '\x1b[?25l', false],
    ['?25l then ?25h', '\x1b[?25l\x1b[?25h', true],
    ['?25l among other modes', '\x1b[?1;25l', false],
    ['?25l then DECSTR', '\x1b[?25l\x1b[!p', true],
    ['?25l then RIS, which leaves it hidden', '\x1b[?25l\x1bc', false],
    ['?25h then RIS', '\x1b[?25h\x1bc', true],
    ['?25l then a mode that is not 25', '\x1b[?25l\x1b[?1h', false],
  ] as const)('tracks the cursor visibility after %s and carries it in the snapshot', async (_name, sequence, visible) => {
    const source = await written(sequence);
    expect(source.cursor().visible).toBe(visible);
    const snapshot = await source.snapshot();
    expect(snapshot.cursorVisible).toBe(visible);
    const target = emulator();
    await target.restore(snapshot);
    expect(target.cursor().visible).toBe(visible);
  });

  it('lets xterm apply the modes of a sequence that holds 25', async () => {
    const source = await written('\x1b[?1;25;2004h');
    expect(source.modes()).toMatchObject({ applicationCursorKeys: true, bracketedPaste: true });
    expect(source.cursor().visible).toBe(true);
  });

  it('takes the cursor visibility it is given, until the child sets another', async () => {
    const source = emulator();
    source.setCursorVisible(false);
    expect(source.cursor().visible).toBe(false);
    expect((await source.snapshot()).cursorVisible).toBe(false);
    await source.write('\x1b[?25h');
    expect(source.cursor().visible).toBe(true);
  });

  it('tells each listener how many history lines were dropped at the top, also after a reset', async () => {
    const source = emulator(COLS, 3, 5);
    const trims: number[] = [];
    const removed: number[] = [];
    source.onTrim((lines) => trims.push(lines));
    const remove = source.onTrim((lines) => removed.push(lines));
    await source.write(Array.from({ length: 8 }, (_, index) => `l${index}`).join('\r\n'));
    expect(trims).toEqual([]);
    await source.write('\r\nl8\r\nl9');
    expect(trims.reduce((sum, lines) => sum + lines, 0)).toBe(2);
    expect(textOf(source, 0).startsWith('l2')).toBe(true);
    remove();
    await source.write(`\x1bc${Array.from({ length: 10 }, (_, index) => `r${index}`).join('\r\n')}`);
    expect(trims.reduce((sum, lines) => sum + lines, 0)).toBe(4);
    expect(removed.reduce((sum, lines) => sum + lines, 0)).toBe(2);
  });

  it('tells every change listener once per parsed write, and stops telling one that was removed', async () => {
    const source = emulator();
    let changes = 0;
    let removedChanges = 0;
    source.onChange(() => {
      changes += 1;
    });
    const remove = source.onChange(() => {
      removedChanges += 1;
    });
    await source.write('a');
    await source.write('b');
    expect(changes).toBe(2);
    remove();
    await source.write('c');
    expect(changes).toBe(3);
    expect(removedChanges).toBe(2);
  });
});
