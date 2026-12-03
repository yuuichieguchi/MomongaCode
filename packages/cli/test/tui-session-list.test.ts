import { describe, expect, it } from 'vitest';
import type { RunView, SessionView } from '../src/client/views.ts';
import type { RunEventFrame } from '../src/client/runtime-client.ts';
import { SESSION_READS_AT_ONCE, listedSessions } from '../src/tui/session-list.ts';
import type { SessionReads } from '../src/tui/session-list.ts';
import { SESSION, runView } from './fake-backend.ts';
import { frame } from './tui-harness.tsx';

const CWD = '/work/project';

const stored = (count: number): SessionView[] => Array.from({ length: count }, (_, index) => ({ ...SESSION, id: `s${index}`, cwd: CWD, createdAt: 100 + index, latestRunId: `r${index}` }));

const gatedReads = (sessions: readonly SessionView[]) => {
  const started: string[] = [];
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const awaited: { count: number; reached: PromiseWithResolvers<void> }[] = [];
  let reading = 0;
  let most = 0;
  const gateOf = (sessionId: string): PromiseWithResolvers<void> => {
    const gate = gates.get(sessionId) ?? Promise.withResolvers<void>();
    gates.set(sessionId, gate);
    return gate;
  };
  const reads: SessionReads = {
    listSessions: async () => [...sessions],
    listRuns: async (sessionId): Promise<RunView[]> => {
      started.push(sessionId);
      reading += 1;
      most = Math.max(most, reading);
      for (const wait of awaited) if (started.length >= wait.count) wait.reached.resolve();
      await gateOf(sessionId).promise;
      reading -= 1;
      return [runView({ id: `second-${sessionId}`, sessionId, ordinal: 2 }), runView({ id: `first-${sessionId}`, sessionId, ordinal: 1 }), runView({ id: `child-${sessionId}`, sessionId, ordinal: 3, parentRunId: `first-${sessionId}` })];
    },
    streamEvents: async function* (runId): AsyncGenerator<RunEventFrame> {
      yield frame({ type: 'user.message', text: `prompt of ${runId}` });
    },
  };
  const startedAtLeast = (count: number): Promise<void> => {
    const reached = Promise.withResolvers<void>();
    if (started.length >= count) reached.resolve();
    else awaited.push({ count, reached });
    return reached.promise;
  };
  return { reads, started, startedAtLeast, mostAtOnce: (): number => most, release: (sessionId: string): void => gateOf(sessionId).resolve() };
};

describe('the sessions /resume lists (cli-tui-23)', () => {
  it('reads the sessions of a batch together and never more than the bound at once', async () => {
    const sessions = stored(SESSION_READS_AT_ONCE + 2);
    const { reads, started, startedAtLeast, mostAtOnce, release } = gatedReads(sessions);
    const listing = listedSessions(reads, CWD, new AbortController().signal);
    await startedAtLeast(SESSION_READS_AT_ONCE);
    expect(started).toHaveLength(SESSION_READS_AT_ONCE);
    for (const id of started.slice()) release(id);
    await startedAtLeast(sessions.length);
    expect(started).toHaveLength(sessions.length);
    for (const session of sessions) release(session.id);
    const listed = await listing;
    expect(mostAtOnce()).toBe(SESSION_READS_AT_ONCE);
    expect(listed.map((session) => session.id)).toEqual(sessions.map((session) => session.id).reverse());
  });

  it('gives each session its first prompt and the count of its own runs, newest first, the open one included, without the ones with no run', async () => {
    const sessions = [...stored(3), { ...SESSION, id: 'empty', cwd: CWD, createdAt: 500, latestRunId: null }];
    const { reads, release } = gatedReads(sessions);
    for (const session of sessions) release(session.id);
    expect(await listedSessions(reads, CWD, new AbortController().signal)).toEqual([
      { id: 's2', createdAt: 102, runs: 2, firstPrompt: 'prompt of first-s2' },
      { id: 's1', createdAt: 101, runs: 2, firstPrompt: 'prompt of first-s1' },
      { id: 's0', createdAt: 100, runs: 2, firstPrompt: 'prompt of first-s0' },
    ]);
  });
});

describe('the title of a listed session (real-use-24)', () => {
  it('is the first message the person wrote, not a command such as /compact that started the first run', async () => {
    const prompts: Readonly<Record<string, string>> = { 'r-1': '/compact', 'r-2': 'remember the codeword banana' };
    const reads: SessionReads = {
      listSessions: async () => [{ ...SESSION, id: 's1', cwd: CWD, createdAt: 100, latestRunId: 'r-2' }],
      listRuns: async (sessionId) => [runView({ id: 'r-1', sessionId, ordinal: 1 }), runView({ id: 'r-2', sessionId, ordinal: 2 })],
      streamEvents: async function* (runId): AsyncGenerator<RunEventFrame> {
        yield frame({ type: 'user.message', text: prompts[runId] ?? '' });
      },
    };
    const [listed] = await listedSessions(reads, CWD, new AbortController().signal);
    expect(listed?.firstPrompt).toBe('remember the codeword banana');
  });
});

describe('the sessions with a live terminal and no run (terminal-pane H3, D19)', () => {
  const runless = (id: string, createdAt: number, cwd = CWD): SessionView => ({ ...SESSION, id, cwd, createdAt, latestRunId: null, latestRunAt: null });

  it('H2 lists the run-less sessions of the folder named in the live set, ranked by createdAt with the others, with no runs and an empty first prompt', async () => {
    const sessions = [...stored(2), runless('live-new', 300), runless('live-old', 50), runless('dead', 200)];
    const { reads, release } = gatedReads(sessions);
    for (const session of sessions) release(session.id);
    const withoutRuns: SessionReads = { ...reads, listRuns: async (sessionId) => (sessionId.startsWith('live-') ? [] : reads.listRuns(sessionId)) };
    expect(await listedSessions(withoutRuns, CWD, new AbortController().signal, new Set(['live-new', 'live-old', 'elsewhere']))).toEqual([
      { id: 'live-new', createdAt: 300, runs: 0, firstPrompt: '' },
      { id: 's1', createdAt: 101, runs: 2, firstPrompt: 'prompt of first-s1' },
      { id: 's0', createdAt: 100, runs: 2, firstPrompt: 'prompt of first-s0' },
      { id: 'live-old', createdAt: 50, runs: 0, firstPrompt: '' },
    ]);
  });

  it('lists the open session with a live terminal in its createdAt place', async () => {
    const sessions = [...stored(2), runless('open', 50)];
    const { reads, release } = gatedReads(sessions);
    for (const session of sessions) release(session.id);
    const withoutRuns: SessionReads = { ...reads, listRuns: async (sessionId) => (sessionId === 'open' ? [] : reads.listRuns(sessionId)) };
    expect(await listedSessions(withoutRuns, CWD, new AbortController().signal, new Set(['open']))).toEqual([
      { id: 's1', createdAt: 101, runs: 2, firstPrompt: 'prompt of first-s1' },
      { id: 's0', createdAt: 100, runs: 2, firstPrompt: 'prompt of first-s0' },
      { id: 'open', createdAt: 50, runs: 0, firstPrompt: '' },
    ]);
  });
});
