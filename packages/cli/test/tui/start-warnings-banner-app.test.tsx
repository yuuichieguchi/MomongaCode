import { pollUntil } from '@momonga/testkit';
import type { PublicRunEvent } from '@momonga/protocol';
import { describe, expect, it } from 'vitest';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';
import { SESSION, runView } from '../fake-backend.ts';
import type { FakeBackend, FakeConversation } from '../fake-backend.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, start, type } from '../tui-harness.tsx';

const NOW = 10_000_000_000;
const BOUND = { boundMs: 2000 };
const STARTUP = { startup: { version: '1.2.3', home: '/home/u' } } as const;
const USER_FACT = '/u/settings.json: unknown setting "x"';
const SKILL_FACT = '/u/skills/a/SKILL.md was skipped';
const APPROVAL_LINE = 'MCP server remote needs approval before it can run';
const UPDATE_NOTICE = 'momonga: momonga 2.0.0 was installed';

const framesOf = (runId: string, sessionId: string, events: readonly Record<string, unknown>[]): RunEventFrame[] =>
  events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId, sessionId, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));

const HERE: FakeConversation = {
  session: { id: 'aaaaaaaa11111111', createdAt: NOW - 1000, model: SESSION.model },
  firstPrompt: 'fix the login bug',
  runs: [{ id: 'aaaaaaaa11111111-run', frames: framesOf('aaaaaaaa11111111-run', 'aaaaaaaa11111111', [{ type: 'user.message', text: 'fix the login bug' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'It is fixed.' }, { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }]) }],
};

const adopted = (clientId?: string): TuiRecord =>
  ({
    format: HANDOVER_FORMAT,
    fromVersion: '1.2.3',
    toVersion: '1.2.4',
    session: HERE.session.id,
    lastSeq: {},
    kind: 'tui',
    neg: 'kitty',
    hint: 'shift+enter',
    size: { columns: 120, rows: 40 },
    input: { text: '', cursor: 0, historyIndex: null },
    attachments: [],
    notes: [],
    ...(clientId === undefined ? {} : { clientId }),
  }) as TuiRecord;

const timesIn = (text: string, part: string): number => text.split(part).length - 1;

const startCalls = (backend: FakeBackend): string[] => backend.clientRecordCalls.filter((call) => call.startsWith('start-warnings:'));

const askedAfter = (backend: FakeBackend, attach: string, sessionId: string): void => {
  const calls = backend.clientRecordCalls;
  expect(calls).toContain(attach);
  expect(startCalls(backend)).toEqual([`start-warnings:${sessionId}`]);
  expect(calls.indexOf(`start-warnings:${sessionId}`)).toBeGreaterThan(calls.indexOf(attach));
};

const startAsked = (backend: FakeBackend): Promise<void> => pollUntil(() => startCalls(backend).length > 0, { description: 'the start warnings request of the session', ...BOUND });

const enter = async (app: Instance, text: string): Promise<void> => {
  await type(app, text, text);
  app.stdin.write(KEYS.enter);
};

