import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import type { FakeConversation } from '../fake-backend.ts';
import { RESUME_PICKER_TITLE } from '../../src/tui/commands/resume.ts';
import { KEYS, untilFrame } from '../ink-helpers.ts';
import { runStarted, start, type } from '../tui-harness.tsx';

const NOW = 10_000_000_000;

const conversationOf = (id: string, firstPrompt: string, text: string, cwd?: string): FakeConversation => ({
  session: { id, createdAt: NOW - 1000, ...(cwd === undefined ? {} : { cwd }) },
  firstPrompt,
  runs: [{ id: `${id}-1`, frames: [{ id: 1, event: 'agent.message.delta', data: { runId: `${id}-1`, sessionId: id, step: 1, createdAt: 1000, id: 1, seq: 1, type: 'agent.message.delta', attempt: 0, itemId: 'm1', text } as never }] }],
});

const HERE_ONE = conversationOf('0123456789abcdef', 'here first', 'Done here.');
const HERE_TWO = conversationOf('0123456700000000', 'here second', 'Also here.');
const THERE = conversationOf('fedcba9876543210', 'over there', 'Done there.', '/work/other');

const enter = async (app: Parameters<typeof type>[0], text: string): Promise<void> => {
  await type(app, text, text);
  app.stdin.write(KEYS.enter);
};

describe('/resume, unchanged (11)', () => {
  it('/resume <id> of a session of this folder opens it in this TUI', async () => {
    const { app, backend, outcomes } = await start({ conversations: [HERE_ONE, THERE] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume 0123456789abcdef');
    await untilFrame(app, 'Done here.');
    expect(backend.calls).toContain('resume:0123456789abcdef');
    expect(outcomes).toEqual([]);
    app.unmount();
  });

  it('the list without an id shows only the sessions of this folder', async () => {
    const { app } = await start({ conversations: [HERE_ONE, THERE] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume');
    const listed = await untilFrame(app, (frame) => frame.includes(RESUME_PICKER_TITLE) && frame.includes('here first'));
    expect(listed).not.toContain('over there');
    app.unmount();
  });

  it('a prefix that matches more than one session is refused with the matching ids', async () => {
    const { app, outcomes } = await start({ conversations: [HERE_ONE, HERE_TWO] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume 01234567');
    await untilFrame(app, '01234567 matches more than one session: 0123456789abcdef, 0123456700000000');
    expect(outcomes).toEqual([]);
    app.unmount();
  });

  it('--resume <id> of a session of this folder opens it at start', async () => {
    const { app, backend } = await start({ conversations: [HERE_ONE, THERE] }, { reopen: { kind: 'id', id: '01234567' }, now: () => NOW });
    await untilFrame(app, 'Done here.');
    expect(backend.calls).toContain('resume:01234567');
    app.unmount();
  });

  it('switches to a session of another folder while a run is working without cancelling the running task', async () => {
    const { app, backend, outcomes } = await start({ conversations: [THERE] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');

    await enter(app, '/resume fedcba98');
    await pollUntil(() => outcomes.length > 0, { description: 'relaunch outcome recorded', boundMs: 5000 });

    expect(outcomes[0]).toMatchObject({ relaunchResuming: 'fedcba9876543210' });
    expect(backend.calls).not.toContain('cancel:run-1');
    app.unmount();
  });

  it('shows no such notice when the session was of the folder it started in', async () => {
    const moved: FakeConversation = { session: { id: 'cccccccc33333333', createdAt: NOW - 1000 }, firstPrompt: 'work', runs: [{ id: 'there-1', frames: [{ id: 1, event: 'agent.message.delta', data: { runId: 'there-1', sessionId: 'cccccccc33333333', step: 1, createdAt: 1000, id: 1, seq: 1, type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'Done there.' } as never }] }] };
    const { app } = await start({ conversations: [moved] }, { reopen: { kind: 'id', id: 'cccccccc33333333' }, now: () => NOW });

    const shown = await untilFrame(app, 'Done there.');
    expect(shown).not.toContain('Resumed in');
    app.unmount();
  });
});
