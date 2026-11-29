import { describe, expect, it } from 'vitest';
import { INBOX_MAX_PENDING, inboxFullMessage } from '@momonga/protocol';
import { SWEEP_MS, attachBody, startClientsService } from './clients-harness.ts';
import { pollFor } from './helpers.ts';
import type { ClientsEnv, ClientsEnvOptions } from './clients-harness.ts';
import { cancelToEnd } from '../../../store/test/helpers.ts';
import { row } from '../../../store/test/client-fixtures.ts';
import { vi } from 'vitest';
import type { WakeAdmission, WakeInput } from './hook-host-fixtures.ts';

const WAKE_TEXT = 'Hook "wake.sh" woke the session:\nping';

const acceptWake = (env: ClientsEnv, input: WakeInput): Promise<WakeAdmission> => {
  const accept = (env.service as unknown as Record<string, unknown>)['acceptWake'];
  if (typeof accept !== 'function') throw new Error('the service does not expose acceptWake');
  return (accept as (input: WakeInput) => Promise<WakeAdmission>).call(env.service, input);
};

const requireAcceptWake = (env: ClientsEnv): void => {
  if (typeof (env.service as unknown as Record<string, unknown>)['acceptWake'] !== 'function') throw new Error('the service does not expose acceptWake');
};

const wakeRow = async (env: ClientsEnv, sessionId: string, clientId: string): Promise<string> => {
  const [written] = env.store.hookHost.write(sessionId, [row({ kind: 'wake', event: 'Stop', command: 'wake.sh', clientId })]).written;
  if (written === undefined) throw new Error('expected a wake row');
  const started = (): boolean => env.runner.started.some((entry) => entry.request.rowId === written.id);
  for (let turn = 0; turn < 20 && !started(); turn += 1) await env.sweep(SWEEP_MS);
  await pollFor(started, 2_000, 'the service host starting the wake row');
  expect(env.store.hookHost.get(written.id)?.status).toBe('running');
  return written.id;
};

const woken = async (env: ClientsEnv, sessionId: string, clientId: string): Promise<WakeInput> => ({ rowId: await wakeRow(env, sessionId, clientId), sessionId, clientId, text: WAKE_TEXT });

const opened = async (options: ClientsEnvOptions = {}) => {
  const env = await startClientsService(options);
  requireAcceptWake(env);
  const session = await env.createSession();
  const a = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'a' } }));
  await env.sweep(1);
  const wake = vi.spyOn(env.store.hookHost, 'wake');
  return { env, session, a: a.clientId, wake };
};

