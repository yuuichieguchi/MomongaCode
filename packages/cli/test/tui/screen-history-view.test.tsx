import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { SWITCH_CHUNK_ROWS } from '../../src/tui/screen/constants.ts';
import { createHistoryFeed } from '../../src/tui/screen/history-feed.ts';
import type { HistoryFeed } from '../../src/tui/screen/history-feed.ts';
import { HistoryView } from '../../src/tui/screen/history-view.tsx';
import { createRowCache } from '../../src/tui/screen/row-cache.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import type { TranscriptStore } from '../../src/tui/screen/store.ts';
import { sourceOf } from '../../src/tui/screen/viewport.ts';
import type { ViewSource } from '../../src/tui/screen/viewport.ts';
import { earlierLinesText } from '../../src/tui/screen/thought.ts';
import { appendEntry } from '../../src/tui/transcript.ts';
import { TUI_TEST_TIMEOUT_MS, renderObservable, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { ROW_RENDERERS, ROW_SCHEDULE } from './screen-fakes.ts';
import type { BannerModel } from '../../src/tui/startup.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const bannerOf = (model: BannerModel) => ({ kind: 'banner' as const, banner: { config: { version: '1.2.3', home: '/h' }, model, cwd: '/h/project', notices: [], figure: false } });

const occurrences = (text: string, part: string): number => text.split(part).length - 1;

const MICROTASK_HOPS = 20;

const microtasksRun = async (): Promise<void> => {
  for (let hop = 0; hop < MICROTASK_HOPS; hop += 1) await Promise.resolve();
};

type FramePort = { frames(listener: () => void): () => void; report(): void; subscribed: Promise<void> };

const framePort = (): FramePort => {
  const listeners = new Set<() => void>();
  let announce = (): void => undefined;
  const subscribed = new Promise<void>((resolve) => {
    announce = resolve;
  });
  return {
    frames: (listener) => {
      listeners.add(listener);
      announce();
      return () => void listeners.delete(listener);
    },
    report: () => {
      for (const listener of [...listeners]) listener();
    },
    subscribed,
  };
};

const outputOf = (app: Instance): string => stripVTControlCharacters(app.frames.join('\n'));

type Shown = { store: TranscriptStore; source: ViewSource; feed: HistoryFeed; port: FramePort; columns: number; budget?: number };

const viewOf = ({ store, source, feed, port, columns, budget }: Shown) => <HistoryView store={store} source={source} feed={feed} frames={port.frames} columns={columns} {...(budget === undefined ? {} : { budget })} />;

const shown = (store: TranscriptStore, columns = 40): Shown => ({ store, source: sourceOf(store, createRowCache(ROW_RENDERERS, ROW_SCHEDULE), columns), feed: createHistoryFeed(), port: framePort(), columns });

const rowName = (index: number): string => `row ${String(index).padStart(3, '0')}`;

describe('the scrollback hand-off of the history view, driven by the frames of the renderer (section 4 item 7)', () => {
  it('writes nothing before a frame is reported, then each settled row once, in a microtask after the report', async () => {
    const store = createTranscriptStore();
    appendEntry(store, { kind: 'info', text: 'alpha row' });
    appendEntry(store, { kind: 'info', text: 'beta row' });
    const view = shown(store);
    const app = renderObservable(viewOf(view));
    await view.port.subscribed;
    await microtasksRun();
    expect(occurrences(outputOf(app), 'alpha row')).toBe(0);
    expect(view.feed.handed()).toBe(0);
    view.port.report();
    expect(occurrences(outputOf(app), 'alpha row')).toBe(0);
    await untilOutput(app, 'beta row');
    appendEntry(store, { kind: 'plan', entries: [{ content: 'gamma marker', status: 'pending', priority: 'low' }] }, 'plan');
    appendEntry(store, { kind: 'info', text: 'gamma row' });
    app.rerender(viewOf(view));
    await untilFrame(app, 'gamma marker');
    view.port.report();
    await untilOutput(app, 'gamma row');
    const output = outputOf(app);
    expect([occurrences(output, 'alpha row'), occurrences(output, 'beta row'), occurrences(output, 'gamma row')]).toEqual([1, 1, 1]);
    app.unmount();
  });

  it('writes one chunk of the plan per frame report, the next only after the next report', async () => {
    const store = createTranscriptStore();
    for (let index = 0; index < 450; index += 1) appendEntry(store, { kind: 'info', text: rowName(index) });
    const view = shown(store);
    const app = renderObservable(viewOf(view));
    await view.port.subscribed;
    view.port.report();
    await untilOutput(app, rowName(SWITCH_CHUNK_ROWS - 1));
    await microtasksRun();
    expect(occurrences(outputOf(app), rowName(SWITCH_CHUNK_ROWS))).toBe(0);
    view.port.report();
    await untilOutput(app, rowName(2 * SWITCH_CHUNK_ROWS - 1));
    await microtasksRun();
    expect(occurrences(outputOf(app), rowName(2 * SWITCH_CHUNK_ROWS))).toBe(0);
    view.port.report();
    await untilOutput(app, rowName(449));
    const output = outputOf(app);
    expect(Array.from({ length: 450 }, (_, index) => occurrences(output, rowName(index))).every((count) => count === 1)).toBe(true);
    app.unmount();
  });

  it('does not write at a frame the rows that became due after the last commit', async () => {
    const store = createTranscriptStore();
    appendEntry(store, { kind: 'info', text: 'committed row' });
    const view = shown(store);
    const app = renderObservable(viewOf(view));
    await view.port.subscribed;
    appendEntry(store, { kind: 'info', text: 'uncommitted row' });
    view.port.report();
    await untilOutput(app, 'committed row');
    await microtasksRun();
    expect(occurrences(outputOf(app), 'uncommitted row')).toBe(0);
    app.rerender(viewOf(view));
    view.port.report();
    await untilOutput(app, 'uncommitted row');
    expect(occurrences(outputOf(app), 'uncommitted row')).toBe(1);
    app.unmount();
  });

  it('writes nothing and loses nothing while no frame is reported, and writes every row once when frames come again', async () => {
    const store = createTranscriptStore();
    const view = shown(store);
    const app = renderObservable(viewOf(view));
    await view.port.subscribed;
    for (let index = 0; index < 5; index += 1) {
      appendEntry(store, { kind: 'info', text: `away ${index}` });
      app.rerender(viewOf(view));
    }
    await microtasksRun();
    expect(occurrences(outputOf(app), 'away 0')).toBe(0);
    expect(view.feed.handed()).toBe(0);
    view.port.report();
    await untilOutput(app, 'away 4');
    const output = outputOf(app);
    expect(Array.from({ length: 5 }, (_, index) => occurrences(output, `away ${index}`))).toEqual([1, 1, 1, 1, 1]);
    app.unmount();
  });

  it('hands nothing while the start screen has not read its model line or is reading capabilities, then writes the start screen first and once', async () => {
    const store = createTranscriptStore();
    appendEntry(store, bannerOf({ kind: 'unread' }), 'banner');
    appendEntry(store, { kind: 'notice', level: 'warning', text: 'refused settings file' });
    const view = shown(store, 60);
    const app = renderObservable(viewOf(view));
    await view.port.subscribed;
    view.port.report();
    await microtasksRun();
    expect(view.feed.handed()).toBe(0);
    store.change('banner', () => bannerOf({ kind: 'connected', name: 'lab/model', reading: true }));
    app.rerender(viewOf(view));
    await untilFrame(app, 'MomongaCode v1.2.3');
    view.port.report();
    await microtasksRun();
    expect(view.feed.handed()).toBe(0);
    expect(app.lastFrame()).toContain('refused settings file');
    expect(occurrences(stripVTControlCharacters(app.lastFrame() ?? ''), 'model: lab/model')).toBe(1);
    const released = app.frames.length;
    store.change('banner', () => bannerOf({ kind: 'connected', name: 'lab/model' }));
    app.rerender(viewOf(view));
    view.port.report();
    await untilFrame(app, () => view.feed.handed() === 2);
    await microtasksRun();
    expect(view.feed.handed()).toBe(2);
    const output = outputOf(app);
    expect(output.indexOf('MomongaCode v1.2.3')).toBeLessThan(output.indexOf('refused settings file'));
    expect(occurrences(stripVTControlCharacters(app.frames.slice(released).join('\n')), 'model: lab/model')).toBe(1);
    app.unmount();
  });

  it('draws the live rows cut to its budget: the earlier-lines row above the last rows, and with a budget of one only the last row', async () => {
    const store = createTranscriptStore();
    appendEntry(store, { kind: 'plan', entries: Array.from({ length: 10 }, (_, index) => ({ content: `step ${index}`, status: 'pending' as const, priority: 'low' as const })) }, 'plan');
    const view = shown(store);
    const planRows = view.source.rowsOf(store.at(0)).map((row) => row.text);
    expect(planRows.at(-1)).toBe('[ ] step 9');
    const linesOf = (frame: string | undefined): string[] => stripVTControlCharacters(frame ?? '').split('\n').map((line) => line.trimEnd());
    const cut = renderObservable(viewOf({ ...view, budget: 4 }));
    await untilFrame(cut, '[ ] step 9');
    expect(linesOf(cut.lastFrame())).toEqual([earlierLinesText(planRows.length - 3), '[ ] step 7', '[ ] step 8', '[ ] step 9']);
    cut.unmount();
    const one = renderObservable(viewOf({ ...view, feed: createHistoryFeed(), budget: 1 }));
    await untilFrame(one, '[ ] step 9');
    expect(linesOf(one.lastFrame())).toEqual(['[ ] step 9']);
    one.unmount();
  });
});
