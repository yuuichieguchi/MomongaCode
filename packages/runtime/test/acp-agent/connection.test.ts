import { afterEach, describe, expect, it } from 'vitest';
import { ABANDON_KILL_GRACE_MS, systemTiming } from '@momonga/foundation';
import type { LeaderExit, Timing } from '@momonga/foundation';
import { createFakeClock, createFakeTimers, driveFakeTime } from '@momonga/testkit';
import {
  AGY_INITIALIZE_RESULT,
  AGY_PERMISSION_OPTIONS,
  AGY_SIGNED_OUT_ERROR,
  agyAskQuestion,
  agyCloseReaction,
  agyCommandCompleted,
  agyConfigOptions,
  agyDenied,
  agyElicitationTurn,
  agyEndTurn,
  agyInitializeReaction,
  agyLoadReaction,
  agyNewSessionReaction,
  agyNewSessionResult,
  agyPermissionTurn,
  agyRunCommand,
  agySetConfigOptionReaction,
  agySetModeReaction,
  agySignedOutReaction,
  agySteerTurn,
  agyTextChunk,
  agyUsageUpdate,
  agyWriteCompleted,
  agyWriteFile,
  sessionUpdate,
  startFakeAcpAgent,
} from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgent, FakeAcpReaction, FakeAcpStep } from '@momonga/testkit/fake-acp-agent';
import { AGENT_CLIENT_CAPABILITIES, AgentHandlerFailure, openAgentConnection } from '../../src/acp-agent/connection.ts';
import type { AgentAnswer, AgentCallStart, AgentConnection, AgentConnectionEnd, AgentEvent, AgentLink, AgentNotified } from '../../src/acp-agent/connection.ts';

const SID = 'agy-session-1';
const SID_2 = 'agy-session-2';
const CWD = '/workspace/project';
const BOUND_MS = 10_000;
const LONG_MS = 600_000;
const CLIENT_INFO = { name: 'MomongaCode', version: '0.0.0-test' };

const USAGE_A = { inputTokens: 10058, outputTokens: 347, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 212, totalTokens: 10405 };
const USAGE_B = { inputTokens: 4451, outputTokens: 102, cachedReadTokens: 18219, cachedWriteTokens: 0, thoughtTokens: 47, totalTokens: 22772 };

type Asked = (event: Extract<AgentEvent, { kind: 'permission' | 'elicitation' }>) => void;

type Opened = {
  readonly fake: FakeAcpAgent;
  readonly connection: AgentConnection;
  readonly events: AgentEvent[];
  readonly until: (condition: () => boolean) => Promise<void>;
  readonly answer: (start: AgentCallStart) => Promise<AgentAnswer<unknown>>;
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const linkOf = (fake: FakeAcpAgent): AgentLink => ({ toAgent: fake.toAgent, fromAgent: fake.fromAgent, exited: fake.exited.then((code) => ({ code, signal: null })) });

const watcher = (): { readonly changed: () => void; readonly until: (condition: () => boolean) => Promise<void> } => {
  const waiters = new Set<() => void>();
  return {
    changed: () => [...waiters].forEach((waiter) => waiter()),
    until: (condition) =>
      new Promise<void>((resolve) => {
        const check = (): void => {
          if (!condition()) return;
          waiters.delete(check);
          resolve();
        };
        waiters.add(check);
        check();
      }),
  };
};

const NEVER_ASKED: Asked = (event) => {
  throw new Error(`this test expects no ${event.kind} request of the agent`);
};

const listen = (link: AgentLink, asked: Asked, receive?: (event: AgentEvent) => void, observed?: () => void, timing: Timing = systemTiming): Omit<Opened, 'fake'> => {
  const events: AgentEvent[] = [];
  const { changed, until } = watcher();
  const connection = openAgentConnection(link, {
    clientInfo: CLIENT_INFO,
    timing,
    receive: (event) => {
      receive?.(event);
      events.push(event);
      if (event.kind === 'permission' || event.kind === 'elicitation') asked(event);
      changed();
      observed?.();
    },
  });
  const answer = async (start: AgentCallStart): Promise<AgentAnswer<unknown>> => {
    if (start.kind === 'ended') return { kind: 'ended', end: await connection.ended };
    const { call } = start;
    const answered = (): Extract<AgentEvent, { kind: 'answer' }> | undefined => events.find((event): event is Extract<AgentEvent, { kind: 'answer' }> => event.kind === 'answer' && event.call === call);
    await until(() => answered() !== undefined);
    const found = answered();
    if (found === undefined) throw new Error(`no answer to call ${call}`);
    return found.answer;
  };
  return { connection, events, until, answer };
};

const open = (reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>, asked: Asked = NEVER_ASKED): Opened => {
  const fake = startFakeAcpAgent({ requestIds: 'text-from-one', reactions });
  const opened = listen(linkOf(fake), asked);
  cleanups.push(async () => {
    opened.connection.close();
    await opened.connection.ended;
    fake.close();
    await fake.turnsSettled();
    expect(fake.failures).toEqual([]);
  });
  return { fake, ...opened };
};

const kindsOf = (events: readonly AgentEvent[]): string[] => events.map((event) => (event.kind === 'answer' ? `answer ${event.method}` : event.kind));
const updatesOf = (events: readonly AgentEvent[]): unknown[] => events.flatMap((event) => (event.kind === 'update' ? [event.params] : []));

const received = (fake: FakeAcpAgent): Array<Readonly<Record<string, unknown>>> => fake.wire.filter((entry) => entry.direction === 'received').map(({ message }) => message);
const sent = (fake: FakeAcpAgent): Array<Readonly<Record<string, unknown>>> => fake.wire.filter((entry) => entry.direction === 'sent').map(({ message }) => message);
const sentUpdates = (fake: FakeAcpAgent): unknown[] => sent(fake).filter((message) => message['method'] === 'session/update').map((message) => message['params']);
const answersTo = (fake: FakeAcpAgent, id: unknown): Array<Readonly<Record<string, unknown>>> => received(fake).filter((message) => !('method' in message) && message['id'] === id);
const requestsSent = (fake: FakeAcpAgent, method: string): Array<Readonly<Record<string, unknown>>> => sent(fake).filter((message) => message['method'] === method && 'id' in message);

const BASE = { initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(SID)] } as const;

const started = async (reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>, asked: Asked = NEVER_ASKED): Promise<Opened> => {
  const opened = open({ ...BASE, ...reactions }, asked);
  expect((await opened.answer(opened.connection.initialize())).kind).toBe('answered');
  expect((await opened.answer(opened.connection.newSession({ cwd: CWD }))).kind).toBe('answered');
  return opened;
};

const allow = { outcome: { outcome: 'selected', optionId: 'allow' } } as const;
const deny = { outcome: { outcome: 'selected', optionId: 'deny' } } as const;
const cancelledOutcome = { outcome: { outcome: 'cancelled' } };

const replyWith =
  (response: typeof allow | typeof deny): Asked =>
  (event) => {
    if (event.kind === 'permission') event.reply(response);
  };

const write = agyWriteFile({ toolCallId: 'call_write', path: `${CWD}/a.txt`, content: 'hello', title: 'Write a.txt', pendingTitle: 'Write file', pendingPath: `${CWD}/a.txt` });
const run = agyRunCommand({ toolCallId: 'call_run', commandLine: 'echo capture-shell-ok', toolSummary: 'Echo' });

const permissionTurn = (sessionId: string, usage = USAGE_A): FakeAcpReaction =>
  agyPermissionTurn({ sessionId, tool: run, allowed: { completed: agyCommandCompleted('capture-shell-ok', 0), text: `ran in ${sessionId}` }, denied: agyDenied(`denied in ${sessionId}`), usage });

const NO_EXIT = new Promise<LeaderExit>(() => undefined);

