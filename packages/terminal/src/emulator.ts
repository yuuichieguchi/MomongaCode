import serializeModule from '@xterm/addon-serialize/lib/addon-serialize.js';
import xterm from '@xterm/headless';
import type { IBufferCell, Terminal } from '@xterm/headless';
import { isRecord } from '@momonga/foundation';
import type { MouseEncoding } from './wire.ts';

export const TERMINAL_SCROLLBACK_LINES = 1000;

export type EmulatorOptions = { cols: number; rows: number; scrollback: number };

export type Snapshot = { cols: number; rows: number; bytes: string; title: string; mouseEncoding: MouseEncoding; cursorVisible: boolean };

export type EmulatorModes = { applicationCursorKeys: boolean; bracketedPaste: boolean; sendFocus: boolean; mouseTracking: 'none' | 'x10' | 'vt200' | 'drag' | 'any' };

export type CellColour = { mode: 'default' } | { mode: 'palette'; index: number } | { mode: 'rgb'; rgb: number };

export type EmulatorCell = {
  chars: string;
  width: 0 | 1 | 2;
  fg: CellColour;
  bg: CellColour;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  inverse: boolean;
  invisible: boolean;
  blink: boolean;
  overline: boolean;
  link: string | undefined;
};

export type EmulatorLine = { wrapped: boolean; cells: readonly EmulatorCell[] };

export type Emulator = {
  write(data: string | Uint8Array): Promise<void>;
  settled(): Promise<void>;
  snapshot(): Promise<Snapshot>;
  restore(snapshot: Snapshot): Promise<void>;
  resize(cols: number, rows: number): void;
  title(): string;
  mouseEncoding(): MouseEncoding;
  setMouseEncoding(encoding: MouseEncoding): void;
  modes(): EmulatorModes;
  activeBuffer(): 'normal' | 'alternate';
  hasScrollback(): boolean;
  size(): { cols: number; rows: number };
  lineCount(): number;
  screenTop(): number;
  line(index: number): EmulatorLine | undefined;
  cursor(): { col: number; row: number; visible: boolean };
  setCursorVisible(visible: boolean): void;
  onTrim(listener: (lines: number) => void): () => void;
  onChange(listener: () => void): () => void;
  onReply(listener: (reply: string) => void): () => void;
  onTitleChange(listener: (title: string) => void): () => void;
  dispose(): void;
};

const ENCODING_MODES: ReadonlyMap<number, MouseEncoding> = new Map([
  [1005, 'utf8'],
  [1006, 'sgr'],
  [1015, 'urxvt'],
]);

const modesOf = (params: readonly (number | number[])[]): number[] => params.flatMap((param) => (typeof param === 'number' ? [param] : []));

const CURSOR_MODE = 25;

const internalMissing = (path: string): Error => new Error(`@xterm/headless has no ${path}; the emulator reads it from the internals of version 5.5.0`);

const fieldOf = (value: unknown, field: string, path: string): unknown => {
  if (!isRecord(value) || !(field in value)) throw internalMissing(path);
  return value[field];
};

const coreOf = (terminal: Terminal): unknown => fieldOf(terminal, '_core', '_core');

type Disposable = { dispose(): void };

type TrimEvent = (listener: (lines: number) => void) => Disposable;

const isTrimEvent = (value: unknown): value is TrimEvent => typeof value === 'function';

const normalTrimOf = (terminal: Terminal): { lines: unknown; subscribe(listener: (lines: number) => void): Disposable } => {
  const path = '_core.buffers.normal.lines.onTrim';
  const lines = fieldOf(fieldOf(fieldOf(coreOf(terminal), 'buffers', path), 'normal', path), 'lines', path);
  const onTrim = fieldOf(lines, 'onTrim', path);
  if (!isTrimEvent(onTrim)) throw internalMissing(path);
  return { lines, subscribe: (listener) => onTrim.call(lines, listener) };
};

const linkOf = (terminal: Terminal, cell: IBufferCell): string | undefined => {
  const urlId = fieldOf(fieldOf(cell, 'extended', 'cell.extended.urlId'), 'urlId', 'cell.extended.urlId');
  if (typeof urlId !== 'number') throw internalMissing('cell.extended.urlId');
  if (urlId === 0) return undefined;
  const path = '_core._oscLinkService.getLinkData';
  const service = fieldOf(coreOf(terminal), '_oscLinkService', path);
  const getLinkData = fieldOf(service, 'getLinkData', path);
  if (typeof getLinkData !== 'function') throw internalMissing(path);
  const data: unknown = getLinkData.call(service, urlId);
  if (data === undefined) return undefined;
  const uri = fieldOf(data, 'uri', `${path}().uri`);
  if (typeof uri !== 'string') throw internalMissing(`${path}().uri`);
  return uri;
};

const colourOf = (palette: boolean, rgb: boolean, colour: number): CellColour => {
  if (palette) return { mode: 'palette', index: colour };
  if (rgb) return { mode: 'rgb', rgb: colour };
  return { mode: 'default' };
};

const widthOf = (width: number): 0 | 1 | 2 => {
  if (width === 0 || width === 1 || width === 2) return width;
  throw new Error(`a cell of width ${width}`);
};

const cellOf = (terminal: Terminal, cell: IBufferCell): EmulatorCell => ({
  chars: cell.getChars(),
  width: widthOf(cell.getWidth()),
  fg: colourOf(cell.isFgPalette(), cell.isFgRGB(), cell.getFgColor()),
  bg: colourOf(cell.isBgPalette(), cell.isBgRGB(), cell.getBgColor()),
  bold: cell.isBold() !== 0,
  dim: cell.isDim() !== 0,
  italic: cell.isItalic() !== 0,
  underline: cell.isUnderline() !== 0,
  strikethrough: cell.isStrikethrough() !== 0,
  inverse: cell.isInverse() !== 0,
  invisible: cell.isInvisible() !== 0,
  blink: cell.isBlink() !== 0,
  overline: cell.isOverline() !== 0,
  link: linkOf(terminal, cell),
});

