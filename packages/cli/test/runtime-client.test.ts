import http from 'node:http';
import path from 'node:path';
import { registerCleanup, withTempDir } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import { describe, expect, it } from 'vitest';
import { fixedSocket } from '@momonga/foundation';
import { ContractViolation } from '../src/client/contract.ts';
import { RunApiError, createRunBody, createRuntimeClient, eventsHeadersOf, eventsQueryOf } from '../src/client/runtime-client.ts';
import { nodeClock } from '../src/node-ports.ts';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import { SESSION, runView } from './fake-backend.ts';
import { followSession } from '../src/run/follow.ts';
import { virtualClock } from './fake-supervisor.ts';

const FAKE_PERSON_CAPABILITY = 'f'.repeat(32);

type Reply = { status: number; headers?: Record<string, string>; body: string };

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };

const serve = async (context: TestContext, reply: (seen: Seen) => Reply): Promise<{ client: RuntimeClient; seen: Seen[] }> => {
  const socketPath = path.join(withTempDir(context), 's.sock');
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const entry = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(entry);
      const answer = reply(entry);
      response.writeHead(answer.status, answer.headers ?? { 'content-type': 'application/json' }).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const client = createRuntimeClient({ personCapability: async () => FAKE_PERSON_CAPABILITY, resolveSocket: fixedSocket(socketPath), clock: nodeClock });
  registerCleanup(context, async () => {
    await client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { client, seen };
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

describe('request building', () => {
  it('sends only the input when no history is given, so the runtime default applies', () => {
    expect(createRunBody('Say hello')).toEqual({ input: 'Say hello' });
    expect(createRunBody('Start over', { history: 'fresh' })).toEqual({ input: 'Start over', history: 'fresh' });
  });

  it('sends the command_prompt marker only when the run asks for it', () => {
    expect(createRunBody('polish', { synthetic: 'command_prompt' })).toEqual({ input: 'polish', synthetic: 'command_prompt' });
    expect(createRunBody('polish', {})).toEqual({ input: 'polish' });
  });

  it('adds the skill only when one is named', () => {
    expect(createRunBody('/pdf summarize', { skill: 'pdf' })).toEqual({ input: '/pdf summarize', skill: 'pdf' });
    expect(createRunBody('summarize', { history: 'inherit', skill: 'pdf' })).toEqual({ input: 'summarize', history: 'inherit', skill: 'pdf' });
  });

  it.each([
    { options: { after: 4 }, query: '?after=4', headers: { accept: 'text/event-stream' } },
    { options: { lastEventId: 7 }, query: '', headers: { accept: 'text/event-stream', 'last-event-id': '7' } },
    { options: {}, query: '', headers: { accept: 'text/event-stream' } },
    { options: { after: 0, lastEventId: 0 }, query: '?after=0', headers: { accept: 'text/event-stream', 'last-event-id': '0' } },
  ])('builds query $query and headers for $options, keeping a zero cursor', ({ options, query, headers }) => {
    expect(eventsQueryOf(options)).toBe(query);
    expect(eventsHeadersOf(options)).toEqual(headers);
  });
});

describe('the capability of the person', () => {
  it('is sent on every request', async (context) => {
    const { client, seen } = await serve(context, () => json(201, { session: SESSION, strippedEnvKeys: [] }, { location: '/v1/sessions/session-1' }));

    await client.createSession({ cwd: '/work', env: {} });

    expect(seen[0]?.headers['momonga-person-capability']).toBe(FAKE_PERSON_CAPABILITY);
  });
});

describe('createSession', () => {
  it('posts the cwd, the environment and only the options that were given', async (context) => {
    const { client, seen } = await serve(context, () => json(201, { session: SESSION, strippedEnvKeys: ['A'] }, { location: '/v1/sessions/session-1' }));

    const created = await client.createSession({ cwd: '/work', env: { HOME: '/h' }, permissionMode: 'plan' });

    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ cwd: '/work', env: { HOME: '/h' }, permissionMode: 'plan' });
    expect(seen[0]?.headers['content-type']).toBe('application/json');
    expect(created.strippedEnvKeys).toEqual(['A']);
    expect(created.session.id).toBe('session-1');
  });

  it('posts the MCP servers of the session when they are given', async (context) => {
    const { client, seen } = await serve(context, () => json(201, { session: SESSION, strippedEnvKeys: [] }, { location: '/v1/sessions/session-1' }));
    const mcpServers = { fx: { type: 'stdio' as const, command: 'node', args: ['server.js'], env: { A: 'b' } } };

    await client.createSession({ cwd: '/work', env: {}, mcpServers });

    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ cwd: '/work', env: {}, mcpServers });
  });

  it('posts whether the client has a terminal UI and keeps the notice of an undecided folder', async (context) => {
    const { client, seen } = await serve(context, () => json(201, { session: SESSION, strippedEnvKeys: [], trustNotice: 'decide it with momonga trust /work' }, { location: '/v1/sessions/session-1' }));

    const created = await client.createSession({ cwd: '/work', env: {}, terminalUi: false });

    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ cwd: '/work', env: {}, terminalUi: false });
    expect(created.trustNotice).toBe('decide it with momonga trust /work');
  });

  it('rejects a notice of an undecided folder that is not a string', async (context) => {
    const { client } = await serve(context, () => json(201, { session: SESSION, strippedEnvKeys: [], trustNotice: 3 }, { location: '/v1/sessions/session-1' }));

    await expect(client.createSession({ cwd: '/work', env: {}, terminalUi: false })).rejects.toBeInstanceOf(ContractViolation);
  });

  it('rejects a body that does not match the Run API contract', async (context) => {
    const { client } = await serve(context, () => json(201, { session: { id: 'x' }, strippedEnvKeys: [] }));

    await expect(client.createSession({ cwd: '/work', env: {} })).rejects.toBeInstanceOf(ContractViolation);
  });
});

