import { describe, expect, it } from 'vitest';
import { FAKE_PERSON_CAPABILITY, fakeDaemon, otherRequests, runtimeClientOf } from './client-fixtures.ts';

describe('the requests a client sends today are unchanged apart from the new header (design §3.1)', () => {
  it('sends a run, an input, an approval and a read with the person capability, to the same paths', async (context) => {
    const daemon = await fakeDaemon(context);
    const client = runtimeClientOf(context, daemon);
    await client.createRun('session-1', 'go').catch(() => undefined);
    await client.inboxAdd('session-1', 'steer', 'more').catch(() => undefined);
    await client.resolveApproval('approval-1', 'allow').catch(() => undefined);
    await client.getSession('session-1').catch(() => undefined);
    expect(otherRequests(daemon).map((entry) => [entry.method, entry.url, entry.headers['momonga-person-capability']])).toEqual([
      ['POST', '/v1/sessions/session-1/runs', FAKE_PERSON_CAPABILITY],
      ['POST', '/v1/sessions/session-1/inbox', FAKE_PERSON_CAPABILITY],
      ['POST', '/v1/approvals/approval-1', FAKE_PERSON_CAPABILITY],
      ['GET', '/v1/sessions/session-1', FAKE_PERSON_CAPABILITY],
    ]);
  });

  it('answers a request refused by the daemon with the refusal, sending it once', async (context) => {
    const daemon = await fakeDaemon(context);
    const client = runtimeClientOf(context, daemon);
    daemon.refuseNext('POST', '/v1/sessions/session-1/runs', { status: 409, code: 'client_closed' });
    await expect(client.createRun('session-1', 'go')).rejects.toMatchObject({ status: 409, code: 'client_closed' });
    expect(otherRequests(daemon)).toHaveLength(1);
  });
});
