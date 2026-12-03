import { Readable } from 'node:stream';
import type { Writable } from 'node:stream';
import { PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';
import type { ClientCapabilities, ContentBlock, CreateElicitationResponse, Implementation, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import { ABANDON_KILL_GRACE_MS, Deadline, UNTRUSTED_MESSAGE_MAX_BYTES, isRecord, keptStderrTail, parseOutsideMessage, tooDeepRefusal, untrustedLineSplitter } from '@momonga/foundation';
import type { LeaderExit, Timing } from '@momonga/foundation';
import type { AgentProgram } from './process.ts';

export const AGENT_CLIENT_CAPABILITIES = { elicitation: { form: {} }, session: { notices: {}, compaction: {} } } as const satisfies ClientCapabilities;

export type AgentLink = { readonly toAgent: WritableStream<Uint8Array>; readonly fromAgent: ReadableStream<Uint8Array>; readonly exited: Promise<LeaderExit> };

export type AgentConnectionEnd = { readonly kind: 'exited'; readonly exit: LeaderExit } | { readonly kind: 'closed' } | { readonly kind: 'failed'; readonly error: unknown };

export type AgentError = { readonly code: number; readonly message: string; readonly data?: unknown };

export type AgentAnswer<T> = { readonly kind: 'answered'; readonly result: T } | { readonly kind: 'refused'; readonly error: AgentError } | { readonly kind: 'ended'; readonly end: AgentConnectionEnd };

export type AgentNotified = { readonly kind: 'sent' } | { readonly kind: 'ended' };

export type AgentAuthMethod = { readonly id: string; readonly name: string };

export type AgentFacts = {
  readonly protocolVersion: number;
  readonly loadSession: boolean;
  readonly promptCapabilities: { readonly image: boolean; readonly audio: boolean; readonly embeddedContext: boolean };
  readonly sessionCapabilities: readonly string[];
  readonly authMethods: readonly AgentAuthMethod[];
  readonly raw: unknown;
};

export const AGENT_CALL_METHODS = ['initialize', 'session/new', 'session/load', 'session/prompt', 'session/set_config_option', 'session/set_mode', 'session/close'] as const;
export type AgentCallMethod = (typeof AGENT_CALL_METHODS)[number];

export type AgentRefusal = { readonly code: number; readonly message: string; readonly data?: unknown };

export type AgentEvent =
  | { readonly kind: 'update'; readonly params: unknown }
  | { readonly kind: 'answer'; readonly method: 'initialize'; readonly call: number; readonly answer: AgentAnswer<AgentFacts> }
  | { readonly kind: 'answer'; readonly method: Exclude<AgentCallMethod, 'initialize'>; readonly call: number; readonly answer: AgentAnswer<unknown> }
  | { readonly kind: 'permission'; readonly params: unknown; readonly signal: AbortSignal; readonly reply: (response: RequestPermissionResponse) => void; readonly refuse: (refusal: AgentRefusal) => void }
  | { readonly kind: 'elicitation'; readonly params: unknown; readonly signal: AbortSignal; readonly reply: (response: CreateElicitationResponse) => void; readonly refuse: (refusal: AgentRefusal) => void }
  | { readonly kind: 'notice'; readonly message: string }
  | { readonly kind: 'ended'; readonly end: AgentConnectionEnd };

export type AgentConnectionOptions = { readonly clientInfo: Implementation; readonly timing: Timing; receive(event: AgentEvent): void };

export type AgentCallStart = { readonly kind: 'sent'; readonly call: number } | { readonly kind: 'ended' };

export type AgentConnection = {
  initialize(): AgentCallStart;
  newSession(request: { readonly cwd: string }): AgentCallStart;
  loadSession(request: { readonly sessionId: string; readonly cwd: string }): AgentCallStart;
  prompt(sessionId: string, prompt: readonly ContentBlock[]): AgentCallStart;
  cancel(sessionId: string): Promise<AgentNotified>;
  setConfigOption(sessionId: string, configId: string, value: string): AgentCallStart;
  setMode(sessionId: string, modeId: string): AgentCallStart;
  closeSession(sessionId: string): AgentCallStart | { readonly kind: 'notOffered' };
  readonly ended: Promise<AgentConnectionEnd>;
  ending(): boolean;
  close(): void;
};

class AgentConnectionEnded extends Error {
  readonly end: AgentConnectionEnd;

  constructor(end: AgentConnectionEnd) {
    super(`the connection to the agent ended: ${end.kind}`);
    this.end = end;
  }
}

const CLOSED_BY_CALLER = new AgentConnectionEnded({ kind: 'closed' });

export class AgentHandlerFailure extends Error {
  constructor(cause: unknown) {
    super('the receiver of the agent connection failed', { cause });
  }
}

export class AgentProtocolFailure extends Error {}

const AGENT_SENDER = 'the agent';

const endOf = (reason: unknown): AgentConnectionEnd => (reason instanceof AgentConnectionEnded ? reason.end : { kind: 'failed', error: reason });

const CANCELLED_PERMISSION: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
const CANCELLED_ELICITATION: CreateElicitationResponse = { action: 'cancel' };

const INVALID_REQUEST = new RequestError(-32600, 'Invalid Request');
const REQUEST_CANCELLED = new RequestError(-32800, 'Request cancelled');
const PARSE_ERROR = new RequestError(-32700, 'Parse error');
const methodNotFound = (method: string): RequestError => new RequestError(-32601, 'Method not found', { method });

type RequestId = string | number | null;

const isRequestId = (value: unknown): value is RequestId => value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

const refusalOf = (value: unknown): AgentRefusal | undefined => {
  if (!isRecord(value) || typeof value['code'] !== 'number' || !Number.isInteger(value['code']) || typeof value['message'] !== 'string') return undefined;
  return 'data' in value && value['data'] !== undefined ? { code: value['code'], message: value['message'], data: value['data'] } : { code: value['code'], message: value['message'] };
};

const errorBody = (error: RequestError): AgentRefusal => (error.data === undefined ? { code: error.code, message: error.message } : { code: error.code, message: error.message, data: error.data });

type Read<T> = { readonly read: T } | { readonly malformed: string };

const malformedAt = (what: string, value: unknown): { readonly malformed: string } => ({ malformed: `the initialize answer of the agent holds ${what} that is not one: ${JSON.stringify(value)}` });

const recordAt = (record: Readonly<Record<string, unknown>>, key: string): Read<Readonly<Record<string, unknown>>> => {
  const value = record[key];
  if (value === undefined || value === null) return { read: {} };
  return isRecord(value) ? { read: value } : malformedAt(`${key} as an object`, value);
};

const flagAt = (record: Readonly<Record<string, unknown>>, key: string): Read<boolean> => {
  const value = record[key];
  if (value === undefined || value === null) return { read: false };
  return typeof value === 'boolean' ? { read: value } : malformedAt(`${key} as a boolean`, value);
};

const offeredIn = (capabilities: Readonly<Record<string, unknown>>): Read<string[]> => {
  const offered: string[] = [];
  for (const [name, value] of Object.entries(capabilities)) {
    if (name === '_meta' || value === null) continue;
    if (!isRecord(value)) return malformedAt(`the session capability ${name} as an object`, value);
    offered.push(name);
  }
  return { read: offered };
};

const authMethodsIn = (value: unknown): Read<AgentAuthMethod[]> => {
  if (value === undefined || value === null) return { read: [] };
  if (!Array.isArray(value)) return malformedAt('authMethods as a list', value);
  const methods: AgentAuthMethod[] = [];
  for (const method of value) {
    if (!isRecord(method) || typeof method['id'] !== 'string' || typeof method['name'] !== 'string') return malformedAt('an auth method with an id and a name', method);
    methods.push({ id: method['id'], name: method['name'] });
  }
  return { read: methods };
};

const factsOf = (raw: unknown): Read<AgentFacts> => {
  if (!isRecord(raw) || typeof raw['protocolVersion'] !== 'number') return malformedAt('an answer with a protocol version', raw);
  const capabilities = recordAt(raw, 'agentCapabilities');
  if ('malformed' in capabilities) return capabilities;
  const loadSession = flagAt(capabilities.read, 'loadSession');
  const prompt = recordAt(capabilities.read, 'promptCapabilities');
  const session = recordAt(capabilities.read, 'sessionCapabilities');
  const authMethods = authMethodsIn(raw['authMethods']);
  if ('malformed' in loadSession) return loadSession;
  if ('malformed' in prompt) return prompt;
  if ('malformed' in session) return session;
  if ('malformed' in authMethods) return authMethods;
  const image = flagAt(prompt.read, 'image');
  const audio = flagAt(prompt.read, 'audio');
  const embeddedContext = flagAt(prompt.read, 'embeddedContext');
  const sessionCapabilities = offeredIn(session.read);
  if ('malformed' in image) return image;
  if ('malformed' in audio) return audio;
  if ('malformed' in embeddedContext) return embeddedContext;
  if ('malformed' in sessionCapabilities) return sessionCapabilities;
  return {
    read: {
      protocolVersion: raw['protocolVersion'],
      loadSession: loadSession.read,
      promptCapabilities: { image: image.read, audio: audio.read, embeddedContext: embeddedContext.read },
      sessionCapabilities: sessionCapabilities.read,
      authMethods: authMethods.read,
      raw,
    },
  };
};

const untilAborted = <T>(signal: AbortSignal, work: Promise<T>): Promise<T> => {
  const aborted = Promise.withResolvers<never>();
  const onAbort = (): void => aborted.reject(signal.reason);
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  return Promise.race([work, aborted.promise]).finally(() => signal.removeEventListener('abort', onAbort));
};

type AgentRequestKind = 'permission' | 'elicitation';

const AGENT_REQUESTS: Readonly<Record<string, AgentRequestKind>> = { 'session/request_permission': 'permission', 'elicitation/create': 'elicitation' };

type OpenRequest = { readonly id: RequestId; readonly sessionId: string | undefined; readonly cancelled: unknown; readonly withdrawal: AbortController; readonly signal: AbortSignal };

type OpenCall = { readonly call: number; readonly answered: (answer: AgentAnswer<unknown>) => AgentEvent };

const sessionIdIn = (params: unknown): string | undefined => (isRecord(params) && typeof params['sessionId'] === 'string' ? params['sessionId'] : undefined);

const inputOf = (stdin: Writable): WritableStream<Uint8Array> =>
  new WritableStream<Uint8Array>({
    start(controller) {
      stdin.once('error', (error) => controller.error(error));
    },
    write: (chunk) => new Promise<void>((resolve, reject) => void stdin.write(chunk, (error) => (error ? reject(error) : resolve()))),
    close: () => new Promise<void>((resolve) => void stdin.end(resolve)),
  });

export const agentProgramLink = (program: AgentProgram): AgentLink & { readonly stderr: () => string } => {
  let tail: Buffer = Buffer.alloc(0);
  program.child.stderr.on('data', (chunk: Buffer) => {
    tail = keptStderrTail(tail, chunk);
  });
  return {
    toAgent: inputOf(program.child.stdin),
    fromAgent: Readable.toWeb(program.child.stdout) as ReadableStream<Uint8Array>,
    exited: program.exited,
    stderr: () => tail.toString('utf8'),
  };
};

export const openAgentConnection = (link: AgentLink, options: AgentConnectionOptions): AgentConnection => {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const writer = link.toAgent.getWriter();
  const reader = link.fromAgent.getReader();
  const encoder = new TextEncoder();
  const openCalls = new Map<number, OpenCall>();
  const openRequests = new Set<OpenRequest>();
  const openPrompts = new Set<{ readonly sessionId: string }>();
  const promptOpenIn = (sessionId: string): boolean => [...openPrompts].some((open) => open.sessionId === sessionId);
  const cancelling = new Set<string>();
  let reported: AgentFacts | undefined;
  let nextCall = 0;
  let writes: Promise<void> = Promise.resolve();
  const ended = Promise.withResolvers<AgentConnectionEnd>();
  let ending: Promise<AgentConnectionEnd> | undefined;

  const delivered = (event: AgentEvent): AgentHandlerFailure | AgentProtocolFailure | undefined => {
    try {
      options.receive(event);
      return undefined;
    } catch (error) {
      return error instanceof AgentProtocolFailure ? error : new AgentHandlerFailure(error);
    }
  };

  const exitWithinGrace = async (gone: unknown): Promise<AgentConnectionEnd> => {
    const grace = Deadline.after(ABANDON_KILL_GRACE_MS, options.timing);
    try {
      return { kind: 'exited', exit: await untilAborted(grace.signal, link.exited) };
    } catch (error) {
      if (error !== grace.signal.reason) throw error;
      return { kind: 'failed', error: gone };
    } finally {
      grace.dispose();
    }
  };

  const settled = async (reason: unknown, decided: Promise<AgentConnectionEnd>, unanswered: readonly OpenCall[]): Promise<AgentConnectionEnd> => {
    const cause = await decided;
    let outcome = await reader.cancel(reason).then(
      () => cause,
      (error: unknown): AgentConnectionEnd => ({ kind: 'failed', error }),
    );
    if (reason instanceof AgentHandlerFailure) return outcome;
    const over = outcome;
    for (const event of [...unanswered.map((open) => open.answered({ kind: 'ended', end: over })), { kind: 'ended', end: over } as const]) {
      const failure = delivered(event);
      if (failure === undefined) continue;
      outcome = { kind: 'failed', error: failure };
      break;
    }
    return outcome;
  };

  const finish = (reason: unknown, decided: Promise<AgentConnectionEnd>): void => {
    if (ending !== undefined) return;
    const unanswered = [...openCalls.values()];
    openCalls.clear();
    openRequests.clear();
    ending = settled(reason, decided, unanswered);
    ended.resolve(ending);
    lifetime.abort(reason);
  };

  const end = (reason: unknown): void => finish(reason, Promise.resolve(endOf(reason)));

  const streamGone = (gone: unknown): void => finish(gone, exitWithinGrace(gone));

  const emit = (event: AgentEvent): void => {
    if (ending !== undefined) return;
    const failure = delivered(event);
    if (failure !== undefined) end(failure);
  };

  const send = (message: Readonly<Record<string, unknown>>): Promise<boolean> => {
    const written = writes.then(async () => {
      if (ending !== undefined) return false;
      await writer.write(encoder.encode(`${JSON.stringify(message)}\n`));
      return true;
    });
    writes = written.then(
      () => undefined,
      (error: unknown) => streamGone(error),
    );
    return written.then(
      (sent) => sent,
      () => false,
    );
  };

  const answerRequest = (id: RequestId, body: { readonly result: unknown } | { readonly error: AgentRefusal }): void => void send({ jsonrpc: '2.0', id, ...body });

  const settle = (request: OpenRequest, body: { readonly result: unknown } | { readonly error: AgentRefusal }): void => {
    if (!openRequests.has(request)) return;
    openRequests.delete(request);
    answerRequest(request.id, body);
  };

  const received = (kind: AgentRequestKind, id: RequestId, params: unknown): void => {
    const sessionId = sessionIdIn(params);
    const cancelled = kind === 'permission' ? CANCELLED_PERMISSION : CANCELLED_ELICITATION;
    if (sessionId !== undefined && cancelling.has(sessionId)) {
      answerRequest(id, { result: cancelled });
      return;
    }
    const withdrawal = new AbortController();
    const request: OpenRequest = { id, sessionId, cancelled, withdrawal, signal: AbortSignal.any([signal, withdrawal.signal]) };
    openRequests.add(request);
    const refuse = (refusal: AgentRefusal): void => settle(request, { error: refusal });
    if (kind === 'permission') emit({ kind, params, signal: request.signal, reply: (response) => settle(request, { result: response }), refuse });
    else emit({ kind, params, signal: request.signal, reply: (response) => settle(request, { result: response }), refuse });
  };

  const cancelRequested = (params: unknown): void => {
    const requestId = isRecord(params) ? params['requestId'] : undefined;
    const request = [...openRequests].find((open) => open.id === requestId);
    if (request === undefined) return;
    settle(request, { error: errorBody(REQUEST_CANCELLED) });
    request.withdrawal.abort(REQUEST_CANCELLED);
  };

  const answered = (message: Readonly<Record<string, unknown>>): void => {
    const id = message['id'];
    const open = typeof id === 'number' ? openCalls.get(id) : undefined;
    if (open === undefined) {
      emit({ kind: 'notice', message: `the agent answered a request that is not open: ${JSON.stringify(id)}` });
      return;
    }
    const hasResult = 'result' in message;
    const hasError = 'error' in message;
    const refusal = hasError ? refusalOf(message['error']) : undefined;
    if (hasResult === hasError || (hasError && refusal === undefined)) {
      end(new AgentProtocolFailure(`the agent answered call ${open.call} with neither exactly one result nor one well-formed error: ${JSON.stringify(message)}`));
      return;
    }
    openCalls.delete(open.call);
    const event = open.answered(refusal === undefined ? { kind: 'answered', result: message['result'] } : { kind: 'refused', error: refusal });
    emit(event);
    if (event.kind === 'answer' && event.answer.kind === 'ended' && event.answer.end.kind === 'failed') end(event.answer.end.error);
  };

  const classify = (message: unknown, tooDeep: string | undefined): void => {
    if (!isRecord(message) || message['jsonrpc'] !== '2.0') {
      answerRequest(null, { error: errorBody(INVALID_REQUEST) });
      return;
    }
    const method = message['method'];
    const hasId = 'id' in message;
    const id = message['id'];
    if (typeof method === 'string' && !hasId) {
      if (tooDeep !== undefined) emit({ kind: 'notice', message: `the agent sent a notification that was dropped as too deep: ${tooDeep}` });
      else if (method === 'session/update') emit({ kind: 'update', params: message['params'] });
      else if (method === '$/cancel_request') cancelRequested(message['params']);
      return;
    }
    if (typeof method === 'string' && isRequestId(id)) {
      const kind = Object.hasOwn(AGENT_REQUESTS, method) ? AGENT_REQUESTS[method] : undefined;
      if (tooDeep !== undefined) void send(tooDeepRefusal(id, AGENT_SENDER, tooDeep));
      else if (kind === undefined) answerRequest(id, { error: errorBody(methodNotFound(method)) });
      else received(kind, id, message['params']);
      return;
    }
    if (!('method' in message) && hasId) {
      answered(tooDeep === undefined ? message : tooDeepRefusal(id, AGENT_SENDER, tooDeep));
      return;
    }
    answerRequest(null, { error: errorBody(INVALID_REQUEST) });
  };

  const receivedLine = (line: string): void => {
    if (line === '') return;
    const parsed = parseOutsideMessage(line);
    if (parsed.kind === 'notJson') answerRequest(null, { error: errorBody(PARSE_ERROR) });
    else classify(parsed.value, parsed.tooDeep);
  };

  const readAll = async (): Promise<void> => {
    const lines = untrustedLineSplitter();
    try {
      for (;;) {
        const next = await untilAborted(signal, reader.read());
        if (next.done) {
          lines.clear();
          streamGone(new Error('the agent closed its output'));
          return;
        }
        const split = lines.push(next.value);
        for (const line of split.lines) {
          if (ending !== undefined) return;
          receivedLine(line);
        }
        if (split.overLimit) {
          end(new AgentProtocolFailure(`the agent wrote a line over ${UNTRUSTED_MESSAGE_MAX_BYTES} bytes`));
          return;
        }
      }
    } catch (error) {
      end(error);
    }
  };
  void readAll();

  const start = (method: string, params: Readonly<Record<string, unknown>>, answered: (answer: AgentAnswer<unknown>, call: number) => AgentEvent): AgentCallStart => {
    if (ending !== undefined) return { kind: 'ended' };
    const call = nextCall;
    nextCall += 1;
    openCalls.set(call, { call, answered: (answer) => answered(answer, call) });
    void send({ jsonrpc: '2.0', id: call, method, params });
    return { kind: 'sent', call };
  };

  const plain =
    (method: Exclude<AgentCallMethod, 'initialize'>) =>
    (answer: AgentAnswer<unknown>, call: number): AgentEvent => ({ kind: 'answer', method, call, answer });

  const initialize = (): AgentCallStart =>
    start('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: AGENT_CLIENT_CAPABILITIES, clientInfo: options.clientInfo }, (answer, call): AgentEvent => {
      if (answer.kind !== 'answered') return { kind: 'answer', method: 'initialize', call, answer };
      const facts = factsOf(answer.result);
      if ('malformed' in facts) return { kind: 'answer', method: 'initialize', call, answer: { kind: 'ended', end: endOf(new AgentProtocolFailure(facts.malformed)) } };
      reported = facts.read;
      return { kind: 'answer', method: 'initialize', call, answer: { kind: 'answered', result: facts.read } };
    });

  const prompt = (sessionId: string, blocks: readonly ContentBlock[]): AgentCallStart => {
    const open = { sessionId };
    openPrompts.add(open);
    return start('session/prompt', { sessionId, prompt: [...blocks] }, (answer, call) => {
      openPrompts.delete(open);
      if (!promptOpenIn(sessionId)) cancelling.delete(sessionId);
      return plain('session/prompt')(answer, call);
    });
  };

  const cancel = async (sessionId: string): Promise<AgentNotified> => {
    if (ending !== undefined) return { kind: 'ended' };
    if (promptOpenIn(sessionId)) cancelling.add(sessionId);
    for (const request of [...openRequests].filter((open) => open.sessionId === sessionId)) {
      settle(request, { result: request.cancelled });
      request.withdrawal.abort(request.cancelled);
    }
    const sent = await send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    return sent ? { kind: 'sent' } : { kind: 'ended' };
  };

  return {
    initialize,
    newSession: ({ cwd }) => start('session/new', { cwd, mcpServers: [] }, plain('session/new')),
    loadSession: ({ sessionId, cwd }) => start('session/load', { sessionId, cwd, mcpServers: [] }, plain('session/load')),
    prompt,
    cancel,
    setConfigOption: (sessionId, configId, value) => start('session/set_config_option', { sessionId, configId, value }, plain('session/set_config_option')),
    setMode: (sessionId, modeId) => start('session/set_mode', { sessionId, modeId }, plain('session/set_mode')),
    closeSession: (sessionId) => (reported?.sessionCapabilities.includes('close') === true ? start('session/close', { sessionId }, plain('session/close')) : { kind: 'notOffered' }),
    ended: ended.promise,
    ending: () => ending !== undefined,
    close: () => end(CLOSED_BY_CALLER),
  };
};