describe('the screen boundary on the requests that hand a session to a screen (warnings once, design 3.5)', () => {
  it('posts the session the screen leaves with a create, and nothing about a screen when none is given', async (context) => {
    const { client, seen } = await serve(context, () => json(201, { session: SESSION, strippedEnvKeys: [] }, { location: '/v1/sessions/session-1' }));

    await client.createSession({ cwd: '/work', env: {}, terminalUi: true, screen: { carry: 'session-0' } });
    await client.createSession({ cwd: '/work', env: {}, terminalUi: true });

    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('POST /v1/sessions');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ cwd: '/work', env: {}, terminalUi: true, screen: { carry: 'session-0' } });
    expect(JSON.parse(seen[1]?.body ?? '')).toEqual({ cwd: '/work', env: {}, terminalUi: true });
  });

  it('patches a session with a new screen or the screen it leaves, and asks the start warnings of that screen with an empty POST', async (context) => {
    const shown = [
      { message: '/work/.momonga/settings.json: unknown setting "x" ignored', asked: false },
      { message: 'MCP server waiting needs approval before it can run', asked: true },
    ];
    const { client, seen } = await serve(context, (entry) => (entry.method === 'PATCH' ? json(200, { session: SESSION }) : json(200, { shown })));

    await client.updateSession('session-1', { screen: 'new' });
    await client.updateSession('session-1', { screen: { carry: 'session-0' }, model: 'fm-large' });
    const answered = await client.startWarnings('session-1');

    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual(['PATCH /v1/sessions/session-1', 'PATCH /v1/sessions/session-1', 'POST /v1/sessions/session-1/warnings/start']);
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ screen: 'new' });
    expect(JSON.parse(seen[1]?.body ?? '')).toEqual({ screen: { carry: 'session-0' }, model: 'fm-large' });
    expect(seen[2]?.body === '' ? {} : JSON.parse(seen[2]?.body ?? '')).toEqual({});
    expect(answered).toEqual(shown);
  });

  it('refuses start warnings with an entry without asked, an entry that is a string, or no shown list', async (context) => {
    for (const body of [{ shown: [{ message: 'm' }] }, { shown: ['m'] }, { warnings: [] }]) {
      const { client } = await serve(context, () => json(200, body));

      await expect(client.startWarnings('session-1')).rejects.toBeInstanceOf(ContractViolation);
    }
  });

  it('posts the texts a screen is about to show and returns the ones not shown on it yet', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { shown: ['m2'] }));

    const answered = await client.markWarningsShown('session-1', ['m1', 'm2']);

    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('POST /v1/sessions/session-1/warnings/shown');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ messages: ['m1', 'm2'] });
    expect(seen[0]?.headers['content-type']).toBe('application/json');
    expect(answered).toEqual(['m2']);
  });

  it('refuses shown warnings with a text that is not a string or no shown list', async (context) => {
    for (const body of [{ shown: [1] }, { messages: [] }]) {
      const { client } = await serve(context, () => json(200, body));

      await expect(client.markWarningsShown('session-1', ['m1'])).rejects.toBeInstanceOf(ContractViolation);
    }
  });
});

