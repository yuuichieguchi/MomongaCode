import { afterMicrotasks, pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { startRecorded } from '../client/client-fixtures.ts';
import { runView } from '../fake-backend.ts';
import { type } from '../tui-harness.tsx';
import { terminalLocation } from '../fake-terminal-pane.ts';

const NOW = 10_000_000_000;
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*◇ \w+/;
const WAIT = { boundMs: 3000 };

const ELSEWHERE: FakeConversation = {
  session: { id: 'cccccccc33333333', createdAt: NOW - 1000, cwd: '/work/other' },
  firstPrompt: 'work over there',
  runs: [{ id: 'there-1', frames: [] }],
};

const enter = async (app: Parameters<typeof type>[0], text: string): Promise<void> => {
  await type(app, text, text);
  app.stdin.write(KEYS.enter);
};

const startedIdle = async (prepare?: (started: ReturnType<typeof startRecorded>) => void) => {
  const started = startRecorded({ conversations: [ELSEWHERE] }, { now: () => NOW });
  prepare?.(started);
  await untilFrame(started.app, '◇ manual');
  await enter(started.app, 'go');
  await untilOutput(started.app, '> go');
  await started.backend.called('openSession');
  started.backend.finish(runView());
  await untilFrame(started.app, IDLE);
  const detaches: string[] = [];
  const gate = Promise.withResolvers<void>();
  started.backend.detachClient = async (reason) => {
    detaches.push(reason);
    await gate.promise;
  };
  return { started, detaches, gate };
};

describe('the exit of the terminal UI is decided once', () => {
  it('keeps the relaunch of /resume of another folder when the person presses ctrl+d twice while its detach is pending', async () => {
    const { started, detaches, gate } = await startedIdle();
    await enter(started.app, '/resume cccccccc');
    await pollUntil(() => detaches.length === 1, { description: 'the detach of the resume', ...WAIT });
    started.app.stdin.write(KEYS.ctrlD);
    await untilFrame(started.app, 'again to exit');
    started.app.stdin.write(KEYS.ctrlD);
    await pollUntil(() => !started.app.lastFrame()?.includes('again to exit'), { description: 'the second ctrl+d', ...WAIT });
    gate.resolve();
    await pollUntil(() => started.outcomes.length > 0, { description: 'the exit', ...WAIT });
    await afterMicrotasks();
    expect(started.outcomes).toEqual([{ relaunchResuming: 'cccccccc33333333', screen: { carry: 'session-1' } }]);
    expect(detaches).toEqual(['resume']);
    started.app.unmount();
  });

  it('sends one detach and exits once when the person leaves twice while the first detach is pending', async () => {
    const { started, detaches, gate } = await startedIdle();
    await enter(started.app, '/exit');
    await pollUntil(() => detaches.length === 1, { description: 'the detach of the exit', ...WAIT });
    await enter(started.app, '/exit');
    await pollUntil(() => started.app.lastFrame()?.includes('/exit') !== true, { description: 'the second /exit', ...WAIT });
    gate.resolve();
    await pollUntil(() => started.outcomes.length > 0, { description: 'the exit', ...WAIT });
    await afterMicrotasks();
    expect(detaches).toEqual(['prompt_input_exit']);
    expect(started.outcomes).toHaveLength(1);
    expect(started.outcomes[0]?.error).toBeUndefined();
    started.app.unmount();
  });
});

describe('the exit of the terminal UI with a live terminal pane (terminal-pane row 7, H3)', () => {
  it('a relaunch by /resume of another folder carries neither the reopen line nor the terminal line', async () => {
    const { started, detaches, gate } = await startedIdle((given) => given.backend.terminal.answerLookup('session-1', { kind: 'live', location: terminalLocation('t1') }));
    const attachment = await started.backend.terminal.attachment(0);
    attachment.push({ op: 'attached', cols: attachment.request.cols, rows: attachment.request.rows, controller: true, title: 'PANE-ZQ', mouseEncoding: 'x10', cursorVisible: true });
    await untilFrame(started.app, 'PANE-ZQ');
    await enter(started.app, '/resume cccccccc');
    await pollUntil(() => detaches.length === 1, { description: 'the detach of the resume', ...WAIT });
    gate.resolve();
    await pollUntil(() => started.outcomes.length > 0, { description: 'the exit', ...WAIT });
    await afterMicrotasks();
    expect(started.outcomes).toEqual([{ relaunchResuming: 'cccccccc33333333', screen: { carry: 'session-1' } }]);
    started.app.unmount();
  });
});
