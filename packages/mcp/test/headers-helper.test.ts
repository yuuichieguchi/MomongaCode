import { describe, expect, it } from 'vitest';
import { McpUnavailableError } from '@momonga/mcp';
import { outcomeOf, settledAfter } from './credential-store-fakes.ts';
import { NEVER_ABORTED, waitUntil } from './mcp-harness.ts';
import { makeRemoteConnection, startHttpFixture, startOauthFixture, textOf } from './remote-harness.ts';
import {
  FAILS,
  HELPER_AUTHORIZATION,
  HELPER_COMMAND,
  HELPER_TOKEN,
  SUCCEEDS,
  exited,
  scriptedHelper,
  startGate,
  timersHolding,
} from './headers-helper-fakes.ts';
import type { Gate, GateAnswer, HelperScript } from './headers-helper-fakes.ts';
import { CONNECT_OPENING } from './run-start-fakes.ts';

const SERVER = 'remote';
const CONNECT_LIMIT_MS = 4_444_444;

const rejectedText = (status: number): string => `MCP server "${SERVER}" rejected the headers from its headersHelper (HTTP ${status}).`;

const gated = async () => {
  const fixture = await startHttpFixture({ era: 'legacy' });
  const gate = await startGate(fixture.url);
  return { fixture, gate };
};

const helperConnection = (gate: Pick<Gate, 'url'>, script: readonly HelperScript[], extra: { headers?: Record<string, string>; notices?: string[]; connectTimeoutMs?: number; timers?: ReturnType<typeof timersHolding>['timers'] } = {}) => {
  const helper = scriptedHelper(...script);
  const notices = extra.notices ?? [];
  const harness = makeRemoteConnection({
    fixture: gate,
    connection: {
      config: { type: 'http', url: gate.url, headersHelper: HELPER_COMMAND, ...(extra.headers === undefined ? {} : { headers: extra.headers }) },
      headersHelper: helper.port,
      onNotice: (message: string) => notices.push(message),
      ...(extra.connectTimeoutMs === undefined ? {} : { connectTimeoutMs: extra.connectTimeoutMs }),
      ...(extra.timers === undefined ? {} : { timers: extra.timers }),
    } as never,
  });
  return { ...harness, helper, notices };
};

const connectFailure = async (connect: () => Promise<void>): Promise<Error> => {
  const failure = await connect().then(
    () => undefined,
    (error: unknown) => error as Error,
  );
  if (failure === undefined) throw new Error('the connect succeeded');
  return failure;
};

