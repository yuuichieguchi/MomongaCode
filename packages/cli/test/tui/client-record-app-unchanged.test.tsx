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
const BOUND = { boundMs: 5000 };

const framesOf = (runId: string, sessionId: string, events: readonly Record<string, unknown>[]): RunEventFrame[] =>
  events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId, sessionId, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));

const ended = { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' };

const HERE: FakeConversation = {
  session: { id: 'aaaaaaaa11111111', createdAt: NOW - 1000, model: SESSION.model },
  firstPrompt: 'fix the login bug',
  runs: [{ id: 'here-run', frames: framesOf('here-run', 'aaaaaaaa11111111', [{ type: 'user.message', text: 'fix the login bug' }, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'It is fixed.' }, ended]) }],
};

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

describe('what the terminal UI shows and does at open, exit, /clear and /resume is unchanged (design §3.3)', () => {
  it('opens the session at the first prompt and names it at /exit', async () => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    await enter(started.app, '/exit');
    expect(await started.exited).toEqual({ reopen: 'session-1' });
    expect(started.log[0]).toBe('opened:session-1');
    started.app.unmount();
  });

  it.each([
    ['ctrl+d', KEYS.ctrlD, 'Press ctrl+d again to exit'],
    ['ctrl+c', KEYS.ctrlC, 'Press ctrl+c again to exit'],
  ])('exits at %s pressed twice at the prompt, naming the session', async (_name, key, hint) => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'go');
    started.app.stdin.write(key);
    await untilFrame(started.app, hint);
    started.app.stdin.write(key);
    expect(await started.exited).toEqual({ reopen: 'session-1' });
    started.app.unmount();
  });

  it('shows the resumed conversation for --resume and for --continue', async () => {
    for (const reopen of [{ kind: 'id', id: 'aaaaaaaa' }, { kind: 'newest' }] as const) {
      const started = startRecorded({ conversations: [HERE] }, { reopen, now: () => NOW });
      await untilFrame(started.app, 'It is fixed.');
      expect(started.log[0]).toBe('opened:aaaaaaaa11111111');
      started.app.unmount();
    }
  });

  it('/clear opens a new session and /resume <id> of this folder shows that conversation', async () => {
    const started = startRecorded({ conversations: [HERE] }, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await prompted(started, 'first task');
    await enter(started.app, '/clear');
    await pollUntil(() => started.log.includes('opened:session-2'), { description: 'the new session', ...BOUND });
    await untilFrame(started.app, IDLE);
    await enter(started.app, '/resume aaaaaaaa');
    await untilFrame(started.app, 'It is fixed.');
    expect(started.log.filter((entry) => entry.startsWith('opened:'))).toEqual(['opened:session-1', 'opened:session-2', 'opened:aaaaaaaa11111111']);
    started.app.unmount();
  });
});

describe('exit without a session and an adopted terminal UI are unchanged (design §3.3)', () => {
  it('exits naming no session when nothing was sent', async () => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, 'mode: manual');
    await enter(started.app, '/exit');
    expect(await started.exited).toEqual({});
    expect(started.log).toEqual(['opened:session-1', 'attach:startup:session-1', 'detach:prompt_input_exit', 'exit:{}']);
    started.app.unmount();
  });

  it('shows the conversation of an adopted record written by an older version', async () => {
    const record = { format: HANDOVER_FORMAT, fromVersion: '1.2.3', toVersion: '1.2.4', session: HERE.session.id, lastSeq: {}, kind: 'tui', neg: 'kitty', hint: 'shift+enter', size: { columns: 120, rows: 40 }, input: { text: '', cursor: 0, historyIndex: null }, attachments: [], notes: [] } as TuiRecord;
    const started = startRecorded({ conversations: [HERE] }, { now: () => NOW, adoption: { record, attached: () => undefined } });
    await untilFrame(started.app, 'It is fixed.');
    started.app.unmount();
  });
});