describe('§8 a wake goes through the admission of the inbox route', () => {
  it('starts a run at once in an idle session, carrying the row client', async () => {
    const { env, session, a, wake } = await opened();
    const input = await woken(env, session.id, a);
    expect(await acceptWake(env, input)).toEqual({ kind: 'accepted' });
    expect(wake.mock.calls).toEqual([[input.rowId, 1, { text: WAKE_TEXT, run: expect.objectContaining({ timeoutMs: expect.any(Number), limits: expect.any(Object), pins: expect.any(Object) }) }]]);
    expect(env.store.hookHost.get(input.rowId)?.status).toBe('done');
    const runs = env.store.listRuns(session.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.clientId).toBe(a);
  });

  it('waits behind the active run as a queued inbox row of the row client, as typed input does', async () => {
    const { env, session, a } = await opened();
    const active = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'working' }, headers: env.as(a) });
    expect(active.status).toBe(202);
    expect(await acceptWake(env, await woken(env, session.id, a))).toEqual({ kind: 'accepted' });
    expect(env.store.listRuns(session.id)).toHaveLength(1);
    expect(env.store.inbox.list(session.id).map((row) => ({ delivery: row.delivery, text: row.text, clientId: (row as { clientId?: string }).clientId }))).toEqual([{ delivery: 'queue', text: WAKE_TEXT, clientId: a }]);
  });

  it('is refused with the inbox refusal when 20 inputs already wait (D5)', async () => {
    const { env, session, a } = await opened();
    await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'working' }, headers: env.as(a) });
    for (let index = 0; index < INBOX_MAX_PENDING; index += 1) {
      const added = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: `typed ${index}` }, headers: env.as(a) });
      expect(added.status).toBe(201);
    }
    const input = await woken(env, session.id, a);
    expect(await acceptWake(env, input)).toEqual({ kind: 'refused', message: inboxFullMessage() });
    expect(env.store.inbox.list(session.id)).toHaveLength(INBOX_MAX_PENDING);
    expect(env.store.hookHost.get(input.rowId)?.status).toBe('done');
  });

  it.each([
    ['a draining daemon', (env: ClientsEnv) => env.service.beginDraining()],
  ] as const)('is refused by %s with the refusal of typed text, never wakes, and ends the row', async (_name, enter) => {
    const { env, session, a, wake } = await opened();
    const finish = vi.spyOn(env.store.hookHost, 'finish');
    const input = await woken(env, session.id, a);
    enter(env);
    const typed = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' }, headers: env.as(a) });
    expect(typed.status).toBe(503);
    expect(await acceptWake(env, input)).toEqual({ kind: 'refused', message: typed.json.error.message });
    expect(env.store.listRuns(session.id)).toEqual([]);
    expect(env.store.inbox.list(session.id)).toEqual([]);
    expect(wake).not.toHaveBeenCalled();
    expect(finish.mock.calls).toEqual([[input.rowId, 1, { kind: 'exited', code: 2 }]]);
    expect(env.store.hookHost.get(input.rowId)?.status).toBe('done');
    env.store.hookHost.generationGone(1);
    expect(env.store.hookHost.start(input.rowId, 2)).toEqual({ kind: 'not_runnable' });
  });

  it('is accepted by a retiring generation whose successor serves, as a serving one accepts it', async () => {
    const { env, session, a, wake } = await opened({ endOnStop: false });
    const rowId = await wakeRow(env, session.id, a);
    const command = env.runner.started.find((entry) => entry.request.rowId === rowId)!;
    env.role.set('retiring');
    env.service.applyRole();
    await pollFor(() => command.stopped(), 2_000, 'the retiring generation stopping the wake command');
    command.exit(2, { stderr: 'ping' });
    await pollFor(() => env.store.hookHost.get(rowId)?.status === 'done', 2_000, 'the wake row ending');
    const input = { rowId };
    expect(wake.mock.calls).toEqual([[input.rowId, 1, { text: WAKE_TEXT, run: expect.objectContaining({ timeoutMs: expect.any(Number), limits: expect.any(Object), pins: expect.any(Object) }) }]]);
    expect(env.store.listRuns(session.id).map((run) => run.clientId)).toEqual([a]);
    expect(env.store.hookHost.get(input.rowId)?.status).toBe('done');
  });

  it('is refused with the refusal typed text gets when its admission fails, never wakes, and ends the row', async () => {
    const { env, session, a, wake } = await opened();
    const input = await woken(env, session.id, a);
    env.ports.listed.splice(0, env.ports.listed.length, 'another-model');
    const typed = await env.http('POST', `/v1/sessions/${session.id}/inbox`, { body: { delivery: 'queue', text: 'typed' }, headers: env.as(a) });
    expect(typed.status).toBe(404);
    expect(await acceptWake(env, input)).toEqual({ kind: 'refused', message: typed.json.error.message });
    expect(wake).not.toHaveBeenCalled();
    expect(env.store.listRuns(session.id)).toEqual([]);
    expect(env.store.inbox.list(session.id)).toEqual([]);
    expect(env.store.hookHost.get(input.rowId)?.status).toBe('done');
    env.store.hookHost.generationGone(1);
    expect(env.store.hookHost.start(input.rowId, 2)).toEqual({ kind: 'not_runnable' });
  });

  it('wakes nothing when the command exits 2 after the row client closed, and the row ends', async () => {
    const { env, session, a } = await opened();
    const rowId = await wakeRow(env, session.id, a);
    const command = env.runner.started.find((entry) => entry.request.rowId === rowId)!;
    const recorded = vi.spyOn(env.store.hookHost, 'record');
    env.store.clients.detach(a, 'other');
    command.exit(2, { stderr: 'ping' });
    await pollFor(() => env.store.hookHost.get(rowId)?.status === 'done', 2_000, 'the wake row ending');
    expect(env.store.listRuns(session.id)).toEqual([]);
    expect(env.store.inbox.list(session.id)).toEqual([]);
    expect(env.errors).toEqual([]);
    expect(recorded.mock.calls.filter((call) => call[1].type === 'hook')).toEqual([]);
  });

  it('is not an act: a later clientless run takes the record that acted last by a request (C2 row c)', async () => {
    const { env, session, a } = await opened();
    const b = await env.attached(attachBody(session.id, { values: { SURFACE_ID: 'b' } }));
    await env.sweep(1);
    expect(await acceptWake(env, await woken(env, session.id, a))).toEqual({ kind: 'accepted' });
    const [wokenRun] = env.store.listRuns(session.id);
    await cancelToEnd(env.store, wokenRun!.id);
    const clientless = await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x' } });
    expect(clientless.status).toBe(202);
    expect(env.store.getRun(clientless.json.run.id)?.clientId).toBe(b.clientId);
  });
});
