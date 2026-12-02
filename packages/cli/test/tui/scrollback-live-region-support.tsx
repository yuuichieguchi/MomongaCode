import { expect, onTestFinished } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { runView } from '../fake-backend.ts';
import type { RunView } from '../../src/client/views.ts';
import { FRAME_BOUND_MS, KEYS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import type { ScreenMode } from '../../src/tui/terminal/modes.ts';
import { CLEAR_SCREEN_AND_HISTORY, SCROLLBACK_REPRINT_WAIT_MS } from '../../src/tui/screen/constants.ts';
import { SPINNER_FRAMES, STATIC_MARK } from '../../src/tui/terminal/marks.ts';
import { freshPlace } from './settings-harness.tsx';
import type { Place } from './settings-harness.tsx';
import { startOnModedTerminal } from './terminal-app.tsx';
import type { ModedTerminalApp, WrittenState } from './terminal-app.tsx';

export const ESC = '\u001b';
export const ALT_ENTER = `${ESC}[?1049h`;
export const ALT_LEAVE = `${ESC}[?1049l`;
export const HISTORY_ERASE = `${ESC}[3J`;
export const KITTY_ESCAPE = `${ESC}[27u`;
export const SMALL = { columns: 40, rows: 12 } as const;
export const CARD_ROWS_ADDED = 2;
export const EARLIER = /… \d+ earlier lines/;
export const ROW_LABEL = /\b(?:answer|retry|code|cell|plan|tool|note|draft|child|thought|word) ?row \d{2}\b/g;

export const label = (kind: string, index: number): string => `${kind} row ${String(index).padStart(2, '0')}`;
export const labels = (kind: string, from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, offset) => label(kind, from + offset));
export const paragraphs = (kind: string, from: number, to: number): string => labels(kind, from, to).map((text) => `${text}\n\n`).join('');

export const reprintWaitMs = (): number => {
  if (typeof SCROLLBACK_REPRINT_WAIT_MS !== 'number') throw new Error('SCROLLBACK_REPRINT_WAIT_MS is not exported by screen/constants.ts');
  return SCROLLBACK_REPRINT_WAIT_MS;
};

export const clearSequence = (): string => {
  if (typeof CLEAR_SCREEN_AND_HISTORY !== 'string' || CLEAR_SCREEN_AND_HISTORY === '') throw new Error('CLEAR_SCREEN_AND_HISTORY is not exported by screen/constants.ts');
  return CLEAR_SCREEN_AND_HISTORY;
};

export const indexesOf = (text: string, part: string, from = 0): number[] => {
  if (part === '') throw new Error('an empty part is searched for');
  const found: number[] = [];
  for (let at = text.indexOf(part, from); at >= 0; at = text.indexOf(part, at + 1)) found.push(at);
  return found;
};

export const clearsIn = (app: ModedTerminalApp, from: number, to?: number): number[] => indexesOf(app.bytes().slice(0, to), clearSequence(), from);

export type Violation = { readonly at: number; readonly what: string };

export type Watched = {
  readonly violations: Violation[];
  pause(): void;
  go(): void;
};

const altHeldAt = (bytes: string, at: number): boolean => {
  const written = bytes.slice(0, at);
  return written.lastIndexOf(ALT_ENTER) > written.lastIndexOf(ALT_LEAVE);
};

const WAITING_MARKS = new Set<string>([...SPINNER_FRAMES, STATIC_MARK]);

const isInputBoxTop = (line: string): boolean => line.startsWith('╭');

export const waitingRowAt = (lines: readonly string[]): number => {
  const boxTop = lines.findLastIndex(isInputBoxTop);
  for (const offset of [1, 2, 3]) {
    if (boxTop - offset < 0) continue;
    if (offset === 2 && !/^ ▭ /.test(lines[boxTop - 1] ?? '')) continue;
    if (offset === 3 && (!/^ ▭ /.test(lines[boxTop - 1] ?? '') || (lines[boxTop - 2] ?? '').trim() !== '')) continue;
    const above = lines[boxTop - offset] ?? '';
    const [mark] = above;
    if (mark !== undefined && WAITING_MARKS.has(mark) && above[1] === ' ') return boxTop - offset;
  }
  return -1;
};

const insideBottomBox = (lines: readonly string[], index: number): boolean => {
  const boxTop = lines.findLastIndex(isInputBoxTop);
  return boxTop >= 0 && index > boxTop && (lines[index] ?? '').startsWith('│');
};

export const repeatedLabels = (lines: readonly string[]): [string, number][] => {
  const waiting = waitingRowAt(lines);
  const counts = new Map<string, number>();
  lines.forEach((line, index) => {
    if (index === waiting || insideBottomBox(lines, index)) return;
    for (const found of line.matchAll(ROW_LABEL)) counts.set(found[0], (counts.get(found[0]) ?? 0) + 1);
  });
  return [...counts].filter(([, count]) => count > 1);
};

