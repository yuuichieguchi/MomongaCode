import { stripVTControlCharacters } from 'node:util';
import { systemTiming } from '@momonga/foundation';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../src/tui/app.tsx';
import type { InitialSessions } from '../../src/tui/app.tsx';
import type { SessionSummary } from '../../src/tui/session-list.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import { fakeBackend } from '../fake-backend.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { TUI_TEST_TIMEOUT_MS, renderObservable, settleAtOnce, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { fakeScreenTerminal } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const SIDEBAR_SETTINGS: TuiSettingsPort = {
  initial: {
    theme: 'auto',
    notify: 'off',
    screenReader: false,
    reducedMotion: true,
    screen: 'fullscreen',
    mouse: true,
    copyOnSelect: true,
    attachFileMentions: true,
    promptSuggestions: true,
    sidebar: true,
  },
  save: async () => undefined,
};

const STARTUP = { version: '1.2.3', home: '/tmp' } as const;
const SCREEN = { columns: 120, rows: 35, screen: 'fullscreen' } as const;
const PLAIN_MODIFIERS = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };

const click = (terminal: { emit(event: TerminalEvent): boolean }, row: number, col: number): void => {
  terminal.emit({ type: 'mouse', kind: 'press', button: 'left', row, col, ...PLAIN_MODIFIERS });
  terminal.emit({ type: 'mouse', kind: 'release', button: 'left', row, col, ...PLAIN_MODIFIERS });
};

const hitCoords = (app: Instance, snippet: string): { row: number; col: number } => {
  const lines = stripVTControlCharacters(app.lastFrame() ?? '').split('\n');
  const index = lines.findIndex((line) => line.includes(snippet));
  if (index < 0) throw new Error(`missing "${snippet}" in:\n${lines.join('\n')}`);
  const line = lines[index] ?? '';
  return { row: index + 1, col: displayWidth(line.slice(0, line.indexOf(snippet))) + 1 };
};

const PRIOR_SESSIONS: readonly SessionSummary[] = [
  { id: 'sess-alpha', createdAt: 2000, runs: 1, firstPrompt: 'fix sidebar delay' },
  { id: 'sess-beta', createdAt: 1000, runs: 1, firstPrompt: 'write unit tests' },
];

const gate = () => {
  const held = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  return { held: held.promise, entered: entered.promise, enter: () => entered.resolve(), release: () => held.resolve() };
};