describe('errors', () => {
  it('keeps the status, the code and the message of an error body', async (context) => {
    const { client } = await serve(context, () => json(409, { error: { type: 'invalid_request_error', code: 'approval_not_pending', message: 'approval a1 is resolved, not pending' } }));

    const failure = await client.resolveApproval('a1', 'o').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RunApiError);
    expect(failure).toMatchObject({ status: 409, code: 'approval_not_pending', message: 'POST /v1/approvals/a1 answered 409: approval a1 is resolved, not pending' });
  });

  it('keeps the text of an answer that is not an error body', async (context) => {
    const { client } = await serve(context, () => ({ status: 502, body: 'bad gateway' }));

    const failure = await client.getRun('r1').catch((error: unknown) => error);

    expect(failure).toMatchObject({ status: 502, code: undefined, body: 'bad gateway' });
  });
});

describe('sessions', () => {
  it('reads a session by id', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { session: SESSION }));

    expect(await client.getSession('session-1')).toEqual(SESSION);
    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('GET /v1/sessions/session-1');
  });

  it('lists the sessions of a folder page by page until the API names no next page', async (context) => {
    const { client, seen } = await serve(context, (entry) =>
      entry.url.includes('cursor=') ? json(200, { sessions: [{ ...SESSION, id: 'session-2' }], next: null }) : json(200, { sessions: [SESSION], next: '5:abc' }),
    );

    expect((await client.listSessions('/work dir')).map((session) => session.id)).toEqual(['session-1', 'session-2']);
    expect(seen.map((entry) => entry.url)).toEqual(['/v1/sessions?cwd=%2Fwork+dir', '/v1/sessions?cwd=%2Fwork+dir&cursor=5%3Aabc']);
  });

  it('refuses a list of sessions that does not say whether a page follows', async (context) => {
    const { client } = await serve(context, () => json(200, { sessions: [SESSION] }));

    await expect(client.listSessions()).rejects.toThrow('missing next');
  });

  it('lists the runs of a session in the order the API gives them', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { runs: [runView({ id: 'run-1', ordinal: 1 }), runView({ id: 'run-2', ordinal: 2 })] }));

    expect((await client.listRuns('session-1')).map((run) => run.id)).toEqual(['run-1', 'run-2']);
    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('GET /v1/sessions/session-1/runs');
  });

  it('reads the skills of a session and rejects a body that is not the skills contract', async (context) => {
    const skills = { skills: [{ name: 'pdf', description: 'Extract PDF text', scope: 'project', location: '/work/.agents/skills/pdf/SKILL.md' }], warnings: ['w'] };
    const good = await serve(context, () => json(200, skills));

    expect(await good.client.skills('session-1')).toEqual(skills);
    expect(good.seen[0]?.url).toBe('/v1/sessions/session-1/skills');
    const bad = await serve(context, () => json(200, { skills: [{ name: 'pdf' }], warnings: [] }));
    await expect(bad.client.skills('session-1')).rejects.toBeInstanceOf(ContractViolation);
  });

  it('replaces the MCP servers of a session with a PATCH that carries nothing else', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { session: SESSION }));
    const servers = { docs: { type: 'http' as const, url: 'https://example.com/mcp', headers: {} } };

    await client.setMcpServers('session-1', servers);

    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('PATCH /v1/sessions/session-1');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ mcpServers: servers });
  });

  it('switches the model of a session with a PATCH that carries nothing else, and returns the session', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { session: { ...SESSION, model: 'apple/fm-large' } }));

    const session = await client.setModel('session-1', 'fm-large');

    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('PATCH /v1/sessions/session-1');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ model: 'fm-large' });
    expect(session.model).toBe('apple/fm-large');
  });

  it('keeps the refusal of a model that is not configured', async (context) => {
    const refusal = 'The model "nope" is not configured. Configured models: fm-large.';
    const { client } = await serve(context, () => json(400, { error: { type: 'invalid_request_error', code: 'invalid_request', message: refusal, param: 'model' } }));

    await expect(client.setModel('session-1', 'nope')).rejects.toMatchObject({ status: 400, reason: refusal });
  });
});