describe('headersHelper runs each time a connection to its server is opened (10.1)', () => {
  it('runs the helper with the server name and the command, and sends its Authorization on the connect', async () => {
    const { gate } = await gated();
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);

    await connection.connect();

    expect(helper.requests).toHaveLength(1);
    expect(helper.requests[0]).toEqual({ server: SERVER, command: HELPER_COMMAND, signal: expect.any(AbortSignal) });
    expect(gate.rpc(CONNECT_OPENING).map((record) => record.authorization)).toEqual([HELPER_AUTHORIZATION]);
    expect(connection.diagnostics().state).toBe('connected');
  });

  it('runs it again when the connection is opened again after the server ended the session', async () => {
    const { gate, fixture } = await gated();
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);
    await connection.connect();

    fixture.expireSessions();
    const result = await connection.callTool({ name: 'echo', arguments: { text: 'again' }, signal: NEVER_ABORTED });

    expect(textOf(result)).toBe('again');
    expect(helper.requests).toHaveLength(2);
    expect(gate.rpc(CONNECT_OPENING).map((record) => record.authorization)).toEqual([HELPER_AUTHORIZATION, HELPER_AUTHORIZATION]);
  });

  it('lets its entries override same-named headers, names compared without case, and keeps the other headers', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [exited(0, JSON.stringify({ Authorization: HELPER_AUTHORIZATION, 'x-team': 'blue' }))], {
      headers: { authorization: 'Bearer static-header-value', 'X-Team': 'red', 'X-Kept': 'kept' },
    });

    await connection.connect();

    const [opening] = gate.rpc(CONNECT_OPENING);
    expect(opening?.authorization).toBe(HELPER_AUTHORIZATION);
    expect(opening?.headers['x-team']).toBe('blue');
    expect(opening?.headers['x-kept']).toBe('kept');
  });

  it('keeps the helper output out of errors, redaction and notices', async () => {
    const { gate } = await gated();
    gate.answer = () => 401;
    const notices: string[] = [];
    const { connection, helper } = helperConnection(gate, [SUCCEEDS], { notices });

    const failure = await connectFailure(() => connection.connect());

    expect(helper.requests).toHaveLength(2);
    expect(failure.message).toBe(rejectedText(401));
    expect(failure.message).not.toContain(HELPER_TOKEN);
    expect(connection.diagnostics().lastError ?? '').not.toContain(HELPER_TOKEN);
    expect(connection.redact(`sent ${HELPER_AUTHORIZATION} upstream`)).not.toContain(HELPER_TOKEN);
    expect(notices.join('\n')).not.toContain(HELPER_TOKEN);
  });

  it('ends a helper that does not finish inside the MCP connect limit with the connect-limit text', async () => {
    const { gate } = await gated();
    const held = timersHolding([CONNECT_LIMIT_MS]);
    const { connection, helper } = helperConnection(gate, ['hang'], { connectTimeoutMs: CONNECT_LIMIT_MS, timers: held.timers });

    const attempt = outcomeOf(connection.connect());
    await waitUntil(() => helper.requests.length === 1 && held.armed(CONNECT_LIMIT_MS) === 1, 'the helper to run under an armed connect limit', 2_000);
    held.fire(CONNECT_LIMIT_MS);
    await settledAfter(attempt);

    expect(attempt.state()).toBe('rejected');
    expect((attempt.error() as Error).message).toBe(`the connect did not finish within the MCP connect limit of ${CONNECT_LIMIT_MS} ms`);
    expect(helper.requests[0]?.signal.aborted).toBe(true);
    expect(gate.records).toEqual([]);
  });
});

describe('a headersHelper failure fails the connect with its own text (10.1)', () => {
  it.each([
    ['nothing printed', ''],
    ['text that is no JSON', 'Bearer abc'],
    ['an array', '["Authorization"]'],
    ['null', 'null'],
    ['an object with a number value', '{"Authorization":1}'],
    ['two objects', '{"A":"b"}{"C":"d"}'],
  ])('%s, with exit code 0', async (_label, stdout) => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [exited(0, stdout)]);

    const failure = await connectFailure(() => connection.connect());

    expect(failure.message).toBe(`headersHelper of MCP server "${SERVER}" printed no JSON object of string values.`);
    expect(gate.records).toEqual([]);
  });

  it('an exit code other than 0', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [FAILS]);

    expect((await connectFailure(() => connection.connect())).message).toBe(`headersHelper of MCP server "${SERVER}" exited with code 1.`);
    expect(gate.records).toEqual([]);
  });

  it('an exit code other than 0 even when the output is a valid object', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [exited(7, JSON.stringify({ Authorization: HELPER_AUTHORIZATION }))]);

    expect((await connectFailure(() => connection.connect())).message).toBe(`headersHelper of MCP server "${SERVER}" exited with code 7.`);
  });

  it('a signal', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [{ kind: 'signalled', signal: 'SIGTERM', stdout: '', network: [] }]);

    expect((await connectFailure(() => connection.connect())).message).toBe(`headersHelper of MCP server "${SERVER}" was stopped by signal SIGTERM.`);
  });

  it('a helper that could not be started, with the reason the system gave', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [{ kind: 'not_started', reason: 'spawn /bin/sh ENOENT' }]);

    expect((await connectFailure(() => connection.connect())).message).toBe(`headersHelper of MCP server "${SERVER}" could not be started: spawn /bin/sh ENOENT`);
  });

  it('appends the refused-egress lines to the failure text', async () => {
    const { gate } = await gated();
    const lines = ['[network] auth.host.example:443 was refused', '[network] other.example:443 was refused'];
    const { connection } = helperConnection(gate, [exited(1, '', lines)]);

    const failure = await connectFailure(() => connection.connect());

    expect(failure.message.startsWith(`headersHelper of MCP server "${SERVER}" exited with code 1.`)).toBe(true);
    for (const line of lines) expect(failure.message).toContain(line);
  });

  it('appends nothing on success: the connect succeeds with the helper headers and records no error', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [exited(0, JSON.stringify({ Authorization: HELPER_AUTHORIZATION }), ['[network] auth.host.example:443 was refused'])]);

    await connection.connect();

    expect(gate.rpc(CONNECT_OPENING).map((record) => record.authorization)).toEqual([HELPER_AUTHORIZATION]);
    expect(connection.diagnostics().lastError).toBeNull();
  });
});

