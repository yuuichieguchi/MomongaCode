import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FIRST_GENERATION, generationLayout } from '@momonga/foundation';
import type { RuntimeStore } from '@momonga/store';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createFakeClock, pollUntil, prepareGenerationForTest } from '@momonga/testkit';
import type { TrackedChild } from '@momonga/testkit';
import { startLockHolder } from '@momonga/testkit';
import { openStoreAt } from '../../../store/test/helpers.ts';
import { attach, row } from '../../../store/test/client-fixtures.ts';
import { PERSON_CAPABILITY_TEST_HEADER, personCapabilityFileOf } from '../service/helpers.ts';
import { RUNTIME_VERSION, STACK_MODEL, launchRuntime, readDb, scopedPaths, sessionEnvFor, startStack } from './run-helpers.ts';
import type { RunHome, Stack } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const OTHER_GENERATION = FIRST_GENERATION + 2;
const END_HOOKS = { SessionEnd: [{ hooks: [{ type: 'command', command: 'true' }] }] };
const CONDITION_MS = 15_000;

const dbPathOf = (temp: RunHome): string => {
  const dbPath = scopedPaths(temp).databases.runtime;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  return dbPath;
};

const seed = <T>(temp: RunHome, generation: number, write: (store: RuntimeStore) => T): T => {
  const store = openStoreAt(dbPathOf(temp), createFakeClock(Date.now()), { generation, home: temp.home });
  try {
    return write(store);
  } finally {
    store.close();
  }
};

const sessionIn = (store: RuntimeStore, temp: RunHome) => store.createSession({ cwd: temp.project, env: { ...sessionEnvFor(temp.home) }, permissionMode: 'manual', model: STACK_MODEL });

const stateOf = (temp: RunHome, clientId: string): string | undefined => readDb<{ state: string }>(dbPathOf(temp), 'SELECT state FROM client_records WHERE client_id = ?', clientId)[0]?.state;

const recordOf = (temp: RunHome, clientId: string) => readDb<{ state: string; holder: number | null; awaiting_since: number | null }>(dbPathOf(temp), 'SELECT state, holder, awaiting_since FROM client_records WHERE client_id = ?', clientId)[0];

const statusOf = (temp: RunHome, rowId: string): string | undefined => readDb<{ status: string }>(dbPathOf(temp), 'SELECT status FROM hook_rows WHERE id = ?', rowId)[0]?.status;

const sessionRows = (temp: RunHome, sessionId: string, event: string) => readDb<{ client_id: string | null; payload_json: string }>(dbPathOf(temp), 'SELECT client_id, payload_json FROM hook_rows WHERE session_id = ? AND event = ? ORDER BY seq', sessionId, event);

const within = (condition: () => boolean, boundMs = CONDITION_MS): Promise<boolean> =>
  pollUntil(condition, { description: 'the condition of the case', boundMs }).then(
    () => true,
    () => false,
  );

const holdGeneration = async (context: Parameters<typeof startLockHolder>[0], temp: RunHome, generation: number): Promise<TrackedChild> => {
  prepareGenerationForTest(temp.home, generation, RUNTIME_VERSION);
  return startLockHolder(context, generationLayout(path.dirname(temp.paths.root), generation).locks.supervisor);
};

const holdOwnSupervisor = (context: Parameters<typeof startLockHolder>[0], temp: RunHome): Promise<TrackedChild> =>
  startLockHolder(context, generationLayout(path.dirname(temp.paths.root), FIRST_GENERATION).locks.supervisor);

const release = async (holder: TrackedChild): Promise<void> => {
  if (holder.exitCode !== null || holder.signalCode !== null) return;
  const exited = new Promise((resolve) => holder.once('exit', resolve));
  holder.kill('SIGKILL');
  await exited;
};

const reconnect = async (launched: Awaited<ReturnType<typeof launchRuntime>>, temp: RunHome, sessionId: string, clientId: string): Promise<{ status: number; first: string }> => {
  const controller = new AbortController();
  try {
    const response = await launched.client.request({
      method: 'POST',
      path: '/v1/clients',
      headers: { [PERSON_CAPABILITY_TEST_HEADER]: fs.readFileSync(personCapabilityFileOf(temp.home), 'utf8'), accept: 'text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, kind: 'tui', source: 'reconnect', follows: true, values: { SURFACE_ID: 'surface-1' }, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z', clientId }),
      signal: controller.signal,
    });
    if (response.status !== 201) return { status: response.status, first: await response.text() };
    for await (const chunk of response.body) return { status: response.status, first: new TextDecoder().decode(chunk) };
    return { status: response.status, first: '' };
  } finally {
    controller.abort();
  }
};

const seedRecords = (stack: Stack) =>
  seed(stack.temp, FIRST_GENERATION, (store) => {
    const session = sessionIn(store, stack.temp);
    const own = attach(store, session.id);
    const awaiting = attach(store, session.id);
    store.clients.streamEnded(awaiting.clientId, 'holder');
    const closed = attach(store, session.id);
    store.clients.detach(closed.clientId, 'other');
    return { session, own, awaiting, closed, awaitingSince: store.clients.get(awaiting.clientId) };
  });

