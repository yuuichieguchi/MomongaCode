import { describe, expect, it } from 'vitest';
import { runView } from '../fake-backend.ts';
import type { FakeBackend, SessionRecordEvent } from '../fake-backend.ts';
import { untilFrame } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start } from '../tui-harness.tsx';

const WIDE = { columns: 220, rows: 70 };
const BUSY_HINT = 'enter: steer after the next tool call · tab: queue for after this run · esc: stop';
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*mode: \w+ \(shift\+tab\)/;

const asyncFailure: SessionRecordEvent = { type: 'hook.completed', hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'error', exitCode: 1, mode: 'async', durationMs: 1 } as SessionRecordEvent;
const asyncSuccess: SessionRecordEvent = { type: 'hook.completed', hookEvent: 'PostToolUse', command: 'quiet.sh', outcome: 'success', exitCode: 0, mode: 'async', durationMs: 1 } as SessionRecordEvent;
const QUEUE_FULL_TEXT = 'the host queue is full, so one host row was not run';
const queueFull: SessionRecordEvent = { type: 'notice', level: 'warning', message: QUEUE_FULL_TEXT };
const RUN_NOTICE_TEXT = 'a notice of the run itself';

const FAILURE_LINE = 'hook PostToolUse failed (exit 1): notify.sh';

const timesShown = (shown: string, line: string): number => shown.split(line).length - 1;

const working = async (): Promise<{ backend: FakeBackend; app: Instance }> => {
  const started = await start({}, {}, WIDE);
  await untilFrame(started.app, IDLE);
  await runStarted(started.backend, started.app, 'one');
  await untilFrame(started.app, BUSY_HINT);
  return started;
};

const idle = async (): Promise<{ backend: FakeBackend; app: Instance }> => {
  const started = await working();
  started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  started.backend.finish(runView());
  await untilFrame(started.app, (now) => !now.includes(BUSY_HINT) && IDLE.test(now));
  return started;
};

const warningShownAsMain = async (): Promise<string> => {
  const { backend, app } = await working();
  backend.emit(frame({ type: 'notice', level: 'warning', message: QUEUE_FULL_TEXT }));
  const shown = await untilFrame(app, QUEUE_FULL_TEXT);
  app.unmount();
  const line = shown.split('\n').find((each) => each.includes(QUEUE_FULL_TEXT));
  if (line === undefined) throw new Error('main shows no line for a warning notice of a run');
  return line.trim();
};

describe('results of host rows on the session stream in the terminal UI (design 9.3)', () => {
  it('shows an async hook failure that arrives while idle as the failure line, once', async () => {
    const { backend, app } = await idle();
    backend.emitSessionRecord(asyncFailure);
    const shown = await untilFrame(app, FAILURE_LINE);
    expect(timesShown(shown, FAILURE_LINE)).toBe(1);
    app.unmount();
  });

  it('shows nothing for an async success', async () => {
    const { backend, app } = await idle();
    backend.emitSessionRecord(asyncSuccess);
    backend.emitSessionRecord(asyncFailure);
    const shown = await untilFrame(app, FAILURE_LINE);
    expect(shown).not.toContain('quiet.sh');
    app.unmount();
  });

  it('shows a queue-full warning notice as main shows a warning notice', async () => {
    const asMain = await warningShownAsMain();
    const { backend, app } = await idle();
    backend.emitSessionRecord(queueFull);
    const shown = await untilFrame(app, QUEUE_FULL_TEXT);
    expect(timesShown(shown, QUEUE_FULL_TEXT)).toBe(1);
    expect(shown.split('\n').map((each) => each.trim())).toContain(asMain);
    app.unmount();
  });

  it('shows them while a run is working, beside the run\'s own lines', async () => {
    const { backend, app } = await working();
    backend.emit(frame({ type: 'notice', level: 'info', message: RUN_NOTICE_TEXT }));
    await untilFrame(app, RUN_NOTICE_TEXT);
    backend.emitSessionRecord(asyncFailure);
    const shown = await untilFrame(app, FAILURE_LINE);
    expect(timesShown(shown, FAILURE_LINE)).toBe(1);
    expect(timesShown(shown, RUN_NOTICE_TEXT)).toBe(1);
    expect(shown).toContain(BUSY_HINT);
    app.unmount();
  });

  it('shows nothing twice after the session stream reconnects', async () => {
    const { backend, app } = await idle();
    backend.emitSessionRecord(asyncFailure);
    await untilFrame(app, FAILURE_LINE);
    backend.connectSessionStream();
    backend.emitSessionRecord(queueFull);
    const shown = await untilFrame(app, QUEUE_FULL_TEXT);
    expect(timesShown(shown, FAILURE_LINE)).toBe(1);
    expect(timesShown(shown, QUEUE_FULL_TEXT)).toBe(1);
    app.unmount();
  });
});