const line = (message: unknown): string => `${JSON.stringify(message)}\n`;
const COMMANDS_UPDATE = { jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'available_commands_update', availableCommands: [] } } };

const rawAgent = (): { readonly link: AgentLink; readonly written: Array<Readonly<Record<string, unknown>>>; readonly write: (...messages: readonly unknown[]) => Promise<void>; readonly writeText: (text: string) => Promise<void>; readonly closeOutput: () => Promise<void>; readonly until: (condition: () => boolean) => Promise<void>; readonly changed: () => void } => {
  const fromAgent = new TransformStream<Uint8Array, Uint8Array>();
  const writer = fromAgent.writable.getWriter();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const written: Array<Readonly<Record<string, unknown>>> = [];
  const { changed, until } = watcher();
  const toAgent = new WritableStream<Uint8Array>({
    write: (chunk) => {
      for (const text of decoder.decode(chunk).split('\n').filter((part) => part !== '')) written.push(JSON.parse(text) as Readonly<Record<string, unknown>>);
      changed();
    },
  });
  const writeText = (text: string): Promise<void> => writer.write(encoder.encode(text));
  return { link: { toAgent, fromAgent: fromAgent.readable, exited: NO_EXIT }, written, write: (...messages) => writeText(messages.map(line).join('')), writeText, closeOutput: () => writer.close(), until, changed };
};

const permissionRequest = (id: unknown, toolCallId: string, envelope: Record<string, unknown> = { jsonrpc: '2.0' }): Record<string, unknown> => ({ ...envelope, id, method: 'session/request_permission', params: { sessionId: SID, toolCall: { toolCallId, status: 'pending' }, options: AGY_PERMISSION_OPTIONS } });
const updateNamed = (text: string, envelope: Record<string, unknown> = { jsonrpc: '2.0' }): Record<string, unknown> => ({ ...envelope, method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });

const overRawWire = (asked: Asked = () => undefined): ReturnType<typeof rawAgent> & Omit<Opened, 'fake'> => {
  const agentSide = rawAgent();
  const opened = listen(agentSide.link, asked, undefined, agentSide.changed);
  cleanups.push(async () => {
    opened.connection.close();
    await opened.connection.ended;
  });
  return { ...opened, ...agentSide };
};

const textsOf = (events: readonly AgentEvent[]): unknown[] => updatesOf(events).map((params) => (params as { update: { content: { text: string } } }).update.content.text);

describe('one classifier of what the agent writes: a message that produces no event never holds the channel', () => {
  it.for([
    ['an object as its id', { id: { odd: 1 } }],
    ['true as its id', { id: true }],
    ['no jsonrpc 2.0 envelope', { envelope: {} }],
  ] as const)('a request with %s is answered Invalid Request with a null id, and the update after it still arrives', async ([, odd]) => {
    const wire = overRawWire();
    const request = 'envelope' in odd ? permissionRequest('5', 'call_odd', odd.envelope) : permissionRequest(odd.id, 'call_odd');
    await wire.write(request, updateNamed('after'));
    await wire.until(() => textsOf(wire.events).length === 1 && wire.written.length === 1);
    expect(textsOf(wire.events)).toEqual(['after']);
    expect(wire.events.filter((event) => event.kind === 'permission')).toEqual([]);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }]);
  });

  it('a notification without the jsonrpc 2.0 envelope is refused and produces no event; the update after it arrives', async () => {
    const wire = overRawWire();
    await wire.write(updateNamed('refused', {}), updateNamed('after'));
    await wire.until(() => textsOf(wire.events).length === 1 && wire.written.length === 1);
    expect(textsOf(wire.events)).toEqual(['after']);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }]);
  });

  it('a request of a method the client does not offer is answered Method not found and the update after it arrives', async () => {
    const wire = overRawWire();
    await wire.write({ jsonrpc: '2.0', id: 'fs-1', method: 'fs/read_text_file', params: { sessionId: SID, path: '/x' } }, updateNamed('after'));
    await wire.until(() => textsOf(wire.events).length === 1 && wire.written.length === 1);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: 'fs-1', error: { code: -32601, message: 'Method not found', data: { method: 'fs/read_text_file' } } }]);
  });

  it('an answer to a request that is not open produces a notice and holds nothing', async () => {
    const wire = overRawWire();
    await wire.write({ jsonrpc: '2.0', id: 99, result: {} }, updateNamed('after'));
    await wire.until(() => textsOf(wire.events).length === 1);
    expect(kindsOf(wire.events)).toEqual(['notice', 'update']);
  });

  it('two open requests with the same id are two events in wire order, and each reply reaches its own request in the order given', async () => {
    const wire = overRawWire();
    await wire.write(permissionRequest('7', 'call_a'), permissionRequest('7', 'call_b'), updateNamed('after'));
    await wire.until(() => wire.events.length === 3);
    expect(kindsOf(wire.events)).toEqual(['permission', 'permission', 'update']);
    const [first, second] = wire.events.filter((event): event is Extract<AgentEvent, { kind: 'permission' }> => event.kind === 'permission');
    expect([first?.params, second?.params].map((params) => (params as { toolCall: { toolCallId: string } }).toolCall.toolCallId)).toEqual(['call_a', 'call_b']);
    second?.reply(deny);
    first?.reply(allow);
    first?.reply(deny);
    await wire.until(() => wire.written.length === 2);
    expect(wire.written).toEqual([
      { jsonrpc: '2.0', id: '7', result: deny },
      { jsonrpc: '2.0', id: '7', result: allow },
    ]);
  });

  it('$/cancel_request of an open request ends its signal and answers it Request cancelled; a reply after that is not sent', async () => {
    const wire = overRawWire();
    await wire.write(permissionRequest('9', 'call_c'));
    await wire.until(() => wire.events.length === 1);
    await wire.write({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: '9' } }, updateNamed('after'));
    await wire.until(() => wire.written.length === 1 && textsOf(wire.events).length === 1);
    const [asked] = wire.events;
    expect(asked?.kind === 'permission' && asked.signal.aborted).toBe(true);
    if (asked?.kind === 'permission') asked.reply(allow);
    await wire.write(updateNamed('later'));
    await wire.until(() => textsOf(wire.events).length === 2);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: '9', error: { code: -32800, message: 'Request cancelled' } }]);
  });

  it.for([
    ['a request', (deep: unknown): unknown => ({ jsonrpc: '2.0', id: 'deep-1', method: 'session/request_permission', params: { sessionId: SID, deep } })],
    ['a notification', (deep: unknown): unknown => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', deep } } })],
  ] as const)('%s nested deeper than the bound MCP applies is refused as MCP refuses it, and the update after it arrives', async ([kind, build]) => {
    const wire = overRawWire();
    let deep: unknown = 'bottom';
    for (let level = 0; level < 200; level += 1) deep = { deeper: deep };
    await wire.write(build(deep), updateNamed('after'));
    await wire.until(() => textsOf(wire.events).length === 1);
    if (kind === 'a request') {
      await wire.until(() => wire.written.length === 1);
      expect(wire.written).toEqual([{ jsonrpc: '2.0', id: 'deep-1', error: { code: -32603, message: 'the agent sent a message that is too deep: JSON depth exceeds the limit of 128' } }]);
      expect(kindsOf(wire.events)).toEqual(['update']);
    } else {
      expect(kindsOf(wire.events)).toEqual(['notice', 'update']);
      expect(wire.written).toEqual([]);
    }
  });

  it('an answer nested too deep answers its call refused, as MCP turns it into an error answer', async () => {
    const wire = overRawWire();
    const call = wire.connection.initialize();
    await wire.until(() => wire.written.length === 1);
    let deep: unknown = 'bottom';
    for (let level = 0; level < 200; level += 1) deep = { deeper: deep };
    await wire.write({ jsonrpc: '2.0', id: wire.written[0]?.['id'], result: { protocolVersion: 1, deep } });
    expect(await wire.answer(call)).toEqual({ kind: 'refused', error: { code: -32603, message: 'the agent sent a message that is too deep: JSON depth exceeds the limit of 128' } });
  });

  it('a line longer than the bound MCP applies ends the connection failed', async () => {
    const wire = overRawWire();
    const call = wire.connection.initialize();
    await wire.writeText(`{"jsonrpc":"2.0","method":"session/update","params":{"pad":"${'x'.repeat(16 * 1024 * 1024)}"}}\n`);
    const answered = await wire.answer(call);
    expect(answered).toMatchObject({ kind: 'ended', end: { kind: 'failed' } });
    expect(await wire.connection.ended).toMatchObject({ kind: 'failed' });
  });
});

