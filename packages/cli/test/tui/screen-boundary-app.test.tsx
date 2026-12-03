import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { startRecorded } from '../client/client-fixtures.ts';
import { SESSION, runView } from '../fake-backend.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { type } from '../tui-harness.tsx';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';

const NOW = 10_000_000_000;
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*◇ \w+/;
const BOUND = { boundMs: 3000 };

const conversation = (id: string, prompt: string, cwd?: string): FakeConversation => ({
  session: { id, createdAt: NOW - 1000, model: SESSION.model, ...(cwd === undefined ? {} : { cwd }) },
  firstPrompt: prompt,
  runs: [{ id: `${id}-run`, frames: [] }],
});

const HERE = conversation('aaaaaaaa11111111', 'fix the login bug');
const ELSEWHERE = conversation('cccccccc33333333', 'work over there', '/work/other');

const enter = async (app: Parameters<typeof type>[0], text: string): Promise<void> => {
  await type(app, text, text);
  app.stdin.write(KEYS.enter);
};

const idleAfterAFirstRun = async (started: ReturnType<typeof startRecorded>): Promise<void> => {
  await untilFrame(started.app, '◇ manual');
  await enter(started.app, 'go');
  await untilOutput(started.app, '> go');
  await started.backend.called('openSession');
  started.backend.finish(runView());
  await untilFrame(started.app, IDLE);
};

const screensOf = (calls: readonly string[]): string[] => calls.filter((call) => call.startsWith('screen:'));

const adopted = (): TuiRecord =>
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
    clientId: 'client-7',
  }) as TuiRecord;

describe('the terminal UI names the screen when it reopens a session (warnings once, design 3.5)', () => {
  it('reopens the session of --resume <id> at launch as a new screen', async () => {
    const started = startRecorded({ conversations: [HERE] }, { reopen: { kind: 'id', id: 'aaaaaaaa' }, now: () => NOW });
    await pollUntil(() => started.log.includes(`attach:resume:${HERE.session.id}`), { description: 'the resume attach', ...BOUND });

    expect(screensOf(started.backend.calls)).toEqual(['screen:resume:aaaaaaaa:"new"']);
    started.app.unmount();
  });

  it('reopens the newest session of --continue at launch as a new screen', async () => {
    const started = startRecorded({ conversations: [HERE] }, { reopen: { kind: 'newest' }, now: () => NOW });
    await pollUntil(() => started.log.includes(`attach:resume:${HERE.session.id}`), { description: 'the resume attach', ...BOUND });

    expect(screensOf(started.backend.calls)).toEqual(['screen:continue:"new"']);
    started.app.unmount();
  });

  it('/resume inside the running UI carries the screen of the session it leaves', async () => {
    const started = startRecorded({ conversations: [HERE] }, { now: () => NOW });
    await idleAfterAFirstRun(started);

    await enter(started.app, '/resume aaaaaaaa');
    await pollUntil(() => started.log.includes(`attach:resume:${HERE.session.id}`), { description: 'the resume attach', ...BOUND });

    expect(screensOf(started.backend.calls)).toEqual([`screen:resume:aaaaaaaa:${JSON.stringify({ carry: SESSION.id })}`]);
    started.app.unmount();
  });

  it('a handover adoption names no screen, while a launch --resume of the same session names a new one', async () => {
    const adopting = startRecorded({ conversations: [HERE] }, { now: () => NOW, adoption: { record: adopted(), attached: () => undefined } });
    await pollUntil(() => adopting.log.some((entry) => entry.startsWith('adopt:')), { description: 'the reconnect of the adoption', ...BOUND });
    const adoptionScreens = screensOf(adopting.backend.calls);
    adopting.app.unmount();
    const launched = startRecorded({ conversations: [HERE] }, { reopen: { kind: 'id', id: HERE.session.id }, now: () => NOW });
    await pollUntil(() => launched.log.includes(`attach:resume:${HERE.session.id}`), { description: 'the resume attach', ...BOUND });

    expect(adoptionScreens).toEqual([`screen:resume:${HERE.session.id}:none`]);
    expect(screensOf(launched.backend.calls)).toEqual([`screen:resume:${HERE.session.id}:"new"`]);
    launched.app.unmount();
  });

  it('a UI relaunched by /resume to another folder reopens that session with the screen it was handed', async () => {
    const started = startRecorded({ conversations: [HERE] }, { reopen: { kind: 'id', id: HERE.session.id }, screen: { carry: 'session-9' }, now: () => NOW } as Parameters<typeof startRecorded>[1]);
    await pollUntil(() => started.log.includes(`attach:resume:${HERE.session.id}`), { description: 'the resume attach', ...BOUND });

    expect(screensOf(started.backend.calls)).toEqual([`screen:resume:${HERE.session.id}:${JSON.stringify({ carry: 'session-9' })}`]);
    started.app.unmount();
  });

  it('/resume to a session of another folder leaves to relaunch with the screen of the session it leaves', async () => {
    const started = startRecorded({ conversations: [ELSEWHERE] }, { now: () => NOW });
    await idleAfterAFirstRun(started);

    await enter(started.app, '/resume cccccccc');
    await pollUntil(() => started.outcomes.length > 0, { description: 'the TUI left', ...BOUND });

    expect(started.outcomes).toEqual([{ relaunchResuming: ELSEWHERE.session.id, screen: { carry: SESSION.id } }]);
    expect(screensOf(started.backend.calls)).toEqual([]);
    started.app.unmount();
  });
});
