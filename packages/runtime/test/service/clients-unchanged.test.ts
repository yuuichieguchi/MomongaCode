import { describe, expect, it } from 'vitest';
import { startService } from './helpers.ts';

describe('a request without a clientId header behaves as on main', () => {
  it('creates a run', async () => {
    const env = await startService({ fakeTimers: true });
    const session = await env.createSession();
    const response = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'Say hello' } });
    expect(response.status).toBe(202);
    expect(response.json.run).toMatchObject({ sessionId: session.id, status: 'QUEUED' });
    expect(env.store.listRuns(session.id).map((run) => run.id)).toEqual([response.json.run.id]);
  });

  it('adds an inbox row behind a busy run', async () => {
    const env = await startService({ fakeTimers: true });
    const session = await env.createSession();
    await env.createRun(session.id);
    const response = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'next' } });
    expect(response.status).toBe(201);
    expect(response.json.row).toMatchObject({ text: 'next', delivery: 'queue' });
    expect(env.store.inbox.list(session.id).map((row) => row.text)).toEqual(['next']);
  });

  it('serves the read routes', async () => {
    const env = await startService({ fakeTimers: true });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const read = await env.http('GET', `/v1/sessions/${session.id}`);
    expect(read.status).toBe(200);
    expect(read.json.session.id).toBe(session.id);
    const runRead = await env.http('GET', `/v1/runs/${run.id}`);
    expect(runRead.status).toBe(200);
    expect(runRead.json.run.id).toBe(run.id);
    const inbox = await env.http('GET', `/v1/sessions/${session.id}/inbox`);
    expect({ status: inbox.status, pending: inbox.json.pending }).toEqual({ status: 200, pending: [] });
  });
});
