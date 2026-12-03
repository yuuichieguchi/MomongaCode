import { stripVTControlCharacters } from 'node:util';
import { systemTiming } from '@momonga/foundation';
import { pollUntil } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import type { ScreenTimers } from '../../src/tui/screen/timers.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { runView } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';
import { manualClock } from './screen-clock.ts';
import { mainPaneOf } from './screen-fakes.ts';
import { freshPlace } from './settings-harness.tsx';
import { turnTimers } from './turn-timers.ts';

const delayedOnClock = (clock: ReturnType<typeof manualClock>): ScreenTimers => {
  const zero = new Set<unknown>();
  return {
    setTimeout: (run, ms) => {
      if (ms === 0) {
        const handle = systemTiming.setTimeout(run, 0);
        zero.add(handle);
        return handle;
      }
      return clock.timers.setTimeout(run, ms);
    },
    clearTimeout: (handle) => {
      if (zero.delete(handle)) systemTiming.clearTimeout(handle);
      else clock.timers.clearTimeout(handle);
    },
  };
};

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const STARTUP = { version: '0.5.0', home: '/tmp' } as const;
const PLAIN_MODIFIERS = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const ALLOW_ONCE = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
const REJECT_ONCE = { optionId: 'o2', name: 'Reject once', kind: 'reject_once' };

const mouse = (kind: 'press' | 'release' | 'move', row: number, col: number, button: 'left' | 'none' = 'left'): TerminalEvent => ({
  type: 'mouse',
  kind,
  button,
  col,
  row,
  ...PLAIN_MODIFIERS,
});

const click = (terminal: { emit(event: TerminalEvent): boolean }, row: number, col: number): void => {
  terminal.emit(mouse('press', row, col));
  terminal.emit(mouse('release', row, col));
};

const plainScreenLines = (app: Instance): string[] => stripVTControlCharacters(app.lastFrame() ?? '').split('\n');

const sidebarLinesIn = (rendered: string): string[] =>
  stripVTControlCharacters(rendered)
    .split('\n')
    .map((line) => line.slice(0, 30));

const sidebarLines = (app: Instance): string[] => sidebarLinesIn(app.lastFrame() ?? '');

const sidebarRowInFrame = (rendered: string, title: string): string => sidebarLinesIn(rendered).find((line) => line.includes(title)) ?? '';

const hitCoords = (app: Instance, snippet: string, offset = 0): { row: number; col: number } => {
  const lines = plainScreenLines(app);
  const index = lines.findIndex((line) => line.includes(snippet));
  if (index < 0) throw new Error(`missing "${snippet}" in screen:\n${lines.join('\n')}`);
  const line = lines[index] ?? '';
  return { row: index + 1, col: displayWidth(line.slice(0, line.indexOf(snippet))) + 1 + offset };
};

const completedConversation = (id: string, createdAt: number, prompt: string, answer: string): FakeConversation => ({
  session: { id, createdAt },
  firstPrompt: prompt,
  runs: [
    {
      id: `r-${id}`,
      frames: [
        frame({ type: 'user.message', text: prompt }),
        frame({ type: 'agent.message.delta', step: 1, itemId: `m-${id}`, text: answer }),
        frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
      ],
    },
  ],
});

const settingsOf = (notify: TuiSettingsPort['initial']['notify'] = 'auto'): TuiSettingsPort => ({
  initial: {
    theme: 'auto',
    notify,
    screenReader: false,
    reducedMotion: false,
    screen: 'fullscreen',
    mouse: true,
    copyOnSelect: true,
    attachFileMentions: true,
    promptSuggestions: true,
    sidebar: true,
  },
  save: async () => undefined,
});

const eventFor = (runId: string, sessionId: string, seq: number, payload: Record<string, unknown>): RunEventFrame => ({
  id: seq,
  event: String(payload['type']),
  data: { runId, sessionId, step: 1, createdAt: seq, id: seq, seq, ...payload } as PublicRunEvent,
});

const sidebarRowFor = (app: Instance, title: string): string => sidebarLines(app).find((line) => line.includes(title)) ?? '';

