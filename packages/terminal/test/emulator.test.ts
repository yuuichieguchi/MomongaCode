import { afterEach, describe, expect, it } from 'vitest';
import { TERMINAL_SCROLLBACK_LINES, createEmulator } from '@momonga/terminal';
import type { Emulator, Snapshot } from '@momonga/terminal';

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