describe('elicitations', () => {
  const ELICITATION = {
    id: 'in-1',
    runId: 'run-1',
    callId: 'call-1',
    status: 'pending',
    server: 'remote',
    requests: [{ key: 'who', mode: 'form', message: 'Who are you?', requestedSchema: { type: 'object' } }],
    expiresAt: 10,
    createdAt: 1,
    toolCall: { callId: 'call-1', name: 'mcp__remote__ask', title: 'Ask' },
  };

  it('reads an elicitation and rejects a body that is not the elicitation contract', async (context) => {
    const good = await serve(context, () => json(200, { elicitation: ELICITATION }));

    expect(await good.client.getElicitation('in-1')).toEqual(ELICITATION);
    expect(`${good.seen[0]?.method} ${good.seen[0]?.url}`).toBe('GET /v1/elicitations/in-1');
    const bad = await serve(context, () => json(200, { elicitation: { id: 'in-1' } }));
    await expect(bad.client.getElicitation('in-1')).rejects.toBeInstanceOf(ContractViolation);
  });

  it('posts the answers by key and returns the elicitation with its run', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { elicitation: { ...ELICITATION, status: 'resolved' }, run: runView({ status: 'RUNNING' }) }));
    const responses = { who: { action: 'accept' as const, content: { name: 'Ada' } } };

    const resolved = await client.resolveElicitation('in-1', responses);

    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('POST /v1/elicitations/in-1');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ responses });
    expect(resolved.elicitation.status).toBe('resolved');
    expect(resolved.run.status).toBe('RUNNING');
  });
});

describe('runs', () => {
  it('creates a run with the history and the idempotency key and returns the Location', async (context) => {
    const { client, seen } = await serve(context, () => json(202, { run: runView({ status: 'QUEUED' }) }, { location: '/v1/runs/run-1' }));

    const created = await client.createRun('session-1', 'hello', { history: 'fresh', idempotencyKey: 'key-1' });

    expect(created.location).toBe('/v1/runs/run-1');
    expect(seen[0]?.headers['idempotency-key']).toBe('key-1');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ input: 'hello', history: 'fresh' });
  });

  it('names the skill of a run in the body', async (context) => {
    const { client, seen } = await serve(context, () => json(202, { run: runView({ status: 'QUEUED' }) }, { location: '/v1/runs/run-1' }));

    await client.createRun('session-1', '/pdf summarize', { skill: 'pdf' });

    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ input: '/pdf summarize', skill: 'pdf' });
  });

  it('reports whether a cancel was accepted or the run had already ended', async (context) => {
    let status = 202;
    const { client } = await serve(context, () => json(status, { run: runView() }));

    expect((await client.cancel('run-1')).status).toBe(202);
    status = 200;
    expect((await client.cancel('run-1')).status).toBe(200);
  });

  it('compacts a session by POST to its compact route with the instructions only when given, and returns the run', async (context) => {
    const { client, seen } = await serve(context, () => json(202, { run: runView({ status: 'QUEUED' }) }));

    const plain = await client.compact('session 1');
    await client.compact('session 1', 'keep the plan');

    expect(plain.status).toBe('QUEUED');
    expect(seen.map(({ method, url }) => `${method} ${url}`)).toEqual(['POST /v1/sessions/session%201/compact', 'POST /v1/sessions/session%201/compact']);
    expect(seen.map(({ body }) => JSON.parse(body))).toEqual([{}, { instructions: 'keep the plan' }]);
  });

  it('refuses a compact answer that is not a run, and an answer with another status', async (context) => {
    let reply = json(202, { session: SESSION });
    const { client } = await serve(context, () => reply);

    await expect(client.compact('session-1')).rejects.toBeInstanceOf(ContractViolation);
    reply = json(409, { error: { type: 'invalid_request_error', code: 'run_active', message: 'A run is working.' } });
    await expect(client.compact('session-1')).rejects.toMatchObject({ status: 409, code: 'run_active' });
  });
});