describe('a 401 or 403 against the helper headers runs the helper once more and retries once (10.1)', () => {
  it.each([401, 403] as const)('while connecting: a %d on the first connect is followed by one helper run and one reopened connect', async (status) => {
    const { gate } = await gated();
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);
    gate.answer = () => (helper.requests.length === 1 ? status : 'forward');

    await connection.connect();

    expect(helper.requests).toHaveLength(2);
    expect(gate.records.filter((record) => record.status === status).length).toBeGreaterThan(0);
    expect(gate.records.at(-1)?.status).toBe('forwarded');
    expect(connection.diagnostics().state).toBe('connected');
  });

  it.each([401, 403] as const)('while connecting: a %d again gives the rejection text after exactly one retry', async (status) => {
    const { gate } = await gated();
    gate.answer = () => status;
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);

    expect((await connectFailure(() => connection.connect())).message).toBe(rejectedText(status));
    expect(helper.requests).toHaveLength(2);
    expect(gate.records.every((record) => record.authorization === HELPER_AUTHORIZATION)).toBe(true);
  });

  it.each([401, 403] as const)('on a tool call: a %d on the first tools/call reopens once and the retried call answers', async (status) => {
    const { gate } = await gated();
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);
    gate.answer = (record) => (record.method === 'tools/call' && helper.requests.length === 1 ? status : 'forward');
    await connection.connect();

    const result = await connection.callTool({ name: 'echo', arguments: { text: 'retried' }, signal: NEVER_ABORTED });

    expect(textOf(result)).toBe('retried');
    expect(helper.requests).toHaveLength(2);
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(2);
    expect(gate.rpc('tools/call').map((record) => record.status)).toEqual([status, 'forwarded']);
  });

  it.each([401, 403] as const)('on a tool call: a %d again gives the rejection text, never more than one retry', async (status) => {
    const { gate } = await gated();
    gate.answer = (record) => (record.method === 'tools/call' ? status : 'forward');
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);
    await connection.connect();

    const failure = await connection.callTool({ name: 'echo', arguments: { text: 'x' }, signal: NEVER_ABORTED }).then(
      () => undefined,
      (error: unknown) => error as Error,
    );

    expect(failure?.message).toBe(rejectedText(status));
    expect(helper.requests).toHaveLength(2);
    expect(gate.rpc(CONNECT_OPENING)).toHaveLength(2);
    expect(gate.rpc('tools/call')).toHaveLength(2);
  });

  it('never goes to OAuth when the helper supplied Authorization', async () => {
    const { gate } = await gated();
    gate.answer = () => 401;
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);

    expect((await connectFailure(() => connection.connect())).message).toBe(rejectedText(401));
    expect(helper.requests).toHaveLength(2);
    expect(gate.records.filter((record) => record.path.includes('.well-known'))).toEqual([]);
    expect(gate.records.every((record) => record.method !== undefined)).toBe(true);
  });
});

describe('helper failures and rejections of its headers do not count toward the breaker (10.1)', () => {
  it('four helper failures in a row each give the helper text, never the unavailable text', async () => {
    const { gate } = await gated();
    const { connection, helper } = helperConnection(gate, [FAILS]);

    for (const _attempt of [1, 2, 3, 4]) {
      const failure = await connectFailure(() => connection.connect());
      expect(failure).not.toBeInstanceOf(McpUnavailableError);
      expect(failure.message).toBe(`headersHelper of MCP server "${SERVER}" exited with code 1.`);
      expect(connection.diagnostics().state).toBe('disconnected');
    }
    expect(helper.requests).toHaveLength(4);
  });

  it('four rejections of the helper headers in a row each give the rejection text, never the unavailable text', async () => {
    const { gate } = await gated();
    gate.answer = (): GateAnswer => 401;
    const { connection, helper } = helperConnection(gate, [SUCCEEDS]);

    for (const _attempt of [1, 2, 3, 4]) {
      const failure = await connectFailure(() => connection.connect());
      expect(failure).not.toBeInstanceOf(McpUnavailableError);
      expect(failure.message).toBe(rejectedText(401));
      expect(connection.diagnostics().state).toBe('disconnected');
    }
    expect(helper.requests).toHaveLength(8);
  });
});

