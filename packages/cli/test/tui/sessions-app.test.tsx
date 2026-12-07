import { PLAN_PROFILES } from '@momonga/config';
import { pollUntil } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { RESUME_PICKER_TITLE, conversationRow } from '../../src/tui/commands/resume.ts';
import { runView } from '../fake-backend.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, settleAtOnce, untilFrame, untilOutput } from '../ink-helpers.ts';
import { runStarted, start, type } from '../tui-harness.tsx';
import { manualClock } from './screen-clock.ts';
import { turnTimers } from './turn-timers.ts';
import { SESSION } from '../fake-backend.ts';
import { describeRunEnd } from '../../src/run/headless.ts';
import { columnText } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const NOW = 10_000_000_000;
const HOUR = 3_600_000;
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*◇ \w+/;
const QWEN = 'ollama/qwen3.8:27b';
const ERASE_SCROLLBACK = '\u001b[3J';
const ERASE_SCREEN = '\u001b[2J\u001b[H';

const framesOf = (runId: string, events: readonly Record<string, unknown>[]): RunEventFrame[] =>
  events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId, sessionId: 's', step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));

const ended = { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' };

const LOGIN: FakeConversation = {
  session: { id: 'aaaaaaaa11111111', createdAt: NOW - 2 * HOUR, permissionMode: 'acceptEdits', model: SESSION.model },
  firstPrompt: 'fix the login bug',
  runs: [
    {
      id: 'login-1',
      frames: framesOf('login-1', [
        { type: 'user.message', text: 'fix the login bug' },
        { type: 'agent.thought.delta', attempt: 0, itemId: 't1', text: 'where is it', createdAt: 1000 },
        { type: 'user.message', text: 'injected by a hook' },
        { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'It is fixed.', createdAt: 3000 },
        ended,
      ]),
    },
  ],
};

const TESTS: FakeConversation = {
  session: { id: 'bbbbbbbb22222222', createdAt: NOW - 72 * HOUR },
  firstPrompt: 'add tests',
  runs: [
    { id: 'tests-1', frames: framesOf('tests-1', [{ type: 'user.message', text: 'add tests' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'Three tests added.' }, ended]) },
    { id: 'tests-2', frames: framesOf('tests-2', [{ type: 'user.message', text: 'one more' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'A fourth test added.' }, ended]) },
  ],
};

const conversations = [TESTS, LOGIN];

const enter = async (app: Parameters<typeof type>[0], text: string): Promise<void> => {
  await type(app, text, text);
  app.stdin.write(KEYS.enter);
};

describe('reopening a session from the shell (9.1, 9.2)', () => {
  it('--resume <id> opens that session with its mode and shows its conversation with every thought folded', async () => {
    const { app, backend } = await start({ conversations }, { reopen: { kind: 'id', id: 'aaaaaaaa' }, now: () => NOW });
    const shown = await untilFrame(app, 'It is fixed.');

    expect(shown).toContain('> fix the login bug');
    expect(shown).toContain('Thought for 2s');
    expect(shown).not.toContain('where is it');
    expect(shown).not.toContain('injected by a hook');
    await untilFrame(app, 'mode: acceptEdits (shift+tab)');
    expect(backend.calls).toContain('resume:aaaaaaaa');
    expect(backend.calls).not.toContain('openSession');
    app.unmount();
  });

  it('--resume <id> shows every run of the session in order', async () => {
    const { app } = await start({ conversations }, { reopen: { kind: 'id', id: 'bbbbbbbb22222222' }, now: () => NOW });
    const shown = await untilFrame(app, 'A fourth test added.');

    expect(shown.indexOf('> add tests')).toBeLessThan(shown.indexOf('Three tests added.'));
    expect(shown.indexOf('Three tests added.')).toBeLessThan(shown.indexOf('> one more'));
    app.unmount();
  });

  it('--continue opens the newest session of this folder', async () => {
    const { app, backend } = await start({ conversations }, { reopen: { kind: 'newest' }, now: () => NOW });

    await untilFrame(app, 'It is fixed.');
    expect(backend.calls).toContain('continue');
    app.unmount();
  });

  it('refuses an id no session has and leaves with that reason', async () => {
    const { app, exited } = await start({ conversations }, { reopen: { kind: 'id', id: 'ffffffff' }, now: () => NOW });

    expect((await exited).error?.message).toBe('No session has the id ffffffff.');
    app.unmount();
  });

  it('--resume without an id opens the session picker', async () => {
    const { app } = await start({ conversations }, { reopen: { kind: 'pick' }, now: () => NOW });
    const shown = await untilFrame(app, RESUME_PICKER_TITLE);

    expect(shown).toContain('1. fix the login bug · 2h ago · 1 run');
    expect(shown).toContain('2. add tests · 3d ago · 2 runs');
    app.unmount();
  });

  it('follows a run that is still open after the conversation is read', async () => {
    const open: FakeConversation = { session: { id: 'cccccccc33333333', createdAt: NOW }, firstPrompt: 'long task', runs: [{ id: 'open-1', status: 'RUNNING', frames: framesOf('open-1', [{ type: 'user.message', text: 'long task' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'Working' }]) }] };
    const { app, backend } = await start({ conversations: [open] }, { reopen: { kind: 'id', id: 'cccccccc' }, now: () => NOW });

    await untilFrame(app, 'Working');
    backend.emit({ id: 3, event: 'agent.message.delta', data: { runId: 'open-1', sessionId: 's', step: 1, createdAt: 1000, id: 3, seq: 3, type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: ' on it still.' } as PublicRunEvent });
    await untilFrame(app, 'Working on it still.');
    backend.finish(runView({ id: 'open-1' }));
    await untilFrame(app, IDLE);
    app.unmount();
  });

  it('follows the queued run that follows the open run of a reopened conversation (P-222)', async () => {
    const open: FakeConversation = { session: { id: 'cccccccc33333333', createdAt: NOW }, firstPrompt: 'long task', runs: [{ id: 'open-1', status: 'RUNNING', frames: framesOf('open-1', [{ type: 'user.message', text: 'long task' }]) }] };
    const { app, backend } = await start({ conversations: [open] }, { reopen: { kind: 'id', id: 'cccccccc' }, now: () => NOW });
    await untilFrame(app, 'long task');
    backend.succeed('open-1', runView({ id: 'next-2', ordinal: 2, status: 'QUEUED', previousRunId: 'open-1' }));
    backend.finish(runView({ id: 'open-1' }));
    await vi.waitFor(() => expect(backend.followed).toContain('next-2'));
    backend.emit({ id: 1, event: 'user.message', data: { runId: 'next-2', sessionId: 's', step: 1, createdAt: 1000, id: 1, seq: 1, type: 'user.message', text: 'queued after', source: 'queue' } as PublicRunEvent });
    await untilOutput(app, '> queued after');
    app.unmount();
  });

  it('shows the end of a past run that did not complete, from its record (P-215)', async () => {
    const failed: FakeConversation = { session: { id: 'eeeeeeee55555555', createdAt: NOW }, firstPrompt: 'broken', runs: [{ id: 'failed-1', status: 'FAILED', frames: framesOf('failed-1', [{ type: 'user.message', text: 'broken' }]) }] };
    const { app } = await start({ conversations: [failed] }, { reopen: { kind: 'id', id: 'eeeeeeee' }, now: () => NOW });
    await untilFrame(app, describeRunEnd(runView({ id: 'failed-1', status: 'FAILED', lastSeq: 1 }), 'tui', PLAN_PROFILES));
    app.unmount();
  });
});

describe('/resume (9.1, 4.3)', () => {
  it('lists the sessions of this folder newest first, filters by typing and opens the chosen one', async () => {
    const { app, backend } = await start({ conversations }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume');
    const listed = await untilFrame(app, (frame) => frame.includes(RESUME_PICKER_TITLE) && frame.includes('type to filter'));
    expect(listed.indexOf('fix the login bug · 2h ago · 1 run')).toBeLessThan(listed.indexOf('add tests · 3d ago · 2 runs'));
    expect(listed).toContain('type to filter');

    app.stdin.write('tests');
    const filtered = await untilFrame(app, (frame) => {
      const text = columnText(frame, 160);
      return text.includes('add tests') && !text.includes('fix the login bug');
    });
    expect(filtered).toContain('add tests · 3d ago · 2 runs');
    app.stdin.write(KEYS.enter);

    await untilFrame(app, 'A fourth test added.');
    expect(backend.calls).toContain('resume:bbbbbbbb22222222');
    app.unmount();
  });

  it('/resume <id> opens that session, and an unknown id is refused in the transcript', async () => {
    const { app } = await start({ conversations }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume ffffffff');
    await untilFrame(app, 'No session has the id ffffffff.');
    await enter(app, '/resume aaaaaaaa');
    await untilFrame(app, 'It is fixed.');
    app.unmount();
  });

  it('says so when this folder has no earlier conversation', async () => {
    const { app } = await start({}, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume');
    await untilFrame(app, 'No earlier conversation in /work/project.');
    app.unmount();
  });

  it('does not list the open conversation among the ones to resume', async () => {
    const { app } = await start({ conversations }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume aaaaaaaa');
    await untilFrame(app, 'It is fixed.');
    await untilFrame(app, IDLE);
    await enter(app, '/resume');
    const listed = await untilFrame(app, (frame) => frame.includes(RESUME_PICKER_TITLE) && frame.includes('type to filter'));
    expect(listed).toContain('1. add tests · 3d ago · 2 runs');
    expect(columnText(listed, 160)).not.toContain('fix the login bug · 2h ago');
    app.unmount();
  });

  it('says there is no earlier conversation when the only one with runs is open', async () => {
    const { app } = await start({ conversations: [LOGIN] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await enter(app, '/resume aaaaaaaa');
    await untilFrame(app, 'It is fixed.');
    await untilFrame(app, IDLE);
    await enter(app, '/resume');
    await untilFrame(app, 'No earlier conversation in /work/project.');
    app.unmount();
  });

  it('switches to another session while a task runs without cancelling the running task', async () => {
    const { app, backend } = await start({ conversations }, { now: () => NOW });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    await enter(app, '/resume aaaaaaaa');
    await untilFrame(app, 'It is fixed.');
    expect(backend.calls).toContain('resume:aaaaaaaa');
    expect(backend.calls).not.toContain('cancel:run-1');
    app.unmount();
  });

  it('cuts the first prompt so the age and the number of runs stay in the row', () => {
    expect(conversationRow({ id: 'x', createdAt: NOW - 2 * HOUR, runs: 3, firstPrompt: 'a'.repeat(100) }, NOW, 40)).toBe(`${'a'.repeat(13)}… · 2h ago · 3 runs`);
    expect(conversationRow({ id: 'x', createdAt: NOW - 30_000, runs: 1, firstPrompt: 'two\nlines' }, NOW, 80)).toBe('two lines · just now · 1 run');
    expect(conversationRow({ id: 'x', createdAt: NOW - 5 * 60_000, runs: 1, firstPrompt: 'short' }, NOW, 80)).toBe('short · 5m ago · 1 run');
  });

  it('leaves out an empty first prompt with its separator (terminal-pane D19a)', () => {
    expect(conversationRow({ id: 'x', createdAt: NOW - 3 * 60_000, runs: 0, firstPrompt: '' }, NOW, 80)).toBe('3m ago · 0 runs');
  });
});

describe('the session named at exit (9.3)', () => {
  it('names the session after at least one message', async () => {
    const { app, backend, exited } = await start();
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    backend.finish(runView());
    await untilFrame(app, IDLE);
    await enter(app, '/exit');

    expect(await exited).toEqual({ reopen: 'session-1' });
    app.unmount();
  });

  it('names no session when nothing was sent', async () => {
    const { app, exited } = await start();
    await untilFrame(app, '◇ manual');
    await enter(app, '/exit');

    expect(await exited).toEqual({});
    app.unmount();
  });

  it('names a reopened session that has a run', async () => {
    const { app, exited } = await start({ conversations }, { reopen: { kind: 'id', id: 'aaaaaaaa' }, now: () => NOW });
    await untilFrame(app, 'It is fixed.');
    await untilFrame(app, IDLE);
    await enter(app, '/exit');

    expect(await exited).toEqual({ reopen: 'aaaaaaaa11111111' });
    app.unmount();
  });
});

describe('/clear (9.4)', () => {
  it.each(['fullscreen', 'scrollback'] as const)('opens a new session with the current mode and model, keeps the old one reopenable and never erases the scrollback (%s)', async (screen) => {
    const { app, backend, exited } = await start({ models: [SESSION.model, QWEN] }, { now: () => 300_001 }, { screen });
    await untilFrame(app, '◇ manual');
    await enter(app, '/mode acceptEdits');
    await untilFrame(app, '◇ acceptEdits');
    await enter(app, '/model qwen3.8:27b');
    await backend.called(`model:${QWEN}`);
    await untilOutput(app, 'applies from the next run');
    await runStarted(backend, app, 'first task');
    backend.finish(runView());
    await untilFrame(app, IDLE);

    await enter(app, '/clear');
    await pollUntil(() => backend.opened.length === 2 && (screen === 'fullscreen' || app.frames.join('').includes(ERASE_SCREEN)), { description: 'the new session is open', boundMs: 5000 });
    await untilFrame(app, (frame) => screen === 'scrollback' || !frame.includes('> first task'));
    await untilFrame(app, IDLE);
    expect(backend.opened[1]).toEqual({ model: QWEN, permissionMode: 'acceptEdits' });
    expect(app.frames.join('')).not.toContain(ERASE_SCROLLBACK);
    expect(app.frames.join('').includes(ERASE_SCREEN)).toBe(screen === 'scrollback');

    await enter(app, '/resume');
    await untilFrame(app, '1. first task · 5m ago · 1 run');
    app.stdin.write(KEYS.escape);
    await untilFrame(app, IDLE);
    await runStarted(backend, app, 'second task');
    expect(backend.started.at(-1)).toEqual({ text: 'second task' });
    backend.finish(runView());
    await untilFrame(app, IDLE);
    await enter(app, '/exit');
    expect(await exited).toEqual({ reopen: 'session-2' });
    app.unmount();
  });

  it('opens a new session while a task runs without cancelling the running task', async () => {
    const { app, backend } = await start();
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    await enter(app, '/clear');
    await pollUntil(() => backend.opened.length === 2, { description: 'the new session is open', boundMs: 5000 });
    await untilFrame(app, IDLE);
    expect(backend.calls).not.toContain('cancel:run-1');
    app.unmount();
  });
});

describe('reading a long conversation (9.2, 14.1, 14.2)', () => {
  it('folds 500 events per turn with the waiting row counting them', async () => {
    const time = manualClock(NOW);
    const clock = turnTimers(time);
    const events = [{ type: 'user.message', text: 'long ago' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'the first answer' }, ...Array.from({ length: 1196 }, () => ({ type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 })), { type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'the last answer' }, ended];
    const long: FakeConversation = { session: { id: 'dddddddd44444444', createdAt: NOW }, firstPrompt: 'long ago', runs: [{ id: 'long-1', frames: framesOf('long-1', events) }] };
    const { app } = await start({ conversations: [long] }, { reopen: { kind: 'id', id: 'dddddddd' }, now: time.now, timers: clock.timers });

    const before = await untilFrame(app, '⠋ loading the conversation 0 of 1200 events 0s');
    expect(before).not.toContain('> long ago');
    clock.turn();
    const first = await untilFrame(app, 'loading the conversation 500 of 1200 events');
    expect(first).not.toContain('the first answer');
    expect(first).not.toContain('the last answer');
    clock.turn();
    await untilFrame(app, 'loading the conversation 1000 of 1200 events');
    clock.turn();
    const read = await untilFrame(app, (frame) => !frame.includes('loading the conversation') && frame.includes('the last answer'));
    expect(read).toMatch(IDLE);
    app.unmount();
  });
});

const MANY_REPLIES = 40;

const manyReplies = (id: string, runId: string): FakeConversation => {
  const events = Array.from({ length: MANY_REPLIES }, (_, index) => [
    { type: 'user.message', text: `question ${index}` },
    { type: 'agent.message.delta', attempt: 0, itemId: `m${index}`, text: `reply number ${index}.` },
    ...Array.from({ length: 28 }, () => ({ type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 })),
  ]).flat();
  return { session: { id, createdAt: NOW }, firstPrompt: 'question 0', runs: [{ id: runId, status: 'RUNNING', frames: framesOf(runId, events) }] };
};

const showsEntry = (frame: string): boolean => /question \d+|reply number \d+/.test(columnText(frame, 160));

const readInOneFrame = async (app: Parameters<typeof type>[0], clock: ReturnType<typeof turnTimers>, from: number): Promise<string> => {
  await untilFrame(app, 'loading the conversation 0 of 1200 events');
  for (const done of [500, 1000]) {
    await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
    clock.turn();
    await untilFrame(app, `loading the conversation ${done} of 1200 events`);
  }
  await vi.waitFor(() => expect(clock.waiting()).toBeGreaterThan(0));
  clock.turn();
  const whole = await untilFrame(app, (frame) => !frame.includes('loading the conversation') && frame.includes(`reply number ${MANY_REPLIES - 1}.`));
  const frames = app.frames.slice(from);
  const firstShown = frames.findIndex(showsEntry);
  expect(firstShown).toBeGreaterThan(-1);
  expect(frames.slice(0, firstShown).some((frame) => frame.includes('loading the conversation'))).toBe(true);
  expect(frames.slice(firstShown).filter((frame) => frame.includes('loading the conversation') && showsEntry(frame))).toEqual([]);
  expect(frames[firstShown]).toContain(`reply number ${MANY_REPLIES - 1}.`);
  return whole;
};

describe('a reopened conversation appears in one frame (9.2)', () => {
  it('--resume shows the loading row and none of the conversation until the replay is done, then all of it at its end, then live events', async () => {
    const time = manualClock(NOW);
    const clock = turnTimers(time);
    const { app, backend } = await start({ conversations: [manyReplies('ffffffff66666666', 'many-1')] }, { reopen: { kind: 'id', id: 'ffffffff' }, now: time.now, timers: clock.timers });
    await readInOneFrame(app, clock, 0);
    backend.emit({ id: 1201, event: 'agent.message.delta', data: { runId: 'many-1', sessionId: 's', step: 1, createdAt: 1000, id: 1201, seq: 1201, type: 'agent.message.delta', attempt: 0, itemId: 'm39', text: ' Still going.' } as PublicRunEvent });
    clock.turn();
    await untilFrame(app, 'Still going.');
    app.unmount();
  });

  it('/resume shows the conversation in one frame after the loading row', async () => {
    const time = manualClock(NOW);
    const clock = turnTimers(time);
    const { app } = await start({ conversations: [manyReplies('ffffffff66666666', 'many-1')] }, { now: time.now, timers: settleAtOnce(clock.timers) });
    await untilFrame(app, '◇ manual');
    while (clock.waiting() > 0) clock.turn();
    const from = app.frames.length;
    await enter(app, '/resume ffffffff');
    await readInOneFrame(app, clock, from);
    app.unmount();
  });
});

describe('parallel prefetch of completed runs during replay', () => {
  it('preserves run order even when an earlier completed run finishes fetching after later runs', async () => {
    const multi: FakeConversation = {
      session: { id: '11111111aaaaaaaa', createdAt: NOW },
      firstPrompt: 'first ask',
      runs: [
        { id: 'multi-1', frames: framesOf('multi-1', [{ type: 'user.message', text: 'first ask' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'first reply' }, ended]) },
        { id: 'multi-2', frames: framesOf('multi-2', [{ type: 'user.message', text: 'second ask' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'second reply' }, ended]) },
        { id: 'multi-3', frames: framesOf('multi-3', [{ type: 'user.message', text: 'third ask' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm3', text: 'third reply' }, ended]) },
      ],
    };
    const { app, backend } = await start({ conversations: [multi] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');

    const gateRun1 = Promise.withResolvers<void>();
    const finished: string[] = [];
    const originalFollow = backend.follow.bind(backend);
    backend.follow = async (runId, handlers, signal) => {
      if (runId === 'multi-1') await gateRun1.promise;
      const run = await originalFollow(runId, handlers, signal);
      finished.push(runId);
      return run;
    };

    await enter(app, '/resume 11111111');
    await pollUntil(() => finished.includes('multi-2') && finished.includes('multi-3'), { description: 'later runs prefetched first', boundMs: 5000 });
    expect(finished).not.toContain('multi-1');
    gateRun1.resolve();

    const shown = await untilFrame(app, 'third reply');
    expect(shown.indexOf('first reply')).toBeLessThan(shown.indexOf('second reply'));
    expect(shown.indexOf('second reply')).toBeLessThan(shown.indexOf('third reply'));
    app.unmount();
  });

  it('aborts in-flight prefetch when switching to another session mid-load', async () => {
    const first: FakeConversation = {
      session: { id: '22222222bbbbbbbb', createdAt: NOW - 1000 },
      firstPrompt: 'slow session',
      runs: [{ id: 'slow-1', frames: framesOf('slow-1', [{ type: 'user.message', text: 'slow session' }, { type: 'agent.message.delta', attempt: 0, itemId: 'ms1', text: 'slow reply' }, ended]) }],
    };
    const second: FakeConversation = {
      session: { id: '33333333cccccccc', createdAt: NOW },
      firstPrompt: 'fast session',
      runs: [{ id: 'fast-1', frames: framesOf('fast-1', [{ type: 'user.message', text: 'fast session' }, { type: 'agent.message.delta', attempt: 0, itemId: 'mf1', text: 'fast reply' }, ended]) }],
    };
    const { app, backend } = await start({ conversations: [first, second] }, { now: () => NOW });
    await untilFrame(app, '◇ manual');

    let slowSignal: AbortSignal | undefined;
    const slowStarted = Promise.withResolvers<void>();
    const originalFollow = backend.follow.bind(backend);
    backend.follow = async (runId, handlers, signal) => {
      if (runId === 'slow-1') {
        slowSignal = signal;
        slowStarted.resolve();
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
      }
      return originalFollow(runId, handlers, signal);
    };

    await enter(app, '/resume 22222222');
    await slowStarted.promise;
    await enter(app, '/resume 33333333');

    const shown = await untilFrame(app, 'fast reply');
    expect(slowSignal?.aborted).toBe(true);
    expect(shown).not.toContain('slow reply');
    app.unmount();
  });
});