describe('the connection owns the framing: every line the agent writes is classified by the one classifier and answered through the one write path', () => {
  it.for([
    ['a line that is not JSON', 'this is not json', { code: -32700, message: 'Parse error' }],
    ['a batch', '[{"jsonrpc":"2.0","method":"session/update","params":{}}]', { code: -32600, message: 'Invalid Request' }],
    ['a value that is not an object', '5', { code: -32600, message: 'Invalid Request' }],
  ] as const)('%s is answered with a null id and the update after it arrives', async ([, text, error]) => {
    const wire = overRawWire();
    await wire.writeText(`${text}\n${line(updateNamed('after'))}`);
    await wire.until(() => textsOf(wire.events).length === 1 && wire.written.length === 1);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: null, error }]);
    expect(kindsOf(wire.events)).toEqual(['update']);
  });

  it('a line split across reads is one message, and a last line without a newline when the output ends is dropped', async () => {
    const wire = overRawWire();
    const text = line(updateNamed('split'));
    await wire.writeText(text.slice(0, 20));
    await wire.writeText(text.slice(20));
    await wire.until(() => textsOf(wire.events).length === 1);
    await wire.writeText(JSON.stringify(updateNamed('unterminated')));
    await wire.closeOutput();
    await wire.connection.ended;
    expect(textsOf(wire.events)).toEqual(['split']);
  });

  it('a whitespace-only line is not JSON and is answered Parse error', async () => {
    const wire = overRawWire();
    await wire.writeText(`  \t\n${line(updateNamed('after'))}`);
    await wire.until(() => textsOf(wire.events).length === 1 && wire.written.length === 1);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }]);
  });

  it('a line that is not JSON whose answer cannot be written, then the exit of the program within the grace, ends the connection with the exit', async () => {
    const output = new TransformStream<Uint8Array, Uint8Array>();
    const exit = Promise.withResolvers<LeaderExit>();
    const wrote = Promise.withResolvers<void>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>({ write: () => (wrote.resolve(), Promise.reject(new Error('the pipe to the agent broke'))) }), fromAgent: output.readable, exited: exit.promise }, NEVER_ASKED);
    const writer = output.writable.getWriter();
    await writer.write(new TextEncoder().encode('Traceback (most recent call last): the agent crashed\n'));
    await wrote.promise;
    exit.resolve({ code: 1, signal: null });
    expect(await opened.connection.ended).toEqual({ kind: 'exited', exit: { code: 1, signal: null } });
  });
});

describe('the caller closing while a write to the agent is still in flight', () => {
  it('ends closed when the close comes before the write fails, and the later failure changes nothing', async () => {
    const pending = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>({ write: () => (started.resolve(), pending.promise) }), fromAgent: new TransformStream<Uint8Array, Uint8Array>().readable, exited: NO_EXIT }, NEVER_ASKED);
    const call = opened.connection.initialize();
    await started.promise;
    opened.connection.close();
    pending.reject(new Error('the pipe to the agent broke'));
    expect(await opened.connection.ended).toEqual({ kind: 'closed' });
    expect(await opened.answer(call)).toEqual({ kind: 'ended', end: { kind: 'closed' } });
  });
});

describe('everything the agent writes reaches the caller through one channel, in the order the agent wrote it', () => {
  it.for([
    ['an answer then an update in one read', ['answer', 'update'], 'one read'],
    ['an update then an answer in one read', ['update', 'answer'], 'one read'],
    ['an answer then an update across reads', ['answer', 'update'], 'reads'],
    ['an update then an answer across reads', ['update', 'answer'], 'reads'],
  ] as const)('%s', async ([, order, reads]) => {
    const wire = overRawWire();
    wire.connection.initialize();
    await wire.until(() => wire.written.length === 1);
    const messages = order.map((kind) => (kind === 'answer' ? { jsonrpc: '2.0', id: wire.written[0]?.['id'], result: AGY_INITIALIZE_RESULT } : COMMANDS_UPDATE));
    if (reads === 'one read') await wire.write(...messages);
    else for (const message of messages) await wire.write(message);
    await wire.until(() => wire.events.length === 2);
    expect(kindsOf(wire.events)).toEqual(order.map((kind) => (kind === 'answer' ? 'answer initialize' : 'update')));
  });

  it('the answer of a prompt comes before the usage update the agent writes after it', async () => {
    const { connection, events, until } = await started({ 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', '5')], answer: agyEndTurn(USAGE_A), afterAnswer: [agyUsageUpdate(SID, 12_100)] }] });
    connection.prompt(SID, [{ type: 'text', text: 'go' }]);
    await until(() => updatesOf(events).length === 2);
    expect(kindsOf(events).slice(2)).toEqual(['update', 'answer session/prompt', 'update']);
  });

  it('a load answer comes after its replay and before the state facts the agent writes after it', async () => {
    const replay = [agyTextChunk(SID, 'user_message_chunk', 'What is 2 plus 3?'), agyTextChunk(SID, 'agent_thought_chunk', 'adding'), agyTextChunk(SID, 'agent_message_chunk', '5')];
    const { fake, connection, events, answer, until } = open({ initialize: [agyInitializeReaction()], 'session/load': [agyLoadReaction({ sessionId: SID, replay, used: 12100, title: 'Add Numbers' })] });
    await answer(connection.initialize());
    const call = connection.loadSession({ sessionId: SID, cwd: CWD });
    await until(() => updatesOf(events).length === 6);
    expect(received(fake)[1]).toMatchObject({ method: 'session/load', params: { sessionId: SID, cwd: CWD, mcpServers: [] } });
    expect(kindsOf(events).slice(1)).toEqual(['update', 'update', 'update', 'answer session/load', 'update', 'update', 'update']);
    expect(updatesOf(events)).toEqual(sentUpdates(fake));
    expect(await answer(call)).toEqual({ kind: 'answered', result: agyNewSessionResult(SID) });
  });
});

describe('initialize declares only form elicitation, notices and compaction, and reads the answer as data', () => {
  it('sends exactly the declared capabilities, never fs or terminal, and reads the capabilities the agent reports', async () => {
    const { fake, connection, answer } = open({ initialize: [agyInitializeReaction()] });
    const answered = await answer(connection.initialize());
    expect(AGENT_CLIENT_CAPABILITIES).toEqual({ elicitation: { form: {} }, session: { notices: {}, compaction: {} } });
    const [initialize] = received(fake);
    expect(initialize).toMatchObject({ method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { elicitation: { form: {} }, session: { notices: {}, compaction: {} } }, clientInfo: CLIENT_INFO } });
    expect(Object.keys((initialize?.['params'] as { clientCapabilities: object }).clientCapabilities).sort()).toEqual(['elicitation', 'session']);
    expect(answered).toEqual({
      kind: 'answered',
      result: {
        protocolVersion: 1,
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        sessionCapabilities: ['resume', 'close', 'load', 'list', 'additionalDirectories'],
        authMethods: [
          { id: 'oauth-personal', name: 'Log in with Google' },
          { id: 'oauth-business', name: 'Log in with Gemini Enterprise' },
          { id: 'gemini-api-key', name: 'Gemini API key' },
          { id: 'agent-platform', name: 'Gemini Enterprise Agent Platform' },
        ],
        raw: AGY_INITIALIZE_RESULT,
      },
    });
  });

  it('a capability the agent leaves out is read as not offered, and session/close is then not sent', async () => {
    const { fake, connection, answer } = open({ initialize: [{ answer: { result: { protocolVersion: 1, agentCapabilities: {} } } }] });
    expect(await answer(connection.initialize())).toEqual({
      kind: 'answered',
      result: { protocolVersion: 1, loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }, sessionCapabilities: [], authMethods: [], raw: { protocolVersion: 1, agentCapabilities: {} } },
    });
    expect(connection.closeSession(SID)).toEqual({ kind: 'notOffered' });
    expect(received(fake).map((message) => message['method'])).toEqual(['initialize']);
  });

  it('an initialize answer that is not the protocol shape is a failure of the connection, and nothing is sent after it', async () => {
    const { fake, connection, answer, events, until } = open({ initialize: [{ answer: { result: { protocolVersion: 1, agentCapabilities: 5 } } }] });
    const answered = await answer(connection.initialize());
    expect(answered).toMatchObject({ kind: 'ended', end: { kind: 'failed', error: { message: 'the initialize answer of the agent holds agentCapabilities as an object that is not one: 5' } } });
    expect(connection.newSession({ cwd: CWD })).toEqual({ kind: 'ended' });
    expect(await answer(connection.newSession({ cwd: CWD }))).toEqual(answered);
    expect(received(fake).map((message) => message['method'])).toEqual(['initialize']);
    await until(() => events.some((event) => event.kind === 'ended'));
    expect(kindsOf(events)).toEqual(['answer initialize', 'ended']);
  });
});

