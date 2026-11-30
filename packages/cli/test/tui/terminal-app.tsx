import { EventEmitter } from 'node:events';
import { render, useApp } from 'ink';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { systemTiming } from '@momonga/foundation';
import { pollUntil } from '@momonga/testkit';
import { createTerminalScreen } from '@momonga/testkit/terminal-screen';
import type { TerminalScreen } from '@momonga/testkit/terminal-screen';
import xterm from '@xterm/headless';
import { App } from '../../src/tui/app.tsx';
import type { TuiMovePort } from '../../src/tui/handover.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { MAX_FPS } from '../../src/tui/screen/constants.ts';
import type { ShellPort } from '../../src/tui/slash.ts';
import type { InkSuspension } from '../../src/tui/terminal/layer.ts';
import { TERMINAL_MODES, enterSequenceOf, inTableOrder, leaveSequenceOf } from '../../src/tui/terminal/modes.ts';
import type { ScreenMode, TerminalModeName } from '../../src/tui/terminal/modes.ts';
import { createInputParser } from '../../src/tui/terminal/parser.ts';
import { fakeBackend } from '../fake-backend.ts';
import { settleAtOnce } from '../ink-helpers.ts';
import type { FakeBackend, FakeBackendOptions } from '../fake-backend.ts';
import { fakeScreenTerminal } from './screen-fakes.ts';

const SHOWN_BOUND_MS = 20_000;

export type TerminalApp = {
  screen(): string[];
  inverseAt(row: number, column: number): boolean;
  backend: FakeBackend;
  type(text: string, shown: (screen: string[]) => boolean, description: string): Promise<string[]>;
  close(): void;
};

export type ModedTerminalApp = TerminalApp & {
  bytes(): string;
  everyLine(): string[];
  modes(): readonly TerminalModeName[][];
  settled(): Promise<void>;
  lend(foreign: string): Lent;
  resize(columns: number, rows: number): Promise<void>;
};

type Ports = { shell?: ShellPort; tuiSettings?: TuiSettingsPort; ready?: string; move?: TuiMovePort };

export type Lent ={ writtenWhileLent(): string; giveBack(): Promise<void> };

const InkReach = ({ onInk, children }: { readonly onInk: (suspend: () => Promise<InkSuspension>) => void; readonly children: ReactNode }): ReactNode => {
  const { suspendTerminal } = useApp();
  useEffect(() => onInk(() => suspendTerminal()), [onInk, suspendTerminal]);
  return children;
};

const sequenceOf = (name: TerminalModeName, side: 'enter' | 'leave'): string => TERMINAL_MODES.find((mode) => mode.name === name)?.[side] ?? '';

const SCROLLBACK_LINES = 1000;

type ResizableScreen = TerminalScreen & { resize(columns: number, rows: number): void };

const resizableScreen = ({ columns, rows }: { readonly columns: number; readonly rows: number }): ResizableScreen => {
  const terminal = new xterm.Terminal({ cols: columns, rows, allowProposedApi: true, scrollback: SCROLLBACK_LINES, convertEol: true });
  let shownRows = rows;
  let shownColumns = columns;
  const bufferLine = (index: number): string => {
    const line = terminal.buffer.active.getLine(index);
    if (line === undefined) throw new Error(`the terminal buffer has no line ${index}; it has ${terminal.buffer.active.length}`);
    return line.translateToString(true, 0, shownColumns).trimEnd();
  };
  const lineAt = (row: number): string => {
    if (row < 0 || row >= shownRows) throw new Error(`the terminal screen has no row ${row}; it has ${shownRows}`);
    return bufferLine(terminal.buffer.active.viewportY + row);
  };
  return {
    write: (bytes) => new Promise<void>((resolve) => terminal.write(bytes, resolve)),
    text: () => Array.from({ length: shownRows }, (_, row) => lineAt(row)),
    lineAt,
    inverseAt: (row, column) => (terminal.buffer.active.getLine(terminal.buffer.active.viewportY + row)?.getCell(column)?.isInverse() ?? 0) !== 0,
    everyLine: () => Array.from({ length: terminal.buffer.active.length }, (_, index) => bufferLine(index)),
    cursor: () => ({ row: terminal.buffer.active.cursorY, column: terminal.buffer.active.cursorX }),
    onAnswer: (listener) => {
      terminal.onData(listener);
    },
    dispose: () => terminal.dispose(),
    resize: (nextColumns, nextRows) => {
      terminal.resize(nextColumns, nextRows);
      shownRows = nextRows;
      shownColumns = nextColumns;
    },
  };
};

type InkStdout = EventEmitter & { columns: number; rows: number };

