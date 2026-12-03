import http from 'node:http';
import path from 'node:path';
import { registerCleanup, withTempDir } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import { describe, expect, it } from 'vitest';
import { ContractViolation } from '../src/client/contract.ts';
import { MOVED_RESENDS, RunApiError, createRuntimeClient } from '../src/client/runtime-client.ts';
import type { RuntimeClient } from '../src/client/runtime-client.ts';

const FAKE_PERSON_CAPABILITY = 'f'.repeat(32);
const VIEW = { terminalId: 't1', socket: '/run/terminal-host-v2.0.0.sock', version: '2.0.0' };
const MOVED_TEXT = 'This daemon has been replaced by a newer version and accepts no new work. The request was not run; send it again.';

type Reply = { status: number; headers?: Record<string, string>; body: string } | 'destroy';

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const refusal = (status: number, code: string, message: string, headers: Record<string, string> = {}): Reply => json(status, { error: { type: 'server_error', code, message } }, headers);

const serve = async (context: TestContext, reply: (seen: Seen, index: number) => Reply): Promise<{ client: RuntimeClient; seen: Seen[]; sleeps: number[]; moves: string[] }> => {
  const socketPath = path.join(withTempDir(context), 's.sock');
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const entry = { method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') };
      seen.push(entry);
      const answer = reply(entry, seen.length - 1);
      if (answer === 'destroy') {
        request.socket.destroy();
        return;
      }
      response.writeHead(answer.status, answer.headers ?? { 'content-type': 'application/json' }).end(answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const sleeps: number[] = [];
  const moves: string[] = [];
  const client = createRuntimeClient({
    personCapability: async () => FAKE_PERSON_CAPABILITY,
    resolveSocket: async () => socketPath,
    clock: { now: () => Date.now(), sleep: async (ms) => void sleeps.push(ms) },
    onMoved: async () => void moves.push('moved'),
  });
  registerCleanup(context, async () => {
    await client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { client, seen, sleeps, moves };
};

describe('the terminal methods of the runtime client (table C)', () => {
  it('C1 terminal answers null or the view; a body off the contract throws ContractViolation', async (context) => {
    const answers = [json(200, { terminal: null }), json(200, { terminal: VIEW }), json(200, { terminal: { ...VIEW, extra: 1 } })];
    const { client, seen } = await serve(context, (_seen, index) => answers[index] ?? json(500, {}));
    expect(await client.terminal('s1')).toBeNull();
    expect(await client.terminal('s1')).toEqual(VIEW);
    await expect(client.terminal('s1')).rejects.toBeInstanceOf(ContractViolation);
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual(['GET /v1/sessions/s1/terminal', 'GET /v1/sessions/s1/terminal', 'GET /v1/sessions/s1/terminal']);
    expect(seen[0]?.headers['momonga-person-capability']).toBe(FAKE_PERSON_CAPABILITY);
  });

  it('C2 openTerminal posts the size with the person header and checks the answer', async (context) => {
    const answers = [json(200, { terminal: VIEW, notices: { rules: true, unprotected: 'no launcher' } }), json(200, { terminal: VIEW, notices: { rules: false } })];
    const { client, seen } = await serve(context, (_seen, index) => answers[index] ?? json(500, {}));
    expect(await client.openTerminal('s1', { cols: 120, rows: 40 })).toEqual({ terminal: VIEW, notices: { rules: true, unprotected: 'no launcher' } });
    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('POST /v1/sessions/s1/terminal');
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ cols: 120, rows: 40 });
    expect(seen[0]?.headers['momonga-person-capability']).toBe(FAKE_PERSON_CAPABILITY);
    await expect(client.openTerminal('s1', { cols: 120, rows: 40 })).rejects.toBeInstanceOf(ContractViolation);
  });

  it.for(['moved', 'starting'])('C3 an answer %s is resent after retry-after, up to MOVED_RESENDS times', async (code, context) => {
    const { client, seen, sleeps, moves } = await serve(context, (_seen, index) => (index < MOVED_RESENDS ? refusal(503, code, MOVED_TEXT, { 'retry-after': '1' }) : json(200, { terminal: VIEW })));
    expect((await client.openTerminal('s1', { cols: 80, rows: 24 })).terminal).toEqual(VIEW);
    expect(seen).toHaveLength(MOVED_RESENDS + 1);
    expect(sleeps).toEqual(Array.from({ length: MOVED_RESENDS }, () => 1000));
    expect(moves).toHaveLength(MOVED_RESENDS);
  });

  it.for([
    [501, 'terminal_unsupported_platform', 'The terminal pane is not available on Windows yet'],
    [502, 'terminal_start_failed', 'Could not start a terminal: the terminal relay is not part of this build'],
    [500, 'internal_error', 'the service failed to handle the request'],
  ] as const)('C4 an answer %i %s is a RunApiError, not resent', async ([status, code, message], context) => {
    const { client, seen } = await serve(context, () => refusal(status, code, message));
    const failure = await client.openTerminal('s1', { cols: 80, rows: 24 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RunApiError);
    expect(failure).toMatchObject({ status, code, reason: message });
    expect(seen).toHaveLength(1);
  });

  it('C5 a socket reset during the POST is not resent', async (context) => {
    const { client, seen } = await serve(context, () => 'destroy');
    await expect(client.openTerminal('s1', { cols: 80, rows: 24 })).rejects.toThrow();
    expect(seen).toHaveLength(1);
  });

  it('C6 closeTerminal deletes and answers the boolean; D10 a resent DELETE may answer closed false', async (context) => {
    const answers: Reply[] = [json(200, { closed: true }), 'destroy', json(200, { closed: false })];
    const { client, seen } = await serve(context, (_seen, index) => answers[index] ?? json(500, {}));
    expect(await client.closeTerminal('s1')).toBe(true);
    expect(await client.closeTerminal('s1')).toBe(false);
    expect(seen.map((entry) => `${entry.method} ${entry.url}`)).toEqual(['DELETE /v1/sessions/s1/terminal', 'DELETE /v1/sessions/s1/terminal', 'DELETE /v1/sessions/s1/terminal']);
  });

  it('C7 terminals reads GET /v1/terminals', async (context) => {
    const listed = [{ ...VIEW, sessionId: 's1' }];
    const { client, seen } = await serve(context, () => json(200, { terminals: listed }));
    expect(await client.terminals()).toEqual(listed);
    expect(`${seen[0]?.method} ${seen[0]?.url}`).toBe('GET /v1/terminals');
  });

  it('C2 the signal given reaches the request', async (context) => {
    const { client } = await serve(context, () => json(200, { terminal: null }));
    const controller = new AbortController();
    controller.abort(new Error('the caller left'));
    await expect(client.terminal('s1', controller.signal)).rejects.toThrow();
  });
});