describe('the requests of the client, in the captured shapes, answered as data', () => {
  it('session/new carries no MCP server and answers the agent result as it is', async () => {
    const { fake, connection, answer } = open({ ...BASE });
    await answer(connection.initialize());
    expect(await answer(connection.newSession({ cwd: CWD }))).toEqual({ kind: 'answered', result: agyNewSessionResult(SID) });
    expect(received(fake)[1]).toMatchObject({ method: 'session/new', params: { cwd: CWD, mcpServers: [] } });
  });

  it('session/prompt sends the content blocks and answers the stop reason with the usage', async () => {
    const { fake, connection, answer } = await started({ 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', '5')], answer: agyEndTurn(USAGE_A) }] });
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'What is 2 plus 3?' }]))).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_A } });
    expect(received(fake)[2]).toMatchObject({ method: 'session/prompt', params: { sessionId: SID, prompt: [{ type: 'text', text: 'What is 2 plus 3?' }] } });
  });

  it('set_config_option by the id the agent reported answers the full option list; set_mode answers {} and its update follows the answer', async () => {
    const { fake, connection, events, answer, until } = await started({
      'session/set_config_option': [agySetConfigOptionReaction({ thoughtLevel: 'low' }), agySetConfigOptionReaction({ model: 'gemini-4-carbon' })],
      'session/set_mode': [{ ...agySetModeReaction(), afterAnswer: [sessionUpdate(SID, { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' })] }],
    });
    expect(await answer(connection.setConfigOption(SID, 'thought_level', 'low'))).toEqual({ kind: 'answered', result: { configOptions: agyConfigOptions({ thoughtLevel: 'low' }) } });
    expect(await answer(connection.setConfigOption(SID, 'model', 'gemini-4-carbon'))).toEqual({ kind: 'answered', result: { configOptions: agyConfigOptions({ model: 'gemini-4-carbon' }) } });
    expect(await answer(connection.setMode(SID, 'accept-edits'))).toEqual({ kind: 'answered', result: {} });
    await until(() => updatesOf(events).length === 1);
    expect(kindsOf(events).slice(-2)).toEqual(['answer session/set_mode', 'update']);
    expect(updatesOf(events)).toEqual(sentUpdates(fake));
    expect(received(fake).slice(2).map((message) => [message['method'], message['params']])).toEqual([
      ['session/set_config_option', { sessionId: SID, configId: 'thought_level', value: 'low' }],
      ['session/set_config_option', { sessionId: SID, configId: 'model', value: 'gemini-4-carbon' }],
      ['session/set_mode', { sessionId: SID, modeId: 'accept-edits' }],
    ]);
  });

  it('session/close is sent when the agent reported it and answers {}', async () => {
    const { fake, connection, answer } = await started({ 'session/close': [agyCloseReaction()] });
    const closing = connection.closeSession(SID);
    if (closing.kind === 'notOffered') throw new Error('close was not sent');
    expect(await answer(closing)).toEqual({ kind: 'answered', result: {} });
    expect(received(fake)[2]).toMatchObject({ method: 'session/close', params: { sessionId: SID } });
  });

  it('a signed-out agent answers -32000 and the caller receives it as data', async () => {
    const { connection, answer } = open({ initialize: [agyInitializeReaction()], 'session/new': [agySignedOutReaction()] });
    await answer(connection.initialize());
    expect(await answer(connection.newSession({ cwd: CWD }))).toEqual({ kind: 'refused', error: { code: AGY_SIGNED_OUT_ERROR.code, message: AGY_SIGNED_OUT_ERROR.message } });
    expect((await answer(connection.newSession({ cwd: CWD }))).kind).toBe('refused');
  });
});

describe('every session/update reaches the caller as the agent sent it', () => {
  it('updates of a turn come before the answer of the prompt, each untouched, extra fields and unknown kinds included', async () => {
    const steps: FakeAcpStep[] = [
      agyTextChunk(SID, 'agent_thought_chunk', 'thinking'),
      write.call(SID, 'in_progress'),
      write.update(SID, 'completed', agyWriteCompleted(`${CWD}/a.txt`, 'hello')),
      sessionUpdate(SID, { sessionUpdate: 'a_kind_not_in_the_schema', anything: [1, 2] }),
      agyUsageUpdate(SID, 12_100),
      agyTextChunk(SID, 'agent_message_chunk', 'last'),
    ];
    const { fake, connection, events, answer } = await started({ 'session/prompt': [{ steps, answer: agyEndTurn(USAGE_A) }] });
    await answer(connection.prompt(SID, [{ type: 'text', text: 'go' }]));
    expect(kindsOf(events).slice(2)).toEqual(['update', 'update', 'update', 'update', 'update', 'update', 'answer session/prompt']);
    expect(updatesOf(events)).toEqual(sentUpdates(fake));
    expect(updatesOf(events)[1]).toMatchObject({ update: { name: 'write_file', args: { Path: `${CWD}/a.txt` }, rawInput: { Content: 'hello' } } });
  });
});

describe('a request of the agent reaches the caller in wire order and is answered once, to that request', () => {
  it('a permission request comes between the updates around it with the captured shape; its reply goes to that request only and the turn takes that branch', async () => {
    const { fake, connection, events, answer } = await started({ 'session/prompt': [permissionTurn(SID)] }, replyWith(allow));
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'run it' }]))).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_A } });
    expect(kindsOf(events).slice(2)).toEqual(['update', 'update', 'permission', 'update', 'update', 'update', 'answer session/prompt']);
    const asked = events.find((event) => event.kind === 'permission');
    const [request] = requestsSent(fake, 'session/request_permission');
    expect(asked).toMatchObject({ params: request?.['params'] });
    expect(asked).toMatchObject({ params: { sessionId: SID, options: AGY_PERMISSION_OPTIONS, toolCall: { toolCallId: 'call_run', kind: 'execute', status: 'pending', title: 'echo capture-shell-ok', rawInput: { CommandLine: 'echo capture-shell-ok' } } } });
    expect(answersTo(fake, request?.['id'])).toEqual([{ jsonrpc: '2.0', id: request?.['id'], result: allow }]);
    expect(JSON.stringify(updatesOf(events))).toContain(`ran in ${SID}`);
  });

  it('the captured edit permission, with its locations and diff content, reaches the caller through the typed parse', async () => {
    const reaction = agyPermissionTurn({
      sessionId: SID,
      tool: write,
      content: [{ type: 'diff', path: `${CWD}/a.txt`, newText: 'hello' }],
      allowed: { completed: agyWriteCompleted(`${CWD}/a.txt`, 'hello'), text: 'written' },
      denied: agyDenied('denied'),
      usage: USAGE_A,
    });
    const { fake, connection, events, answer } = await started({ 'session/prompt': [reaction] }, replyWith(allow));
    expect((await answer(connection.prompt(SID, [{ type: 'text', text: 'write it' }]))).kind).toBe('answered');
    const asked = events.filter((event) => event.kind === 'permission');
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ params: { toolCall: { kind: 'edit', title: 'Write file', locations: [{ path: `${CWD}/a.txt` }], content: [{ type: 'diff', path: `${CWD}/a.txt`, newText: 'hello' }] } } });
    const [request] = requestsSent(fake, 'session/request_permission');
    expect(answersTo(fake, request?.['id'])).toEqual([{ jsonrpc: '2.0', id: request?.['id'], result: allow }]);
  });

  it('two open permission requests replied in reverse order each reach their own request', async () => {
    const asked = new Map<string, Extract<AgentEvent, { kind: 'permission' }>>();
    const { fake, connection, events, answer, until } = open(
      { ...BASE, 'session/new': [agyNewSessionReaction(SID), agyNewSessionReaction(SID_2)], 'session/prompt': [permissionTurn(SID), permissionTurn(SID_2, USAGE_B)] },
      (event) => {
        if (event.kind === 'permission') asked.set((event.params as { sessionId: string }).sessionId, event);
      },
    );
    await answer(connection.initialize());
    await answer(connection.newSession({ cwd: CWD }));
    await answer(connection.newSession({ cwd: CWD }));
    const first = connection.prompt(SID, [{ type: 'text', text: 'one' }]);
    const second = connection.prompt(SID_2, [{ type: 'text', text: 'two' }]);
    await until(() => asked.size === 2);
    asked.get(SID_2)?.reply(deny);
    expect(await answer(second)).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_B } });
    asked.get(SID)?.reply(allow);
    expect(await answer(first)).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_A } });
    const requests = requestsSent(fake, 'session/request_permission');
    const idOf = (sessionId: string): unknown => requests.find((message) => (message['params'] as { sessionId: string }).sessionId === sessionId)?.['id'];
    expect(answersTo(fake, idOf(SID))).toEqual([{ jsonrpc: '2.0', id: idOf(SID), result: allow }]);
    expect(answersTo(fake, idOf(SID_2))).toEqual([{ jsonrpc: '2.0', id: idOf(SID_2), result: deny }]);
    expect(JSON.stringify(updatesOf(events))).toContain(`denied in ${SID_2}`);
    expect(JSON.stringify(updatesOf(events))).toContain(`ran in ${SID}`);
  });

  it('an elicitation reaches the caller with the captured form and its reply goes to that request once', async () => {
    const question = agyAskQuestion({ toolCallId: 'call_ask', question: 'Pick one', options: ['a', 'b', 'c', 'd'] });
    const { fake, connection, events, answer } = await started({ 'session/prompt': [agyElicitationTurn({ sessionId: SID, tool: question, then: { decline: [question.update(SID, 'completed')] }, usage: USAGE_A })] }, (event) => {
      if (event.kind === 'elicitation') event.reply({ action: 'decline' });
    });
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'ask me' }]))).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_A } });
    const [request] = requestsSent(fake, 'elicitation/create');
    expect(events.find((event) => event.kind === 'elicitation')).toMatchObject({ params: request?.['params'] });
    expect(answersTo(fake, request?.['id'])).toEqual([{ jsonrpc: '2.0', id: request?.['id'], result: { action: 'decline' } }]);
  });

  it('a request the client did not declare, such as fs or terminal, is answered method-not-found and reaches no one', async () => {
    const { fake, connection, events, answer } = await started({
      'session/prompt': [{ steps: [{ kind: 'request', method: 'fs/read_text_file', params: { sessionId: SID, path: `${CWD}/a.txt` }, then: { error: [] } }, { kind: 'request', method: 'terminal/create', params: { sessionId: SID, command: 'ls' }, then: { error: [] } }], answer: agyEndTurn(USAGE_A) }],
    });
    expect((await answer(connection.prompt(SID, [{ type: 'text', text: 'go' }]))).kind).toBe('answered');
    expect(kindsOf(events).slice(2)).toEqual(['answer session/prompt']);
    for (const request of [...requestsSent(fake, 'fs/read_text_file'), ...requestsSent(fake, 'terminal/create')]) expect(answersTo(fake, request['id'])).toMatchObject([{ error: { code: -32601 } }]);
  });

  it('a request reaches the caller with its params as the agent wrote them, and the caller can refuse it with a protocol error', async () => {
    const odd: FakeAcpStep = { kind: 'request', method: 'session/request_permission', params: { sessionId: SID, extra: { kept: true } }, then: { error: [] } };
    const { fake, connection, events, answer } = await started({ 'session/prompt': [{ steps: [odd, ...(permissionTurn(SID).steps ?? [])], answer: agyEndTurn(USAGE_A) }] }, (event) => {
      if (event.kind !== 'permission') return;
      if ((event.params as { toolCall?: unknown }).toolCall === undefined) event.refuse({ code: -32602, message: 'Invalid params' });
      else event.reply(allow);
    });
    expect((await answer(connection.prompt(SID, [{ type: 'text', text: 'go' }]))).kind).toBe('answered');
    const [bad] = requestsSent(fake, 'session/request_permission');
    expect(answersTo(fake, bad?.['id'])).toEqual([{ jsonrpc: '2.0', id: bad?.['id'], error: { code: -32602, message: 'Invalid params' } }]);
    expect(events.filter((event) => event.kind === 'permission').map((event) => (event.kind === 'permission' ? event.params : undefined))[0]).toEqual({ sessionId: SID, extra: { kept: true } });
  });
});

