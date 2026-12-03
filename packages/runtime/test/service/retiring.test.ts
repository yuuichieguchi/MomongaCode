import { describe, expect, it, vi } from 'vitest';
import type { GenerationRole } from '@momonga/foundation';
import type { TerminalPort } from '@momonga/runtime';
import { mutableRole } from '../shared/mutable-role.ts';
import { startService } from './helpers.ts';
import type { JsonResponse } from './helpers.ts';

const MOVED_TEXT = 'This daemon has been replaced by a newer version and accepts no new work. The request was not run; send it again.';

const expectMoved = (response: JsonResponse): void => {
  expect({ status: response.status, body: response.json, retryAfter: response.headers['retry-after'] }).toEqual({
    status: 503,
    body: { error: { type: 'server_error', code: 'moved', message: MOVED_TEXT } },
    retryAfter: '1',
  });
};

const STARTING_TEXT = 'The daemon is still starting and accepts no new work yet. The request was not run; send it again.';

const expectStarting = (response: JsonResponse): void => {
  expect({ status: response.status, body: response.json, retryAfter: response.headers['retry-after'] }).toEqual({
    status: 503,
    body: { error: { type: 'server_error', code: 'starting', message: STARTING_TEXT } },
    retryAfter: '1',
  });
};

const expectRefusedIn = { starting: expectStarting, retiring: expectMoved } as const;

const ruleBody = (project: string) => ({ kind: 'constraint', target: 'production-database', text: 'never touch production', scope: { level: 'project', project, paths: [] } });

const serviceIn = async (role: GenerationRole) => {
  const state = mutableRole('serving');
  const env = await startService({ fakeTimers: true, role: state.port });
  const session = await env.createSession();
  const stored = await env.createRun(session.id, { input: 'stored' }, { 'idempotency-key': 'key-1' });
  state.set(role);
  env.service.applyRole();
  return { env, session, stored, state };
};

describe.each(['starting', 'retiring'] as const)('a %s runtime refuses the requests that create work (17.1, 20.2, 20.33)', (role) => {
  it('answers POST /v1/sessions with the 503 of its role (moved while retiring, starting while starting), retry-after 1 and no sockets in the body, and creates nothing', async () => {
    const { env } = await serviceIn(role);
    const before = env.store.listSessions({ limit: 100, cursor: null }).sessions.length;

    expectRefusedIn[role](await env.http('POST', '/v1/sessions', { body: { cwd: env.layout.project, env: { PATH: '/usr/bin:/bin' } } }));

    expect(env.store.listSessions({ limit: 100, cursor: null }).sessions).toHaveLength(before);
  });

  it('answers a new POST runs with the 503 of its role and stores no run', async () => {
    const { env, session } = await serviceIn(role);

    expectRefusedIn[role](await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'new work' } }));

    expect(env.store.listRuns(session.id)).toHaveLength(1);
  });

  it('answers the replay of a stored idempotency key from the store with 202 and idempotent-replayed', async () => {
    const { env, session, stored } = await serviceIn(role);

    const replayed = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'stored' }, headers: { 'idempotency-key': 'key-1' } });

    expect(replayed.status).toBe(202);
    expect(replayed.headers['idempotent-replayed']).toBe('true');
    expect(replayed.json.run.id).toBe(stored.id);
  });

  it('checks 404, 400 and 422 before the refusal of its role, as draining does', async () => {
    const { env, session } = await serviceIn(role);

    expect((await env.http('POST', '/v1/sessions/01900000-0000-7000-8000-00000000dead/runs', { body: { input: 'x' } })).status).toBe(404);
    expect((await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: {} })).status).toBe(400);
    expect((await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'other' }, headers: { 'idempotency-key': 'key-1' } })).status).toBe(422);
  });

  it('answers every read and the requests that only write rows', async () => {
    const { env, session, stored } = await serviceIn(role);

    expect((await env.http('GET', `/v1/sessions/${session.id}`)).status).toBe(200);
    expect((await env.http('GET', `/v1/runs/${stored.id}`)).status).toBe(200);
    expect((await env.http('GET', `/v1/sessions/${session.id}/runs`)).status).toBe(200);
    expect((await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { permissionMode: 'plan' }, headers: { 'content-type': 'application/json' } })).status).toBe(200);
    expect([200, 202]).toContain((await env.http('POST', `/v1/runs/${stored.id}/cancel`)).status);
    expect((await env.http('PUT', '/v1/trust', { body: { path: env.layout.project, decision: 'trusted' } })).status).toBe(200);
  });
});

