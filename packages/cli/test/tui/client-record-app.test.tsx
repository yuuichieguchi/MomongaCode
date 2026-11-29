import { pollUntil } from '@momonga/testkit';
import type { PublicRunEvent } from '@momonga/protocol';
import { describe, expect, it } from 'vitest';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { startRecorded } from '../client/client-fixtures.ts';
import { SESSION, runView } from '../fake-backend.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { type } from '../tui-harness.tsx';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';

const NOW = 10_000_000_000;
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*mode: \w+ \(shift\+tab\)/;
const BOUND = { boundMs: 2000 };

const framesOf = (runId: string, sessionId: string, events: readonly Record<string, unknown>[]): RunEventFrame[] =>
  events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId, sessionId, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));

const ended = { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' };

const conversation = (id: string, prompt: string, answer: string, cwd?: string): FakeConversation => ({
  session: { id, createdAt: NOW - 1000, model: SESSION.model, ...(cwd === undefined ? {} : { cwd }) },
  firstPrompt: prompt,
  runs: [{ id: `${id}-run`, frames: framesOf(`${id}-run`, id, [{ type: 'user.message', text: prompt }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: answer }, ended]) }],
});

const HERE = conversation('aaaaaaaa11111111', 'fix the login bug', 'It is fixed.');
const ELSEWHERE = conversation('cccccccc33333333', 'work over there', 'Done there.', '/work/other');

const enter = async (app: Parameters<typeof type>[0], text: string): Promise<void> => {
  await type(app, text, `> ${text}`);
  app.stdin.write(KEYS.enter);
};

const prompted = async (started: ReturnType<typeof startRecorded>, text: string): Promise<void> => {
  await enter(started.app, text);
  await untilOutput(started.app, `> ${text}`);
  await started.backend.called('openSession');
  started.backend.finish(runView());
  await untilFrame(started.app, IDLE);
};

const ofClient = (log: readonly string[]): string[] => log.filter((entry) => !entry.startsWith('opened:'));

describe('the terminal UI attaches when a session is opened (design §3.3 TUI)', () => {
  it('attaches with startup on the new session it opens for the first prompt', async () => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    expect(started.log.slice(0, 2)).toEqual(['opened:session-1', 'attach:startup:session-1']);
    started.app.unmount();
  });

  it('attaches with resume for --resume', async () => {
    const started = startRecorded({ conversations: [HERE] }, { reopen: { kind: 'id', id: 'aaaaaaaa' }, now: () => NOW });
    await untilFrame(started.app, 'It is fixed.');
    await pollUntil(() => started.log.includes('attach:resume:aaaaaaaa11111111'), { description: 'the resume attach', ...BOUND });
    expect(ofClient(started.log)).toEqual(['attach:resume:aaaaaaaa11111111']);
    started.app.unmount();
  });

  it('attaches with resume for --continue', async () => {
    const started = startRecorded({ conversations: [HERE] }, { reopen: { kind: 'newest' }, now: () => NOW });
    await untilFrame(started.app, 'It is fixed.');
    await pollUntil(() => started.log.includes('attach:resume:aaaaaaaa11111111'), { description: 'the resume attach', ...BOUND });
    expect(ofClient(started.log)).toEqual(['attach:resume:aaaaaaaa11111111']);
    started.app.unmount();
  });
});

describe('/clear and /resume of a session of this folder replace the record in the attach of the new session (design §3.3, C2 row i)', () => {
  it('/clear attaches with clear on the new session and sends no separate detach', async () => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'first task');
    await enter(started.app, '/clear');
    await pollUntil(() => started.log.includes('attach:clear:session-2'), { description: 'the clear attach', ...BOUND });
    expect(ofClient(started.log)).toEqual(['attach:startup:session-1', 'attach:clear:session-2']);
    started.app.unmount();
  });

  it('/resume <id> of this folder attaches with resume on that session and sends no separate detach', async () => {
    const started = startRecorded({ conversations: [HERE] }, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    await enter(started.app, '/resume aaaaaaaa');
    await untilFrame(started.app, 'It is fixed.');
    await pollUntil(() => started.log.includes('attach:resume:aaaaaaaa11111111'), { description: 'the resume attach', ...BOUND });
    expect(ofClient(started.log)).toEqual(['attach:startup:session-1', 'attach:resume:aaaaaaaa11111111']);
    started.app.unmount();
  });
});

describe('the terminal UI detaches with prompt_input_exit when the person exits from the prompt (design §3.3, C2 row f)', () => {
  it('detaches at /exit before it leaves', async () => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    await enter(started.app, '/exit');
    expect(await started.exited).toEqual({ reopen: 'session-1' });
    expect(ofClient(started.log)).toEqual(['attach:startup:session-1', 'detach:prompt_input_exit', 'exit:{"reopen":"session-1"}']);
    started.app.unmount();
  });

  it.each([
    ['ctrl+d', KEYS.ctrlD, 'Press ctrl+d again to exit'],
    ['ctrl+c', KEYS.ctrlC, 'Press ctrl+c again to exit'],
  ])('detaches at %s pressed twice at the prompt', async (_name, key, hint) => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    started.app.stdin.write(key);
    await untilFrame(started.app, hint);
    started.app.stdin.write(key);
    expect(await started.exited).toEqual({ reopen: 'session-1' });
    expect(ofClient(started.log)).toEqual(['attach:startup:session-1', 'detach:prompt_input_exit', 'exit:{"reopen":"session-1"}']);
    started.app.unmount();
  });
});

describe('/resume of a session of another folder detaches with resume before the process is replaced (design §3.3, §11)', () => {
  it('detaches with resume and attaches nothing before it leaves to relaunch', async () => {
    const started = startRecorded({ conversations: [ELSEWHERE] }, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    await enter(started.app, '/resume cccccccc');
    await pollUntil(() => started.outcomes.length > 0, { description: 'the TUI left', ...BOUND });
    expect(ofClient(started.log)).toEqual(['attach:startup:session-1', 'detach:resume', 'exit:{"relaunchResuming":"cccccccc33333333"}']);
    started.app.unmount();
  });
});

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

describe('a terminal UI adopted after a move to a newer version (design §3.3 (e), §4)', () => {
  it('reconnects with the clientId of a record that carries one, and attaches nothing', async () => {
    const started = startRecorded({ conversations: [HERE] }, { now: () => NOW, adoption: { record: adopted('client-7'), attached: () => undefined } });
    await untilFrame(started.app, 'It is fixed.');
    await pollUntil(() => started.log.some((entry) => entry.startsWith('adopt:')), { description: 'the reconnect of the adoption', ...BOUND });
    expect(ofClient(started.log)).toEqual([`adopt:client-7:${HERE.session.id}`]);
    started.app.unmount();
  });

  it('attaches with resume for a record written by an older version, which carries no clientId', async () => {
    const started = startRecorded({ conversations: [HERE] }, { now: () => NOW, adoption: { record: adopted(), attached: () => undefined } });
    await untilFrame(started.app, 'It is fixed.');
    await pollUntil(() => started.log.some((entry) => entry.startsWith('attach:') || entry.startsWith('adopt:')), { description: 'the attach of the adoption', ...BOUND });
    expect(ofClient(started.log)).toEqual([`attach:resume:${HERE.session.id}`]);
    started.app.unmount();
  });
});