describe('steering: a second prompt during a turn takes it over', () => {
  it('the earlier prompt answers end_turn without usage, in its place among the updates; the second answers with the usage when the turn ends', async () => {
    const { connection, events, answer, until } = await started({
      'session/prompt': [agySteerTurn({ sessionId: SID, before: [agyTextChunk(SID, 'agent_message_chunk', '1 2 3')], after: [agyTextChunk(SID, 'agent_message_chunk', ' steered')], usage: USAGE_A, boundMs: BOUND_MS })],
    });
    const first = connection.prompt(SID, [{ type: 'text', text: 'count' }]);
    await until(() => updatesOf(events).length === 1);
    const second = connection.prompt(SID, [{ type: 'text', text: 'steer' }]);
    expect(await answer(first)).toEqual({ kind: 'answered', result: { stopReason: 'end_turn' } });
    expect(await answer(second)).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_A } });
    expect(kindsOf(events).slice(2)).toEqual(['update', 'answer session/prompt', 'update', 'answer session/prompt']);
  });
});

describe('cancel answers the open requests of the session cancelled, then sends session/cancel; the prompt answers cancelled', () => {
  it('the open permission request is answered cancelled before session/cancel, its signal ends, and a request after the cancel is answered cancelled without reaching the caller', async () => {
    const late: FakeAcpStep = { kind: 'request', method: 'session/request_permission', params: { sessionId: SID, toolCall: { toolCallId: 'call_late', status: 'pending' }, options: AGY_PERMISSION_OPTIONS }, then: { cancelled: [] } };
    const reaction: FakeAcpReaction = {
      steps: [
        agyTextChunk(SID, 'agent_message_chunk', 'about to run'),
        { kind: 'request', method: 'session/request_permission', params: { sessionId: SID, toolCall: { toolCallId: 'call_run', status: 'pending' }, options: AGY_PERMISSION_OPTIONS }, then: { cancelled: [{ kind: 'wait', for: 'cancel', boundMs: BOUND_MS }] } },
      ],
      answer: agyEndTurn(USAGE_A),
      onCancel: { steps: [late, agyUsageUpdate(SID, 1)], answer: { result: { stopReason: 'cancelled', usage: USAGE_A } } },
    };
    const { fake, connection, events, answer, until } = await started({ 'session/prompt': [reaction] }, () => undefined);
    const prompted = connection.prompt(SID, [{ type: 'text', text: 'run it' }]);
    await until(() => events.some((event) => event.kind === 'permission'));
    expect(await connection.cancel(SID)).toEqual({ kind: 'sent' });
    expect(await answer(prompted)).toEqual({ kind: 'answered', result: { stopReason: 'cancelled', usage: USAGE_A } });
    const asked = events.filter((event) => event.kind === 'permission');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.signal.aborted).toBe(true);
    const [first, lateAsked] = requestsSent(fake, 'session/request_permission');
    expect(answersTo(fake, first?.['id'])).toEqual([{ jsonrpc: '2.0', id: first?.['id'], result: cancelledOutcome }]);
    expect(answersTo(fake, lateAsked?.['id'])).toEqual([{ jsonrpc: '2.0', id: lateAsked?.['id'], result: cancelledOutcome }]);
    const order = received(fake).map((message) => message['method'] ?? `answer ${String(message['id'])}`);
    expect(order.slice(3)).toEqual([`answer ${String(first?.['id'])}`, 'session/cancel', `answer ${String(lateAsked?.['id'])}`]);
  });

  it('the cancel holds only until the prompt answers: a request in the next turn reaches the caller again', async () => {
    const cancelled: FakeAcpReaction = { steps: [{ kind: 'wait', for: 'cancel', boundMs: BOUND_MS }], answer: agyEndTurn(USAGE_A), onCancel: { answer: { result: { stopReason: 'cancelled' } } } };
    const { connection, events, answer } = await started({ 'session/prompt': [cancelled, permissionTurn(SID)] }, replyWith(allow));
    const first = connection.prompt(SID, [{ type: 'text', text: 'one' }]);
    expect(await connection.cancel(SID)).toEqual({ kind: 'sent' });
    expect(await answer(first)).toEqual({ kind: 'answered', result: { stopReason: 'cancelled' } });
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'two' }]))).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE_A } });
    expect(events.filter((event) => event.kind === 'permission')).toHaveLength(1);
  });

  it('an open elicitation is answered cancel', async () => {
    const question = agyAskQuestion({ toolCallId: 'call_ask', question: 'Pick one', options: ['a', 'b'] });
    const reaction: FakeAcpReaction = {
      ...agyElicitationTurn({ sessionId: SID, tool: question, then: { cancel: [{ kind: 'wait', for: 'cancel', boundMs: BOUND_MS }] }, usage: USAGE_A }),
      onCancel: { answer: { result: { stopReason: 'cancelled' } } },
    };
    const { fake, connection, events, answer, until } = await started({ 'session/prompt': [reaction] }, () => undefined);
    const prompted = connection.prompt(SID, [{ type: 'text', text: 'ask' }]);
    await until(() => events.some((event) => event.kind === 'elicitation'));
    await connection.cancel(SID);
    expect(await answer(prompted)).toEqual({ kind: 'answered', result: { stopReason: 'cancelled' } });
    const [request] = requestsSent(fake, 'elicitation/create');
    expect(answersTo(fake, request?.['id'])).toEqual([{ jsonrpc: '2.0', id: request?.['id'], result: { action: 'cancel' } }]);
  });

  it('a cancel leaves the open requests of another session to the caller', async () => {
    const asked: Array<Extract<AgentEvent, { kind: 'permission' }>> = [];
    const { fake, connection, answer, until } = open({ ...BASE, 'session/new': [agyNewSessionReaction(SID), agyNewSessionReaction(SID_2)], 'session/prompt': [permissionTurn(SID)] }, (event) => {
      if (event.kind === 'permission') asked.push(event);
    });
    await answer(connection.initialize());
    await answer(connection.newSession({ cwd: CWD }));
    await answer(connection.newSession({ cwd: CWD }));
    const prompted = connection.prompt(SID, [{ type: 'text', text: 'one' }]);
    await until(() => asked.length === 1);
    await connection.cancel(SID_2);
    asked[0]?.reply(allow);
    expect((await answer(prompted)).kind).toBe('answered');
    const [request] = requestsSent(fake, 'session/request_permission');
    expect(answersTo(fake, request?.['id'])).toEqual([{ jsonrpc: '2.0', id: request?.['id'], result: allow }]);
  });
});

