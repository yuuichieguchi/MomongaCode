import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { ASK_USER_QUESTION_TOOL_NAME, USER_QUESTION_SERVER, userQuestionSchemaOf } from '@momonga/protocol';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import { runView } from '../fake-backend.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, settleAtOnce, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';
import { manualClock } from './screen-clock.ts';
import { freshPlace } from './settings-harness.tsx';
import { turnTimers } from './turn-timers.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const STARTUP = { version: '0.5.0', home: '/tmp' } as const;
const PLAIN_MODIFIERS = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };

const eventFor = (runId: string, sessionId: string, seq: number, payload: Record<string, unknown>): RunEventFrame => ({
  id: seq,
  event: String(payload['type']),
  data: { runId, sessionId, step: 1, createdAt: seq, id: seq, seq, ...payload } as PublicRunEvent,
});

const plainScreenLines = (app: Instance): string[] => stripVTControlCharacters(app.lastFrame() ?? '').split('\n');

const sidebarRowFor = (app: Instance, title: string): string =>
  plainScreenLines(app)
    .map((line) => line.slice(0, 30))
    .find((line) => line.includes(title)) ?? '';

const hitCoords = (app: Instance, snippet: string, offset = 0): { row: number; col: number } => {
  const lines = plainScreenLines(app);
  const index = lines.findIndex((line) => line.includes(snippet));
  if (index < 0) throw new Error(`missing "${snippet}" in screen:\n${lines.join('\n')}`);
  const line = lines[index] ?? '';
  return { row: index + 1, col: displayWidth(line.slice(0, line.indexOf(snippet))) + 1 + offset };
};

const click = (terminal: { emit(event: TerminalEvent): boolean }, row: number, col: number): void => {
  terminal.emit({ type: 'mouse', kind: 'press', button: 'left', col, row, ...PLAIN_MODIFIERS });
  terminal.emit({ type: 'mouse', kind: 'release', button: 'left', col, row, ...PLAIN_MODIFIERS });
};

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

const SINGLE_REQ = {
  key: 'q0',
  mode: 'form' as const,
  message: 'Which storage backend?',
  requestedSchema: userQuestionSchemaOf({
    header: 'Storage',
    question: 'Which storage backend?',
    options: [
      { label: 'SQLite', description: 'Zero setup' },
      { label: 'Postgres', description: 'Full server' },
    ],
    multiSelect: false,
  }),
};

const MULTI_REQ = {
  key: 'q1',
  mode: 'form' as const,
  message: 'Which modules?',
  requestedSchema: userQuestionSchemaOf({
    header: 'Modules',
    question: 'Which modules?',
    options: [{ label: 'Auth' }, { label: 'Audit' }],
    multiSelect: true,
  }),
};

