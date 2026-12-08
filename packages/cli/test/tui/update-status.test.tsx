import { render } from 'ink-testing-library';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';
import { Footer, footerRow } from '../../src/tui/screen/footer.tsx';
import type { FooterFacts } from '../../src/tui/screen/footer.tsx';
import type { ScreenTimers } from '../../src/tui/screen/timers.ts';
import { SPINNER_FRAMES } from '../../src/tui/terminal/marks.ts';
import {
  combineUpdateStatus,
  createUpdateStatusTracker,
  updateStatusAnnouncement,
  updateStatusForms,
} from '../../src/tui/update-status.ts';
import type { UpdateProgress } from '../../src/update/progress.ts';

const baseFacts: FooterFacts = {
  mode: 'manual',
  tokens: 1200,
  contextPercent: 18,
  answer: undefined,
  newline: 'shift+enter: new line',
  model: { name: 'scripted/default' },
};

const fakeTimers = () => {
  let nextId = 1;
  const timeouts = new Map<number, () => void>();
  const timers: ScreenTimers = {
    setTimeout: (fn) => {
      const id = nextId++;
      timeouts.set(id, fn);
      return id;
    },
    clearTimeout: (id) => {
      timeouts.delete(id as number);
    },
  };
  return {
    timers,
    activeIntervals: () => timeouts.size,
    fireIntervals: async () => {
      const callbacks = [...timeouts.values()];
      timeouts.clear();
      for (const fn of callbacks) fn();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
};

describe('update status formatting and combining', () => {
  it('combines progress and pending handover states accurately', () => {
    expect(combineUpdateStatus('1.0.0', undefined, undefined)).toBeUndefined();
    expect(combineUpdateStatus('1.0.0', { phase: 'downloading', version: '2.0.0', downloadedBytes: 42, totalBytes: 100 }, undefined)).toEqual({
      kind: 'downloading',
      version: '2.0.0',
      percent: 42,
    });
    expect(combineUpdateStatus('1.0.0', { phase: 'installing', version: '2.0.0' }, undefined)).toEqual({
      kind: 'installing',
      version: '2.0.0',
    });
    expect(combineUpdateStatus('1.0.0', undefined, '2.0.0')).toEqual({
      kind: 'ready',
      version: '2.0.0',
    });
    // Newer progress supersedes older pending handover
    expect(combineUpdateStatus('1.0.0', { phase: 'downloading', version: '2.1.0', downloadedBytes: 5, totalBytes: 10 }, '2.0.0')).toEqual({
      kind: 'downloading',
      version: '2.1.0',
      percent: 50,
    });
  });

  it('produces progressive forms with spinner frames and static reducedMotion text', () => {
    expect(updateStatusForms({ kind: 'downloading', version: '2.0.0', percent: 42 }, { tick: 1, reducedMotion: false })).toEqual([
      `${SPINNER_FRAMES[1]} updating v2.0.0 (42%)`,
      `${SPINNER_FRAMES[1]} updating v2.0.0`,
      'updating v2.0.0',
      'updating…',
    ]);
    expect(updateStatusForms({ kind: 'downloading', version: '2.0.0', percent: 42 }, { tick: 1, reducedMotion: true })).toEqual([
      'updating v2.0.0 (42%)',
      'updating v2.0.0',
      'updating…',
    ]);
    expect(updateStatusForms({ kind: 'downloading', version: '2.0.0', percent: undefined }, { tick: 0, reducedMotion: false })).toEqual([
      `${SPINNER_FRAMES[0]} updating v2.0.0`,
      'updating v2.0.0',
      'updating…',
    ]);
    expect(updateStatusForms({ kind: 'installing', version: '2.0.0' }, { tick: 2, reducedMotion: false })).toEqual([
      `${SPINNER_FRAMES[2]} installing v2.0.0`,
      'installing v2.0.0',
      'installing…',
    ]);
    expect(updateStatusForms({ kind: 'ready', version: '2.0.0' }, { tick: 0, reducedMotion: false })).toEqual([
      'v2.0.0 ready · updating when idle',
      'v2.0.0 ready',
      'update ready',
    ]);
  });

  it('creates phase-only screen-reader announcements without percentage churn', () => {
    expect(updateStatusAnnouncement({ kind: 'downloading', version: '2.0.0', percent: 10 })).toEqual({ key: 'downloading:2.0.0', text: 'updating v2.0.0' });
    expect(updateStatusAnnouncement({ kind: 'downloading', version: '2.0.0', percent: 90 })).toEqual({ key: 'downloading:2.0.0', text: 'updating v2.0.0' });
    expect(updateStatusAnnouncement({ kind: 'installing', version: '2.0.0' })).toEqual({ key: 'installing:2.0.0', text: 'installing v2.0.0' });
    expect(updateStatusAnnouncement({ kind: 'ready', version: '2.0.0' })).toEqual({ key: 'ready:2.0.0', text: 'v2.0.0 ready · updating when idle' });
  });
});

describe('footer update indicator rendering', () => {
  it('replaces newline hint with update status across widths and yields to temporary answer hints', () => {
    const update = updateStatusForms({ kind: 'downloading', version: '2.0.0', percent: 42 }, { tick: 0, reducedMotion: true });
    for (let width = 22; width <= 160; width += 1) {
      const line = footerRow({ ...baseFacts, update }, width, DEFAULT_KEY_TABLE);
      expect(line, `width ${width}`).not.toContain('shift+enter: new line');
      expect(update.some((form) => line.includes(form)), `width ${width}: ${line}`).toBe(true);
    }

    const withAnswer = footerRow({ ...baseFacts, update, answer: 'Copied' }, 100, DEFAULT_KEY_TABLE);
    expect(withAnswer).toContain('Copied');
    expect(withAnswer).not.toContain('updating v2.0.0');

    const withPlan = footerRow({ ...baseFacts, plan: 'Grok plan', update }, 80, DEFAULT_KEY_TABLE);
    expect(withPlan).toContain('updating v2.0.0 (42%)');

    const withStatus = footerRow({ ...baseFacts, statusHint: ['esc: stop'], update }, 80, DEFAULT_KEY_TABLE);
    expect(withStatus).toContain('esc: stop');
    expect(withStatus).not.toContain('updating');

    const restored = footerRow({ ...baseFacts, update: undefined }, 100, DEFAULT_KEY_TABLE);
    expect(restored).toContain('shift+enter: new line');
  });

  it('renders update status in Footer when facts is undefined (overlay/unconnected), yielding to hint', () => {
    const update = updateStatusForms({ kind: 'ready', version: '2.0.0' }, { tick: 0, reducedMotion: true });
    const rendered = render(
      <Footer facts={undefined} panelModel={{ name: 'scripted/default' }} hint={undefined} update={update} unconnected={false} width={80} keys={DEFAULT_KEY_TABLE} />,
    );
    expect(rendered.lastFrame()).toContain('scripted/default');
    expect(rendered.lastFrame()).toContain('v2.0.0 ready · updating when idle');
    rendered.unmount();

    const withHint = render(
      <Footer facts={undefined} panelModel={{ name: 'scripted/default' }} hint="Ctrl+D again to exit" update={update} unconnected={false} width={80} keys={DEFAULT_KEY_TABLE} />,
    );
    expect(withHint.lastFrame()).toContain('Ctrl+D again to exit');
    expect(withHint.lastFrame()).not.toContain('ready');
    withHint.unmount();
  });
});

describe('createUpdateStatusTracker', () => {
  it('coalesces concurrent refreshes, manages liveness polling while active, and clears on crash', async () => {
    const { timers, activeIntervals, fireIntervals } = fakeTimers();
    let progress: UpdateProgress | undefined = { phase: 'downloading', version: '2.0.0', downloadedBytes: 10, totalBytes: 100 };
    let pendingListener: ((version: string | undefined) => void) | undefined;
    let reads = 0;

    const tracker = createUpdateStatusTracker({
      readProgress: async () => {
        reads += 1;
        return progress;
      },
      currentVersion: '1.0.0',
      subscribePending: (listener) => {
        pendingListener = listener;
        listener(undefined);
        return () => {
          pendingListener = undefined;
        };
      },
      timers,
      livenessMs: 2000,
    });

    const notifications: Array<ReturnType<typeof tracker.source.current>> = [];
    const unsubscribe = tracker.source.subscribe(() => {
      notifications.push(tracker.source.current());
    });

    expect(activeIntervals()).toBe(0);
    await Promise.all([tracker.refresh(), tracker.refresh()]);
    expect(reads).toBe(2);
    expect(activeIntervals()).toBe(1);
    expect(tracker.source.current()).toEqual({ kind: 'downloading', version: '2.0.0', percent: 10 });

    // Crash simulation: readProgress starts returning undefined (lock lost)
    progress = undefined;
    await fireIntervals();
    expect(tracker.source.current()).toBeUndefined();
    expect(activeIntervals()).toBe(0);

    // Pending handover state
    pendingListener?.('2.0.0');
    expect(tracker.source.current()).toEqual({ kind: 'ready', version: '2.0.0' });
    expect(notifications).toEqual([
      { kind: 'downloading', version: '2.0.0', percent: 10 },
      undefined,
      { kind: 'ready', version: '2.0.0' },
    ]);

    unsubscribe();
    tracker.stop();
    await vi.waitFor(() => expect(pendingListener).toBeUndefined());
  });
});