describe('the end of the connection ends every outstanding wait with its defined outcome, after everything the agent wrote before it', () => {
  it('the caller closing before initialize answers ends initialize with closed, then the end', async () => {
    const { connection, events, answer, until } = open({ initialize: [{ steps: [{ kind: 'delay', ms: LONG_MS }], answer: { result: AGY_INITIALIZE_RESULT } }] });
    const call = connection.initialize();
    connection.close();
    expect(await answer(call)).toEqual({ kind: 'ended', end: { kind: 'closed' } });
    expect(await connection.ended).toEqual({ kind: 'closed' });
    await until(() => events.length === 2);
    expect(events.at(-1)).toEqual({ kind: 'ended', end: { kind: 'closed' } });
  });

  it('the caller closing mid-turn ends the prompt with closed, and every later request ends the same way without being sent', async () => {
    const { fake, connection, events, answer, until } = await started({ 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', 'working'), { kind: 'delay', ms: LONG_MS }], answer: agyEndTurn(USAGE_A) }] });
    const prompted = connection.prompt(SID, [{ type: 'text', text: 'go' }]);
    await until(() => updatesOf(events).length === 1);
    connection.close();
    expect(await answer(prompted)).toEqual({ kind: 'ended', end: { kind: 'closed' } });
    const before = received(fake).length;
    expect(connection.setMode(SID, 'plan')).toEqual({ kind: 'ended' });
    expect(await connection.cancel(SID)).toEqual({ kind: 'ended' });
    expect(received(fake)).toHaveLength(before);
    expect(kindsOf(events).slice(2)).toEqual(['update', 'answer session/prompt', 'ended']);
  });

  it('the caller closing while a permission request is open ends its signal and the prompt, and a reply given at that moment is not sent', async () => {
    const { fake, connection, events, answer, until } = await started({ 'session/prompt': [permissionTurn(SID)] }, (event) => {
      if (event.kind === 'permission') event.signal.addEventListener('abort', () => event.reply(allow), { once: true });
    });
    const prompted = connection.prompt(SID, [{ type: 'text', text: 'run' }]);
    await until(() => events.some((event) => event.kind === 'permission'));
    connection.close();
    expect(await answer(prompted)).toEqual({ kind: 'ended', end: { kind: 'closed' } });
    expect(events.find((event) => event.kind === 'permission')?.signal.aborted).toBe(true);
    expect(await connection.ended).toEqual({ kind: 'closed' });
    fake.close();
    await fake.closed;
    await fake.turnsSettled();
    const [request] = requestsSent(fake, 'session/request_permission');
    expect(answersTo(fake, request?.['id'])).toEqual([]);
  });

  it('the agent exiting before initialize answers ends initialize with the exit', async () => {
    const { connection, answer } = open({ initialize: [{ steps: [{ kind: 'exit', code: 2 }], answer: { result: AGY_INITIALIZE_RESULT } }] });
    expect(await answer(connection.initialize())).toEqual({ kind: 'ended', end: { kind: 'exited', exit: { code: 2, signal: null } } });
    expect(await connection.ended).toEqual({ kind: 'exited', exit: { code: 2, signal: null } });
  });

  it('the agent exiting mid-turn ends the prompt with the exit after every update it wrote before it', async () => {
    const { connection, events, answer, until } = await started({ 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', 'partial'), { kind: 'exit', code: 3 }], answer: agyEndTurn(USAGE_A) }] });
    const exited = { kind: 'exited', exit: { code: 3, signal: null } };
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'go' }]))).toEqual({ kind: 'ended', end: exited });
    await until(() => events.some((event) => event.kind === 'ended'));
    expect(kindsOf(events).slice(2)).toEqual(['update', 'answer session/prompt', 'ended']);
  });

  it('the agent exiting while a request of it is open ends its signal and the prompt with the exit', async () => {
    const { connection, events, answer, until } = open(
      { ...BASE, 'session/new': [agyNewSessionReaction(SID), agyNewSessionReaction(SID_2)], 'session/prompt': [permissionTurn(SID), { steps: [{ kind: 'exit', code: 4 }], answer: agyEndTurn(USAGE_B) }] },
      () => undefined,
    );
    await answer(connection.initialize());
    await answer(connection.newSession({ cwd: CWD }));
    await answer(connection.newSession({ cwd: CWD }));
    const first = connection.prompt(SID, [{ type: 'text', text: 'run' }]);
    await until(() => events.some((event) => event.kind === 'permission'));
    const exitEnd = { kind: 'ended', end: { kind: 'exited', exit: { code: 4, signal: null } } };
    expect(await answer(connection.prompt(SID_2, [{ type: 'text', text: 'exit' }]))).toEqual(exitEnd);
    expect(await answer(first)).toEqual(exitEnd);
    expect(events.find((event) => event.kind === 'permission')?.signal.aborted).toBe(true);
  });

  it.for([
    ['an error', new Error('the receiver refused the update')],
    ['no reason', undefined],
  ] as const)('a receiver that throws %s is a failure of the connection, and nothing more reaches it', async ([, thrown]) => {
    const fake = startFakeAcpAgent({ requestIds: 'text-from-one', reactions: { ...BASE, 'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', 'boom'), { kind: 'delay', ms: LONG_MS }], answer: agyEndTurn(USAGE_A) }] } });
    const opened = listen(linkOf(fake), NEVER_ASKED, (event) => {
      if (event.kind === 'update') throw thrown;
    });
    cleanups.push(async () => {
      fake.close();
      await fake.turnsSettled();
    });
    await opened.answer(opened.connection.initialize());
    await opened.answer(opened.connection.newSession({ cwd: CWD }));
    opened.connection.prompt(SID, [{ type: 'text', text: 'go' }]);
    const ended = await opened.connection.ended;
    expect(ended).toEqual({ kind: 'failed', error: new AgentHandlerFailure(thrown) });
    expect(ended.kind === 'failed' && ended.error instanceof Error && ended.error.cause === thrown).toBe(true);
    expect(kindsOf(opened.events)).toEqual(['answer initialize', 'answer session/new']);
  });
});

