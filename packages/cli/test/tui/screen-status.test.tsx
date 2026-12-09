import { describe, expect, it } from 'vitest';
import { useState } from 'react';
import { Box, Text } from 'ink';
import { systemTiming } from '@momonga/foundation';
import type { ToolCallingState } from '@momonga/protocol';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import { runView } from '../fake-backend.ts';
import { account, startPlan } from '../fake-plan-gateway.tsx';
import { pollUntil } from '@momonga/testkit';
import { FRAME_BOUND_MS, KEYS, TUI_TEST_TIMEOUT_MS, renderObservable, untilFrame } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';
import { manualClock } from './screen-clock.ts';
import { DEFAULT_KEY_TABLE } from '../../src/tui/keys/table.ts';
import { NO_A11Y } from '../../src/tui/screen/a11y.ts';
import { allocate } from '../../src/tui/screen/layout.ts';
import { createTranscriptStore } from '../../src/tui/screen/store.ts';
import { AgentList } from '../../src/tui/screen/subagents.tsx';
import { useToolView, useToolViewOpening } from '../../src/tui/screen/tool-view.ts';
import { DAEMON_STOPPING_TEXT, SPINNER_FRAMES } from '../../src/tui/screen/waiting-row.tsx';
import { foldEvent, toolOf } from '../../src/tui/transcript.ts';
import { fakeScreenTerminal } from './screen-fakes.ts';
import { SESSION } from '../fake-backend.ts';

const linesOf = (text: string | undefined): string[] => (text ?? '').split('\n');

const CTRL_O = '\u000f';

const keyX: TerminalEvent = { type: 'key', text: 'x', ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };

const working = async (size = { columns: 70, rows: 14 }) => {
  const clock = manualClock(10_000);
  const started = await start({}, { now: clock.now, timers: clock.timers }, size);
  await untilFrame(started.app, '◇ manual');
  await runStarted(started.backend, started.app, 'go');
  await untilFrame(started.app, 'esc to cancel');
  return { ...started, clock };
};