describe('the token anatomy endpoints', () => {
  const breakdown = {
    calls: 1,
    layers: { estimated: true, shares: {}, tokens: {}, callsWithoutAnatomy: 1 },
    billed: { inputTokens: 0, reportedInputTokens: 0, uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 3, reasoningTokens: 0 },
    cacheHitRatio: null,
    cacheBreaks: {},
    cacheMissCauses: {},
    cacheReadNotReported: 0,
    timeToFirstToken: null,
    duration: null,
    roles: { run: { calls: 1, timeToFirstToken: null, duration: null, totalDurationMs: null, timingNotRecorded: 1 } },
    callsWithoutResponseId: 0,
    cost: { amount: null, currency: 'USD', unpricedCalls: 1, unpriced: { unpriceable_usage: 1 }, priceNotRecordedCalls: 0, legacyPrecisionCalls: 0, priceVersions: [] },
    plan: { calls: 0, inputTokens: 0, outputTokens: 0 },
    unpriced: [{ runId: 'run-1', provider: 'acme', model: 'm1', step: 2, code: 'unpriceable_usage', reason: 'cached input (60) and written input (50) together exceed the input (100)' }],
    inconsistentUsage: [{ runId: 'run-1', provider: 'acme', model: 'm1', step: 2, reason: 'cached input (60) and written input (50) together exceed the input (100)' }],
    unjoined: [],
  };

  it('accepts a breakdown that lists the calls with inconsistent usage', async (context) => {
    const { client } = await serve(context, () => json(200, breakdown));

    expect((await client.costBreakdown({ run: 'run-1' })).inconsistentUsage).toHaveLength(1);
  });

  it('refuses a breakdown that does not say which calls were left out of the by-kind sums', async (context) => {
    const { inconsistentUsage: _omitted, ...incomplete } = breakdown;
    const { client } = await serve(context, () => json(200, incomplete));

    await expect(client.costBreakdown({ run: 'run-1' })).rejects.toBeInstanceOf(ContractViolation);
  });

  it('reads the reflection job and every charge of a run and refuses a body that still names a single charge', async (context) => {
    const good = await serve(context, () => json(200, { job: null, charges: [], queuedAhead: 0 }));
    expect(await good.client.runReflection('run-1')).toEqual({ job: null, charges: [], queuedAhead: 0 });
    expect(good.seen[0]?.url).toBe('/v1/runs/run-1/reflection');

    const bad = await serve(context, () => json(200, { job: null, charge: null }));
    await expect(bad.client.runReflection('run-1')).rejects.toBeInstanceOf(ContractViolation);
  });
});