describe('AskUserQuestion in TUI app', () => {
  it('answers single-select via arrows + Enter and shows ! in sidebar', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await runStarted(backend, app, 'pick db');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.call',
      callId: 'c1',
      providerCallId: 'p1',
      name: ASK_USER_QUESTION_TOOL_NAME,
      kind: 'other',
      title: 'Question: Storage',
      rawInput: {},
    }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, {
      type: 'tool.elicitation.requested',
      inputId: 'in-1',
      callId: 'c1',
      server: USER_QUESTION_SERVER,
      requests: [SINGLE_REQ],
    }));

    await untilFrame(app, 'Which storage backend?');
    await untilFrame(app, () => sidebarRowFor(app, 'pick db').includes('!'));
    expect(app.lastFrame()).toContain('1. SQLite');
    expect(app.lastFrame()).toContain('2. Postgres');
    expect(app.lastFrame()).toContain('3. Other');

    app.stdin.write(KEYS.down);
    app.stdin.write(KEYS.enter);
    await backend.called('elicit:in-1');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-1',
      responses: { q0: { action: 'accept', content: { answer: 'Postgres' } } },
    });

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('handles multi-question: Other text with paste on q0, then Space checkboxes + Enter on q1', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await runStarted(backend, app, 'multi q');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.call',
      callId: 'c1',
      providerCallId: 'p1',
      name: ASK_USER_QUESTION_TOOL_NAME,
      kind: 'other',
      title: 'Questions (2)',
      rawInput: {},
    }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, {
      type: 'tool.elicitation.requested',
      inputId: 'in-2',
      callId: 'c1',
      server: USER_QUESTION_SERVER,
      requests: [SINGLE_REQ, MULTI_REQ],
    }));

    await untilFrame(app, 'Storage (1/2)');
    // Press 3 to open Other editor on q0
    app.stdin.write('3');
    await untilFrame(app, 'esc: back');

    // Type/paste answer into Other editor and confirm
    await type(app, `${KEYS.pasteStart}Redis${KEYS.pasteEnd}`, 'Redis');
    app.stdin.write(KEYS.enter);

    await untilFrame(app, 'Modules (2/2)');
    expect(app.lastFrame()).toContain('[ ] 1. Auth');

    // Empty Enter shows error
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'Select at least one option');

    // Toggle Auth via Space, then down + Space for Audit, then Enter to submit
    app.stdin.write(' ');
    await untilFrame(app, '[x] 1. Auth');
    app.stdin.write(KEYS.down);
    app.stdin.write(' ');
    await untilFrame(app, '[x] 2. Audit');
    app.stdin.write(KEYS.enter);

    await backend.called('elicit:in-2');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-2',
      responses: {
        q0: { action: 'accept', content: { answer: 'Redis' } },
        q1: { action: 'accept', content: { answer: ['Auth', 'Audit'] } },
      },
    });

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('cancels on Esc without interrupting the run', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await runStarted(backend, app, 'cancel q');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.elicitation.requested',
      inputId: 'in-3',
      callId: 'c1',
      server: USER_QUESTION_SERVER,
      requests: [SINGLE_REQ],
    }));
    await untilFrame(app, 'Which storage backend?');

    app.stdin.write(KEYS.escape);
    await backend.called('elicit:in-3');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-3',
      responses: { q0: { action: 'cancel' } },
    });
    expect(backend.calls).not.toContain('cancel:run-1');

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('notifies with ! when a background session asks a question, without hijacking foreground, and restores on click', async () => {
    const place = freshPlace();
    const prev = completedConversation('sess-prev', 1000, 'earlier task', 'prev answer');
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [prev] },
      { startup: STARTUP, tuiSettings: settingsOf('auto'), attentionTerminal: { osc9: true, tmux: false } },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');

    await runStarted(backend, app, 'bg q');
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');

    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.call',
      callId: 'c1',
      providerCallId: 'p1',
      name: ASK_USER_QUESTION_TOOL_NAME,
      kind: 'other',
      title: 'Question: Storage',
      rawInput: {},
    }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, {
      type: 'tool.elicitation.requested',
      inputId: 'in-bg',
      callId: 'c1',
      server: USER_QUESTION_SERVER,
      requests: [SINGLE_REQ],
    }));

    await untilFrame(app, () => sidebarRowFor(app, 'bg q').includes('!'));
    // Foreground remains on sess-prev
    expect(app.lastFrame()).not.toContain('Which storage backend?');

    // Clicking bg q restores the interactive question panel
    const bgHit = hitCoords(app, 'bg q', 2);
    click(terminal, bgHit.row, bgHit.col);
    await untilFrame(app, 'Which storage backend?');

    app.stdin.write('1');
    await backend.called('elicit:in-bg');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-bg',
      responses: { q0: { action: 'accept', content: { answer: 'SQLite' } } },
    });
    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('shows subagent AskUserQuestion in parent session and answers it', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf('off') },
      { columns: 140, rows: 35 },
    );
    await runStarted(backend, app, 'parent task');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.call',
      callId: 'sub-call',
      providerCallId: 'sp1',
      name: 'Agent',
      kind: 'other',
      title: 'Agent Explore',
      rawInput: {},
    }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, {
      type: 'tool.waiting',
      callId: 'sub-call',
      awaits: { kind: 'run', runId: 'child-1', agent: 'Explore', background: false },
    }));
    backend.following().onChildStarted?.('Explore', 'child-1', 0, 'scripted-model', undefined);
    backend.emitChildFor(
      'run-1',
      eventFor('child-1', 'child-sess', 1, {
        type: 'tool.elicitation.requested',
        inputId: 'child-in-1',
        callId: 'cq1',
        server: USER_QUESTION_SERVER,
        requests: [SINGLE_REQ],
      }),
      'Explore',
    );

    await untilFrame(app, 'Which storage backend?');
    await untilFrame(app, () => sidebarRowFor(app, 'parent task').includes('!'));
    app.stdin.write('1');
    await backend.called('elicit:child-in-1');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'child-in-1',
      responses: { q0: { action: 'accept', content: { answer: 'SQLite' } } },
    });

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('never flashes resolved elicitation choices across replay pages when loading a past session from the sidebar', async () => {
    const place = freshPlace();
    const time = manualClock(10_000_000_000);
    const clock = turnTimers(time);
    const frames: RunEventFrame[] = [
      eventFor('r-q', 'sess-q', 1, { type: 'user.message', text: 'ask me' }),
      eventFor('r-q', 'sess-q', 2, { type: 'tool.call', callId: 'c-q', providerCallId: 'p-q', name: ASK_USER_QUESTION_TOOL_NAME, kind: 'other', title: 'Question: Storage', rawInput: {} }),
      eventFor('r-q', 'sess-q', 3, { type: 'tool.elicitation.requested', inputId: 'in-past', callId: 'c-q', server: USER_QUESTION_SERVER, requests: [SINGLE_REQ] }),
      ...Array.from({ length: 600 }, (_, i) => eventFor('r-q', 'sess-q', 4 + i, { type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 })),
      eventFor('r-q', 'sess-q', 604, { type: 'tool.elicitation.resolved', inputId: 'in-past', action: 'accept', content: { q0: { action: 'accept', content: { answer: 'SQLite' } } } }),
      eventFor('r-q', 'sess-q', 605, { type: 'tool.completed', callId: 'c-q', status: 'completed', output: 'SQLite' }),
      eventFor('r-q', 'sess-q', 606, { type: 'agent.message.delta', attempt: 0, itemId: 'm-q', text: 'Using SQLite.' }),
      eventFor('r-q', 'sess-q', 607, { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
    ];
    const past: FakeConversation = {
      session: { id: 'sess-q', createdAt: 1000 },
      firstPrompt: 'ask me',
      runs: [{ id: 'r-q', frames }],
    };
    const { app, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [past] },
      { startup: STARTUP, tuiSettings: settingsOf('off'), now: time.now, timers: settleAtOnce(clock.timers) },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'ask me');
    while (clock.waiting() > 0) clock.turn();

    const from = app.frames.length;
    const hit = hitCoords(app, 'ask me', 2);
    click(terminal, hit.row, hit.col);

    await untilFrame(app, 'loading the conversation 0 of 607 events');
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, 'loading the conversation 500 of 607 events');
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, (rendered) => !rendered.includes('loading the conversation') && rendered.includes('Using SQLite.'));

    const replayFrames = app.frames.slice(from).map(stripVTControlCharacters);
    expect(replayFrames.some((rendered) => rendered.includes('Which storage backend?'))).toBe(false);
    expect(replayFrames.some((rendered) => rendered.includes('Zero setup'))).toBe(false);
    app.unmount();
  });

  it('never flashes resolved permission approval across replay pages when loading a past session from the sidebar', async () => {
    const place = freshPlace();
    const time = manualClock(10_000_000_000);
    const clock = turnTimers(time);
    const frames: RunEventFrame[] = [
      eventFor('r-p', 'sess-p', 1, { type: 'user.message', text: 'run cmd' }),
      eventFor('r-p', 'sess-p', 2, { type: 'tool.call', callId: 'c-p', providerCallId: 'p-p', name: 'Bash', kind: 'execute', title: 'Bash echo hi', rawInput: { command: 'echo hi' } }),
      eventFor('r-p', 'sess-p', 3, {
        type: 'tool.permission.requested',
        approvalId: 'ap-past',
        callId: 'c-p',
        reason: 'Needs shell access',
        options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
      }),
      ...Array.from({ length: 600 }, (_, i) => eventFor('r-p', 'sess-p', 4 + i, { type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 })),
      eventFor('r-p', 'sess-p', 604, { type: 'tool.permission.resolved', approvalId: 'ap-past', outcome: { outcome: 'selected', optionId: 'allow' } }),
      eventFor('r-p', 'sess-p', 605, { type: 'tool.completed', callId: 'c-p', status: 'completed', output: 'hi' }),
      eventFor('r-p', 'sess-p', 606, { type: 'agent.message.delta', attempt: 0, itemId: 'm-p', text: 'Command finished.' }),
      eventFor('r-p', 'sess-p', 607, { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
    ];
    const past: FakeConversation = {
      session: { id: 'sess-p', createdAt: 1000 },
      firstPrompt: 'run cmd',
      runs: [{ id: 'r-p', frames }],
    };
    const { app, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [past] },
      { startup: STARTUP, tuiSettings: settingsOf('off'), now: time.now, timers: settleAtOnce(clock.timers) },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'run cmd');
    while (clock.waiting() > 0) clock.turn();

    const from = app.frames.length;
    const hit = hitCoords(app, 'run cmd', 2);
    click(terminal, hit.row, hit.col);

    await untilFrame(app, 'loading the conversation 0 of 607 events');
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, 'loading the conversation 500 of 607 events');
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, (rendered) => !rendered.includes('loading the conversation') && rendered.includes('Command finished.'));

    const replayFrames = app.frames.slice(from).map(stripVTControlCharacters);
    expect(replayFrames.some((rendered) => rendered.includes('Permission requested:'))).toBe(false);
    expect(replayFrames.some((rendered) => rendered.includes('Needs shell access'))).toBe(false);
    app.unmount();
  });

  it('shows pending elicitation only after replay completes when loading a WAITING_HUMAN session', async () => {
    const place = freshPlace();
    const time = manualClock(10_000_000_000);
    const clock = turnTimers(time);
    const frames: RunEventFrame[] = [
      eventFor('r-w', 'sess-w', 1, { type: 'user.message', text: 'wait for answer' }),
      eventFor('r-w', 'sess-w', 2, { type: 'tool.call', callId: 'c-w', providerCallId: 'p-w', name: ASK_USER_QUESTION_TOOL_NAME, kind: 'other', title: 'Question: Storage', rawInput: {} }),
      eventFor('r-w', 'sess-w', 3, { type: 'tool.elicitation.requested', inputId: 'in-wait', callId: 'c-w', server: USER_QUESTION_SERVER, requests: [SINGLE_REQ] }),
      ...Array.from({ length: 600 }, (_, i) => eventFor('r-w', 'sess-w', 4 + i, { type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 })),
    ];
    const waiting: FakeConversation = {
      session: { id: 'sess-w', createdAt: 1000 },
      firstPrompt: 'wait for answer',
      runs: [{ id: 'r-w', status: 'WAITING_HUMAN', frames }],
    };
    const { app, backend, terminal } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project }, conversations: [waiting] },
      { startup: STARTUP, tuiSettings: settingsOf('off'), now: time.now, timers: settleAtOnce(clock.timers) },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'wait for answer');
    while (clock.waiting() > 0) clock.turn();

    const from = app.frames.length;
    const hit = hitCoords(app, 'wait for answer', 2);
    click(terminal, hit.row, hit.col);

    await untilFrame(app, 'loading the conversation 0 of 603 events');
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, 'loading the conversation 500 of 603 events');
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, (rendered) => !rendered.includes('loading the conversation') && rendered.includes('Which storage backend?'));

    const duringLoad = app.frames
      .slice(from)
      .map(stripVTControlCharacters)
      .filter((rendered) => rendered.includes('loading the conversation'));
    expect(duringLoad.some((rendered) => rendered.includes('Which storage backend?'))).toBe(false);

    app.stdin.write('1');
    await backend.called('elicit:in-wait');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-wait',
      responses: { q0: { action: 'accept', content: { answer: 'SQLite' } } },
    });
    backend.finishRun('r-w', runView({ id: 'r-w', sessionId: 'sess-w', status: 'COMPLETED' }));
    app.unmount();
  });
});