describe('the waiting row in the screen (6.1)', () => {
  const flushRender = (): Promise<void> => new Promise((resolve) => systemTiming.setTimeout(resolve, 0));

  it('shows each phase with its seconds, advances with the one timer and leaves when the run ends', async () => {
    const { app, backend, clock } = await working();
    expect(linesOf(app.lastFrame()).find((line) => line.startsWith('⠋ waiting for the model'))).toBe('⠋ waiting for the model 0s · esc to cancel');
    clock.advance(2100);
    await untilFrame(app, '⠙ waiting for the model 2s · esc to cancel');
    backend.emit(frame({ type: 'model.requested', attempt: 0, digest: 'd', createdAt: 12_000 }));
    await flushRender();
    expect(app.lastFrame()).toContain('waiting for the model 2s · esc to cancel');
    expect(app.lastFrame()).not.toContain('waiting for the model 0s');
    clock.advance(1000);
    await untilFrame(app, 'waiting for the model 3s · esc to cancel');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'hello', createdAt: 13_000 }));
    clock.advance(100);
    await untilFrame(app, 'responding 0s · esc to cancel');
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash ls', rawInput: {}, createdAt: 13_100 }));
    clock.advance(5000);
    await untilFrame(app, 'running Bash ls 5s · esc to cancel');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    const idle = await untilFrame(app, (shown) => !shown.includes('to cancel'));
    expect(idle).toContain('hello');
    await pollUntil(() => clock.pending() === 0, { description: 'every timer of the run ends once the run has ended', boundMs: FRAME_BOUND_MS });
    expect(clock.pending()).toBe(0);
    app.unmount();
  });

  it('keeps one blank row above the chips row while busy and while idle', async () => {
    const { app, backend } = await working({ columns: 80, rows: 20 });
    const busyLines = linesOf(app.lastFrame());
    const waitingIdx = busyLines.findIndex((line) => line.startsWith('⠋ waiting for the model'));
    expect(waitingIdx).toBeGreaterThanOrEqual(0);
    expect(busyLines[waitingIdx + 1]?.trim()).toBe('');
    expect(busyLines[waitingIdx + 2]).toMatch(/^ ▭ /);
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    const idleLines = linesOf(await untilFrame(app, (shown) => !shown.includes('to cancel')));
    const chipIdx = idleLines.findIndex((line) => /^ ▭ /.test(line));
    expect(chipIdx).toBeGreaterThan(0);
    expect(idleLines[chipIdx - 1]?.trim()).toBe('');
    expect(idleLines[chipIdx + 1]).toMatch(/^╭─+╮$/);
    app.unmount();
  });

  it('is hidden while an approval is open and names the reconnect as a phase', async () => {
    const { app, backend, clock } = await working({ columns: 80, rows: 20 });
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash ls', rawInput: { command: 'ls' } }));
    backend.emit(frame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }], reason: 'ask', shown: { title: 'approval', input: {} } }));
    const asked = await untilFrame(app, 'Permission requested: Bash ls');
    expect(asked).not.toMatch(/\ds · esc to cancel/);
    backend.emit(frame({ type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1' }));
    await untilFrame(app, /running Bash ls \d+s · esc to cancel/);
    backend.following().onReconnecting?.(1);
    clock.advance(100);
    await untilFrame(app, 'reconnecting to the daemon 0s · esc to cancel');
    backend.emit(frame({ type: 'tool.started', callId: 'c1', idemKey: 'k' }));
    await untilFrame(app, /running Bash ls \d+s · esc to cancel/);
    app.unmount();
  });

  it('keeps running tool across WAITING_HUMAN -> QUEUED and resets elapsed timer to 0s on tool.started', async () => {
    const { app, backend, clock } = await working({ columns: 80, rows: 20 });
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'sleep 15', rawInput: { command: 'sleep 15' }, createdAt: 10_000 }));
    backend.emit(frame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }], reason: 'ask', shown: { title: 'approval', input: {} } }));
    await untilFrame(app, 'Permission requested: sleep 15');
    clock.advance(11_000);
    backend.emit(frame({ type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1', createdAt: 21_000 }));
    backend.emit(frame({ type: 'run.status', from: 'WAITING_HUMAN', to: 'QUEUED', createdAt: 21_000 }));
    const queued = await untilFrame(app, 'running sleep 15 11s · esc to cancel');
    expect(queued).not.toContain('waiting for the model');
    clock.advance(20_000);
    await untilFrame(app, 'running sleep 15 31s · esc to cancel');
    backend.emit(frame({ type: 'tool.started', callId: 'c1', idemKey: 'k', createdAt: 41_000 }));
    const started = await untilFrame(app, 'running sleep 15 0s · esc to cancel');
    expect(started).not.toContain('waiting for the model');
    expect(started).toContain('⠋ sleep 15 · 0s');
    expect(started).not.toContain('31s');
    clock.advance(3000);
    const ticked = await untilFrame(app, '⠸ sleep 15 · 3s');
    expect(ticked).toContain('running sleep 15 3s · esc to cancel');
    app.unmount();
  });

  it('shows waiting for the model while startRun is pending and keeps it across retry QUEUED -> RUNNING without a second model.requested', async () => {
    const clock = manualClock(10_000);
    const started = await start({}, { now: clock.now, timers: clock.timers }, { columns: 90, rows: 20 });
    const startGate = Promise.withResolvers<void>();
    const origStartRun = started.backend.startRun.bind(started.backend);
    started.backend.startRun = async (...args) => {
      await startGate.promise;
      return origStartRun(...args);
    };
    await untilFrame(started.app, '◇ manual');
    await type(started.app, 'hi', 'hi');
    started.app.stdin.write(KEYS.enter);
    await untilFrame(started.app, 'waiting for the model 0s · esc to cancel');
    startGate.resolve();
    await pollUntil(() => started.backend.followed.length === 1, { description: 'run is followed after startRun resolves', boundMs: FRAME_BOUND_MS });

    started.backend.emit(frame({ type: 'attempt.failed', attempt: 1, code: 'provider_unavailable', retryAt: 20_000, limit: 20, createdAt: 11_000 }));
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'QUEUED', createdAt: 11_000 }));
    await untilFrame(started.app, 'Waiting to reach the provider (attempt 1 of 20)');

    started.backend.emit(frame({ type: 'run.status', from: 'QUEUED', to: 'RUNNING', createdAt: 20_000 }));
    await untilFrame(started.app, 'waiting for the model');
    started.app.unmount();
  });

  it('keeps waiting for the model visible after MCP failure notices and async hook completion until thinking arrives', async () => {
    const { app, backend, clock } = await working({ columns: 100, rows: 20 });
    backend.emit(frame({ type: 'run.status', from: 'QUEUED', to: 'RUNNING', createdAt: 10_100 }));
    backend.emit(frame({ type: 'notice', level: 'warning', message: 'Tool source "mcp__calyx-ipc" failed to list tools: headersHelper of MCP server "calyx-ipc" exited with code 1.', createdAt: 10_120 }));
    backend.emit(frame({ type: 'notice', level: 'warning', message: 'Tool source "mcp__calyx-mcp" failed to list tools: headersHelper of MCP server "calyx-mcp" exited with code 1.', createdAt: 10_140 }));
    backend.emit(frame({ type: 'model.requested', attempt: 0, digest: 'd', createdAt: 10_200 }));
    backend.emit(frame({ type: 'hook.completed', hookEvent: 'UserPromptSubmit', command: 'async-hook', mode: 'async', outcome: 'success', exitCode: 0, durationMs: 5, createdAt: 10_300 }));
    clock.advance(2200);
    const waiting = await untilFrame(app, (shown) => shown.includes('mcp__calyx-mcp') && shown.includes('waiting for the model 2s · esc to cancel'));
    expect(waiting).toContain('mcp__calyx-ipc');
    backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'hmm', createdAt: 12_200 }));
    await untilFrame(app, 'thinking 0s · esc to cancel');
    app.unmount();
  });

  it('advances thinking seconds and spinner while thought deltas stream faster than the spinner interval', async () => {
    const { app, backend, clock } = await working();
    backend.emit(frame({ type: 'model.requested', attempt: 0, digest: 'd', createdAt: 10_000 }));
    clock.advance(1500);
    await untilFrame(app, 'waiting for the model 1s · esc to cancel');

    backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'start', createdAt: 11_500 }));
    await untilFrame(app, 'thinking 0s · esc to cancel');

    for (let step = 1; step <= 50; step += 1) {
      clock.advance(50);
      backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: ' chunk', createdAt: 11_500 + step * 50 }));
      await flushRender();
    }

    expect(app.lastFrame()).toContain('thinking 2s · esc to cancel');
    const glyphs = new Set<string>();
    const prefix = new RegExp(`^([${SPINNER_FRAMES.join('')}]) thinking \\d+s · esc to cancel$`);
    for (const shown of app.frames) {
      for (const line of shown.split('\n')) {
        const match = prefix.exec(line.trim());
        if (match?.[1] !== undefined) glyphs.add(match[1]);
      }
    }
    expect(glyphs.size).toBeGreaterThan(1);
    expect(app.frames.some((shown) => shown.includes('thinking 1s · esc to cancel'))).toBe(true);
    app.unmount();
  });

  it('advances responding seconds during delta bursts and thinking seconds under reduced motion', async () => {
    const { app, backend, clock } = await working();
    backend.emit(frame({ type: 'model.requested', attempt: 0, digest: 'd', createdAt: 10_000 }));
    clock.advance(500);
    await flushRender();
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'hello', createdAt: 10_500 }));
    await untilFrame(app, 'responding 0s · esc to cancel');

    for (let step = 1; step <= 30; step += 1) {
      clock.advance(50);
      backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: '!', createdAt: 10_500 + step * 50 }));
      await flushRender();
    }
    expect(app.lastFrame()).toContain('responding 1s · esc to cancel');
    app.unmount();

    const reducedClock = manualClock(20_000);
    const reduced = await start(
      {},
      {
        now: reducedClock.now,
        timers: reducedClock.timers,
        tuiSettings: {
          initial: { theme: 'auto', notify: 'off', screenReader: false, reducedMotion: true, screen: 'fullscreen', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true, sidebar: true },
          save: async () => undefined,
        },
      },
      { columns: 70, rows: 14 },
    );
    await untilFrame(reduced.app, '◇ manual');
    await runStarted(reduced.backend, reduced.app, 'go');
    await untilFrame(reduced.app, 'esc to cancel');
    reduced.backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'idea', createdAt: 20_000 }));
    await untilFrame(reduced.app, 'thinking 0s · esc to cancel');

    for (let step = 1; step <= 11; step += 1) {
      reducedClock.advance(200);
      reduced.backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: '.', createdAt: 20_000 + step * 200 }));
      await flushRender();
    }
    expect(reduced.app.lastFrame()).toContain('thinking 2s · esc to cancel');
    reduced.app.unmount();
  });

  it('advances thinking seconds with real OS timers while thought deltas stream every 40ms', async () => {
    const started = await start({}, { now: Date.now, timers: systemTiming }, { columns: 70, rows: 14 });
    await untilFrame(started.app, '◇ manual');
    await runStarted(started.backend, started.app, 'go');
    await untilFrame(started.app, 'esc to cancel');
    const startedAt = Date.now();
    started.backend.emit(frame({ type: 'model.requested', attempt: 0, digest: 'd', createdAt: startedAt }));
    started.backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'first', createdAt: startedAt }));
    await untilFrame(started.app, 'thinking 0s · esc to cancel');

    let stopped = false;
    let handle: unknown;
    const pushDelta = (): void => {
      if (stopped) return;
      started.backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'x', createdAt: Date.now() }));
      handle = systemTiming.setTimeout(pushDelta, 40);
    };
    handle = systemTiming.setTimeout(pushDelta, 40);
    try {
      await untilFrame(started.app, /thinking [12]s · esc to cancel/);
    } finally {
      stopped = true;
      systemTiming.clearTimeout(handle);
      started.app.unmount();
    }
  }, TUI_TEST_TIMEOUT_MS);

  it('keeps waiting for the model monotonic across queued -> model.requested with real OS timers', async () => {
    const started = await start({}, { now: Date.now, timers: systemTiming }, { columns: 70, rows: 14 });
    try {
      await untilFrame(started.app, '◇ manual');
      await runStarted(started.backend, started.app, 'go');
      await untilFrame(started.app, 'waiting for the model 1s · esc to cancel');
      const seenIndex = started.app.frames.findIndex((shown) => shown.includes('waiting for the model 1s · esc to cancel'));
      expect(seenIndex).toBeGreaterThanOrEqual(0);
      started.backend.emit(frame({ type: 'run.status', from: 'QUEUED', to: 'RUNNING', createdAt: Date.now() }));
      started.backend.emit(frame({ type: 'model.requested', attempt: 0, digest: 'd', createdAt: Date.now() }));
      await untilFrame(started.app, 'waiting for the model 2s · esc to cancel');
      const framesAfterOneSecond = started.app.frames.slice(seenIndex);
      expect(framesAfterOneSecond.some((shown) => shown.includes('waiting for the model 0s · esc to cancel'))).toBe(false);
    } finally {
      started.app.unmount();
    }
  }, TUI_TEST_TIMEOUT_MS);

  it('keeps AgentList and useToolView timers advancing when parent re-renders pass fresh now callbacks', async () => {
    const clock = manualClock(1000);
    const store = createTranscriptStore();
    foldEvent(store, {
      id: 1,
      seq: 1,
      runId: 'run-1',
      sessionId: 'session-1',
      step: 1,
      type: 'tool.call',
      callId: 'c1',
      providerCallId: 'p1',
      name: 'Bash',
      kind: 'execute',
      title: 'Bash sleep 5',
      rawInput: {},
      createdAt: 1000,
    });
    foldEvent(store, {
      id: 2,
      seq: 2,
      runId: 'run-1',
      sessionId: 'session-1',
      step: 1,
      type: 'tool.started',
      callId: 'c1',
      idemKey: 'k1',
      createdAt: 1000,
    });
    const terminal = fakeScreenTerminal({ columns: 80, rows: 14 });
    let bump = (): void => undefined;
    function Harness() {
      const [renders, setRenders] = useState(0);
      const opening = useToolViewOpening();
      bump = () => setRenders((count) => count + 1);
      const freshNow = () => clock.now();
      useToolView({
        store,
        terminal,
        now: freshNow,
        timers: clock.timers,
        keys: DEFAULT_KEY_TABLE,
        a11y: NO_A11Y,
        frame: { width: 80, rows: 10, border: false },
        yielded: false,
        window: undefined,
        opening,
        allocation: allocate(14, { header: 0, waiting: 0, inputRows: 1, invitation: 0, menu: 0, subagents: 0, footerSecond: 0, suggestionHint: 0, lines: 0, panel: undefined, chips: 0, spacer: 0 }),
        paneRows: 0,
        readStoredResult: async () => ({ text: '', offset: 0, next: null, totalBytes: 0 }),
        reportError: () => undefined,
      });
      return (
        <Box flexDirection="column">
          <Text>{`render:${renders}`}</Text>
          <AgentList
            subagents={[{ runId: 'r1', agent: 'worker', title: 'Read /a', startedAt: 1000, awaitingApproval: false }]}
            shown={undefined}
            focus={undefined}
            keys={DEFAULT_KEY_TABLE}
            screenReader={false}
            columns={60}
            rows={4}
            now={freshNow}
            timers={clock.timers}
            hovered={undefined}
          />
        </Box>
      );
    }

    const app = renderObservable(<Harness />);
    await untilFrame(app, 'worker · Read /a · 0s');

    for (let step = 1; step <= 8; step += 1) {
      clock.advance(300);
      bump();
      await untilFrame(app, `render:${step}`);
    }
    await flushRender();

    expect(app.lastFrame()).toContain('worker · Read /a · 2s');
    expect(toolOf(store, 'c1')?.shownAt).toBe(3000);
    app.unmount();
  });
});