describe('the judgements of auto mode on memories', () => {
  type JudgementClient = RuntimeClient & {
    memoryJudgements(project: string): Promise<unknown[]>;
    memoryJudgement(memoryId: string): Promise<unknown>;
    markMemoryJudgementsShown(memoryIds: readonly string[]): Promise<void>;
  };

  const judging = (client: RuntimeClient): JudgementClient => client as JudgementClient;

  const KEPT = { memoryId: 'mem-1', outcome: 'kept', classifier: 'openai/gpt-5-mini', verdict: 'safe', confidence: 'high', judgedAt: 5, owed: true, closed: false };

  const FAILED = { memoryId: 'mem-2', outcome: 'left', failure: 'the classifier stream ended without a terminal event', judgedAt: 6, owed: true, closed: false };

  it('reads the owed judgements of a folder by GET with the folder in the query, in the order the API gives them', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { judgements: [KEPT, FAILED] }));

    expect(await judging(client).memoryJudgements('/work/my project')).toEqual([KEPT, FAILED]);

    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual([`GET /v1/memory-judgements?project=${encodeURIComponent('/work/my project')}`]);
  });

  it('refuses a list of judgements that is not the contract', async (context) => {
    const { client } = await serve(context, () => json(200, { judgements: [{ ...KEPT, outcome: 7 }] }));

    await expect(judging(client).memoryJudgements('/work')).rejects.toBeInstanceOf(ContractViolation);
  });

  it('refuses judgements without closed beside owed', async (context) => {
    const { closed: _closed, ...withoutClosed } = KEPT;
    const list = await serve(context, () => json(200, { judgements: [withoutClosed] }));
    await expect(judging(list.client).memoryJudgements('/work')).rejects.toBeInstanceOf(ContractViolation);
    const one = await serve(context, () => json(200, { judgement: withoutClosed }));
    await expect(judging(one.client).memoryJudgement('mem-1')).rejects.toBeInstanceOf(ContractViolation);
  });

  it('returns a closed record of one memory as read', async (context) => {
    const { client } = await serve(context, () => json(200, { judgement: { ...FAILED, owed: false, closed: true } }));
    expect(await judging(client).memoryJudgement('mem-2')).toEqual({ ...FAILED, owed: false, closed: true });
  });

  it('reads the judgement of one memory by GET and returns the record', async (context) => {
    const { client, seen } = await serve(context, () => json(200, { judgement: { ...FAILED, owed: false } }));

    expect(await judging(client).memoryJudgement('mem-2')).toEqual({ ...FAILED, owed: false });

    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual(['GET /v1/memory-judgements/mem-2']);
  });

  it('refuses a judgement of one memory that is not the contract', async (context) => {
    const { client } = await serve(context, () => json(200, { judgement: { memoryId: 'mem-1' } }));

    await expect(judging(client).memoryJudgement('mem-1')).rejects.toBeInstanceOf(ContractViolation);
  });

  it('keeps the 404 of a memory without a judgement as a Run API error, as the read of one memory does', async (context) => {
    const { client } = await serve(context, () => json(404, { error: { type: 'invalid_request_error', code: 'not_found', message: 'memory mem-9 has no judgement' } }));

    const failure = await judging(client).memoryJudgement('mem-9').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RunApiError);
    expect(failure).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('marks judgements shown by POST with the memory ids in the body and expects 204', async (context) => {
    const { client, seen } = await serve(context, () => ({ status: 204, body: '' }));

    await expect(judging(client).markMemoryJudgementsShown(['mem-1', 'mem-2'])).resolves.toBeUndefined();

    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual(['POST /v1/memory-judgements/shown']);
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ memoryIds: ['mem-1', 'mem-2'] });
    expect(seen[0]?.headers['content-type']).toContain('application/json');
  });

  it('refuses another answer than 204 to marking judgements shown', async (context) => {
    const { client } = await serve(context, () => json(200, {}));

    await expect(judging(client).markMemoryJudgementsShown(['mem-1'])).rejects.toBeInstanceOf(Error);
  });
});

