import { describe, expect, expectTypeOf, it } from 'vitest';
import { agentStateOf, toolRowOf } from '@momonga/protocol';
import type { OwnRunEventPayload, RunEvent, RunEventPayload, RunState, SessionEvent } from '@momonga/protocol';
import { foldRunState, initialRunState, itemCountOf, itemsOfEvent } from '@momonga/store';
import { START_MS, anchorsOf, enqueue, harness, mustClaim, newSession, rawDb } from './helpers.ts';
import { encodedRunState, foldedRunState } from './run-state-codec.ts';
import { indexAll, openRun, redactor } from './search-fixture.ts';

const OWN = { trusted: true, project: '/work/a' } as const;

const SNAPSHOT_VERSION_WITHOUT_AGENT_CALLS = 26;

const AGENT_ROWS: RunEventPayload[] = [
  { type: 'agent.tool.call', callId: 'agy-1', kind: 'edit', title: 'Write a.txt', status: 'in_progress', rawInput: { Path: '/w/a.txt' }, locations: [{ path: '/w/a.txt' }] },
  { type: 'agent.tool.started', callId: 'agy-1' },
  { type: 'agent.tool.updated', callId: 'agy-1', status: 'pending', title: 'Write a.txt (pending)', locations: [{ path: '/w/a.txt' }] },
  { type: 'agent.tool.completed', callId: 'agy-1', status: 'completed', output: '', content: [{ type: 'diff', path: '/w/a.txt', newText: 'hi' }] },
];

const appended = async () => {
  const { dbPath, store } = harness();
  const session = newSession(store);
  const run = await enqueue(store, session.id, 'write a file');
  const claim = mustClaim(store, 'w1');
  expect(store.append(claim, AGENT_ROWS).kind).toBe('ok');
  const events: RunEvent[] = store.readRunEvents(run.id, 0, 1000);
  const state = events.reduce(foldRunState, initialRunState({ runId: run.id, sessionId: run.sessionId, fence: session.fenceNonce }) as RunState);
  return { dbPath, store, session, run, events, state };
};

const AGENT_READ_ROWS: RunEventPayload[] = [
  { type: 'agent.tool.call', callId: 'agy-env', kind: 'read', title: 'Read the settings', rawInput: { Path: '/work/a/.env' }, locations: [{ path: '/work/a/.env' }] },
  { type: 'agent.tool.started', callId: 'agy-env' },
  { type: 'agent.tool.updated', callId: 'agy-env', status: 'in_progress', locations: [{ path: '/work/a/config/.env.local' }] },
  { type: 'agent.tool.completed', callId: 'agy-env', status: 'completed', output: 'TOKEN=quokkasecret', content: [{ type: 'content', content: { type: 'text', text: 'TOKEN=quokkasecret' } }] },
];

const OWN_READ_ROWS: RunEventPayload[] = [
  { type: 'tool.call', callId: 'own-env', providerCallId: 'own-env', name: 'Read', kind: 'read', title: 'Read the settings', rawInput: { file_path: '/work/a/.env' }, locations: [{ path: '/work/a/.env' }] },
  { type: 'tool.completed', callId: 'own-env', status: 'completed', output: 'TOKEN=wombatsecret' },
];

const finishedWith = async (rows: readonly RunEventPayload[]) => {
  const { store } = harness();
  const { run, session, claim, finish } = await openRun(store, '/work/a', 'look around', [{ text: 'reading' }]);
  expect(store.append(claim, rows).kind).toBe('ok');
  await finish();
  return { store, run, session };
};