export const startOnModedTerminal = async (size: { columns: number; rows: number; screen: ScreenMode }, options: FakeBackendOptions, ports?: Ports & { onWrite?: (text: string) => void }): Promise<ModedTerminalApp> => {
  const shown = resizableScreen(size);
  let inkStdout: InkStdout | undefined;
  let pending: Promise<void> = Promise.resolve();
  let bytes = '';
  const toTerminal = (text: string): void => {
    bytes += text;
    ports?.onWrite?.(text);
    pending = pending.then(() => shown.write(text));
  };
  const terminal = fakeScreenTerminal(size);
  const history: TerminalModeName[][] = [];
  terminal.subscribe(() => void history.push([...terminal.state().enabled]));
  const enable = terminal.enable.bind(terminal);
  const disable = terminal.disable.bind(terminal);
  const setScreen = terminal.setScreen.bind(terminal);
  terminal.enable = (mode) => {
    if (!terminal.state().enabled.includes(mode)) toTerminal(sequenceOf(mode, 'enter'));
    enable(mode);
  };
  terminal.disable = (mode) => {
    if (terminal.state().enabled.includes(mode)) toTerminal(sequenceOf(mode, 'leave'));
    disable(mode);
  };
  terminal.setScreen = (next) => {
    if (next !== terminal.state().screen) {
      if (next === 'scrollback') {
        terminal.disable('mouse');
        terminal.disable('alt-screen');
      } else terminal.enable('alt-screen');
    }
    setScreen(next);
  };
  if (size.screen === 'fullscreen') terminal.enable('alt-screen');
  let suspendInk: (() => Promise<InkSuspension>) | undefined;
  const app = await startWith(size, options, ports, { shown, terminal, toTerminal, pendingNow: () => pending, maxFps: MAX_FPS, onInk: (suspend) => void (suspendInk = suspend), onStdout: (stdout) => void (inkStdout = stdout) });
  return {
    ...app,
    resize: async (columns, rows) => {
      if (inkStdout === undefined) throw new Error('the harness reached no stdout of Ink');
      await pending;
      shown.resize(columns, rows);
      inkStdout.columns = columns;
      inkStdout.rows = rows;
      terminal.resize(columns, rows);
      inkStdout.emit('resize');
    },
    lend: (foreign) => {
      if (suspendInk === undefined) throw new Error('the harness reached no Ink suspension');
      const held = suspendInk();
      const saved = inTableOrder(terminal.state().enabled);
      toTerminal(leaveSequenceOf(saved));
      for (const mode of saved) disable(mode);
      toTerminal(foreign);
      const lentAt = bytes.length;
      return {
        writtenWhileLent: () => bytes.slice(lentAt),
        giveBack: async () => {
          toTerminal(enterSequenceOf(saved));
          for (const mode of saved) enable(mode);
          terminal.request({ type: 'redraw' });
          await (await held).resume();
        },
      };
    },
    bytes: () => bytes,
    everyLine: () => shown.everyLine(),
    modes: () => history,
    settled: async () => {
      let seen = -1;
      let quietPolls = 0;
      await pollUntil(
        async () => {
          await pending;
          quietPolls = bytes.length === seen ? quietPolls + 1 : 0;
          seen = bytes.length;
          return quietPolls >= QUIET_POLLS;
        },
        { description: 'the terminal output is quiet', boundMs: SHOWN_BOUND_MS },
      );
    },
  };
};

const QUIET_POLLS = 5;

type Wiring = { shown: TerminalScreen; terminal: ReturnType<typeof fakeScreenTerminal>; toTerminal(text: string): void; pendingNow(): Promise<void>; maxFps?: number; onInk?: (suspend: () => Promise<InkSuspension>) => void; onStdout?: (stdout: InkStdout) => void };

export const startOnTerminal = async (size: { columns: number; rows: number }, options: FakeBackendOptions, ports?: { shell?: ShellPort; tuiSettings?: TuiSettingsPort; ready?: string }): Promise<TerminalApp> => {
  const shown = createTerminalScreen(size);
  let pending: Promise<void> = Promise.resolve();
  return startWith(size, options, ports, {
    shown,
    terminal: fakeScreenTerminal(size),
    toTerminal: (text) => {
      pending = pending.then(() => shown.write(text));
    },
    pendingNow: () => pending,
  });
};

const startWith = async (size: { columns: number; rows: number }, options: FakeBackendOptions, ports: Ports | undefined, { shown, terminal, toTerminal, pendingNow, maxFps, onInk, onStdout }: Wiring): Promise<TerminalApp> => {
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: size.columns,
    rows: size.rows,
    write: (bytes: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void): boolean => {
      const done = typeof encoding === 'function' ? encoding : callback;
      toTerminal(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8'));
      if (done !== undefined) void pendingNow().then(() => done(null));
      return true;
    },
  });
  onStdout?.(stdout);
  const stdin = Object.assign(new EventEmitter(), { isTTY: false, setEncoding: () => undefined, setRawMode: () => undefined, ref: () => undefined, unref: () => undefined, read: () => null, resume: () => undefined, pause: () => undefined });
  const backend = fakeBackend(options);
  const app = <App backend={backend} terminal={terminal} initialMode={undefined} now={Date.now} timers={settleAtOnce(systemTiming)} startup={{ version: '1.2.3', home: options.settingsPlace?.home ?? '/home/none' }} onExit={() => undefined} {...(ports?.shell === undefined ? {} : { shell: ports.shell })} {...(ports?.tuiSettings === undefined ? {} : { tuiSettings: ports.tuiSettings })} {...(ports?.move === undefined ? {} : { move: ports.move })} />;
  const instance = render(onInk === undefined ? app : <InkReach onInk={onInk}>{app}</InkReach>, { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, exitOnCtrlC: false, patchConsole: false, incrementalRendering: true, ...(maxFps === undefined ? {} : { maxFps }), onRender: () => terminal.framed() });
  const parser = createInputParser();
  const screen = (): string[] => shown.text();
  const until = async (holds: (lines: string[]) => boolean, description: string): Promise<string[]> => {
    await pollUntil(async () => {
      await pendingNow();
      return holds(screen());
    }, { description, boundMs: SHOWN_BOUND_MS });
    return screen();
  };
  await until((lines) => lines.some((line) => line.includes(ports?.ready ?? 'mode: manual')), 'the app is ready');
  return {
    screen,
    inverseAt: (row, column) => shown.inverseAt(row, column),
    backend,
    type: async (text, holds, description) => {
      for (const event of parser.push(Buffer.from(text, 'utf8'))) terminal.emit(event);
      return until(holds, description);
    },
    close: () => {
      instance.unmount();
      shown.dispose();
    },
  };
};