describe('one delivery path: a receiver that throws while the connection ends makes the end failed, and nothing goes unowned', () => {
  const throwingOnEnd = (link: AgentLink): { readonly connection: AgentConnection; readonly kinds: string[] } => {
    const kinds: string[] = [];
    const connection = openAgentConnection(link, {
      clientInfo: CLIENT_INFO,
    timing: systemTiming,
      receive: (event) => {
        kinds.push(event.kind);
        if (event.kind === 'ended') throw new Error('the receiver broke on the end');
      },
    });
    return { connection, kinds };
  };

  const failedOnTheEnd = (ended: AgentConnectionEnd): void => {
    expect(ended.kind).toBe('failed');
    expect(ended.kind === 'failed' && ended.error instanceof AgentHandlerFailure && ended.error.cause instanceof Error && ended.error.cause.message === 'the receiver broke on the end').toBe(true);
  };

  it('for an exit of the agent', async () => {
    const fake = startFakeAcpAgent({ requestIds: 'text-from-one', reactions: { initialize: [{ steps: [{ kind: 'exit', code: 2 }], answer: { result: AGY_INITIALIZE_RESULT } }] } });
    const { connection, kinds } = throwingOnEnd(linkOf(fake));
    connection.initialize();
    failedOnTheEnd(await connection.ended);
    expect(kinds).toEqual(['answer', 'ended']);
  });

  it('for close(), which does not throw at its caller', async () => {
    const wire = rawAgent();
    const { connection } = throwingOnEnd(wire.link);
    expect(() => connection.close()).not.toThrow();
    failedOnTheEnd(await connection.ended);
  });

  it('for a call made after the end, which answers ended at once and delivers nothing', async () => {
    const wire = rawAgent();
    const { connection, kinds } = throwingOnEnd(wire.link);
    connection.close();
    const ended = await connection.ended;
    expect(connection.prompt(SID, [{ type: 'text', text: 'late' }])).toEqual({ kind: 'ended' });
    expect(kinds).toEqual(['ended']);
  });

  it('for a failed write, which ends with the exit of the program', async () => {
    const broken = new Error('the pipe to the agent broke');
    const { connection } = throwingOnEnd({ toAgent: new WritableStream<Uint8Array>({ write: () => Promise.reject(broken) }), fromAgent: new TransformStream<Uint8Array, Uint8Array>().readable, exited: Promise.resolve({ code: 1, signal: null }) });
    connection.initialize();
    failedOnTheEnd(await connection.ended);
  });
});

describe('the end reason comes from the cause of the end: a failed write to the agent is resolved by the program, as the end of its output is', () => {
  it('a failed write followed by the exit of the program ends the connection with that exit', async () => {
    const exit = Promise.withResolvers<LeaderExit>();
    const wrote = Promise.withResolvers<void>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>({ write: () => (wrote.resolve(), Promise.reject(new Error('the pipe to the agent broke'))) }), fromAgent: new TransformStream<Uint8Array, Uint8Array>().readable, exited: exit.promise }, NEVER_ASKED);
    const call = opened.connection.initialize();
    await wrote.promise;
    exit.resolve({ code: 3, signal: null });
    const exited = { kind: 'exited', exit: { code: 3, signal: null } };
    expect(await opened.answer(call)).toEqual({ kind: 'ended', end: exited });
    expect(await opened.connection.ended).toEqual(exited);
  });
});

describe('an answer is classified by the keys present: exactly one of result and error, and a present error well-formed', () => {
  it.for([
    ['a result and a malformed error', { result: {}, error: 'x' }],
    ['a result and a well-formed error', { result: {}, error: { code: 1, message: 'm' } }],
    ['neither', {}],
    ['only a malformed error', { error: { code: 'one' } }],
  ] as const)('%s ends the connection failed', async ([, body]) => {
    const wire = overRawWire();
    const call = wire.connection.initialize();
    await wire.until(() => wire.written.length === 1);
    await wire.write({ jsonrpc: '2.0', id: wire.written[0]?.['id'], ...body });
    expect(await wire.answer(call)).toMatchObject({ kind: 'ended', end: { kind: 'failed', error: { name: 'Error' } } });
    expect((await wire.connection.ended).kind).toBe('failed');
  });
});

