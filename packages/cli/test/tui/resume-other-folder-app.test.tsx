import { pollUntil } from '@momonga/testkit';
import { messageOf } from '@momonga/protocol';
import { describe, expect, it } from 'vitest';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import { resumedInNoticeSource } from '../../src/tui/notices.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { startRecorded } from '../client/client-fixtures.ts';
import { SESSION, runView } from '../fake-backend.ts';
import { type } from '../tui-harness.tsx';

const NOW = 10_000_000_000;
const OTHER = '/work/other';
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*mode: \w+ \(shift\+tab\)/;
const HERE = '/work/project';

const ELSEWHERE: FakeConversation = {
  session: { id: 'cccccccc33333333', createdAt: NOW - 1000, cwd: OTHER },
  firstPrompt: 'work over there',
  runs: [{ id: 'there-1', frames: [] }],
};

const SAME_FOLDER: FakeConversation = {
  session: { id: 'dddddddd44444444', createdAt: NOW - 2000, cwd: HERE },
  firstPrompt: 'work here',
  runs: [{ id: 'here-1', frames: [] }],
};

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

const occurrences = (text: string, part: string): number => text.split(part).length - 1;

describe('/resume <id> of a session of another folder (11)', () => {
  it('only looks the session up, then detaches with resume and leaves the TUI to relaunch it resuming that session by its full id', async () => {
    const started = startRecorded({ conversations: [ELSEWHERE] }, { now: () => NOW });
    await idleAfterAFirstRun(started);

    await enter(started.app, '/resume cccccccc');
    await pollUntil(() => started.outcomes.length > 0, { description: 'the TUI left', boundMs: 3000 });

    expect(started.outcomes).toEqual([{ relaunchResuming: 'cccccccc33333333', screen: { carry: 'session-1' } }]);
    expect(started.log.filter((entry) => !entry.startsWith('opened:'))).toEqual(['attach:startup:session-1', 'detach:resume', 'exit:{"relaunchResuming":"cccccccc33333333","screen":{"carry":"session-1"}}']);
    expect(started.log).not.toContain('opened:cccccccc33333333');
    expect(started.backend.calls).toContain('locate:cccccccc');
    expect(started.backend.calls.filter((call) => call.startsWith('resume:') || call === 'continue')).toEqual([]);
    expect(started.backend.calls.filter((call) => call.startsWith('setMode') || call.startsWith('setModel') || call.startsWith('setEffort'))).toEqual([]);
    started.app.unmount();
  });

  it('resumes in place, as today, a session the lookup names as one of this folder', async () => {
    const started = startRecorded({ conversations: [SAME_FOLDER] }, { now: () => NOW });
    await idleAfterAFirstRun(started);

    await enter(started.app, '/resume dddddddd');
    await started.backend.called('resume:dddddddd');
    await pollUntil(() => started.log.includes('opened:dddddddd44444444'), { description: 'the session was resumed in place', boundMs: 3000 });

    expect(started.outcomes).toEqual([]);
    expect(started.backend.calls).toContain('locate:dddddddd');
    started.app.unmount();
  });
});

describe('Resumed in <folder>. in the terminal UI (11)', () => {
  it('is the one notice of its notice source', async () => {
    expect(await resumedInNoticeSource(HERE)({ runtime: {} as RuntimeClient, session: { ...SESSION } })).toEqual([messageOf('resumedInFolder', 'cli', { folder: HERE })]);
    expect(messageOf('resumedInFolder', 'cli', { folder: HERE })).toBe(`Resumed in ${HERE}.`);
  });

  it('is shown once inside the screen, among the other notices of the opened session', async () => {
    const resumed = await resumedInNoticeSource(HERE)({ runtime: {} as RuntimeClient, session: { ...SESSION } });
    const moved: FakeConversation = { ...ELSEWHERE, session: { ...ELSEWHERE.session, cwd: HERE } };
    const other = 'momonga: another notice of the opened session';
    const { app, outcomes } = startRecorded({ conversations: [moved], startupNotices: [other, ...resumed] }, { reopen: { kind: 'id', id: 'cccccccc33333333' }, startup: { version: '1.0.0', home: '/home/u' }, now: () => NOW } as never);

    await pollUntil(() => app.lastFrame()?.includes(`Resumed in ${HERE}.`) === true && app.lastFrame()?.includes(other) === true, { description: 'the notices are shown', boundMs: 3000 });
    expect(occurrences(app.lastFrame() ?? '', `Resumed in ${HERE}.`)).toBe(1);
    expect(outcomes).toEqual([]);
    app.unmount();
  });
});