describe("agy's tool rows are read like MomongaCode's own tool rows", () => {
  it("fill the fields of the read view that have an ACP counterpart: the content, and the files a diff writes", () => {
    const content = [{ type: 'diff', path: '/w/a.txt', oldText: null, newText: 'hi' }, { type: 'content', content: { type: 'text', text: 'wrote it' } }];
    expect(toolRowOf({ type: 'agent.tool.completed', callId: 'c', status: 'completed', output: 'wrote it', content })).toEqual(
      toolRowOf({ type: 'tool.completed', callId: 'c', status: 'completed', output: 'wrote it', content, files: [{ path: '/w/a.txt', access: 'write' }] }),
    );
  });

  it.each([
    ['own', OWN_READ_ROWS, 'own-env', ['/work/a/.env']],
    ['agent', AGENT_READ_ROWS, 'agy-env', ['/work/a/.env', '/work/a/config/.env.local']],
  ] as const)('a %s tool row names its paths for the read-deny withholding of a history read, also when the page holds only its result', async (_who, rows, callId, paths) => {
    const { store, run } = await finishedWith(rows);
    const whole = await store.search.readRange(OWN, { runId: run.id, limit: 100, redactor });
    if (whole.kind !== 'ok') throw new Error(`expected a page, got ${whole.kind}`);
    expect(whole.callPaths[callId]).toEqual(paths);
    const resultSeq = whole.events.find((event) => event.type.endsWith('tool.completed'))?.seq ?? 0;
    const tail = await store.search.readRange(OWN, { runId: run.id, limit: 100, redactor, seqFrom: resultSeq, seqTo: resultSeq });
    if (tail.kind !== 'ok') throw new Error(`expected a page, got ${tail.kind}`);
    expect(tail.callPaths[callId]).toEqual(paths);
  });

  it('an own call names its paths for the read-deny withholding as its call lists them, a path listed twice included', async () => {
    const { store, run } = await finishedWith([
      { type: 'tool.call', callId: 'own-twice', providerCallId: 'own-twice', name: 'Read', kind: 'read', title: 'Read twice', rawInput: {}, locations: [{ path: '/work/a/.env' }, { path: '/work/a/.env', line: 2 }] },
      { type: 'tool.completed', callId: 'own-twice', status: 'completed', output: 'x' },
    ]);
    const page = await store.search.readRange(OWN, { runId: run.id, limit: 100, redactor });
    if (page.kind !== 'ok') throw new Error(`expected a page, got ${page.kind}`);
    expect(page.callPaths['own-twice']).toEqual(['/work/a/.env', '/work/a/.env']);
  });

  it.each([
    ['own', OWN_READ_ROWS, 'wombatsecret'],
    ['agent', AGENT_READ_ROWS, 'quokkasecret'],
  ] as const)('a %s tool row is indexed and found by history search, by its output and by its title', async (_who, rows, word) => {
    const { store, run } = await finishedWith(rows);
    await indexAll(store);
    expect(anchorsOf(await store.search.query(OWN, { query: word, scope: 'project' })).map((anchor) => anchor.runId)).toEqual([run.id]);
    expect(anchorsOf(await store.search.query(OWN, { query: 'settings', scope: 'project' })).map((anchor) => anchor.runId)).toEqual([run.id]);
  });

  it.each([
    ['own', OWN_READ_ROWS, ['/work/a/.env']],
    ['agent', AGENT_READ_ROWS, ['/work/a/.env', '/work/a/config/.env.local']],
  ] as const)('a %s tool row records the paths the session touched', async (_who, rows, paths) => {
    const { store, session } = await finishedWith(rows);
    expect((await store.sessionTouched.newest(session.id, 10)).map((touched) => touched.path).sort()).toEqual([...paths].sort());
  });

  it.each([
    [
      'own',
      [
        { type: 'tool.call', callId: 'own-run', providerCallId: 'own-run', name: 'Bash', kind: 'execute', title: 'npm wombattitle' },
        { type: 'tool.started', callId: 'own-run', idemKey: 'k1' },
        { type: 'tool.updated', callId: 'own-run', content: [{ type: 'text', text: 'wombatprogress' }, { type: 'content', content: { type: 'text', text: 'wombatprogress' } }] },
        { type: 'tool.completed', callId: 'own-run', status: 'completed', output: 'wombatresult' },
      ],
      'wombat',
    ],
    [
      'agent',
      [
        { type: 'agent.tool.call', callId: 'agy-run', kind: 'execute', title: 'npm koalatitle' },
        { type: 'agent.tool.started', callId: 'agy-run', content: [{ type: 'content', content: { type: 'text', text: 'koalastart' } }] },
        { type: 'agent.tool.updated', callId: 'agy-run', status: 'in_progress', content: [{ type: 'content', content: { type: 'text', text: 'koalaprogress' } }] },
        { type: 'agent.tool.completed', callId: 'agy-run', status: 'completed', output: 'koalaresult' },
      ],
      'koala',
    ],
  ] as const)('a %s call is indexed by its call and its result, and never by what its start or its updates carry', async (_who, rows, word) => {
    const { store, run } = await finishedWith(rows as unknown as RunEventPayload[]);
    await indexAll(store);
    const found = async (query: string) => anchorsOf(await store.search.query(OWN, { query, scope: 'project' })).map((anchor) => anchor.runId);
    expect(await found(`${word}title`)).toEqual([run.id]);
    expect(await found(`${word}result`)).toEqual([run.id]);
    for (const query of [`${word}start`, `${word}progress`]) expect(await found(query)).toEqual([]);
  });
});

