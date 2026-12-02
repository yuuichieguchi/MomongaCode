import { afterMicrotasks, pollUntil } from '@momonga/testkit';
import { App } from '../../src/tui/app.tsx';
import type { AppProps, TuiOutcome } from '../../src/tui/app.tsx';
import type { TuiBackend } from '../../src/tui/backend.ts';
import { KEY_SETTLE_MS } from '../../src/tui/terminal/constants.ts';
import { fakePlanBackend } from '../fake-plan-gateway.tsx';
import type { FakePlanBackend, FakePlanOptions } from '../fake-plan-gateway.tsx';
import { FRAME_BOUND_MS, KEYS, renderObservable } from '../ink-helpers.ts';
import { WIDE_TEST_SCREEN, columnOf, fakeScreenTerminal, throughTheLayer } from './screen-fakes.ts';
import type { FakeScreenSize } from './screen-fakes.ts';
import type { ScreenMode } from '../../src/tui/terminal/modes.ts';
import { manualClock } from './screen-clock.ts';

const STEP_MS = 5;
const KITTY_ESCAPE = '\u001b[27u';

export type Held = { release(): void; calls(): number; finished?(): Promise<void> };

export type Shown = string | ((frame: string) => boolean);

const flat = (text: string): string => text.replace(/[│\s]+/g, ' ');

export const shows = (shown: Shown) => (frame: string): boolean => (typeof shown === 'string' ? frame.includes(shown) || flat(frame).includes(flat(shown)) : shown(frame));

export type StartGiven = {
  readonly options?: FakePlanOptions;
  readonly extra?: Partial<AppProps>;
  readonly screen?: Partial<FakeScreenSize>;
  readonly ready?: Shown;
  readonly prepare?: (backend: FakePlanBackend) => void;
  readonly early?: string;
};

export const startAtRealTiming = async (given: FakePlanOptions | StartGiven = {}) => {
  const { options = {}, extra = {}, screen = {}, ready = '◇ manual', prepare, early } = 'options' in given || 'extra' in given || 'ready' in given || 'prepare' in given || 'screen' in given || 'early' in given ? (given as StartGiven) : { options: given as FakePlanOptions };
  const clock = manualClock(1_000_000);
  const backend = fakePlanBackend({ ...options, answerTimers: clock.timers });
  prepare?.(backend);
  const outcomes: TuiOutcome[] = [];
  const terminal = fakeScreenTerminal({ ...WIDE_TEST_SCREEN, ...screen });
  const app = renderObservable(<App backend={backend as TuiBackend} terminal={terminal} now={clock.now} timers={clock.timers} initialMode={undefined} {...extra} onExit={(outcome) => void outcomes.push(outcome)} />);
  const written = throughTheLayer(terminal, clock.timers);
  app.stdin.write = (text: string): void => written(text === KEYS.escape ? KITTY_ESCAPE : text);
  const oneWrite = (bytes: string): void => written(bytes);
  const oneBatch = (keys: string): void => {
    written(`${keys}${KITTY_ESCAPE}`);
  };
  const pause = async (ms: number): Promise<void> => {
    for (let passed = 0; passed < ms; passed += STEP_MS) {
      clock.advance(Math.min(STEP_MS, ms - passed));
      await afterMicrotasks();
    }
  };
  const frameNow = (): string => app.lastFrame() ?? '';
  const until = async (holds: (frame: string) => boolean, description: string): Promise<string> => {
    await pollUntil(
      async () => {
        await pause(STEP_MS);
        return holds(frameNow());
      },
      { description, boundMs: FRAME_BOUND_MS },
    );
    return frameNow();
  };
  const untilShown = (shown: Shown): Promise<string> => until(shows(shown), String(shown));
  const settled = (): Promise<void> => pause(KEY_SETTLE_MS * 2);
  const submit = async (line: string): Promise<void> => {
    app.stdin.write(line);
    await untilShown(line);
    app.stdin.write(KEYS.enter);
  };
  const step = async (keys: string, shown: Shown): Promise<string> => {
    app.stdin.write(keys);
    const frame = await untilShown(shown);
    await settled();
    return frame;
  };
  const burst = async (keys: readonly (readonly [string, number])[]): Promise<void> => {
    for (const [key, gap] of keys) {
      if (gap > 0) await pause(gap);
      app.stdin.write(key);
    }
  };
  const mark = (): (() => readonly string[]) => {
    const from = app.frames.length;
    return () => app.frames.slice(from);
  };
  if (early !== undefined) {
    app.stdin.write(early);
    await pause(300);
  }
  await untilShown(ready);
  await settled();
  return { app, backend, terminal, outcomes, clock, oneWrite, oneBatch, pause, until, untilShown, settled, submit, step, burst, mark, frameNow };
};

export type AtRealTiming = Awaited<ReturnType<typeof startAtRealTiming>>;

export const NOTHING_HELD: Held = { release: () => undefined, calls: () => 0, finished: () => Promise.resolve() };