export const watchFrames = (app: ModedTerminalApp): Watched => {
  const violations: Violation[] = [];
  let watching = true;
  app.observe((state: WrittenState) => {
    if (!watching || altHeldAt(app.bytes(), state.at)) return;
    for (const [text, count] of repeatedLabels(state.lines)) violations.push({ at: state.at, what: `${text} is ${count} times in the buffer` });
    const lastRow = state.lines[state.historyRows + state.rows - 1] ?? '';
    if (lastRow !== '') violations.push({ at: state.at, what: `the last row of the screen holds ${JSON.stringify(lastRow)}: the redrawn region reached the cursor's line` });
  });
  return { violations, pause: () => void (watching = false), go: () => void (watching = true) };
};

export const firstViolations = (watched: Watched): string[] => [...new Set(watched.violations.map((violation) => violation.what))].slice(0, 5);

export type Started = { app: ModedTerminalApp; watched: Watched; place: Place };

export type StartOptions = { screen?: ScreenMode; size?: { columns: number; rows: number }; ports?: Parameters<typeof startOnModedTerminal>[2]; place?: Place };

export const begin = async (options: StartOptions = {}): Promise<Started> => {
  const place = options.place ?? freshPlace();
  const app = await startOnModedTerminal({ ...(options.size ?? SMALL), screen: options.screen ?? 'scrollback' }, { settingsPlace: { home: place.home, projectDir: place.project } }, options.ports);
  onTestFinished(() => app.close());
  const watched = watchFrames(app);
  await app.settled();
  return { app, watched, place };
};

export const onScreen = (shown: readonly string[], text: string): boolean => shown.some((line) => line.includes(text));

export const ask = async (app: ModedTerminalApp, question: string): Promise<void> => {
  const runs = app.backend.followed.length;
  await app.type(question, (shown) => onScreen(shown, question), 'the question is typed');
  await app.type(KEYS.enter, () => true, 'the question is sent');
  await pollUntil(async () => app.backend.followed.length === runs + 1, { description: 'the run is followed', boundMs: FRAME_BOUND_MS });
};

export const emit = async (app: ModedTerminalApp, event: Record<string, unknown>): Promise<void> => {
  app.backend.emit(runFrame(event));
  await app.type('', () => true, `${String(event['type'])} was given`);
};

export const delta = (app: ModedTerminalApp, itemId: string, text: string): Promise<void> => emit(app, { type: 'agent.message.delta', attempt: 0, itemId, text });

export const shown = async (app: ModedTerminalApp, text: string): Promise<string[]> => {
  try {
    return await app.type('', (lines) => onScreen(lines, text), `${text} is on the screen`);
  } catch (error) {
    throw new Error(`${text} is not on the screen, which shows:\n${app.screen().join('\n')}`, { cause: error });
  }
};

export const inBuffer = async (app: ModedTerminalApp, text: string): Promise<string[]> => {
  try {
    await pollUntil(async () => {
      await app.type('', () => true, 'the writes are applied');
      return app.everyLine().some((line) => line.includes(text));
    }, { description: `${text} is in the buffer`, boundMs: FRAME_BOUND_MS });
    return app.everyLine();
  } catch (error) {
    throw new Error(`${text} is not in the buffer, which holds:\n${app.everyLine().join('\n')}`, { cause: error });
  }
};

export const streamRows = async (app: ModedTerminalApp, itemId: string, kind: string, from: number, to: number, wait: 'screen' | 'buffer' = 'buffer'): Promise<void> => {
  for (let index = from; index <= to; index += 1) {
    await delta(app, itemId, `${label(kind, index)}\n\n`);
    await (wait === 'screen' ? shown(app, label(kind, index)) : inBuffer(app, label(kind, index)));
  }
};

export const finish = async (app: ModedTerminalApp, run: RunView = runView()): Promise<void> => {
  app.backend.emit(runFrame({ type: 'run.status', from: 'RUNNING', to: run.status }));
  app.backend.finish(run);
  await app.type('', () => true, 'the run finished');
  await app.settled();
};

export const lineIndexes = (lines: readonly string[], text: string): number[] => lines.flatMap((line, index) => (line.includes(text) ? [index] : []));

export const countsOf = (lines: readonly string[], texts: readonly string[]): number[] => texts.map((text) => lineIndexes(lines, text).length);

export const expectOnceInOrder = (lines: readonly string[], texts: readonly string[]): void => {
  expect(countsOf(lines, texts)).toEqual(texts.map(() => 1));
  const order = texts.map((text) => lineIndexes(lines, text)[0] ?? -1);
  expect([...order].sort((left, right) => left - right)).toEqual(order);
};

export const historyOf = (app: ModedTerminalApp): string[] => {
  const lines = app.everyLine();
  return lines.slice(0, lines.length - SMALL_ROWS_OF(app));
};

const SMALL_ROWS_OF = (app: ModedTerminalApp): number => app.screen().length;

export const inputBoxTops = (lines: readonly string[]): number => lines.filter((line) => line.startsWith('╭')).length;

export const writtenAfter = (app: ModedTerminalApp, from: number, texts: readonly string[]): string[] => texts.filter((text) => app.bytes().slice(from).includes(text));