describe('a helper that runs out of the connect limit is a connect timeout and counts toward the breaker (10.1)', () => {
  it('three helper timeouts in a row open the breaker, and the next connect and call fail fast without running the helper', async () => {
    const { gate } = await gated();
    const held = timersHolding([CONNECT_LIMIT_MS]);
    const { connection, helper } = helperConnection(gate, ['hang'], { connectTimeoutMs: CONNECT_LIMIT_MS, timers: held.timers });

    for (const attemptNumber of [1, 2, 3]) {
      const attempt = outcomeOf(connection.connect());
      await waitUntil(() => helper.requests.length === attemptNumber && held.armed(CONNECT_LIMIT_MS) === 1, 'the helper to run under an armed connect limit', 2_000);
      held.fire(CONNECT_LIMIT_MS);
      await settledAfter(attempt);
      expect(attempt.state()).toBe('rejected');
      expect(attempt.error()).not.toBeInstanceOf(McpUnavailableError);
      expect((attempt.error() as Error).message).toBe(`the connect did not finish within the MCP connect limit of ${CONNECT_LIMIT_MS} ms`);
    }

    const refused = await connectFailure(() => connection.connect());
    const call = await connection.callTool({ name: 'echo', arguments: { text: 'x' }, signal: NEVER_ABORTED }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(McpUnavailableError);
    expect(call).toBeInstanceOf(McpUnavailableError);
    expect(helper.requests).toHaveLength(3);
    expect(gate.records).toEqual([]);
  });
});

describe('a helper that supplies no Authorization leaves a 401 to the server OAuth (10.1)', () => {
  it('reports required, as a server that asks for OAuth does today, having sent the helper headers', async () => {
    const oauth = await startOauthFixture();
    const fixture = await startHttpFixture({ era: 'legacy', oauth });
    const { connection, helper } = helperConnection(fixture, [exited(0, JSON.stringify({ 'X-Team': 'blue' }))]);

    expect(await connection.authState(NEVER_ABORTED)).toEqual({ state: 'required' });
    expect(helper.requests.length).toBeGreaterThanOrEqual(1);
    expect(fixture.records.some((record) => record.headers['x-team'] === 'blue')).toBe(true);
  });
});

describe('authState of a server with a headersHelper (10.2)', () => {
  it('is headers_helper when the connect succeeded with an Authorization the helper supplied', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [SUCCEEDS]);

    expect(await connection.authState(NEVER_ABORTED)).toEqual({ state: 'headers_helper' });
    expect(gate.rpc(CONNECT_OPENING).map((record) => record.authorization)).toEqual([HELPER_AUTHORIZATION]);
  });

  it('is unreachable with the helper failure text when the helper fails', async () => {
    const { gate } = await gated();
    const { connection } = helperConnection(gate, [FAILS]);

    expect(await connection.authState(NEVER_ABORTED)).toEqual({ state: 'unreachable', detail: `headersHelper of MCP server "${SERVER}" exited with code 1.` });
  });

  it('is not_required when the helper supplies no Authorization and the server asks for none', async () => {
    const { gate } = await gated();
    gate.answer = () => 'forward';
    const { connection, helper } = helperConnection(gate, [exited(0, JSON.stringify({ 'X-Team': 'blue' }))]);

    expect(await connection.authState(NEVER_ABORTED)).toEqual({ state: 'not_required' });
    expect(helper.requests).toHaveLength(1);
    expect(gate.rpc(CONNECT_OPENING)[0]?.headers['x-team']).toBe('blue');
  });
});