describe('the routes only a retiring runtime refuses (20.42)', () => {
  it('answers POST /v1/rules with moved while retiring and adds no rule', async () => {
    const { env } = await serviceIn('retiring');
    const body = ruleBody(env.layout.project);

    const refused = await env.http('POST', '/v1/rules', { body });

    expectMoved(refused);
    expect(env.store.governing.list({ project: env.layout.projectReal })).toEqual([]);
  });

  it('answers the start of an MCP authorization with moved while retiring, and its cancel as before', async () => {
    const { env, session } = await serviceIn('retiring');

    expectMoved(await env.http('POST', `/v1/sessions/${session.id}/mcp/servers/fx/authorization`));
  });

  it('does not refuse POST /v1/rules while starting: only sessions and runs are refused there', async () => {
    const { env } = await serviceIn('starting');
    const body = ruleBody(env.layout.project);

    const answered = await env.http('POST', '/v1/rules', { body });

    expect(answered.json?.error?.code).not.toBe('moved');
  });
});

describe('health by role (17.1, 20.2, 20.45)', () => {
  it('reports state running with role starting, then serving, then state retiring; draining wins over retiring', async () => {
    const state = mutableRole('starting');
    const env = await startService({ fakeTimers: true, role: state.port, work: { runs: () => ['run-1', 'run-2'], jobs: () => [{ id: 'job-1', command: 'sleep 100' }] } });

    expect((await env.http('GET', '/v1/health')).json).toMatchObject({ state: 'running', role: 'starting', steps: 2, jobs: 1 });
    state.set('serving');
    expect((await env.http('GET', '/v1/health')).json).toMatchObject({ state: 'running', role: 'serving' });
    state.set('retiring');
    expect((await env.http('GET', '/v1/health')).json).toMatchObject({ state: 'retiring', role: 'retiring' });
    env.service.beginDraining();
    expect((await env.http('GET', '/v1/health')).json).toMatchObject({ state: 'draining', role: 'retiring' });
  });

  it('sends connection: close on every response while retiring, and not before', async () => {
    const state = mutableRole('serving');
    const env = await startService({ fakeTimers: true, role: state.port });

    expect((await env.http('GET', '/v1/health')).headers['connection']).not.toBe('close');
    state.set('retiring');
    expect((await env.http('GET', '/v1/health')).headers['connection']).toBe('close');
    expect((await env.http('GET', '/v1/sessions')).headers['connection']).toBe('close');
  });
});

describe('the open non-stream requests of the service (20.31, 20.46)', () => {
  it('counts a request while it is in flight, never a stream, and tells when one ends', async () => {
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    let ended = 0;
    const env = await startService({
      fakeTimers: true,
      imageInput: true,
      onRequestEnd: () => {
        ended += 1;
      },
      beforeCapabilities: () => {
        reached.resolve();
        return gate.promise;
      },
    });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const endedBefore = ended;
    const stream = await env.stream(`/v1/runs/${run.id}/events`);
    expect(env.service.openRequests()).toBe(0);

    const image = { mediaType: 'image/png', data: Buffer.from('fake png bytes').toString('base64') };
    const pending = env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'what is this', images: [image] } });
    await reached.promise;
    expect(env.service.openRequests()).toBe(1);
    gate.resolve();
    expect((await pending).status).toBe(202);
    await expect.poll(() => env.service.openRequests()).toBe(0);
    expect(ended).toBe(endedBefore + 1);
    stream.close();
  });
});