describe('a daemon stop under an open run (real-use-30)', () => {
  it('says that the daemon is stopping, and the reconnect follows as its phase', async () => {
    const { app, backend, clock } = await working({ columns: 90, rows: 20 });
    backend.following().onDaemonStopping();
    const said = await untilFrame(app, DAEMON_STOPPING_TEXT);
    expect(said.split(DAEMON_STOPPING_TEXT)).toHaveLength(2);
    backend.following().onReconnecting(0);
    clock.advance(100);
    await untilFrame(app, 'reconnecting to the daemon 0s · esc to cancel');
    app.unmount();
  });
});

describe('the measuring row ends with its cause (6.2)', () => {
  const probing: ToolCallingState = { state: 'probing', message: 'target primary is being measured', retryAfterSeconds: 5, measuring: { fields: ['toolCalling'], step: null, elapsedSeconds: 0, declaration: 'declare toolCalling for the model in its settings' } };
  const unavailable: ToolCallingState = { state: 'unavailable', status: 503, type: 'server_error', code: 'target_probe_failed', message: 'measuring this model failed: no answer' };

  it('is a row while the model is measured, not an entry, and becomes one warning with the cause and the remedy', async () => {
    const clock = manualClock(1000);
    const toolCalling: Record<string, ToolCallingState> = { [SESSION.model]: probing };
    const { app, backend } = await start({ toolCalling }, { now: clock.now, timers: clock.timers }, { columns: 90, rows: 14 });
    const measuring = linesOf(await untilFrame(app, 'measuring toolCalling'));
    await pollUntil(() => clock.pending() === 2, { description: 'measuring and spinner timers are scheduled', boundMs: FRAME_BOUND_MS });
    expect(measuring[5]).toMatch(/^⠋ measuring toolCalling of this model, starting 0s · to skip it, declare toolCalling/);
    expect(measuring[6]?.trim()).toBe('');
    expect(measuring[7]).toMatch(/^ ▭ /);
    expect(measuring.join('\n')).not.toContain('target primary is being measured');
    clock.advance(5000);
    await untilFrame(app, 'starting 5s');
    toolCalling[SESSION.model] = unavailable;
    clock.advance(5000);
    const ended = await untilFrame(app, 'measuring this model failed: no answer');
    expect(ended).toContain('Choose a model with /model');
    expect(ended).not.toContain('once per model and OS build');
    expect(clock.pending()).toBe(0);
    expect(backend.started).toEqual([]);
    app.unmount();
  });

  it('keeps one measuring timer across a session change and stops it when the screen closes', async () => {
    const clock = manualClock(1000);
    const toolCalling: Record<string, ToolCallingState> = { [SESSION.model]: probing };
    const { app } = await start({ toolCalling }, { now: clock.now, timers: clock.timers }, { columns: 90, rows: 14 });
    await untilFrame(app, 'measuring toolCalling');
    await pollUntil(() => clock.pending() === 2, { description: 'measuring and spinner timers are scheduled', boundMs: FRAME_BOUND_MS });
    const pending = clock.pending();
    await type(app, '/clear', '/clear');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (shown) => shown.includes('measuring toolCalling') && !shown.includes('/clear'));
    expect(clock.pending()).toBe(pending);
    app.unmount();
    expect(clock.pending()).toBe(0);
  });

  it('disappears without a word when the model is ready', async () => {
    const clock = manualClock(1000);
    const toolCalling: Record<string, ToolCallingState> = { [SESSION.model]: probing };
    const { app } = await start({ toolCalling }, { now: clock.now, timers: clock.timers }, { columns: 90, rows: 14 });
    await untilFrame(app, 'measuring toolCalling');
    await pollUntil(() => clock.pending() === 2, { description: 'measuring and spinner timers are scheduled', boundMs: FRAME_BOUND_MS });
    toolCalling[SESSION.model] = 'native';
    clock.advance(5000);
    const ready = await untilFrame(app, (shown) => !shown.includes('measuring') && shown.includes('context: 0%'));
    expect(ready).not.toContain('failed');
    app.unmount();
  });
});

