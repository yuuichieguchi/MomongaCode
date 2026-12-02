import { EventEmitter } from 'node:events';
import { useSyncExternalStore } from 'react';
import { Box, Text, render, useCursor } from 'ink';
import xterm from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { systemTiming } from '@momonga/foundation';
import { waitFor } from '@momonga/testkit';
import { createScreenInput } from '../../src/tui/screen/input.ts';
import { WINDOW_TOO_SMALL } from '../../src/tui/terminal/constants.ts';
import { TerminalFrame } from '../../src/tui/terminal/frame.tsx';
import { createInkStdin } from '../../src/tui/terminal/ink-stdin.ts';
import { createTerminalLayer } from '../../src/tui/terminal/layer.ts';
import type { TerminalLayer } from '../../src/tui/terminal/layer.ts';
import { CLEAR_BEFORE_FIRST_FRAME, synchronizedFramesOf } from '../../src/tui/terminal/synchronized.ts';

const HEADING = 'What shall we build in MomongaAI?';
const SCROLLBACK_LINES = 1000;
const DECRPM_SYNC_AND_BG = '\u001b[?2026;1$y\u001b]11;rgb:0000/0000/0000\u001b\\\u001b[?1;2c';

const countOccurrences = (haystack: string, needle: string): number => (needle === '' ? 0 : haystack.split(needle).length - 1);

function DemoScreen({ layer }: { readonly layer: TerminalLayer }) {
  const { size } = useSyncExternalStore(layer.subscribe, layer.state);
  const { columns, rows } = size;
  const { setCursorPosition } = useCursor();
  const inputRow = Math.max(0, rows - 3);
  setCursorPosition({ x: Math.min(Math.max(0, columns - 2), 12), y: inputRow });
  const headingPad = Math.max(0, Math.floor((columns - HEADING.length) / 2));
  return (
    <Box flexDirection="column" width={columns} height={rows} overflow="hidden">
      <Text wrap="truncate">{`MomongaCode${' '.repeat(Math.max(1, columns - 11))}`}</Text>
      <Box flexGrow={1} />
      <Text wrap="truncate">{`${' '.repeat(headingPad)}${HEADING}`}</Text>
      <Box flexGrow={1} />
      <Text wrap="truncate">{`Ask anything (${columns}x${rows})`}</Text>
      <Text wrap="truncate">{`tokens: 0 · ${columns}x${rows}`}</Text>
    </Box>
  );
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const startResizeHarness = async (screen: 'fullscreen' | 'scrollback', initial: { readonly columns: number; readonly rows: number }) => {
  const stdin = new EventEmitter();
  const writes: string[] = [];
  const term = new xterm.Terminal({ cols: initial.columns, rows: initial.rows, allowProposedApi: true, scrollback: SCROLLBACK_LINES, convertEol: true });
  let writeQueue = Promise.resolve();
  const pushToTerm = (text: string): void => {
    writes.push(text);
    writeQueue = writeQueue.then(
      () =>
        new Promise<void>((resolve) => {
          term.write(text, resolve);
        }),
    );
  };
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: initial.columns,
    rows: initial.rows,
    write: (chunk: string | Uint8Array, encodingOrDone?: BufferEncoding | (() => void), done?: () => void): boolean => {
      pushToTerm(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      if (typeof encodingOrDone === 'function') encodingOrDone();
      else done?.();
      return true;
    },
  });
  const input = createScreenInput();
  const inkStdin = createInkStdin();
  const layer = createTerminalLayer({
    input: {
      setRawMode: () => undefined,
      resume: () => undefined,
      pause: () => undefined,
      on: (event, listener) => stdin.on(event, listener),
      off: (event, listener) => stdin.off(event, listener),
    },
    output: {
      writeSync: (text) => pushToTerm(text),
      size: () => ({ columns: stdout.columns, rows: stdout.rows }),
      onResize: (listener) => {
        stdout.on('resize', listener);
        return () => stdout.off('resize', listener);
      },
    },
    process: { on: () => undefined, off: () => undefined, kill: () => undefined, deliverable: () => true },
    timers: systemTiming,
    screen,
    screenSetByUser: true,
    mouse: false,
    onEvents: input.push,
    onFailure: (error) => {
      throw error;
    },
  });
  layer.start();
  const answered = layer.startAnswered();
  stdin.emit('data', Buffer.from(DECRPM_SYNC_AND_BG, 'utf8'));
  await answered;

  const instance = render(
    <TerminalFrame layer={layer}>
      <DemoScreen layer={layer} />
    </TerminalFrame>,
    {
      stdin: inkStdin.stream,
      stdout: synchronizedFramesOf(stdout as unknown as NodeJS.WriteStream, () => layer.state().synchronizedOutput),
      exitOnCtrlC: false,
      patchConsole: false,
      incrementalRendering: true,
      onRender: () => input.framed(),
    },
  );

  cleanups.push(async () => {
    instance.unmount();
    await layer.close();
    await writeQueue;
    term.dispose();
  });

  const flush = async (): Promise<void> => {
    await instance.waitUntilRenderFlush();
    await instance.waitUntilRenderFlush();
    await writeQueue;
  };

  const screenLines = (): string[] => {
    const active = term.buffer.active;
    return Array.from({ length: term.rows }, (_, row) => active.getLine(active.viewportY + row)?.translateToString(true) ?? '');
  };

  const resize = async (columns: number, rows: number): Promise<void> => {
    term.resize(columns, rows);
    stdout.columns = columns;
    stdout.rows = rows;
    stdout.emit('resize');
    await flush();
  };

  const waitUntilLines = async (predicate: (lines: string[]) => boolean, description: string): Promise<string[]> => {
    await waitFor(
      async () => {
        await flush();
        return predicate(screenLines());
      },
      { description, boundMs: 4000 },
    );
    await flush();
    return screenLines();
  };

  return { writes, stdout, resize, screenLines, waitUntilLines };
};