const notify = (listeners: ReadonlySet<() => void>): void => {
  for (const listener of [...listeners]) listener();
};

export const createEmulator = (options: EmulatorOptions): Emulator => {
  const terminal = new xterm.Terminal({ cols: options.cols, rows: options.rows, scrollback: options.scrollback, allowProposedApi: true });
  const serializer = new serializeModule.SerializeAddon();
  terminal.loadAddon(serializer);
  let title = '';
  let encoding: MouseEncoding = 'x10';
  let cursorVisible = true;
  const replies = new Set<(reply: string) => void>();
  const titleListeners = new Set<(title: string) => void>();
  const trimListeners = new Set<(lines: number) => void>();
  const changeListeners = new Set<() => void>();
  const trimmed = (lines: number): void => {
    for (const listener of [...trimListeners]) listener(lines);
  };
  let trimSource = normalTrimOf(terminal);
  let trimSubscription = trimSource.subscribe(trimmed);
  terminal.buffer.onBufferChange(() => {
    const now = normalTrimOf(terminal);
    if (now.lines === trimSource.lines) return;
    trimSubscription.dispose();
    trimSource = now;
    trimSubscription = now.subscribe(trimmed);
  });
  terminal.onTitleChange((changed) => {
    title = changed;
    for (const listener of [...titleListeners]) listener(changed);
  });
  terminal.onData((reply) => {
    for (const listener of replies) listener(reply);
  });
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
    for (const mode of modesOf(params)) {
      encoding = ENCODING_MODES.get(mode) ?? encoding;
      if (mode === CURSOR_MODE) cursorVisible = true;
    }
    return false;
  });
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    for (const mode of modesOf(params)) {
      if (ENCODING_MODES.get(mode) === encoding) encoding = 'x10';
      if (mode === CURSOR_MODE) cursorVisible = false;
    }
    return false;
  });
  terminal.parser.registerCsiHandler({ intermediates: '!', final: 'p' }, () => {
    cursorVisible = true;
    return false;
  });
  terminal.parser.registerEscHandler({ final: 'c' }, () => {
    encoding = 'x10';
    return false;
  });
  const parsed = (data: string | Uint8Array): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    terminal.write(data, () => {
      notify(changeListeners);
      resolve();
    });
    return promise;
  };
  const resize = (cols: number, rows: number): void => {
    terminal.write('', () => {
      terminal.resize(cols, rows);
      notify(changeListeners);
    });
  };
  const settled = (): Promise<void> => parsed('');
  return {
    write: parsed,
    settled,
    snapshot: () => {
      const { promise, resolve } = Promise.withResolvers<Snapshot>();
      terminal.write('', () => {
        resolve({ cols: terminal.cols, rows: terminal.rows, bytes: serializer.serialize(), title, mouseEncoding: encoding, cursorVisible });
      });
      return promise;
    },
    restore: (snapshot) => {
      resize(snapshot.cols, snapshot.rows);
      const { promise, resolve } = Promise.withResolvers<void>();
      terminal.write(snapshot.bytes, () => {
        title = snapshot.title;
        encoding = snapshot.mouseEncoding;
        cursorVisible = snapshot.cursorVisible;
        notify(changeListeners);
        resolve();
      });
      return promise;
    },
    resize,
    title: () => title,
    mouseEncoding: () => encoding,
    setMouseEncoding: (next) => {
      encoding = next;
    },
    modes: () => ({ applicationCursorKeys: terminal.modes.applicationCursorKeysMode, bracketedPaste: terminal.modes.bracketedPasteMode, sendFocus: terminal.modes.sendFocusMode, mouseTracking: terminal.modes.mouseTrackingMode }),
    activeBuffer: () => terminal.buffer.active.type,
    hasScrollback: () => terminal.buffer.active.type === 'normal' && options.scrollback > 0,
    size: () => ({ cols: terminal.cols, rows: terminal.rows }),
    lineCount: () => terminal.buffer.active.length,
    screenTop: () => terminal.buffer.active.baseY,
    line: (index) => {
      const line = terminal.buffer.active.getLine(index);
      if (line === undefined) return undefined;
      const cells: EmulatorCell[] = [];
      for (let col = 0; col < terminal.cols; col += 1) {
        const cell = line.getCell(col);
        if (cell === undefined) throw new Error(`the line ${index} has no cell ${col}`);
        cells.push(cellOf(terminal, cell));
      }
      return { wrapped: line.isWrapped, cells };
    },
    cursor: () => ({ col: terminal.buffer.active.cursorX, row: terminal.buffer.active.cursorY, visible: cursorVisible }),
    setCursorVisible: (visible) => {
      cursorVisible = visible;
    },
    onTrim: (listener) => {
      const own = (lines: number): void => listener(lines);
      trimListeners.add(own);
      return () => {
        trimListeners.delete(own);
      };
    },
    onChange: (listener) => {
      const own = (): void => listener();
      changeListeners.add(own);
      return () => {
        changeListeners.delete(own);
      };
    },
    onReply: (listener) => {
      const own = (reply: string): void => listener(reply);
      replies.add(own);
      return () => {
        replies.delete(own);
      };
    },
    onTitleChange: (listener) => {
      const own = (changed: string): void => listener(changed);
      titleListeners.add(own);
      return () => {
        titleListeners.delete(own);
      };
    },
    dispose: () => {
      terminal.dispose();
    },
  };
};