describe('the kind of a too-deep message is decided by the one classifier', () => {
  it('a too-deep request with a null id is refused -32603 with a null id', async () => {
    const wire = overRawWire();
    let deep: unknown = 'bottom';
    for (let level = 0; level < 200; level += 1) deep = { deeper: deep };
    await wire.write({ jsonrpc: '2.0', id: null, method: 'session/request_permission', params: { sessionId: SID, deep } }, updateNamed('after'));
    await wire.until(() => wire.written.length === 1 && textsOf(wire.events).length === 1);
    expect(wire.written).toEqual([{ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'the agent sent a message that is too deep: JSON depth exceeds the limit of 128' } }]);
    expect(kindsOf(wire.events)).toEqual(['update']);
  });
});

describe('one fact decides that the connection has ended, from the moment of the end', () => {
  it('a call and a cancel the caller starts from receive while the end is delivered both answer the recorded end, and no call stays unanswered', async () => {
    const fake = startFakeAcpAgent({ requestIds: 'text-from-one', reactions: { ...BASE, 'session/prompt': [{ steps: [{ kind: 'delay', ms: LONG_MS }], answer: agyEndTurn(USAGE_A) }] } });
    cleanups.push(async () => {
      fake.close();
      await fake.turnsSettled();
    });
    const started: AgentCallStart[] = [];
    const cancelled: Array<Promise<AgentNotified>> = [];
    const events: AgentEvent[] = [];
    const { changed, until } = watcher();
    const connection: AgentConnection = openAgentConnection(linkOf(fake), {
      clientInfo: CLIENT_INFO,
    timing: systemTiming,
      receive: (event) => {
        events.push(event);
        if (event.kind === 'answer' && event.method === 'session/prompt') {
          started.push(connection.setMode(SID, 'plan'));
          cancelled.push(connection.cancel(SID));
        }
        changed();
      },
    });
    const call = (start: AgentCallStart): number => (start.kind === 'sent' ? start.call : -1);
    connection.initialize();
    await until(() => events.length === 1);
    connection.newSession({ cwd: CWD });
    await until(() => events.length === 2);
    connection.prompt(SID, [{ type: 'text', text: 'go' }]);
    connection.close();
    const ended = await connection.ended;
    expect(ended).toEqual({ kind: 'closed' });
    expect(started).toEqual([{ kind: 'ended' }]);
    expect(await Promise.all(cancelled)).toEqual([{ kind: 'ended' }]);
    expect(events.flatMap((event) => (event.kind === 'answer' ? [event.call] : []))).toEqual([0, 1, 2]);
    expect(started.map(call)).toEqual([-1]);
    expect(received(fake).map((message) => message['method'])).not.toContain('session/set_mode');
    expect(received(fake).map((message) => message['method'])).not.toContain('session/cancel');
  });
});

describe('a stream of the program that is gone ends sending at once; the reason is the exit of the program within the grace the program stop uses, else the stream failure', () => {
  const fakeTiming = (): ReturnType<typeof createFakeTimers> => createFakeTimers(createFakeClock(1_800_000_000_000));

  const settledWithin = async (timers: ReturnType<typeof createFakeTimers>, ended: Promise<AgentConnectionEnd>): Promise<AgentConnectionEnd> => {
    let settled = false;
    void ended.then(() => (settled = true));
    await driveFakeTime(timers, { done: () => settled, horizonAt: timers.monotonicMs() + ABANDON_KILL_GRACE_MS, description: 'the end of the connection within the grace' });
    return ended;
  };

  it('the agent input gone while the program goes on: calls answer ended at once, and the end is failed with the write error when the grace passes', async () => {
    const timers = fakeTiming();
    const broken = new Error('the pipe to the agent broke');
    const wrote = Promise.withResolvers<void>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>({ write: () => (wrote.resolve(), Promise.reject(broken)) }), fromAgent: new TransformStream<Uint8Array, Uint8Array>().readable, exited: NO_EXIT }, NEVER_ASKED, undefined, undefined, timers);
    const call = opened.connection.initialize();
    await wrote.promise;
    expect(await opened.connection.cancel(SID)).toEqual({ kind: 'ended' });
    expect(opened.connection.setMode(SID, 'plan')).toEqual({ kind: 'ended' });
    const failed = { kind: 'failed', error: broken };
    expect(await settledWithin(timers, opened.connection.ended)).toEqual(failed);
    expect(await opened.answer(call)).toEqual({ kind: 'ended', end: failed });
    expect(opened.events.at(-1)).toEqual({ kind: 'ended', end: failed });
  });

  it('the agent input gone and the program exiting within the grace: the end is the exit', async () => {
    const timers = fakeTiming();
    const exit = Promise.withResolvers<LeaderExit>();
    const wrote = Promise.withResolvers<void>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>({ write: () => (wrote.resolve(), Promise.reject(new Error('the pipe to the agent broke'))) }), fromAgent: new TransformStream<Uint8Array, Uint8Array>().readable, exited: exit.promise }, NEVER_ASKED, undefined, undefined, timers);
    const call = opened.connection.initialize();
    await wrote.promise;
    expect(await opened.connection.cancel(SID)).toEqual({ kind: 'ended' });
    exit.resolve({ code: 3, signal: null });
    const exited = { kind: 'exited', exit: { code: 3, signal: null } };
    expect(await opened.connection.ended).toEqual(exited);
    expect(await opened.answer(call)).toEqual({ kind: 'ended', end: exited });
  });

  it.for([
    ['the program exits within the grace', 'exit'],
    ['no exit comes within the grace', 'none'],
  ] as const)('a close after a failed write changes nothing; the end is decided by cause: %s', async ([, after]) => {
    const timers = fakeTiming();
    const broken = new Error('the pipe to the agent broke');
    const exit = Promise.withResolvers<LeaderExit>();
    const wrote = Promise.withResolvers<void>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>({ write: () => (wrote.resolve(), Promise.reject(broken)) }), fromAgent: new TransformStream<Uint8Array, Uint8Array>().readable, exited: exit.promise }, NEVER_ASKED, undefined, undefined, timers);
    const call = opened.connection.initialize();
    await wrote.promise;
    expect(await opened.connection.cancel(SID)).toEqual({ kind: 'ended' });
    opened.connection.close();
    if (after === 'exit') exit.resolve({ code: 3, signal: null });
    const expected = after === 'exit' ? { kind: 'exited', exit: { code: 3, signal: null } } : { kind: 'failed', error: broken };
    expect(await settledWithin(timers, opened.connection.ended)).toEqual(expected);
    expect(await opened.answer(call)).toEqual({ kind: 'ended', end: expected });
    expect(opened.events.filter((event) => event.kind === 'ended')).toEqual([{ kind: 'ended', end: expected }]);
  });

  it('the agent output gone while the program goes on: failed when the grace passes', async () => {
    const timers = fakeTiming();
    const output = new TransformStream<Uint8Array, Uint8Array>();
    const opened = listen({ toAgent: new WritableStream<Uint8Array>(), fromAgent: output.readable, exited: NO_EXIT }, NEVER_ASKED, undefined, undefined, timers);
    await output.writable.close();
    expect(await settledWithin(timers, opened.connection.ended)).toMatchObject({ kind: 'failed', error: { message: 'the agent closed its output' } });
  });
});

describe('the final outcome is fixed before it is delivered', () => {
  it('a reader cancel that rejects: the delivered ended event and connection.ended are the same outcome', async () => {
    const refused = new Error('the output could not be released');
    const fromAgent = new ReadableStream<Uint8Array>({ cancel: () => Promise.reject(refused) });
    const opened = listen({ toAgent: new WritableStream<Uint8Array>(), fromAgent, exited: NO_EXIT }, NEVER_ASKED);
    opened.connection.close();
    const ended = await opened.connection.ended;
    expect(ended).toEqual({ kind: 'failed', error: refused });
    await opened.until(() => opened.events.some((event) => event.kind === 'ended'));
    expect(opened.events.filter((event) => event.kind === 'ended')).toEqual([{ kind: 'ended', end: ended }]);
  });
});
