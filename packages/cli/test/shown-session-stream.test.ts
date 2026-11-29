import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { SESSION } from './fake-backend.ts';
import { INITIALIZE, resultOf, startAgent, updatesOf } from './acp-harness.ts';
import type { Harness } from './acp-harness.ts';
import { runFoldedOf, sessionFoldedOf, sessionFrameOf } from './shown-fixtures.ts';
import type { SessionPayload } from './shown-fixtures.ts';

const NOTICES = { session: { notices: {} } };

const asyncFailure: SessionPayload = { type: 'hook.completed', hookEvent: 'PostToolUse', command: 'notify.sh', outcome: 'error', exitCode: 1, mode: 'async', durationMs: 1 };
const asyncSuccess: SessionPayload = { type: 'hook.completed', hookEvent: 'PostToolUse', command: 'quiet.sh', outcome: 'success', exitCode: 0, mode: 'async', durationMs: 1 };
const queueFull: SessionPayload = { type: 'notice', level: 'warning', message: 'the host queue is full, so one host row was not run' };

const FAILURE_LINE = 'hook PostToolUse failed (exit 1): notify.sh';

const open = async (harness: Harness): Promise<void> => {
  await harness.peer.request('initialize', { ...INITIALIZE, clientCapabilities: NOTICES });
  resultOf(await harness.peer.request('session/new', { cwd: SESSION.cwd, mcpServers: [] }));
  await pollUntil(() => updatesOf(harness.peer.received).some((update) => update.sessionUpdate === 'available_commands_update'), { boundMs: 3000, description: 'the commands are announced' });
};

const notices = (harness: Harness) => updatesOf(harness.peer.received).filter((update) => update.sessionUpdate === 'notice');

const untilNotice = (harness: Harness, title: string): Promise<void> =>
  pollUntil(() => notices(harness).some((update) => update['title'] === title), { boundMs: 3000, description: `the notice ${title}` });

describe('results of host rows on the session stream, with no run (design 9.3)', () => {
  describe('in the TUI transcript', () => {
    it('shows an async failure once as the failure line', () => {
      expect(sessionFoldedOf([asyncFailure])).toEqual([{ level: 'error', text: FAILURE_LINE }]);
    });

    it('shows nothing for an async success', () => {
      expect(sessionFoldedOf([asyncSuccess])).toEqual([]);
    });

    it('shows a queue-full warning notice as main shows a warning notice of a run', () => {
      const asMain = runFoldedOf([queueFull]);
      expect(asMain).toEqual([{ level: 'warning', text: queueFull['message'] }]);
      expect(sessionFoldedOf([queueFull])).toEqual(asMain);
    });
  });

  describe('in ACP', () => {
    it('shows an async failure once as the failure line', async () => {
      const harness = startAgent();
      await open(harness);
      harness.emitSessionEvent(sessionFrameOf(8, asyncFailure, SESSION.id));
      await untilNotice(harness, FAILURE_LINE);
      expect(notices(harness).map((update) => update['title'])).toEqual([FAILURE_LINE]);
    });

    it('shows nothing for an async success', async () => {
      const harness = startAgent();
      await open(harness);
      harness.emitSessionEvent(sessionFrameOf(8, asyncSuccess, SESSION.id));
      harness.emitSessionEvent(sessionFrameOf(9, asyncFailure, SESSION.id));
      await untilNotice(harness, FAILURE_LINE);
      expect(notices(harness).map((update) => update['title'])).toEqual([FAILURE_LINE]);
    });

    it('shows a queue-full warning notice as a warning notice', async () => {
      const harness = startAgent();
      await open(harness);
      harness.emitSessionEvent(sessionFrameOf(8, queueFull, SESSION.id));
      await untilNotice(harness, queueFull['message'] as string);
      expect(notices(harness)).toEqual([{ sessionUpdate: 'notice', severity: 'warning', title: queueFull['message'] }]);
    });
  });
});