describe('switching sessions while a run is working', () => {
  it('clicks another session in the sidebar while streaming, runs concurrently in the new session, and updates ● on completion', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('auto') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    // Start run-1 in session-1 (first task).
    await runStarted(backend, app, 'first task');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, { type: 'agent.message.delta', itemId: 'm1', text: 'working A' }));
    await untilFrame(app, (shown) => mainPaneOf(shown, 140).join('\n').includes('working A'));
    await untilFrame(app, (shown) => sidebarLines({ lastFrame: () => shown } as Instance).some((l) => l.includes('first task') && l.includes('●')));

    // Click earlier task in sidebar while session-1 is still running.
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');
    expect(backend.calls).not.toContain('cancel:run-1');

    // Session-1 remains marked with ● in the sidebar while viewing sess-prev.
    await untilFrame(app, () => sidebarRowFor(app, 'first task').includes('●'));

    // Start a concurrent run in sess-prev: both show ● in the sidebar!
    await type(app, 'second task', 'second task');
    app.stdin.write(KEYS.enter);
    await untilOutput(app, 'second task');
    await pollUntil(() => backend.followed.includes('run-2'), { description: 'second run followed', boundMs: 5000 });
    backend.emitFor('run-2', eventFor('run-2', 'sess-prev', 1, { type: 'agent.message.delta', itemId: 'm2', text: 'working B' }));
    await untilFrame(app, () => sidebarRowFor(app, 'first task').includes('●') && sidebarRowFor(app, 'earlier task').includes('●'));

    // Finish background session-1 while staying on sess-prev: ● disappears from first task and bell rings.
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, { type: 'agent.message.delta', itemId: 'm1', text: ' done!' }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 3, { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));

    await untilFrame(app, () => !sidebarRowFor(app, 'first task').includes('●') && sidebarRowFor(app, 'earlier task').includes('●'));
    await pollUntil(() => terminal.bells.length >= 1, { description: 'bell fired for background completion', boundMs: 5000 });

    // Finish run-2, then click back to first task and see its completed answer.
    backend.finishRun('run-2', runView({ id: 'run-2', sessionId: 'sess-prev', status: 'COMPLETED' }));
    await untilFrame(app, () => !sidebarRowFor(app, 'earlier task').includes('●'));
    const firstHit = hitCoords(app, 'first task', 2);
    click(terminal, firstHit.row, firstHit.col);
    await untilFrame(app, 'working A done!');
    app.unmount();
  });

  it('shows ! and notifies without hijacking foreground when a background session requests approval, and restores prompt on return', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('auto'), attentionTerminal: { osc9: true, tmux: false } },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'needs approval task');
    await untilFrame(app, () => sidebarRowFor(app, 'needs approval task').includes('●'));

    // Switch to sess-prev and blur terminal to test OSC9 desktop notification too.
    terminal.emit({ type: 'focus', direction: 'out' });
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');

    // Background session-1 requests tool approval: sidebar flips to !, notification fires, foreground stays clean!
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash ls', rawInput: {} }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, { type: 'tool.permission.requested', approvalId: 'ap-1', callId: 'c1', options: [ALLOW_ONCE, REJECT_ONCE], reason: 'Run shell command' }));
    await untilFrame(app, () => sidebarRowFor(app, 'needs approval task').includes('!'));
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain('Permission requested: Bash ls');
    await pollUntil(() => terminal.notifications.some((n) => n.text.includes('Permission requested: Bash ls')), { description: 'OSC9 notification for background approval', boundMs: 5000 });

    // Return to session-1: approval panel is restored and user can approve it.
    const aHit = hitCoords(app, 'needs approval task', 2);
    click(terminal, aHit.row, aHit.col);
    await untilFrame(app, 'Permission requested: Bash ls');
    app.stdin.write(KEYS.enter);
    await backend.called('approve:ap-1:o1');

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('does not re-notify when leaving a session that is already awaiting approval and restores it upon return', async () => {
    const place = freshPlace();
    const clock = manualClock(1000);
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('auto'), now: clock.now, timers: delayedOnClock(clock) },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'already waiting');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash pwd', rawInput: {} }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, { type: 'tool.permission.requested', approvalId: 'ap-1', callId: 'c1', options: [ALLOW_ONCE, REJECT_ONCE], reason: 'Run pwd' }));
    await untilFrame(app, 'Permission requested: Bash pwd');
    await untilFrame(app, () => sidebarRowFor(app, 'already waiting').includes('!'));

    const bellsBefore = terminal.bells.length;
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');
    await untilFrame(app, () => sidebarRowFor(app, 'already waiting').includes('!'));
    clock.advance(200);
    expect(terminal.bells.length).toBe(bellsBefore);

    const aHit = hitCoords(app, 'already waiting', 2);
    click(terminal, aHit.row, aHit.col);
    await untilFrame(app, 'Permission requested: Bash pwd');
    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('keeps tui.notify=off completely silent on background events', async () => {
    const place = freshPlace();
    const clock = manualClock(1000);
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('off'), attentionTerminal: { osc9: true, tmux: false }, now: clock.now, timers: delayedOnClock(clock) },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'silent bg');
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    await untilFrame(app, () => !sidebarRowFor(app, 'silent bg').includes('●'));
    clock.advance(200);
    expect(terminal.bells).toEqual([]);
    expect(terminal.notifications).toEqual([]);
    app.unmount();
  });

  it('returns to a still-running session and resumes live streaming, and Esc on an idle session does not cancel background runs', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'stream task');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, { type: 'agent.message.delta', itemId: 'm1', text: 'part 1' }));
    await untilFrame(app, 'part 1');

    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');

    // Pressing Esc in idle sess-prev does NOT cancel run-1.
    app.stdin.write(KEYS.escape);
    await type(app, 'x', 'x');
    app.stdin.write(KEYS.backspace);
    expect(backend.calls).not.toContain('cancel:run-1');

    // While away, session-1 emits part 2.
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, { type: 'agent.message.delta', itemId: 'm1', text: ' part 2' }));

    // Return to session-1: sees part 1 + part 2, then receives live part 3!
    const aHit = hitCoords(app, 'stream task', 2);
    click(terminal, aHit.row, aHit.col);
    await untilFrame(app, 'part 1 part 2');

    backend.emitFor('run-1', eventFor('run-1', 'session-1', 3, { type: 'agent.message.delta', itemId: 'm1', text: ' part 3' }));
    await untilFrame(app, 'part 1 part 2 part 3');

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('isolates queued inbox messages per session and keeps ● active through queued successor runs', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'first task');
    await type(app, 'queued follow-up', 'queued follow-up');
    app.stdin.write(KEYS.tab);
    await backend.called('inbox:queue:queued follow-up');
    await untilFrame(app, 'queued  queued follow-up');

    backend.succeed('run-1', runView({ id: 'run-2', sessionId: 'session-1', ordinal: 2, status: 'QUEUED', previousRunId: 'run-1' }));

    // Switch to sess-prev: queued indicator must NOT leak into sess-prev.
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain('queued  queued follow-up');

    // Finish run-1 -> background tracker picks up successor run-2 and keeps ● on first task.
    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    await pollUntil(() => backend.followed.includes('run-2'), { description: 'background watcher follows successor run-2', boundMs: 5000 });
    expect(sidebarRowFor(app, 'first task')).toContain('●');

    // Finish run-2 -> ● disappears.
    backend.finishRun('run-2', runView({ id: 'run-2', sessionId: 'session-1', status: 'COMPLETED' }));
    await untilFrame(app, () => !sidebarRowFor(app, 'first task').includes('●'));
    app.unmount();
  });

  it('opens + New conversation while a run is working without cancelling the running task', async () => {
    const place = freshPlace();
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'New conversation');

    await runStarted(backend, app, 'bg work');
    await untilFrame(app, () => sidebarRowFor(app, 'bg work').includes('●'));

    const newHit = hitCoords(app, '+  New conversation', 2);
    click(terminal, newHit.row, newHit.col);
    await pollUntil(() => backend.opened.length === 2, { description: 'new session opened', boundMs: 5000 });
    await untilFrame(app, () => sidebarRowFor(app, 'bg work').includes('●'));
    expect(backend.calls).not.toContain('cancel:run-1');

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('still refuses session switch while a ! user shell command is running', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const shellGate = Promise.withResolvers<void>();
    const { app, backend, terminal } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        conversations: [prev],
        shell: async (command) => {
          await shellGate.promise;
          return { kind: 'exit', record: { command, exitCode: 0, output: 'ok', include: true } };
        },
      },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await type(app, '!sleep 5', '! sleep 5');
    app.stdin.write(KEYS.enter);
    await backend.called('shell:!:sleep 5');

    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'A run is working. Esc stops it.');
    expect(backend.calls).not.toContain('resume:sess-prev');

    shellGate.resolve();
    app.unmount();
  });

  it('handles rapid switching mid-replay without clobbering the latest target session', async () => {
    const place = freshPlace();
    const longEvents = [
      frame({ type: 'user.message', text: 'big session' }),
      ...Array.from({ length: 650 }, (_, index) => frame({ type: 'usage.updated', inputTokens: index + 1, outputTokens: 1, totalTokens: index + 2 })),
      frame({ type: 'agent.message.delta', step: 1, itemId: 'm-big', text: 'BIG_ANSWER' }),
      frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
    ];
    const big: FakeConversation = {
      session: { id: 'sess-big', createdAt: 2000 },
      firstPrompt: 'big session',
      runs: [{ id: 'r-big', frames: longEvents }],
    };
    const small = completedConversation('sess-small', 1000, 'small session', 'SMALL_ANSWER');
    const { app, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [big, small] },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'small session');

    const bigHit = hitCoords(app, 'big session', 2);
    click(terminal, bigHit.row, bigHit.col);
    await untilFrame(app, 'loading the conversation');

    const smallHit = hitCoords(app, 'small session', 2);
    click(terminal, smallHit.row, smallHit.col);
    await untilFrame(app, 'SMALL_ANSWER');
    await type(app, 'ok', 'ok');
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).toContain('SMALL_ANSWER');
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain('BIG_ANSWER');
    app.unmount();
  });

  it('keeps background runs active in the daemon when /exit leaves the TUI', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal, exited } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'keep running');
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');

    await type(app, '/exit', '/exit');
    app.stdin.write(KEYS.enter);
    await exited;

    expect(backend.calls).not.toContain('cancel:run-1');
    app.unmount();
  });

  it('never shows ● when opening a completed conversation during replay, while showing ● when opening a running conversation', async () => {
    const place = freshPlace();
    const clock = manualClock(1000);
    const replay = turnTimers(clock);
    const doneEvents = [
      frame({ type: 'user.message', text: 'completed task' }),
      ...Array.from({ length: 1197 }, (_, index) => frame({ type: 'usage.updated', inputTokens: index + 1, outputTokens: 1, totalTokens: index + 2 })),
      frame({ type: 'agent.message.delta', step: 1, itemId: 'm-done', text: 'DONE_ANSWER' }),
      frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
    ];
    const doneConv: FakeConversation = {
      session: { id: 'sess-done', createdAt: 2000 },
      firstPrompt: 'completed task',
      runs: [{ id: 'r-done', status: 'COMPLETED', frames: doneEvents }],
    };
    const activeConv: FakeConversation = {
      session: { id: 'sess-active', createdAt: 1000 },
      firstPrompt: 'active task',
      runs: [
        {
          id: 'r-active',
          status: 'RUNNING',
          frames: [frame({ type: 'user.message', text: 'active task' })],
        },
      ],
    };
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [doneConv, activeConv] },
      { startup: STARTUP, tuiSettings: settingsOf('off'), now: clock.now, timers: replay.timers },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'completed task');

    const beforeDoneClick = app.frames.length;
    const doneHit = hitCoords(app, 'completed task', 2);
    click(terminal, doneHit.row, doneHit.col);
    await untilFrame(app, 'loading the conversation');
    const loaded = (): boolean => stripVTControlCharacters(app.lastFrame() ?? '').includes('DONE_ANSWER');
    for (let step = 0; step < 20 && !loaded(); step += 1) {
      await vi.waitFor(() => expect(replay.waiting() > 0 || loaded()).toBe(true));
      replay.turn();
    }
    await untilFrame(app, (rendered) => !rendered.includes('loading the conversation') && rendered.includes('DONE_ANSWER'));

    const sawLoading = app.frames.slice(beforeDoneClick).some((rendered) => rendered.includes('loading the conversation'));
    expect(sawLoading).toBe(true);
    const flashedFrames = app.frames.slice(beforeDoneClick).filter((rendered) => sidebarRowInFrame(rendered, 'completed task').includes('●'));
    expect(flashedFrames).toEqual([]);

    const activeHit = hitCoords(app, 'active task', 2);
    click(terminal, activeHit.row, activeHit.col);
    await untilFrame(app, () => sidebarRowFor(app, 'active task').includes('●'));

    backend.finishRun('r-active', runView({ id: 'r-active', sessionId: 'sess-active', status: 'COMPLETED' }));
    app.unmount();
  });
});