export const hold = <Target extends object, Name extends keyof Target>(target: Target, name: Name): Held => {
  const original = target[name] as unknown as (...given: unknown[]) => Promise<unknown>;
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  let inflight: Promise<void> = Promise.resolve();
  const replaced = (...given: unknown[]): Promise<unknown> => {
    calls += 1;
    const run = gate.promise.then(() => original.apply(target, given));
    inflight = inflight.then(() => run.then(() => undefined, () => undefined));
    return run;
  };
  Object.assign(target, { [name]: replaced });
  return { release: () => gate.resolve(), calls: () => calls, finished: () => inflight };
};

export const inputLineOf = (frame: string, columns: number = WIDE_TEST_SCREEN.columns, screen: ScreenMode = 'fullscreen', sidebar = true): string => {
  const rows = hostRowsOf(frame, columns, screen, sidebar);
  const bottom = rows.findLastIndex((row) => row.trimStart().startsWith('╰') || row.trimStart().startsWith('▝'));
  const clean = (row: string): string => row.trimStart().replace(/^(?:│|▎) ?/, '').replace(/\s*(?:│|▎)?$/, '').trimEnd();
  const editorIndex = rows.findLastIndex((row) => {
    const text = clean(row);
    return text.startsWith('> ') || text === '>';
  });
  if (editorIndex > bottom || (frame.includes(SETTINGS_SCREEN_TITLE) && editorIndex >= 0)) {
    return clean(rows[editorIndex] ?? '');
  }
  const top = rows.findLastIndex((row, index) => index < bottom && (row.trimStart().startsWith('╭') || row.trimStart().startsWith('▗')));
  if (top < 0 || bottom <= top + 1) return '';
  const inside = rows.slice(top + 1, bottom).map(clean);
  const hasInfo = inside.length >= 2 && (/◇ |mode:|↑/.test(inside.at(-1) ?? '') || inside.at(-1) === '');
  const aboveInfo = hasInfo ? inside.slice(0, -1) : inside;
  const textRows = aboveInfo.at(-1) === '' ? aboveInfo.slice(0, -1) : aboveInfo;
  return textRows.at(-1) ?? '';
};

const SETTINGS_SCREEN_TITLE = 'Settings   General   Advanced';

const hostRowsOf = (frame: string, columns: number, screen: ScreenMode, sidebar = true): string[] => (frame.includes(SETTINGS_SCREEN_TITLE) ? frame.split('\n') : columnOf(frame, columns, screen, sidebar));

export const highlighted = (label: string) => (frame: string): boolean => frame.split('\n').some((row) => row.includes('›') && row.includes(label));

export const PROBE = 'zq7';

const SETTINGS_SCREEN_HINT_END = /esc: (close|clear the search)$/;

const boxedRows = (rows: readonly string[], start: number): readonly string[] => {
  const end = rows.findIndex((row, index) => index > start && row.startsWith('╰'));
  return rows.slice(start + 1, end);
};

const openedScreenRows = (rows: readonly string[]): readonly string[] => {
  const first = rows.findIndex((row) => row.startsWith('╭'));
  if (!rows.some((row) => row.includes(SETTINGS_SCREEN_TITLE))) return boxedRows(rows, first);
  const searchEnd = rows.findIndex((row, index) => index > first && row.startsWith('╰'));
  const below = rows.findIndex((row, index) => index > searchEnd && row.startsWith('╭'));
  if (below >= 0) return boxedRows(rows, below);
  const shown = rows.map((row) => row.trimEnd());
  let end = shown.length;
  while (end > 0 && (shown[end - 1] ?? '').trim() === '') end -= 1;
  if (SETTINGS_SCREEN_HINT_END.test(shown[end - 1] ?? '')) return [SETTINGS_SCREEN_TITLE, shown.find((row, index) => index > searchEnd && row.startsWith('› ')) ?? '› (no row selected)'];
  let start = end;
  while (start > searchEnd + 1 && (shown[start - 1] ?? '').trim() !== '') start -= 1;
  return shown.slice(start, end);
};

export const screenHead = (frame: string, columns: number = WIDE_TEST_SCREEN.columns): string => {
  const rows = hostRowsOf(frame, columns, 'fullscreen');
  return openedScreenRows(rows)
    .map((row) => row.replace(/^│ ?/, '').replace(/\s*│?\s*$/, ''))
    .filter((row) => row !== '')
    .slice(0, 2)
    .map((row) => row.replace(/\/private\/tmp\/\S+|\/tmp\/\S+|\/var\/folders\/\S+/g, '<place>').replace(/\s+/g, ' '))
    .join(' / ');
};

export const shownLines = (frame: string, columns: number = WIDE_TEST_SCREEN.columns): readonly string[] => hostRowsOf(frame, columns, 'fullscreen').map((row) => row.trimEnd()).filter((row) => row.trim() !== '');
