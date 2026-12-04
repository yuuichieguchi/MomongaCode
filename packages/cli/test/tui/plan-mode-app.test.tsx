import { describe, expect, it, vi } from 'vitest';
import { EXIT_PLAN_MODE_TOOL_NAME, USER_QUESTION_SERVER, userQuestionSchemaOf } from '@momonga/protocol';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { runView } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import { runStarted, start, type } from '../tui-harness.tsx';
import { freshPlace } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const STARTUP = { version: '0.5.0', home: '/tmp' } as const;

const eventFor = (runId: string, sessionId: string, seq: number, payload: Record<string, unknown>): RunEventFrame => ({
  id: seq,
  event: String(payload['type']),
  data: { runId, sessionId, step: 1, createdAt: seq, id: seq, seq, ...payload } as PublicRunEvent,
});

const settingsOf = (): TuiSettingsPort => ({
  initial: {
    theme: 'auto',
    notify: 'off',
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

const PLAN_APPROVAL_REQ = {
  key: 'plan',
  mode: 'form' as const,
  message: 'Review the plan above and choose how to proceed:\n\n1. Edit app.ts',
  requestedSchema: userQuestionSchemaOf({
    header: 'Approve plan',
    question: 'Review the plan above and choose how to proceed:\n\n1. Edit app.ts',
    options: [
      { label: 'Approve (manual mode)' },
      { label: 'Approve and auto-accept edits' },
    ],
    multiSelect: false,
    otherLabel: 'Request changes',
  }),
};

describe('Plan mode TUI flows', () => {
  it('renders Request changes instead of Other on Approve plan and resolves selection', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf() },
      { columns: 140, rows: 35 },
    );
    await runStarted(backend, app, 'plan the refactor');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.call',
      callId: 'c1',
      providerCallId: 'p1',
      name: EXIT_PLAN_MODE_TOOL_NAME,
      kind: 'other',
      title: 'ExitPlanMode',
      rawInput: { plan: '1. Edit app.ts' },
    }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, {
      type: 'tool.elicitation.requested',
      inputId: 'in-plan-1',
      callId: 'c1',
      server: USER_QUESTION_SERVER,
      requests: [PLAN_APPROVAL_REQ],
    }));

    await untilFrame(app, 'Approve plan');
    expect(app.lastFrame()).toContain('1. Approve (manual mode)');
    expect(app.lastFrame()).toContain('2. Approve and auto-accept edits');
    expect(app.lastFrame()).toContain('3. Request changes');
    expect(app.lastFrame()).not.toContain('3. Other');

    app.stdin.write('2');
    await backend.called('elicit:in-plan-1');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-plan-1',
      responses: { plan: { action: 'accept', content: { answer: 'Approve and auto-accept edits' } } },
    });

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('collects free-text feedback on Request changes and supports Esc cancellation', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf() },
      { columns: 140, rows: 35 },
    );
    await runStarted(backend, app, 'plan again');
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 1, {
      type: 'tool.elicitation.requested',
      inputId: 'in-plan-2',
      callId: 'c1',
      server: USER_QUESTION_SERVER,
      requests: [PLAN_APPROVAL_REQ],
    }));
    await untilFrame(app, '3. Request changes');

    app.stdin.write('3');
    await untilFrame(app, 'esc: back');
    await type(app, 'Add rollback step', 'Add rollback step');
    app.stdin.write(KEYS.enter);

    await backend.called('elicit:in-plan-2');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-plan-2',
      responses: { plan: { action: 'accept', content: { answer: 'Add rollback step' } } },
    });

    backend.emitFor('run-1', eventFor('run-1', 'session-1', 2, {
      type: 'tool.elicitation.resolved',
      inputId: 'in-plan-2',
      callId: 'c1',
    }));
    backend.emitFor('run-1', eventFor('run-1', 'session-1', 3, {
      type: 'tool.elicitation.requested',
      inputId: 'in-plan-3',
      callId: 'c2',
      server: USER_QUESTION_SERVER,
      requests: [PLAN_APPROVAL_REQ],
    }));
    await untilFrame(app, 'Approve plan');
    app.stdin.write(KEYS.escape);

    await backend.called('elicit:in-plan-3');
    expect(backend.elicitationAnswers).toContainEqual({
      inputId: 'in-plan-3',
      responses: { plan: { action: 'cancel' } },
    });
    expect(backend.calls).not.toContain('cancel:run-1');

    backend.finishRun('run-1', runView({ id: 'run-1', sessionId: 'session-1', status: 'COMPLETED' }));
    app.unmount();
  });

  it('syncs the mode badge live on mode.changed session events and runs /plan <request>', async () => {
    const place = freshPlace();
    const { app, backend } = await start(
      { settingsPlace: { home: place.home, projectDir: place.project } },
      { startup: STARTUP, tuiSettings: settingsOf() },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, '◇ manual');

    backend.emitModeChanged('plan');
    await untilFrame(app, '◇ plan');

    backend.emitModeChanged('acceptEdits');
    await untilFrame(app, '◇ acceptEdits');

    await type(app, '/plan design migration', '/plan design migration');
    app.stdin.write(KEYS.enter);
    await backend.called('mode:plan');
    await untilFrame(app, '◇ plan');
    expect(backend.started).toContainEqual({ text: 'design migration' });

    app.unmount();
  });
});
