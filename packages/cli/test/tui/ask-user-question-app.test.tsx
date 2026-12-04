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
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';
import { freshPlace } from './settings-harness.tsx';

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
});
