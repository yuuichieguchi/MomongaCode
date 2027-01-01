import { EventEmitter } from 'node:events';
import { Box, Text, render } from 'ink';
import { useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import xterm from '@xterm/headless';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { MAX_FPS } from '../../src/tui/screen/constants.ts';
import { createHistoryFeed } from '../../src/tui/screen/history-feed.ts';
import type { HistoryFeed } from '../../src/tui/screen/history-feed.ts';
import { HistoryView } from '../../src/tui/screen/history-view.tsx';
import { createRowCache } from '../../src/tui/screen/row-cache.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { TranscriptStore } from '../../src/tui/screen/store.ts';
import { sourceOf } from '../../src/tui/screen/viewport.ts';
import type { ViewSource } from '../../src/tui/screen/viewport.ts';
import { appendEntry } from '../../src/tui/transcript.ts';
import type { BannerModel } from '../../src/tui/startup.tsx';
import { FRAME_BOUND_MS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { ROW_RENDERERS, ROW_SCHEDULE } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const COLUMNS = 60;
const ROWS = 20;
const MODEL_ROW = 'model: lab/model';
const HELD_ROW = 'held behind the start screen';

const bannerOf = (model: BannerModel) => ({ kind: 'banner' as const, banner: { config: { version: '1.2.3', home: '/h' }, model, cwd: '/h/project', notices: [], figure: false } });

type Written = { readonly lines: readonly string[]; readonly bytes: string };

type Terminal = {
  stdout: NodeJS.WriteStream;
  lines(): string[];
  settled(): Promise<void>;
  observe(listener: (written: Written) => void): void;
};

const terminalModel = (): Terminal => {
  const model = new xterm.Terminal({ cols: COLUMNS, rows: ROWS, scrollback: 1000, allowProposedApi: true, convertEol: true });
  onTestFinished(() => model.dispose());
  const lines = (): string[] => Array.from({ length: model.buffer.active.length }, (_, index) => model.buffer.active.getLine(index)?.translateToString(true) ?? '');
  const observers: ((written: Written) => void)[] = [];
  let pending = Promise.resolve();
  const stdout = Object.assign(new EventEmitter(), {
    isTTY: true,
    columns: COLUMNS,
    rows: ROWS,
    write: (chunk: string | Uint8Array): boolean => {
      const bytes = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      pending = pending
        .then(() => new Promise<void>((resolve) => model.write(bytes, resolve)))
        .then(() => {
          const written = { lines: lines(), bytes };
          for (const observer of observers) observer(written);
        });
      return true;
    },
  });
  return { stdout: stdout as unknown as NodeJS.WriteStream, lines, settled: () => pending, observe: (listener) => void observers.push(listener) };
};

const quietStdin = (): NodeJS.ReadStream =>
  Object.assign(new EventEmitter(), { isTTY: false, setEncoding: () => undefined, setRawMode: () => undefined, ref: () => undefined, unref: () => undefined, read: () => null, resume: () => undefined, pause: () => undefined }) as unknown as NodeJS.ReadStream;

type FrameReports = {
  frames(listener: () => void): () => void;
  report(): void;
  note(event: string): void;
  events(): readonly string[];
  drawn(nudge: number): void;
  reportedNudge(): number;
  reportedAt(): number;
};

const frameReports = (): FrameReports => {
  const listeners = new Set<() => void>();
  const events: string[] = [];
  let drawnNudge = 0;
  let reportedNudge = -1;
  let lastReportedAt = 0;
  return {
    frames: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    report: () => {
      events.push('report');
      reportedNudge = drawnNudge;
      lastReportedAt = Date.now();
      for (const listener of [...listeners]) listener();
    },
    note: (event) => void events.push(event),
    events: () => events,
    drawn: (nudge) => {
      drawnNudge = nudge;
    },
    reportedNudge: () => reportedNudge,
    reportedAt: () => lastReportedAt,
  };
};

type Rendered = { throttleIdle(description: string): Promise<void> };

const renderReal = (view: () => ReactNode, terminal: Terminal, reports: FrameReports): Rendered => {
  function Nudged({ nudge }: { nudge: number }): ReactNode {
    reports.drawn(nudge);
    return view();
  }
  let nudge = 0;
  const instance = render(<Nudged nudge={nudge} />, { stdout: terminal.stdout, stdin: quietStdin(), patchConsole: false, exitOnCtrlC: false, incrementalRendering: true, maxFps: MAX_FPS, onRender: () => reports.report() });
  onTestFinished(() => instance.unmount());
  return {
    throttleIdle: async (description) => {
      nudge += 2;
      const trailing = nudge;
      const throttleWindowMs = Math.ceil(1000 / MAX_FPS);
      instance.rerender(<Nudged nudge={trailing - 1} />);
      instance.rerender(<Nudged nudge={trailing} />);
      await pollUntil(async () => {
        await terminal.settled();
        return reports.reportedNudge() === trailing && Date.now() - reports.reportedAt() > throttleWindowMs;
      }, { description: `${description}: the trailing frame of Ink's throttle is reported and its cooldown window has elapsed, so no throttle timer is pending`, boundMs: FRAME_BOUND_MS });
      await terminal.settled();
    },
  };
};

const timesIn = (lines: readonly string[], text: string): number => lines.filter((line) => line.includes(text)).length;

type Viewed = { store: TranscriptStore; source: ViewSource; feed: HistoryFeed };

const viewed = (store: TranscriptStore): Viewed => ({ store, source: sourceOf(store, createRowCache(ROW_RENDERERS, ROW_SCHEDULE), COLUMNS), feed: createHistoryFeed() });

describe('the rows handed at a frame report are those of the tree that frame was drawn from (section 4 item 7, second bullet)', () => {
  it('rows settled by a layout effect of the reported commit, with a second commit in the same task, is never on the terminal twice and is printed once', async () => {
    const store = createTranscriptStore();
    appendEntry(store, bannerOf({ kind: 'connected', name: 'lab/model', reading: true }), 'banner');
    appendEntry(store, { kind: 'info', text: HELD_ROW });
    const { source, feed } = viewed(store);
    const reports = frameReports();
    const terminal = terminalModel();
    const twice: Written[] = [];
    terminal.observe((written) => {
      if (timesIn(written.lines, MODEL_ROW) > 1 || timesIn(written.lines, HELD_ROW) > 1) twice.push(written);
    });
    let advance = (): void => undefined;
    function Stage(): ReactNode {
      const [step, setStep] = useState<'open' | 'reported' | 'followed'>('open');
      reports.note(`render ${step}`);
      advance = () => setStep('reported');
      useLayoutEffect(() => {
        if (step !== 'reported') return;
        store.change('banner', () => bannerOf({ kind: 'connected', name: 'lab/model' }));
        setStep('followed');
      }, [step]);
      return (
        <Box flexDirection="column">
          <HistoryView store={store} source={source} feed={feed} frames={reports.frames} columns={COLUMNS} />
          <Text>{`step ${step}`}</Text>
        </Box>
      );
    }
    const rendered = renderReal(() => <Stage />, terminal, reports);
    await pollUntil(async () => {
      await terminal.settled();
      return timesIn(terminal.lines(), 'step open') === 1 && timesIn(terminal.lines(), MODEL_ROW) === 1 && timesIn(terminal.lines(), HELD_ROW) === 1;
    }, { description: 'the open entry is drawn live', boundMs: FRAME_BOUND_MS });
    await rendered.throttleIdle('before commit A');
    expect(feed.handed()).toBe(0);
    const fromCommitA = reports.events().length;
    advance();
    await pollUntil(async () => {
      await terminal.settled();
      return feed.handed() === 2 && timesIn(terminal.lines(), 'step followed') === 1;
    }, { description: 'the settled entries are handed and the second commit is drawn', boundMs: FRAME_BOUND_MS });
    expect(reports.events().slice(fromCommitA, fromCommitA + 3)).toEqual(['render reported', 'report', 'render followed']);
    await rendered.throttleIdle('after the second commit');
    expect(twice.map((written) => written.lines.filter((line) => line.trim() !== ''))).toEqual([]);
    expect([timesIn(terminal.lines(), MODEL_ROW), timesIn(terminal.lines(), HELD_ROW)]).toEqual([1, 1]);
  });

  it('a view mounted with a settled entry already in the store prints it once without any render asked for from outside', async () => {
    const store = createTranscriptStore();
    appendEntry(store, { kind: 'info', text: 'mounted settled row' });
    const { source, feed } = viewed(store);
    const reports = frameReports();
    const terminal = terminalModel();
    const rendered = renderReal(() => <HistoryView store={store} source={source} feed={feed} frames={reports.frames} columns={COLUMNS} />, terminal, reports);
    await pollUntil(async () => {
      await terminal.settled();
      return timesIn(terminal.lines(), 'mounted settled row') > 0;
    }, { description: 'the settled entry is printed', boundMs: FRAME_BOUND_MS });
    await rendered.throttleIdle('after the print');
    expect(timesIn(terminal.lines(), 'mounted settled row')).toBe(1);
    expect(feed.handed()).toBe(1);
  });
});