describe('the thinking display in the screen (6.3)', () => {
  it('streams the thought under its header, folds it to one line and reopens it with ctrl+o', async () => {
    const { app, backend } = await working({ columns: 70, rows: 20 });
    backend.emit(frame({ type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'first idea\nsecond idea', createdAt: 20_000 }));
    const open = await untilFrame(app, 'second idea');
    expect(open).toContain('Thinking');
    expect(open).toMatch(/thinking \d+s · esc to cancel/);
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'the answer', createdAt: 32_000 }));
    const folded = await untilFrame(app, 'Thought for 12s');
    expect(folded).not.toContain('first idea');
    expect(folded).toContain('the answer');
    app.stdin.write(CTRL_O);
    const reopened = linesOf(await untilFrame(app, 'first idea'));
    const header = reopened.findIndex((line) => line.startsWith('Thought for 12s'));
    expect(reopened.slice(header, header + 3).map((line) => line.replace(/ *[│█]$/, ''))).toEqual(['Thought for 12s', 'first idea', 'second idea']);
    app.stdin.write(CTRL_O);
    await untilFrame(app, (shown) => !shown.includes('first idea') && shown.includes('Thought for 12s'));
    app.unmount();
  });
});

describe('a state that ends is not an entry (6.5)', () => {
  it('says the new permission mode in the footer until the next key and writes no entry', async () => {
    const { app, terminal } = await start({}, {}, { columns: 90, rows: 14 });
    await untilFrame(app, '◇ manual');
    await type(app, '/mode plan', '/mode plan');
    app.stdin.write(KEYS.enter);
    const said = linesOf(await untilFrame(app, 'plan: read-only tools'));
    expect(said[13]).toMatch(/^tokens: 0 · context: 0% +plan: read-only tools, the agent proposes a plan *$/);
    expect(said[11]).toMatch(/^│ \+  ◇ plan +scripted-model   ↑  │$/);
    expect(said.slice(0, 6).join('\n')).not.toContain('plan');
    terminal.emit(keyX);
    const after = linesOf(await untilFrame(app, 'new line'));
    expect(after[13]).toMatch(/^tokens: 0 · context: 0% +ctrl\+j: new line *$/);
    expect(after[11]).toMatch(/^│ \+  ◇ plan +scripted-model   ↑  │$/);
    app.unmount();
  });
});

describe('the start screen without a model (6.4)', () => {
  it('says that no model is connected on its model line and keeps the footer wording', async () => {
    const { app } = await startPlan({ models: [], accounts: [account({ state: 'needs_sign_in', active: false, pinnedBy: [] })] }, { startup: { version: '1.2.3', home: '/home/none' } }, { columns: 100, rows: 18, screen: 'scrollback' });
    const screen = await untilFrame(app, 'model: not connected  (use /login)');
    expect(screen).toContain('MomongaCode v1.2.3');
    expect(screen).toContain('no model connected · /login');
    expect(screen).not.toContain('mode:');
    app.unmount();
  });
});