describe('streamEvents', () => {
  const event = (id: number, extra: Record<string, unknown> = {}): string =>
    `id: ${id}\nevent: agent.message.delta\ndata: ${JSON.stringify({ id, runId: 'run-1', sessionId: 'session-1', seq: id, step: 1, createdAt: 1, type: 'agent.message.delta', attempt: 0, itemId: 'm', text: String(id), ...extra })}\n\n`;

  it('yields validated frames, skips keep-alives and sends Last-Event-ID', async (context) => {
    const { client, seen } = await serve(context, () => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `: keep-alive\n\n${event(5)}${event(6)}`,
    }));

    const frames = [];
    for await (const frame of client.streamEvents('run-1', { lastEventId: 4 })) frames.push(frame);

    expect(frames.map((frame) => frame.id)).toEqual([5, 6]);
    expect(frames[0]?.data).toMatchObject({ type: 'agent.message.delta', text: '5' });
    expect(seen[0]?.headers['last-event-id']).toBe('4');
    expect(seen[0]?.url).toBe('/v1/runs/run-1/events');
  });

  it('rejects an event that is not a run event of the contract', async (context) => {
    const { client } = await serve(context, () => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: event(1, { type: 'made.up' }) }));

    const read = async (): Promise<void> => {
      for await (const _frame of client.streamEvents('run-1')) void _frame;
    };

    await expect(read()).rejects.toBeInstanceOf(ContractViolation);
  });

  it('rejects an event without an id', async (context) => {
    const { client } = await serve(context, () => ({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: 'data: {}\n\n' }));

    const read = async (): Promise<void> => {
      for await (const _frame of client.streamEvents('run-1')) void _frame;
    };

    await expect(read()).rejects.toThrow('an event without an id');
  });

  it('turns a refused cursor into a RunApiError', async (context) => {
    const { client } = await serve(context, () => json(400, { error: { type: 'invalid_request_error', code: 'invalid_request', message: 'the event cursor 9 is beyond the last event 3' } }));

    await expect(client.streamEvents('run-1', { lastEventId: 9 }).next()).rejects.toMatchObject({ status: 400 });
  });
});

describe('streamSessionEvents', () => {
  const sessionFrame = (id: number, body: Record<string, unknown>): string => `id: ${id}\nevent: ${String(body['type'])}\ndata: ${JSON.stringify({ id, sessionId: 'session-1', createdAt: 1, ...body })}\n\n`;

  it('delivers a session-level hook.completed and notice to the follower without a ContractViolation', async (context) => {
    const { client, seen } = await serve(context, () => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `${sessionFrame(3, { type: 'hook.completed', hookEvent: 'SessionStart', command: 'stub hook', mode: 'async', outcome: 'success', durationMs: 5 })}${sessionFrame(4, { type: 'notice', level: 'warning', message: 'stub notice' })}${sessionFrame(5, { type: 'mode.changed', mode: 'plan' })}`,
    }));

    const frames = [];
    for await (const frame of client.streamSessionEvents('session-1')) frames.push(frame);

    expect(seen[0]?.url).toBe('/v1/sessions/session-1/events');
    expect(frames.map((frame) => frame.id)).toEqual([3, 4, 5]);
    expect(frames[0]?.data).toEqual({ id: 3, sessionId: 'session-1', createdAt: 1, type: 'hook.completed', hookEvent: 'SessionStart', command: 'stub hook', mode: 'async', outcome: 'success', durationMs: 5 });
    expect(frames[1]?.data).toEqual({ id: 4, sessionId: 'session-1', createdAt: 1, type: 'notice', level: 'warning', message: 'stub notice' });
  });

  it('hands a session-level hook.completed to the onEvent of followSession', async (context) => {
    const { client } = await serve(context, () => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: `${sessionFrame(3, { type: 'hook.completed', hookEvent: 'Stop', command: 'stub hook', mode: 'rewake', outcome: 'success', durationMs: 5 })}${sessionFrame(4, { type: 'mode.changed', mode: 'plan' })}`,
    }));
    const stop = new AbortController();
    const delivered: unknown[] = [];

    const outcome = await followSession({
      client,
      clock: virtualClock(),
      random: () => 0.5,
      sessionId: 'session-1',
      after: 0,
      reconnectBoundMs: 1000,
      signal: stop.signal,
      restoreConnection: async () => undefined,
      onEvent: (frame) => {
        delivered.push(frame.data);
        if (delivered.length === 2) stop.abort();
      },
      onDaemonStopping: () => undefined,
    }).catch((error: unknown) => error);

    expect(outcome).not.toBeInstanceOf(ContractViolation);
    expect(delivered).toEqual([
      { id: 3, sessionId: 'session-1', createdAt: 1, type: 'hook.completed', hookEvent: 'Stop', command: 'stub hook', mode: 'rewake', outcome: 'success', durationMs: 5 },
      { id: 4, sessionId: 'session-1', createdAt: 1, type: 'mode.changed', mode: 'plan' },
    ]);
  });
});