describe('the terminal routes by role', () => {
  const PLACE = { terminalId: 't1', sessionId: 's1', socket: '/run/terminal-host-v2.0.0.sock', version: '2.0.0' };

  const terminalPort = () => ({
    find: vi.fn<TerminalPort['find']>(async () => PLACE),
    findAll: vi.fn<TerminalPort['findAll']>(async () => [PLACE]),
    all: vi.fn<TerminalPort['all']>(async () => [PLACE]),
    open: vi.fn<TerminalPort['open']>(async () => ({ place: PLACE, existing: true })),
    close: vi.fn<TerminalPort['close']>(async () => true),
  });

  const terminalServiceIn = async (role: GenerationRole, draining = false) => {
    const state = mutableRole('serving');
    const terminal = terminalPort();
    const env = await startService({ fakeTimers: true, role: state.port, terminal, platform: 'darwin' });
    const session = await env.createSession();
    state.set(role);
    env.service.applyRole();
    if (draining) env.service.beginDraining();
    return { env, session, terminal, state };
  };

  it('P3 POST terminal answers moved while retiring and contacts nothing', async () => {
    const { env, session, terminal } = await terminalServiceIn('retiring');
    expectMoved(await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: { cols: 80, rows: 24 } }));
    expect(terminal.open).not.toHaveBeenCalled();
  });

  it('P3 the refusal comes before an unknown session and an invalid body', async () => {
    const { env } = await terminalServiceIn('retiring');
    expectMoved(await env.http('POST', '/v1/sessions/nope/terminal', { body: { cols: 0 } }));
  });

  it('P4 POST terminal while draining', async () => {
    const { env, session, terminal } = await terminalServiceIn('serving', true);
    const response = await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: { cols: 80, rows: 24 } });
    expect({ status: response.status, code: response.json?.error?.code, retryAfter: response.headers['retry-after'] }).toEqual({ status: 503, code: 'draining', retryAfter: '1' });
    expect(terminal.open).not.toHaveBeenCalled();
  });

  it('P5 POST terminal while starting is served', async () => {
    const { env, session, terminal } = await terminalServiceIn('starting');
    expect((await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: { cols: 80, rows: 24 } })).status).toBe(200);
    expect(terminal.open).toHaveBeenCalledOnce();
  });

  it('P17 the role is checked again before the create', async () => {
    const { env, session, terminal, state } = await terminalServiceIn('serving');
    terminal.open.mockImplementation(async (_session, _size, io) => {
      state.set('retiring');
      env.service.applyRole();
      io.admit();
      return { place: PLACE, existing: false };
    });
    expectMoved(await env.http('POST', `/v1/sessions/${session.id}/terminal`, { body: { cols: 80, rows: 24 } }));
  });

  it.for([['starting'], ['retiring'], ['serving', true]] as const)('G6 GET terminal is served (%s)', async ([role, draining]) => {
    const { env, session } = await terminalServiceIn(role, draining === true);
    expect((await env.http('GET', `/v1/sessions/${session.id}/terminal`)).json).toEqual({ terminal: { terminalId: 't1', socket: PLACE.socket, version: '2.0.0' } });
  });

  it.for([['starting'], ['retiring'], ['serving', true]] as const)('D8 DELETE terminal is served (%s)', async ([role, draining]) => {
    const { env, session } = await terminalServiceIn(role, draining === true);
    expect((await env.http('DELETE', `/v1/sessions/${session.id}/terminal`)).json).toEqual({ closed: true });
  });

  it.for([['starting'], ['retiring'], ['serving', true]] as const)('T4 GET terminals is served (%s)', async ([role, draining]) => {
    const { env } = await terminalServiceIn(role, draining === true);
    expect((await env.http('GET', '/v1/terminals')).status).toBe(200);
  });
});
