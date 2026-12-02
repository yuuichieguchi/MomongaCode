import serializeModule from '@xterm/addon-serialize/lib/addon-serialize.js';
import xterm from '@xterm/headless';
import type { MouseEncoding } from './wire.ts';

export const TERMINAL_SCROLLBACK_LINES = 1000;

export type EmulatorOptions = { cols: number; rows: number; scrollback: number };

export type Snapshot = { cols: number; rows: number; bytes: string; title: string; mouseEncoding: MouseEncoding };

export type Emulator = {
  write(data: string | Uint8Array): Promise<void>;
  settled(): Promise<void>;
  snapshot(): Promise<Snapshot>;
  restore(snapshot: Snapshot): Promise<void>;
  resize(cols: number, rows: number): void;
  title(): string;
  mouseEncoding(): MouseEncoding;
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

export const createEmulator = (options: EmulatorOptions): Emulator => {
  const terminal = new xterm.Terminal({ cols: options.cols, rows: options.rows, scrollback: options.scrollback, allowProposedApi: true });
  const serializer = new serializeModule.SerializeAddon();
  terminal.loadAddon(serializer);
  let title = '';
  let encoding: MouseEncoding = 'x10';
  const replies = new Set<(reply: string) => void>();
  const titleListeners = new Set<(title: string) => void>();
  terminal.onTitleChange((changed) => {
    title = changed;
    for (const listener of [...titleListeners]) listener(changed);
  });
  terminal.onData((reply) => {
    for (const listener of replies) listener(reply);
  });
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => {
    for (const mode of modesOf(params)) encoding = ENCODING_MODES.get(mode) ?? encoding;
    return false;
  });
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    for (const mode of modesOf(params)) if (ENCODING_MODES.get(mode) === encoding) encoding = 'x10';
    return false;
  });
  terminal.parser.registerEscHandler({ final: 'c' }, () => {
    encoding = 'x10';
    return false;
  });
  const parsed = (data: string | Uint8Array): Promise<void> => {
    const { promise, resolve } = Promise.withResolvers<void>();
    terminal.write(data, resolve);
    return promise;
  };
  const resize = (cols: number, rows: number): void => {
    terminal.write('', () => {
      terminal.resize(cols, rows);
    });
  };
  const settled = (): Promise<void> => parsed('');
  return {
    write: parsed,
    settled,
    snapshot: () => {
      const { promise, resolve } = Promise.withResolvers<Snapshot>();
      terminal.write('', () => {
        resolve({ cols: terminal.cols, rows: terminal.rows, bytes: serializer.serialize(), title, mouseEncoding: encoding });
      });
      return promise;
    },
    restore: (snapshot) => {
      resize(snapshot.cols, snapshot.rows);
      const { promise, resolve } = Promise.withResolvers<void>();
      terminal.write(snapshot.bytes, () => {
        title = snapshot.title;
        encoding = snapshot.mouseEncoding;
        resolve();
      });
      return promise;
    },
    resize,
    title: () => title,
    mouseEncoding: () => encoding,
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