describe('the start banner draws the file facts the start route gives, asked after the client is attached (warnings once, design 3.5)', () => {
  it('launch new: draws each fact once as a start notice, after attach startup, beside the other start notices', async () => {
    const { app, backend } = await start({ startupNotices: [UPDATE_NOTICE], startWarnings: [{ message: USER_FACT, asked: false }, { message: SKILL_FACT, asked: false }] }, STARTUP, { screen: 'scrollback' });
    await startAsked(backend);
    const screen = await untilFrame(app, (now) => now.includes(`! ${USER_FACT}`) && now.includes(`! ${SKILL_FACT}`));
    expect(timesIn(screen, USER_FACT)).toBe(1);
    expect(timesIn(screen, SKILL_FACT)).toBe(1);
    expect(screen).toContain(`! ${UPDATE_NOTICE}`);
    askedAfter(backend, 'attach:startup:session-1', 'session-1');
    app.unmount();
  });

  it('does not draw a line marked asked: the launch question about the project MCP server was its showing', async () => {
    const { app, backend } = await start({ startWarnings: [{ message: USER_FACT, asked: false }, { message: APPROVAL_LINE, asked: true }] }, STARTUP, { screen: 'scrollback' });
    await startAsked(backend);
    const screen = await untilFrame(app, `! ${USER_FACT}`);
    expect(screen).not.toContain(APPROVAL_LINE);
    app.unmount();
  });

  it.each([
    ['--resume', { kind: 'id', id: 'aaaaaaaa' }],
    ['--continue', { kind: 'newest' }],
  ] as const)('%s: draws each fact once, asked after attach resume', async (_name, reopen) => {
    const { app, backend } = await start({ conversations: [HERE], startWarnings: [{ message: USER_FACT, asked: false }] }, { ...STARTUP, reopen, now: () => NOW });
    await startAsked(backend);
    await untilFrame(app, 'It is fixed.');
    const shown = await untilOutput(app, USER_FACT);
    expect(timesIn(await untilFrame(app, USER_FACT), USER_FACT)).toBe(1);
    expect(shown).toContain(USER_FACT);
    askedAfter(backend, `attach:resume:${HERE.session.id}`, HERE.session.id);
    app.unmount();
  });

  it.each([
    ['a record that carries a clientId: after the adopt', 'client-7', `adopt:client-7:${HERE.session.id}`],
    ['a record of an older version: after attach resume', undefined, `attach:resume:${HERE.session.id}`],
  ] as const)('a handover adoption, %s', async (_name, clientId, attach) => {
    const { app, backend } = await start({ conversations: [HERE], startWarnings: [{ message: USER_FACT, asked: false }] }, { ...STARTUP, now: () => NOW, adoption: { record: adopted(clientId), attached: () => undefined } });
    await startAsked(backend);
    await untilFrame(app, 'It is fixed.');
    askedAfter(backend, attach, HERE.session.id);
    await untilOutput(app, USER_FACT);
    app.unmount();
  });

  it('does not delay the prompt: a prompt is sent before the start reply arrives, and the reply is drawn afterwards', async () => {
    const held = Promise.withResolvers<void>();
    const { app, backend } = await start({ startWarnings: [{ message: USER_FACT, asked: false }], startWarningsHeld: held.promise }, STARTUP, { screen: 'scrollback' });
    await startAsked(backend);
    await enter(app, 'go');
    await pollUntil(() => backend.started.length === 1, { description: 'the prompt to start its run', ...BOUND });
    held.resolve();
    await untilOutput(app, USER_FACT);
    app.unmount();
  });

  it('a quick first prompt: the fact its run showed and the one the start reply gives each appear once', async () => {
    const held = Promise.withResolvers<void>();
    const { app, backend } = await start({ startWarnings: [{ message: SKILL_FACT, asked: false }], startWarningsHeld: held.promise }, STARTUP);
    await startAsked(backend);
    await enter(app, 'go');
    await pollUntil(() => backend.started.length === 1, { description: 'the prompt to start its run', ...BOUND });
    backend.emit(frame({ type: 'notice', level: 'warning', code: 'file_warning', message: USER_FACT }));
    await untilFrame(app, USER_FACT);
    held.resolve();
    const screen = await untilFrame(app, (now) => now.includes(USER_FACT) && now.includes(SKILL_FACT));
    expect(timesIn(screen, USER_FACT)).toBe(1);
    expect(timesIn(screen, SKILL_FACT)).toBe(1);
    backend.finish(runView());
    app.unmount();
  });

  it('a failing start request shows the sentence a failing start source shows, and blocks nothing', async () => {
    const { app, backend } = await start({ startWarningsFailure: new Error('the runtime refused') }, STARTUP, { screen: 'scrollback' });
    await startAsked(backend);
    await untilOutput(app, 'startup notices unavailable: the runtime refused');
    await enter(app, 'go');
    await pollUntil(() => backend.started.length === 1, { description: 'the prompt to start its run', ...BOUND });
    app.unmount();
  });
});

describe('the banner drawn again on the same screen leaves out the warnings it showed (warnings once, design 3.5)', () => {
  it('/clear: the update notice is drawn again, the fact is not, and the start route is not asked again', async () => {
    const { app, backend } = await start({ startupNotices: [UPDATE_NOTICE], startWarnings: [{ message: USER_FACT, asked: false }] }, STARTUP, { screen: 'scrollback' });
    await startAsked(backend);
    await untilFrame(app, (now) => now.includes(`! ${USER_FACT}`) && now.includes(`! ${UPDATE_NOTICE}`));
    await enter(app, 'go');
    await pollUntil(() => backend.started.length === 1, { description: 'the first prompt to start its run', ...BOUND });
    backend.finish(runView());
    await enter(app, '/clear');
    await pollUntil(() => backend.clientRecordCalls.some((call) => call.startsWith('attach:clear:')), { description: 'the clear attach', ...BOUND });
    const redrawn = await untilFrame(app, (now) => now.includes(`! ${UPDATE_NOTICE}`) && !now.includes('> go'));
    expect(redrawn).not.toContain(USER_FACT);
    await enter(app, 'next');
    await pollUntil(() => backend.started.length === 2, { description: 'a prompt after /clear to start its run', ...BOUND });
    expect(startCalls(backend)).toEqual(['start-warnings:session-1']);
    app.unmount();
  });

  it('/resume inside the running UI: the update notice is drawn again, the fact is not, and the start route is not asked again', async () => {
    const { app, backend } = await start({ conversations: [HERE], startupNotices: [UPDATE_NOTICE], startWarnings: [{ message: USER_FACT, asked: false }] }, { ...STARTUP, now: () => NOW }, { screen: 'scrollback' });
    await startAsked(backend);
    await untilFrame(app, (now) => now.includes(`! ${USER_FACT}`) && now.includes(`! ${UPDATE_NOTICE}`));
    const beforeResume = app.frames.length;
    await enter(app, '/resume aaaaaaaa');
    await pollUntil(() => backend.clientRecordCalls.includes(`attach:resume:${HERE.session.id}`), { description: 'the resume attach', ...BOUND });
    let redrawn: string | undefined;
    await pollUntil(
      () => {
        redrawn = app.frames.slice(beforeResume).find((now) => now.includes(`! ${UPDATE_NOTICE}`) && now.includes('It is fixed.'));
        return redrawn !== undefined;
      },
      { description: 'the resumed scrollback frame with banner update notice and reply', ...BOUND },
    );
    expect(redrawn).not.toContain(USER_FACT);
    await enter(app, 'next');
    await pollUntil(() => backend.started.length === 1, { description: 'a prompt after /resume to start its run', ...BOUND });
    expect(startCalls(backend)).toEqual(['start-warnings:session-1']);
    app.unmount();
  });
});