describe('fullscreen resize clearing and full redraw', () => {
  it('clears and redraws cleanly when narrowing (pane split) and widening back in fullscreen', async () => {
    const app = await startResizeHarness('fullscreen', { columns: 160, rows: 35 });
    const initial = await app.waitUntilLines((lines) => lines.join('\n').includes('Ask anything (160x35)') && lines.join('\n').includes(HEADING), 'initial 160x35 fullscreen frame');
    expect(initial[0]).toMatch(/^MomongaCode/);

    await app.resize(80, 35);
    const split = await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 80x35') && lines.join('\n').includes('Ask anything (80x35)'), 'narrowed 80x35 frame');
    const splitText = split.join('\n');
    expect(split[0]).toMatch(/^MomongaCode/);
    expect(countOccurrences(splitText, HEADING)).toBe(1);
    expect(countOccurrences(splitText, 'Ask anything')).toBe(1);
    expect(split.some((line) => line.trimStart().startsWith('hat shall we build'))).toBe(false);
    expect(splitText).not.toContain('160x35');

    await app.resize(160, 35);
    const restored = await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x35') && lines.join('\n').includes('Ask anything (160x35)'), 'widened 160x35 frame');
    const restoredText = restored.join('\n');
    expect(restored[0]).toMatch(/^MomongaCode/);
    expect(countOccurrences(restoredText, HEADING)).toBe(1);
    expect(countOccurrences(restoredText, 'Ask anything')).toBe(1);
    expect(restoredText).not.toContain('80x35');
  });

  it('clears and redraws cleanly on height shrink and grow in fullscreen', async () => {
    const app = await startResizeHarness('fullscreen', { columns: 160, rows: 35 });
    await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x35'), 'initial 160x35 frame');

    await app.resize(160, 20);
    const shorter = await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x20'), 'shrunk 160x20 frame');
    const shorterText = shorter.join('\n');
    expect(shorter[0]).toMatch(/^MomongaCode/);
    expect(countOccurrences(shorterText, 'Ask anything')).toBe(1);
    expect(shorterText).not.toContain('160x35');

    await app.resize(160, 35);
    const taller = await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x35'), 'restored 160x35 frame');
    const tallerText = taller.join('\n');
    expect(taller[0]).toMatch(/^MomongaCode/);
    expect(countOccurrences(tallerText, 'Ask anything')).toBe(1);
    expect(tallerText).not.toContain('160x20');
  });

  it('recovers cleanly from Window too small in fullscreen', async () => {
    const app = await startResizeHarness('fullscreen', { columns: 160, rows: 35 });
    await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x35'), 'initial 160x35 frame');

    await app.resize(19, 6);
    const tooSmall = await app.waitUntilLines((lines) => lines.join('\n').includes(WINDOW_TOO_SMALL), 'too small notice');
    expect(tooSmall.join('\n')).not.toContain(HEADING);

    await app.resize(160, 35);
    const recovered = await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x35') && lines.join('\n').includes(HEADING), 'recovered 160x35 frame');
    const recoveredText = recovered.join('\n');
    expect(recovered[0]).toMatch(/^MomongaCode/);
    expect(countOccurrences(recoveredText, HEADING)).toBe(1);
    expect(recoveredText).not.toContain(WINDOW_TOO_SMALL);
  });

  it('does not emit fullscreen clear on resize in scrollback mode', async () => {
    const app = await startResizeHarness('scrollback', { columns: 160, rows: 35 });
    await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 160x35'), 'initial scrollback frame');
    app.writes.length = 0;

    await app.resize(80, 35);
    await app.waitUntilLines((lines) => lines.join('\n').includes('tokens: 0 · 80x35'), 'resized scrollback frame');
    expect(app.writes.join('')).not.toContain(CLEAR_BEFORE_FIRST_FRAME);
  });
});
