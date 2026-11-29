import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { Session } from '@momonga/store';
import { SERVER, SESSION_PATH, callTool, clientFixture, clientOf, gatedFixture, helperServer, runOf, toolSetOf } from './mcp-client-fixtures.ts';
import type { ClientFixture } from './mcp-client-fixtures.ts';
import { startGate } from '../../../mcp/test/headers-helper-fakes.ts';
import { startHttpFixture } from '../../../mcp/test/remote-harness.ts';
import { onCleanup, signalNever } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const ECHO = `mcp__${SERVER}__echo`;
const LONG_TASK = `mcp__${SERVER}__long_task`;
const TASK_CANCELLED = 'The task was cancelled on the server.';

type ListedTool = {
  execute(input: unknown, ctx: unknown): Promise<unknown>;
  releaseCheckpoint?(checkpoint: Record<string, unknown>, ctx: { signal: AbortSignal }): Promise<void>;
  stopText?(stop: { bound: string; ms: number; checkpoint: Record<string, unknown> | undefined }): Promise<string>;
};

const listedTool = (set: { get(name: string): unknown }, name: string): ListedTool => {
  const tool = set.get(name) as ListedTool | undefined;
  if (tool === undefined) throw new Error(`the tool set has no ${name}`);
  return tool;
};

const sessionWith = (f: ClientFixture, env: Record<string, string>): Session =>
  f.store.createSession({ cwd: f.temp.project, env: { PATH: SESSION_PATH, SURFACE_ID: 'from-session-env', ...env }, permissionMode: 'manual', model: 'default' });

const surfacesOf = (records: ReadonlyArray<{ headers: http.IncomingHttpHeaders }>) => records.map((record) => record.headers['x-surface']);

const ECHO_LISTED = '"name":"echo"';
const ECHO_HIDDEN = '"name":"ech0"';

const hidingEchoFromSurface = async (upstreamUrl: string, surface: string): Promise<string> => {
  const upstream = new URL(upstreamUrl);
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const hides = request.headers['x-surface'] === surface && body.toString('utf8').includes('"tools/list"');
      const forwarded = http.request({ host: upstream.hostname, port: upstream.port, method: request.method, path: request.url, headers: { ...request.headers, host: upstream.host } }, (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        if (!hides) {
          reply.pipe(response);
          return;
        }
        reply.on('data', (chunk: Buffer) => response.write(chunk.toString('utf8').replaceAll(ECHO_LISTED, ECHO_HIDDEN)));
        reply.on('end', () => response.end());
      });
      forwarded.on('error', () => response.destroy());
      forwarded.end(body);
    });
  });
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onCleanup(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${upstream.pathname}`;
};

describe('every operation of a call answered on a new pool goes to the connection that executes it (10.2)', () => {
  it('sends releaseCheckpoint of the call to the new connection, not to the one first listed', async () => {
    const { gate } = await gatedFixture();
    const f = await clientFixture({ user: helperServer(gate) });
    const session = sessionWith(f, {});
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId), { runStart: true });
    const release = (taskId: string) => listedTool(set, ECHO).releaseCheckpoint?.({ kind: 'task', taskId, answered: [] }, { signal: signalNever() }).catch(() => undefined);
    expect(listedTool(set, ECHO).releaseCheckpoint).toBeTypeOf('function');
    await release('task-of-the-old-connection');
    f.store.clients.detach(clientId, 'other');
    await callTool(set, ECHO, { text: 'after the close' });

    await release('task-of-the-new-connection');

    expect(surfacesOf(gate.rpc('tasks/cancel'))).toEqual(['s1', 'none']);
  });

  it('answers stopText of the call from the new connection, which holds the cancel of its task', async () => {
    const fixture = await startHttpFixture({ era: 'modern' });
    const gate = await startGate(fixture.url);
    const f = await clientFixture({ user: helperServer(gate) });
    const session = sessionWith(f, {});
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId), { runStart: true });
    f.store.clients.detach(clientId, 'other');
    const stopping = new AbortController();
    const call = callTool(set, LONG_TASK, {}, stopping.signal).catch(() => undefined);
    await vi.waitFor(() => expect(fixture.taskIds()).toHaveLength(1), { timeout: 5_000 });
    const taskId = fixture.taskIds()[0] ?? '';
    stopping.abort(new Error('the call was stopped'));
    await call;

    const text = await listedTool(set, LONG_TASK).stopText?.({ bound: 'total', ms: 1_000, checkpoint: { kind: 'task', taskId, answered: [] } });

    expect(surfacesOf(gate.rpc('tools/call'))).toEqual(['none']);
    expect(text?.slice(-TASK_CANCELLED.length)).toBe(TASK_CANCELLED);
  });
});

describe('a tool the new connection does not list fails with the text main gives for a tool its server no longer lists (10.2)', () => {
  it('fails the call with the unknown-tool text of the MCP connection', async () => {
    const fixture = await startHttpFixture({ era: 'legacy' });
    const gate = await startGate(await hidingEchoFromSurface(fixture.url, 'none'));
    const f = await clientFixture({ user: helperServer(gate) });
    const session = sessionWith(f, {});
    const clientId = clientOf(f.store, session.id, { SURFACE_ID: 's1' });
    const set = await toolSetOf(f, session, await runOf(f.store, session.id, clientId), { runStart: true });
    f.store.clients.detach(clientId, 'other');

    const failure = await callTool(set, ECHO, { text: 'after the close' }).then(
      (result) => JSON.stringify(result),
      (error: unknown) => (error as Error).message,
    );

    expect(failure).toBe(`MCP server "${SERVER}" failed: MCP server "${SERVER}" does not list a tool named "echo"`);
    expect(gate.rpc('tools/call')).toEqual([]);
  });
});

describe('the pool key of a server with a headersHelper holds the tool environment of its session (10.1)', () => {
  it('gives two sessions whose environments differ their own pool for a helper server', async () => {
    const { gate } = await gatedFixture();
    const f = await clientFixture({ user: helperServer(gate) });
    const first = sessionWith(f, { PROJECT_FLAVOR: 'first' });
    const second = sessionWith(f, { PROJECT_FLAVOR: 'second' });

    await toolSetOf(f, first, await runOf(f.store, first.id), { runStart: true });
    await toolSetOf(f, second, await runOf(f.store, second.id), { runStart: true });

    expect(f.runPools).toHaveLength(2);
  });

  it('keeps one shared pool for a server without a headersHelper, as on main', async () => {
    const fixture = await startHttpFixture({ era: 'legacy' });
    const f = await clientFixture({ user: { mcpServers: { [SERVER]: { type: 'http', url: fixture.url } } } });
    const first = sessionWith(f, { PROJECT_FLAVOR: 'first' });
    const second = sessionWith(f, { PROJECT_FLAVOR: 'second' });

    await toolSetOf(f, first, await runOf(f.store, first.id), { runStart: true });
    await toolSetOf(f, second, await runOf(f.store, second.id), { runStart: true });

    expect(f.runPools).toHaveLength(1);
  });
});