describe("agy's tool rows are their own kinds that MomongaCode never runs", () => {
  it('are stored and read back as written', async () => {
    const { events } = await appended();
    expect(events.filter((event) => event.type.startsWith('agent.tool.')).map(({ id: _id, runId: _run, sessionId: _session, seq: _seq, step: _step, leaseToken: _lease, createdAt: _at, ...payload }) => payload)).toEqual(AGENT_ROWS);
  });

  it('make no pending call, and the fold keeps the stage of each agent call', async () => {
    const { state } = await appended();
    expect(state.pendingCalls).toEqual({});
    expect(state.agentCalls).toEqual({ 'agy-1': 'ended' });
  });

  it('make no history item', async () => {
    const { events, state, run, session } = await appended();
    const ownOnly = events.filter((candidate) => !candidate.type.startsWith('agent.tool.')).reduce(foldRunState, initialRunState({ runId: run.id, sessionId: run.sessionId, fence: session.fenceNonce }) as RunState);
    expect(state.history).toEqual(ownOnly.history);
  });

  it('cannot be given to the functions that make history items: they take only MomongaCode own rows', () => {
    expectTypeOf(itemsOfEvent).parameter(0).toEqualTypeOf<OwnRunEventPayload>();
    expectTypeOf(itemCountOf).parameter(0).toEqualTypeOf<OwnRunEventPayload>();
  });

  it('round-trip in a snapshot, and a snapshot of the version before, which has no agent calls, is refolded from the journal', async () => {
    const { store, run, state } = await appended();
    const encoded = encodedRunState(state);
    expect(encoded.read()).toEqual(state);
    encoded.mutate(`json_remove(json_set(state_json, '$.stateVersion', ${SNAPSHOT_VERSION_WITHOUT_AGENT_CALLS}), '$.agentCalls')`);
    expect(encoded.read()).toBeUndefined();
    expect(await foldedRunState(store, run.id)).toEqual(state);
  });

  it.each([
    ['without agentCalls', "json_remove(state_json, '$.agentCalls')"],
    ['with agentCalls as a list', "json_set(state_json, '$.agentCalls', json('[]'))"],
    ['with a stage that is none', `json_set(state_json, '$.agentCalls', json('{"a":"x"}'))`],
  ])('treat a snapshot of this version %s as not holding a RunState', async (_case, expression) => {
    const { state } = await appended();
    const encoded = encodedRunState(state);
    encoded.mutate(expression);
    expect(() => encoded.read()).toThrow(/RunState/);
  });

  it('make no started-call record', async () => {
    const { dbPath, run } = await appended();
    expect(rawDb(dbPath).prepare('SELECT COUNT(*) AS n FROM started_calls WHERE run_id = ?').get(run.id)).toEqual({ n: 0 });
  });
});

const insertSessionRow = (dbPath: string, sessionId: string, payload: Record<string, unknown>): void => {
  rawDb(dbPath)
    .prepare('INSERT INTO events (run_id, session_id, seq, step, lease_token, created_at, type, payload_json) VALUES (NULL, ?, NULL, NULL, NULL, ?, ?, ?)')
    .run(sessionId, START_MS, String(payload['type']), JSON.stringify(payload));
};