describe('§3.3 (d) a runtime process started again in its generation marks the open records of its generation awaiting before it serves', () => {
  it('marks its own open record awaiting and leaves those held by another generation and those already awaiting or closed as they were; the client reconnects with the same client id and no SessionStart or SessionEnd row', async (context) => {
    const stack = await startStack({}, { hooks: { ...END_HOOKS, SessionStart: [{ hooks: [{ type: 'command', command: 'true' }] }] } });
    const { temp } = stack;
    const supervisor = await holdOwnSupervisor(context, temp);
    const other = await holdGeneration(context, temp, OTHER_GENERATION);
    const seeded = seedRecords(stack);
    const foreign = seed(temp, OTHER_GENERATION, (store) => attach(store, seeded.session.id));
    const awaitingBefore = recordOf(temp, seeded.awaiting.clientId);
    const launched = await launchRuntime(temp);
    expect({
      own: stateOf(temp, seeded.own.clientId),
      foreign: recordOf(temp, foreign.clientId),
      awaiting: recordOf(temp, seeded.awaiting.clientId),
      closed: stateOf(temp, seeded.closed.clientId),
    }).toEqual({ own: 'awaiting', foreign: { state: 'open', holder: OTHER_GENERATION, awaiting_since: null }, awaiting: awaitingBefore, closed: 'closed' });
    const answer = await reconnect(launched, temp, seeded.session.id, seeded.own.clientId);
    expect({ status: answer.status, sameId: answer.first.includes(seeded.own.clientId), state: stateOf(temp, seeded.own.clientId) }).toEqual({ status: 201, sameId: true, state: 'open' });
    expect({ starts: sessionRows(temp, seeded.session.id, 'SessionStart'), ends: sessionRows(temp, seeded.session.id, 'SessionEnd').filter((written) => written.client_id === seeded.own.clientId) }).toEqual({ starts: [], ends: [] });
    await release(other);
    await release(supervisor);
  });

  it('a client that does not come back is closed when the bound passes, with SessionEnd other, once', async (context) => {
    const stack = await startStack({}, { hooks: END_HOOKS });
    const { temp } = stack;
    const supervisor = await holdOwnSupervisor(context, temp);
    const seeded = seedRecords(stack);
    await launchRuntime(temp, { clientReadyBoundOfStallMs: async () => 300 });
    const closed = await within(() => stateOf(temp, seeded.own.clientId) === 'closed');
    const ends = sessionRows(temp, seeded.session.id, 'SessionEnd').filter((written) => written.client_id === seeded.own.clientId).map((written) => JSON.parse(written.payload_json).reason);
    expect({ closed, ends }).toEqual({ closed: true, ends: ['other'] });
    await release(supervisor);
  });
});

const seedQueue = (temp: RunHome, generation = FIRST_GENERATION) =>
  seed(temp, generation, (store) => {
    const session = sessionIn(store, temp);
    const [first, second] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'true', cwd: temp.project }), row({ kind: 'queue', command: 'true', cwd: temp.project })]).written;
    if (first === undefined || second === undefined) throw new Error('expected two rows');
    return { session, first, second };
  });

describe('§5.2 daemon stop: whether a start drops the waiting async hooks is the stored fact of its generation', () => {
  it('the first start of a generation with no other generation live drops the waiting queue rows and the queue row left running', async () => {
    const stack = await startStack();
    const { temp } = stack;
    const left = seed(temp, FIRST_GENERATION, (store) => {
      const session = sessionIn(store, temp);
      const [running, waiting] = store.hookHost.write(session.id, [row({ kind: 'queue', command: 'true', cwd: temp.project }), row({ kind: 'queue', command: 'true', cwd: temp.project })]).written;
      if (running === undefined || waiting === undefined) throw new Error('expected two rows');
      store.hookHost.start(running.id, FIRST_GENERATION);
      return { running, waiting };
    });
    await launchRuntime(temp);
    expect([statusOf(temp, left.running.id), statusOf(temp, left.waiting.id)]).toEqual(['dropped', 'dropped']);
  });

  it('a later process of a generation whose start was handled drops nothing: the waiting queue rows stay and run afterwards', async () => {
    const stack = await startStack();
    const { temp } = stack;
    const first = await launchRuntime(temp);
    await first.handle.close();
    const queued = seedQueue(temp);
    await launchRuntime(temp);
    const after = [statusOf(temp, queued.first.id), statusOf(temp, queued.second.id)];
    const ran = await within(() => statusOf(temp, queued.first.id) === 'done' && statusOf(temp, queued.second.id) === 'done');
    expect({ after: after.map((status) => status === 'dropped'), ran, final: [statusOf(temp, queued.first.id), statusOf(temp, queued.second.id)] }).toEqual({ after: [false, false], ran: true, final: ['done', 'done'] });
  });

  it('the first start beside a live generation drops nothing and is recorded, so the same generation started again alone drops nothing either', async (context) => {
    const stack = await startStack();
    const { temp } = stack;
    const other = await holdGeneration(context, temp, OTHER_GENERATION);
    const beside = seedQueue(temp);
    const first = await launchRuntime(temp);
    expect([statusOf(temp, beside.first.id), statusOf(temp, beside.second.id)].map((status) => status === 'dropped')).toEqual([false, false]);
    await first.handle.close();
    await release(other);
    const alone = seedQueue(temp);
    await launchRuntime(temp);
    expect([statusOf(temp, alone.first.id), statusOf(temp, alone.second.id)].map((status) => status === 'dropped')).toEqual([false, false]);
  });
});