describe('sidebar sessions startup optimization', () => {
  it('renders already-resolved initialSessions on the very first frame while boot and openSession are held', async () => {
    const bootGate = gate();
    const openGate = gate();
    const base = fakeBackend();
    const backend = {
      ...base,
      boot: async () => {
        bootGate.enter();
        await bootGate.held;
        return base.boot();
      },
      openSession: async (...args: Parameters<typeof base.openSession>) => {
        openGate.enter();
        await openGate.held;
        return base.openSession(...args);
      },
    };
    const initialSessions: InitialSessions = {
      current: () => PRIOR_SESSIONS,
      promise: Promise.resolve(PRIOR_SESSIONS),
    };
    const terminal = fakeScreenTerminal(SCREEN);
    const app = renderObservable(
      <App
        backend={backend}
        terminal={terminal}
        initialMode={undefined}
        initialSessions={initialSessions}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={STARTUP}
        tuiSettings={SIDEBAR_SETTINGS}
        onExit={() => undefined}
      />,
    );

    await bootGate.entered;
    const first = app.frames.find((shown) => shown.trim() !== '') ?? '';
    expect(first).toBe(app.frames[0]);
    expect(first).toContain('fix sidebar delay');
    expect(first).toContain('write unit tests');

    bootGate.release();
    await openGate.entered;
    expect(app.lastFrame() ?? '').toContain('fix sidebar delay');

    openGate.release();
    await untilFrame(app, '◇ manual');
    app.unmount();
  });

  it('displays in-flight initialSessions as soon as its promise resolves while openSession is still held', async () => {
    const openGate = gate();
    const pendingSessions = Promise.withResolvers<readonly SessionSummary[] | undefined>();
    const base = fakeBackend();
    const backend = {
      ...base,
      openSession: async (...args: Parameters<typeof base.openSession>) => {
        openGate.enter();
        await openGate.held;
        return base.openSession(...args);
      },
    };
    let resolved: readonly SessionSummary[] | undefined;
    const initialSessions: InitialSessions = {
      current: () => resolved,
      promise: pendingSessions.promise.then((listed) => {
        resolved = listed;
        return listed;
      }),
    };
    const terminal = fakeScreenTerminal(SCREEN);
    const app = renderObservable(
      <App
        backend={backend}
        terminal={terminal}
        initialMode={undefined}
        initialSessions={initialSessions}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={STARTUP}
        tuiSettings={SIDEBAR_SETTINGS}
        onExit={() => undefined}
      />,
    );

    await openGate.entered;
    expect(app.lastFrame() ?? '').not.toContain('fix sidebar delay');

    pendingSessions.resolve(PRIOR_SESSIONS);
    await untilFrame(app, 'fix sidebar delay');
    expect(app.lastFrame() ?? '').toContain('write unit tests');

    openGate.release();
    await untilFrame(app, '◇ manual');
    app.unmount();
  });

  it('fetches backend.sessions() immediately after boot() resolves when initialSessions is not provided', async () => {
    const openGate = gate();
    const conversation: FakeConversation = {
      session: { id: 'sess-alpha', createdAt: 2000 },
      firstPrompt: 'fix sidebar delay',
      runs: [{ id: 'run-alpha', frames: [frame({ type: 'user.message', text: 'fix sidebar delay' }), frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' })] }],
    };
    const base = fakeBackend({ conversations: [conversation] });
    const backend = {
      ...base,
      openSession: async (...args: Parameters<typeof base.openSession>) => {
        openGate.enter();
        await openGate.held;
        return base.openSession(...args);
      },
    };
    const terminal = fakeScreenTerminal(SCREEN);
    const app = renderObservable(
      <App
        backend={backend}
        terminal={terminal}
        initialMode={undefined}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={STARTUP}
        tuiSettings={SIDEBAR_SETTINGS}
        onExit={() => undefined}
      />,
    );

    await openGate.entered;
    await untilFrame(app, 'fix sidebar delay');

    openGate.release();
    await untilFrame(app, '◇ manual');
    app.unmount();
  });

  it('ignores sidebar session clicks while phase is starting or trust', async () => {
    const openGate = gate();
    const locateCalls: string[] = [];
    const resumeCalls: string[] = [];
    const baseStarting = fakeBackend();
    const startingBackend = {
      ...baseStarting,
      openSession: async (...args: Parameters<typeof baseStarting.openSession>) => {
        openGate.enter();
        await openGate.held;
        return baseStarting.openSession(...args);
      },
      locateSession: async (id: string) => {
        locateCalls.push(id);
        return baseStarting.locateSession(id);
      },
      resumeSession: async (...args: Parameters<typeof baseStarting.resumeSession>) => {
        resumeCalls.push(args[0]);
        return baseStarting.resumeSession(...args);
      },
    };
    const startingTerminal = fakeScreenTerminal(SCREEN);
    const startingApp = renderObservable(
      <App
        backend={startingBackend}
        terminal={startingTerminal}
        initialMode={undefined}
        initialSessions={{ current: () => PRIOR_SESSIONS, promise: Promise.resolve(PRIOR_SESSIONS) }}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={STARTUP}
        tuiSettings={SIDEBAR_SETTINGS}
        onExit={() => undefined}
      />,
    );

    await openGate.entered;
    const hitStarting = hitCoords(startingApp, 'fix sidebar delay');
    click(startingTerminal, hitStarting.row, hitStarting.col);
    await Promise.resolve();
    expect(locateCalls).toEqual([]);
    expect(resumeCalls).toEqual([]);
    openGate.release();
    await untilFrame(startingApp, '◇ manual');
    startingApp.unmount();

    const baseTrust = fakeBackend({ trust: { path: '/work/project', decision: null } });
    const trustBackend = {
      ...baseTrust,
      locateSession: async (id: string) => {
        locateCalls.push(id);
        return baseTrust.locateSession(id);
      },
      resumeSession: async (...args: Parameters<typeof baseTrust.resumeSession>) => {
        resumeCalls.push(args[0]);
        return baseTrust.resumeSession(...args);
      },
    };
    const trustTerminal = fakeScreenTerminal(SCREEN);
    const trustApp = renderObservable(
      <App
        backend={trustBackend}
        terminal={trustTerminal}
        initialMode={undefined}
        initialSessions={{ current: () => PRIOR_SESSIONS, promise: Promise.resolve(PRIOR_SESSIONS) }}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={STARTUP}
        tuiSettings={SIDEBAR_SETTINGS}
        onExit={() => undefined}
      />,
    );

    await untilFrame(trustApp, 'Do you trust the files in /work/project?');
    const hitTrust = hitCoords(trustApp, 'fix sidebar delay');
    click(trustTerminal, hitTrust.row, hitTrust.col);
    await Promise.resolve();
    expect(locateCalls).toEqual([]);
    expect(resumeCalls).toEqual([]);
    trustApp.unmount();
  });

  it('does not background-watch an active reopened session before showSession adopts it', async () => {
    const resumeGate = gate();
    const followedRuns: string[] = [];
    const activeConversation: FakeConversation = {
      session: { id: 'sess-active', createdAt: 3000 },
      firstPrompt: 'running task',
      runs: [
        {
          id: 'run-active',
          status: 'RUNNING',
          frames: [frame({ type: 'user.message', text: 'running task' }), frame({ type: 'run.status', from: 'QUEUED', to: 'RUNNING' })],
        },
      ],
    };
    const activeSummaries: readonly SessionSummary[] = [
      { id: 'sess-active', createdAt: 3000, runs: 1, firstPrompt: 'running task', activeRunId: 'run-active', activity: 'running', activeRunLastSeq: 2 },
      ...PRIOR_SESSIONS,
    ];
    const base = fakeBackend({ conversations: [activeConversation] });
    const backend = {
      ...base,
      resumeSession: async (...args: Parameters<typeof base.resumeSession>) => {
        resumeGate.enter();
        await resumeGate.held;
        return base.resumeSession(...args);
      },
      follow: (runId: string, handlers: Parameters<typeof base.follow>[1], signal?: AbortSignal, options?: Parameters<typeof base.follow>[3]) => {
        followedRuns.push(runId);
        return base.follow(runId, handlers, signal, options);
      },
    };
    const terminal = fakeScreenTerminal(SCREEN);
    const app = renderObservable(
      <App
        backend={backend}
        terminal={terminal}
        initialMode={undefined}
        reopen={{ kind: 'id', id: 'sess-active' }}
        initialSessions={{ current: () => activeSummaries, promise: Promise.resolve(activeSummaries) }}
        now={Date.now}
        timers={settleAtOnce(systemTiming)}
        startup={STARTUP}
        tuiSettings={SIDEBAR_SETTINGS}
        onExit={() => undefined}
      />,
    );

    await resumeGate.entered;
    expect(followedRuns).toEqual([]);

    resumeGate.release();
    await vi.waitFor(() => expect(followedRuns).toEqual(['run-active']));
    await untilFrame(app, '◇ manual');
    expect(followedRuns).toEqual(['run-active']);
    app.unmount();
  });
});