const COMMANDS = [{ name: 'compact', description: 'Compact the conversation now.' }, { name: 'goal', description: 'Run until the goal is met.', input: { hint: 'the goal' } }];
const CONFIG_OPTIONS = [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }];

describe('the session events agent.state and agent.session', () => {
  it('are read back as written', () => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    const written = [
      { type: 'agent.state', fact: 'commands', commands: COMMANDS },
      { type: 'agent.state', fact: 'mode', mode: 'default' },
      { type: 'agent.state', fact: 'configOptions', configOptions: CONFIG_OPTIONS },
      { type: 'agent.state', fact: 'usage', used: 12, size: 1000 },
      { type: 'agent.session', profile: 'antigravity', agentSessionId: 'agy-session', throughRunId: 'run-1' },
    ];
    for (const payload of written) insertSessionRow(dbPath, session.id, payload);
    const read = store.readSessionEvents(session.id, 0, 100).filter((event) => event.type === 'agent.state' || event.type === 'agent.session');
    expect(read).toEqual(written.map((payload) => ({ ...payload, id: expect.any(Number), sessionId: session.id, createdAt: START_MS })));
  });

  it.each([
    { type: 'agent.state', fact: 'usage', used: 'twelve', size: 1000 },
    { type: 'agent.state', fact: 'colour', colour: 'red' },
    { type: 'agent.state', fact: 'commands', commands: [{ name: 'compact' }] },
    { type: 'agent.state', fact: 'commands', commands: [{ name: 'goal', description: 'g', input: { hint: 3 } }] },
    { type: 'agent.session', profile: 'antigravity', agentSessionId: 7, throughRunId: 'run-1' },
  ])('refuse a malformed stored payload as corrupt: %j', (payload) => {
    const { dbPath, store } = harness();
    const session = newSession(store);
    insertSessionRow(dbPath, session.id, payload);
    expect(() => store.readSessionEvents(session.id, 0, 100)).toThrow(/payload_json/);
  });

  it('fold to the last value agy reported of each fact', () => {
    const envelope = { sessionId: 's', createdAt: 0 };
    const events: SessionEvent[] = [
      { id: 1, ...envelope, type: 'agent.state', fact: 'mode', mode: 'default' },
      { id: 2, ...envelope, type: 'agent.state', fact: 'usage', used: 1, size: 10 },
      { id: 3, ...envelope, type: 'agent.state', fact: 'mode', mode: 'plan' },
      { id: 4, ...envelope, type: 'agent.state', fact: 'commands', commands: COMMANDS },
      { id: 5, ...envelope, type: 'agent.state', fact: 'usage', used: 4, size: 10 },
    ];
    expect(agentStateOf(events)).toEqual({ mode: 'plan', usage: { used: 4, size: 10 }, commands: COMMANDS });
  });

  it('scopes readAgentState to the active profile across model.changed and agent.session switches while keeping pre-session facts of the same profile', () => {
    const { store } = harness();
    const session = newSession(store);
    store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: COMMANDS });
    store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'usage', used: 12, size: 1000 });
    store.recordAgentSessionEvent(session.id, { type: 'agent.session', profile: 'profile-a', agentSessionId: 'agy-a', throughRunId: 'r1' });
    expect(store.readAgentState(session.id)).toEqual({ commands: COMMANDS, usage: { used: 12, size: 1000 } });

    store.setModel(session.id, 'profile-b-model');
    expect(store.readAgentState(session.id)).toEqual({});

    store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'mode', mode: 'ask' });
    store.recordAgentSessionEvent(session.id, { type: 'agent.session', profile: 'profile-b', agentSessionId: 'agy-b', throughRunId: 'r2' });
    expect(store.readAgentState(session.id)).toEqual({ mode: 'ask' });

    store.recordAgentSessionEvent(session.id, { type: 'agent.state', fact: 'commands', commands: [COMMANDS[0]!] });
    store.recordAgentSessionEvent(session.id, { type: 'agent.session', profile: 'profile-c', agentSessionId: 'agy-c', throughRunId: 'r3' });
    expect(store.readAgentState(session.id)).toEqual({});
  });
});
