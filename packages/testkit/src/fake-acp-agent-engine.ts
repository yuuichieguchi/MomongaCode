import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { RequestError, agent, ndJsonStream } from '@agentclientprotocol/sdk';
import type { AgentConnection, AnyMessage, Stream } from '@agentclientprotocol/sdk';

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type JsonObject = { readonly [key: string]: JsonValue };

export type FakeAcpError = { readonly code: number; readonly message: string; readonly data?: JsonValue };
export type FakeAcpAnswer = { readonly result: JsonObject } | { readonly error: FakeAcpError };

export const FAKE_ACP_WAITS = ['cancel', 'steer'] as const;
export type FakeAcpWait = (typeof FAKE_ACP_WAITS)[number];

export type FakeAcpStep =
  | { readonly kind: 'notify'; readonly method: string; readonly params: JsonObject }
  | { readonly kind: 'request'; readonly method: string; readonly params: JsonObject; readonly then?: Readonly<Record<string, readonly FakeAcpStep[]>> }
  | { readonly kind: 'wait'; readonly for: FakeAcpWait; readonly boundMs: number }
  | { readonly kind: 'delay'; readonly ms: number }
  | { readonly kind: 'exit'; readonly code: number };

export type FakeAcpEnding = { readonly steps?: readonly FakeAcpStep[]; readonly answer: FakeAcpAnswer };

export type FakeAcpReaction = {
  readonly steps?: readonly FakeAcpStep[];
  readonly answer: FakeAcpAnswer;
  readonly afterAnswer?: readonly FakeAcpStep[];
  readonly onCancel?: FakeAcpEnding;
  readonly onSteer?: FakeAcpAnswer;
};

export const FAKE_ACP_REQUEST_ID_FORMS = ['text-from-one', 'numbers-from-zero'] as const;
export type FakeAcpRequestIds = (typeof FAKE_ACP_REQUEST_ID_FORMS)[number];

export type FakeAcpAgentScript = {
  readonly requestIds: FakeAcpRequestIds;
  readonly reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>;
};

export type FakeAcpWireEntry = { readonly direction: 'received' | 'sent'; readonly message: Readonly<Record<string, unknown>> };

export type FakeAcpAgentIo = {
  readonly record: (entry: FakeAcpWireEntry) => void;
  readonly exit: (code: number) => void;
  readonly fail: (error: unknown) => void;
};

export const FAKE_ACP_SCRIPT_FAILURE_CODE = -32603;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

const recordOf = (message: AnyMessage): Readonly<Record<string, unknown>> => {
  if (!isRecord(message)) throw new Error(`the fake agent met a JSON-RPC message that is not an object: ${JSON.stringify(message)}`);
  return message;
};

const isRequestMessage = (message: Readonly<Record<string, unknown>>): boolean => 'method' in message && 'id' in message;
const isResponseMessage = (message: Readonly<Record<string, unknown>>): boolean => !('method' in message) && 'id' in message;

const keyOf = (id: unknown): string => JSON.stringify(id);

const sessionIdOf = (params: unknown): string | undefined => (isRecord(params) && typeof params['sessionId'] === 'string' ? params['sessionId'] : undefined);

type Halt = { readonly kind: 'done' } | { readonly kind: 'cancel' } | { readonly kind: 'exit' } | { readonly kind: 'closed' } | { readonly kind: 'answer'; readonly answer: FakeAcpAnswer };

const DONE: Halt = { kind: 'done' };
const CANCEL: Halt = { kind: 'cancel' };
const EXIT: Halt = { kind: 'exit' };
const CLOSED_HALT: Halt = { kind: 'closed' };

const CLOSED: unique symbol = Symbol('closed');
type Closed = typeof CLOSED;

const scriptFailure = (message: string): FakeAcpAnswer => ({ error: { code: FAKE_ACP_SCRIPT_FAILURE_CODE, message } });

type Pending = { readonly key: string; readonly answer: PromiseWithResolvers<FakeAcpAnswer> };

type Turn = {
  readonly reaction: FakeAcpReaction;
  current: Pending;
  cancelled: boolean;
  steers: number;
  readonly cancelWaiters: Set<() => void>;
  readonly steerWaiters: Set<() => void>;
};

type Reply = { readonly result: unknown } | { readonly error: RequestError };

const choiceOf = (reply: Reply): string => {
  if ('error' in reply) return 'error';
  const { result } = reply;
  if (isRecord(result) && isRecord(result['outcome'])) {
    const outcome = result['outcome'];
    return outcome['outcome'] === 'selected' && typeof outcome['optionId'] === 'string' ? outcome['optionId'] : String(outcome['outcome']);
  }
  if (isRecord(result) && typeof result['action'] === 'string') return result['action'];
  return 'answered';
};

const answerOf = (answer: FakeAcpAnswer): JsonObject => {
  if ('result' in answer) return answer.result;
  throw new RequestError(answer.error.code, answer.error.message, answer.error.data);
};

const wake = (waiters: Set<() => void>): void => {
  for (const waiter of [...waiters]) waiter();
};

export type ServedFakeAcpAgent = { readonly connection: AgentConnection; readonly turnsSettled: () => Promise<void> };

export const serveFakeAcpAgent = (script: FakeAcpAgentScript, stream: Stream, io: FakeAcpAgentIo): ServedFakeAcpAgent => {
  const running = new Set<Promise<void>>();
  const turns = new Map<string, Turn>();
  const calls = new Map<string, number>();
  const writtenKeys = new Set<string>();
  const writtenWaiters = new Map<string, Array<() => void>>();
  const textIds = new Map<string, unknown>();

  const whileOpen = async <T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | Closed> => {
    const closing = connection.signal;
    if (closing.aborted) return CLOSED;
    const finished = new AbortController();
    const signal = AbortSignal.any([closing, finished.signal]);
    const closed = new Promise<Closed>((resolve) => signal.addEventListener('abort', () => resolve(CLOSED), { once: true }));
    const worked: Promise<T | Closed> = work(signal).catch((error: unknown): Closed => {
      if (closing.aborted) return CLOSED;
      throw error;
    });
    try {
      return await Promise.race([worked, closed]);
    } finally {
      finished.abort();
    }
  };

  const written = (key: string): Promise<void | Closed> =>
    whileOpen(async () => {
      if (writtenKeys.has(key)) return;
      const done = Promise.withResolvers<void>();
      writtenWaiters.set(key, [...(writtenWaiters.get(key) ?? []), done.resolve]);
      await done.promise;
    });

  const markWritten = (message: Readonly<Record<string, unknown>>): void => {
    if (!isResponseMessage(message)) return;
    const key = keyOf(message['id']);
    writtenKeys.add(key);
    for (const resolve of writtenWaiters.get(key) ?? []) resolve();
    writtenWaiters.delete(key);
  };

  const outward = (message: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
    if (script.requestIds !== 'text-from-one' || !isRequestMessage(message) || typeof message['id'] !== 'number') return message;
    const text = String(message['id'] + 1);
    textIds.set(text, message['id']);
    return { ...message, id: text };
  };

  const inward = (message: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
    const id = message['id'];
    if (!isResponseMessage(message) || typeof id !== 'string' || !textIds.has(id)) return message;
    const sdkId = textIds.get(id);
    textIds.delete(id);
    return { ...message, id: sdkId };
  };

  const writer = stream.writable.getWriter();
  const tapped: Stream = {
    readable: stream.readable.pipeThrough(
      new TransformStream<AnyMessage, AnyMessage>({
        transform(message, controller) {
          const raw = recordOf(message);
          io.record({ direction: 'received', message: raw });
          controller.enqueue(inward(raw) as AnyMessage);
        },
      }),
    ),
    writable: new WritableStream<AnyMessage>({
      async write(message) {
        const out = outward(recordOf(message));
        io.record({ direction: 'sent', message: out });
        await writer.write(out as AnyMessage);
        markWritten(out);
      },
      close: () => writer.close(),
      abort: (reason: unknown) => writer.abort(reason),
    }),
  };

  const cancelling = (turn: Turn): boolean => turn.cancelled && turn.reaction.onCancel !== undefined;

  const waitFor = (turn: Turn, wait: FakeAcpWait, boundMs: number): Promise<boolean | Closed> =>
    whileOpen(async (signal) => {
      if (wait === 'cancel' && turn.cancelled) return true;
      if (wait === 'steer' && turn.steers > 0) {
        turn.steers -= 1;
        return true;
      }
      const waiters = wait === 'cancel' ? turn.cancelWaiters : turn.steerWaiters;
      const came = Promise.withResolvers<boolean>();
      const waiter = (): void => {
        waiters.delete(waiter);
        if (wait === 'steer') turn.steers -= 1;
        came.resolve(true);
      };
      waiters.add(waiter);
      try {
        return await Promise.race([came.promise, sleep(boundMs, false, { signal })]);
      } finally {
        waiters.delete(waiter);
      }
    });

  const replyTo = async (connection: AgentConnection, method: string, params: JsonObject): Promise<Reply> => {
    try {
      return { result: await connection.client.request(method, params) };
    } catch (error) {
      if (error instanceof RequestError) return { error };
      throw error;
    }
  };

  const runStep = async (step: FakeAcpStep, turn: Turn, stopOnCancel: boolean): Promise<Halt> => {
    switch (step.kind) {
      case 'notify':
        return (await whileOpen(() => connection.client.notify(step.method, step.params))) === CLOSED ? CLOSED_HALT : DONE;
      case 'request': {
        const reply = await whileOpen(() => replyTo(connection, step.method, step.params));
        if (reply === CLOSED) return CLOSED_HALT;
        if (stopOnCancel && cancelling(turn)) return CANCEL;
        if (step.then === undefined) return DONE;
        const choice = choiceOf(reply);
        const branch = Object.hasOwn(step.then, choice) ? step.then[choice] : undefined;
        if (branch === undefined) return { kind: 'answer', answer: scriptFailure(`the fake agent script has no branch for the answer ${choice} to ${step.method}`) };
        return runSteps(branch, turn, stopOnCancel);
      }
      case 'wait': {
        const came = await waitFor(turn, step.for, step.boundMs);
        if (came === CLOSED) return CLOSED_HALT;
        return came ? DONE : { kind: 'answer', answer: scriptFailure(`the fake agent waited ${step.boundMs} ms for a ${step.for} that did not come`) };
      }
      case 'delay':
        return (await whileOpen((signal) => sleep(step.ms, undefined, { signal }))) === CLOSED ? CLOSED_HALT : DONE;
      case 'exit':
        io.exit(step.code);
        return EXIT;
    }
  };

  const runSteps = async (steps: readonly FakeAcpStep[], turn: Turn, stopOnCancel: boolean): Promise<Halt> => {
    for (const step of steps) {
      if (stopOnCancel && cancelling(turn)) return CANCEL;
      const halt = await runStep(step, turn, stopOnCancel);
      if (halt.kind !== 'done') return halt;
    }
    return stopOnCancel && cancelling(turn) ? CANCEL : DONE;
  };

  const runTurn = async (turn: Turn, sessionId: string | undefined): Promise<void> => {
    const { reaction } = turn;
    let halt = await runSteps(reaction.steps ?? [], turn, true);
    let answer = reaction.answer;
    if (halt.kind === 'cancel' && reaction.onCancel !== undefined) {
      halt = await runSteps(reaction.onCancel.steps ?? [], turn, false);
      answer = reaction.onCancel.answer;
    }
    if (halt.kind === 'exit' || halt.kind === 'closed') return;
    if (halt.kind === 'answer') answer = halt.answer;
    if (sessionId !== undefined && turns.get(sessionId) === turn) turns.delete(sessionId);
    const pending = turn.current;
    pending.answer.resolve(answer);
    if ((await written(pending.key)) === CLOSED) return;
    await runSteps(reaction.afterAnswer ?? [], turn, false);
  };

  const answerWhileOpen = async (pending: Pending): Promise<JsonObject> => {
    const answer = await whileOpen(() => pending.answer.promise);
    if (answer === CLOSED) throw new Error('ACP connection closed');
    return answerOf(answer);
  };

  const steer = async (turn: Turn, key: string, answer: FakeAcpAnswer): Promise<JsonObject> => {
    const previous = turn.current;
    const own: Pending = { key, answer: Promise.withResolvers() };
    turn.current = own;
    previous.answer.resolve(answer);
    if ((await written(previous.key)) !== CLOSED) {
      turn.steers += 1;
      wake(turn.steerWaiters);
    }
    return answerWhileOpen(own);
  };

  const app = agent({ name: 'fake-acp-agent' })
    .onRequest('*', async ({ method, params, requestId }) => {
      const key = keyOf(requestId);
      const sessionId = method === 'session/prompt' ? sessionIdOf(params) : undefined;
      const open = sessionId === undefined ? undefined : turns.get(sessionId);
      if (open !== undefined && open.reaction.onSteer !== undefined) return steer(open, key, open.reaction.onSteer);
      const call = (calls.get(method) ?? 0) + 1;
      calls.set(method, call);
      const reactions = Object.hasOwn(script.reactions, method) ? script.reactions[method] : undefined;
      const reaction = reactions?.[call - 1];
      if (reaction === undefined) return answerOf(scriptFailure(`the fake agent script has no answer for call ${call} of ${method}`));
      const turn: Turn = { reaction, current: { key, answer: Promise.withResolvers() }, cancelled: false, steers: 0, cancelWaiters: new Set(), steerWaiters: new Set() };
      const own = turn.current;
      if (sessionId !== undefined) turns.set(sessionId, turn);
      const settled = runTurn(turn, sessionId).catch(io.fail);
      running.add(settled);
      void settled.then(() => running.delete(settled));
      return answerWhileOpen(own);
    })
    .onNotification('*', ({ method, params }) => {
      if (method !== 'session/cancel') return;
      const sessionId = sessionIdOf(params);
      const turn = sessionId === undefined ? undefined : turns.get(sessionId);
      if (turn === undefined) return;
      turn.cancelled = true;
      wake(turn.cancelWaiters);
    });

  const connection = app.connect(tapped);
  return { connection, turnsSettled: async () => void (await Promise.all([...running])) };
};

export type FakeAcpAgent = {
  readonly toAgent: WritableStream<Uint8Array>;
  readonly fromAgent: ReadableStream<Uint8Array>;
  readonly wire: readonly FakeAcpWireEntry[];
  readonly failures: readonly unknown[];
  readonly exited: Promise<number>;
  readonly closed: Promise<void>;
  readonly turnsSettled: () => Promise<void>;
  close(): void;
};

const endablePipe = (): { readonly pipe: TransformStream<Uint8Array, Uint8Array>; readonly end: () => void } => {
  const controllers: Array<TransformStreamDefaultController<Uint8Array>> = [];
  const pipe = new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      controllers.push(controller);
    },
  });
  return { pipe, end: () => controllers.forEach((controller) => controller.terminate()) };
};

export const startFakeAcpAgent = (script: FakeAcpAgentScript): FakeAcpAgent => {
  const toAgent = endablePipe();
  const fromAgent = endablePipe();
  const wire: FakeAcpWireEntry[] = [];
  const failures: unknown[] = [];
  const exited = Promise.withResolvers<number>();
  const end = (): void => {
    toAgent.end();
    fromAgent.end();
  };
  const served = serveFakeAcpAgent(script, ndJsonStream(fromAgent.pipe.writable, toAgent.pipe.readable), {
    record: (entry) => wire.push(entry),
    exit: (code) => {
      exited.resolve(code);
      connection.close();
      end();
    },
    fail: (error) => {
      failures.push(error);
      connection.close(error);
      end();
    },
  });
  const { connection } = served;
  return {
    toAgent: toAgent.pipe.writable,
    fromAgent: fromAgent.pipe.readable,
    wire,
    failures,
    exited: exited.promise,
    closed: connection.closed,
    turnsSettled: served.turnsSettled,
    close: () => {
      connection.close();
      end();
    },
  };
};

const fail = (what: string, value: unknown): never => {
  throw new Error(`the fake agent script file holds ${what} that is not one: ${JSON.stringify(value)}`);
};

const jsonObjectOf = (value: unknown, what: string): JsonObject => (isRecord(value) ? (value as JsonObject) : fail(what, value));

const answerFrom = (value: unknown): FakeAcpAnswer => {
  if (isRecord(value) && 'result' in value) return { result: jsonObjectOf(value['result'], 'a result') };
  if (isRecord(value) && isRecord(value['error']) && typeof value['error']['code'] === 'number' && typeof value['error']['message'] === 'string') {
    const { code, message, data } = value['error'];
    return { error: data === undefined ? { code, message } : { code, message, data: data as JsonValue } };
  }
  return fail('an answer', value);
};

const isWait = (value: unknown): value is FakeAcpWait => (FAKE_ACP_WAITS as readonly unknown[]).includes(value);

const stepsFrom = (value: unknown): readonly FakeAcpStep[] => (Array.isArray(value) ? value.map(stepFrom) : fail('a step list', value));

const stepFrom = (value: unknown): FakeAcpStep => {
  if (!isRecord(value)) return fail('a step', value);
  const kind = value['kind'];
  if ((kind === 'notify' || kind === 'request') && typeof value['method'] === 'string') {
    const params = jsonObjectOf(value['params'], 'params');
    if (kind === 'notify') return { kind, method: value['method'], params };
    const then = value['then'];
    if (then === undefined) return { kind, method: value['method'], params };
    if (!isRecord(then)) return fail('a branch table', then);
    return { kind, method: value['method'], params, then: Object.fromEntries(Object.entries(then).map(([choice, steps]) => [choice, stepsFrom(steps)])) };
  }
  if (kind === 'wait' && isWait(value['for']) && typeof value['boundMs'] === 'number') return { kind, for: value['for'], boundMs: value['boundMs'] };
  if (kind === 'delay' && typeof value['ms'] === 'number') return { kind, ms: value['ms'] };
  if (kind === 'exit' && typeof value['code'] === 'number') return { kind, code: value['code'] };
  return fail('a step', value);
};

const reactionFrom = (value: unknown): FakeAcpReaction => {
  if (!isRecord(value)) return fail('a reaction', value);
  const onCancel = value['onCancel'];
  return {
    answer: answerFrom(value['answer']),
    ...(value['steps'] === undefined ? {} : { steps: stepsFrom(value['steps']) }),
    ...(value['afterAnswer'] === undefined ? {} : { afterAnswer: stepsFrom(value['afterAnswer']) }),
    ...(value['onSteer'] === undefined ? {} : { onSteer: answerFrom(value['onSteer']) }),
    ...(onCancel === undefined ? {} : isRecord(onCancel) ? { onCancel: { answer: answerFrom(onCancel['answer']), ...(onCancel['steps'] === undefined ? {} : { steps: stepsFrom(onCancel['steps']) }) } } : fail('an ending', onCancel)),
  };
};

const isRequestIdForm = (value: unknown): value is FakeAcpRequestIds => (FAKE_ACP_REQUEST_ID_FORMS as readonly unknown[]).includes(value);

export const fakeAcpAgentScriptOf = (value: unknown): FakeAcpAgentScript => {
  if (!isRecord(value) || !isRequestIdForm(value['requestIds']) || !isRecord(value['reactions'])) return fail('a script', value);
  return {
    requestIds: value['requestIds'],
    reactions: Object.fromEntries(Object.entries(value['reactions']).map(([method, reactions]) => [method, Array.isArray(reactions) ? reactions.map(reactionFrom) : fail('a reaction list', reactions)])),
  };
};

export const fakeAcpAgentLaunchesOf = (value: unknown): readonly FakeAcpAgentScript[] => {
  if (!isRecord(value) || !Array.isArray(value['launches'])) return fail('a list of launches', value);
  return value['launches'].map(fakeAcpAgentScriptOf);
};

const startFileOf = (directory: string, program: string, start: number): string => path.join(directory, `${program}.start-${start}.json`);
const wireFileOf = (directory: string, program: string, start: number, index: number): string => path.join(directory, `${program}.wire-${start}-${index}.json`);

export type RecordFiles = Pick<typeof fs, 'openSync' | 'writeFileSync' | 'closeSync' | 'linkSync' | 'unlinkSync'>;

const failedThenCleaned = (failure: unknown, cleanUp: () => void): never => {
  try {
    cleanUp();
  } catch (cleanUpFailure) {
    throw new AggregateError([failure, cleanUpFailure], 'publishing a fake agent record failed, and cleaning up after it failed too');
  }
  throw failure;
};

const linkedNew = (files: RecordFiles, staging: string, file: string): boolean => {
  try {
    files.linkSync(staging, file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
};

const writtenAndClosed = (files: RecordFiles, descriptor: number, content: string): void => {
  try {
    files.writeFileSync(descriptor, content);
  } catch (failure) {
    failedThenCleaned(failure, () => files.closeSync(descriptor));
  }
  files.closeSync(descriptor);
};

export const publishNewRecord = (file: string, content: string, files: RecordFiles = fs): boolean => {
  const staging = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const descriptor = files.openSync(staging, 'wx', 0o600);
  let published: boolean;
  try {
    writtenAndClosed(files, descriptor, content);
    published = linkedNew(files, staging, file);
  } catch (failure) {
    return failedThenCleaned(failure, () => files.unlinkSync(staging));
  }
  files.unlinkSync(staging);
  return published;
};

export const recordFakeAcpStart = (directory: string, program: string, args: readonly string[]): number => {
  for (let start = 0; ; start += 1) if (publishNewRecord(startFileOf(directory, program, start), JSON.stringify({ args }))) return start;
};

export const recordFakeAcpWire = (directory: string, program: string, start: number, index: number, entry: FakeAcpWireEntry): void => {
  if (!publishNewRecord(wireFileOf(directory, program, start, index), JSON.stringify(entry))) throw new Error(`the fake agent ${program} already recorded wire entry ${index} of start ${start}`);
};

const wireOf = (directory: string, program: string, start: number): FakeAcpWireEntry[] => {
  const wire: FakeAcpWireEntry[] = [];
  for (let index = 0; fs.existsSync(wireFileOf(directory, program, start, index)); index += 1) wire.push(wireEntryOf(JSON.parse(fs.readFileSync(wireFileOf(directory, program, start, index), 'utf8'))));
  return wire;
};

export type FakeAcpLaunch = { readonly args: readonly string[]; readonly wire: readonly FakeAcpWireEntry[] };

const wireEntryOf = (value: unknown): FakeAcpWireEntry => {
  if (!isRecord(value) || (value['direction'] !== 'received' && value['direction'] !== 'sent') || !isRecord(value['message'])) return fail('a wire entry', value);
  return { direction: value['direction'], message: value['message'] };
};

export const readFakeAcpLaunches = (directory: string, program: string): readonly FakeAcpLaunch[] => {
  const launches: FakeAcpLaunch[] = [];
  for (let start = 0; fs.existsSync(startFileOf(directory, program, start)); start += 1) {
    const started: unknown = JSON.parse(fs.readFileSync(startFileOf(directory, program, start), 'utf8'));
    if (!isRecord(started) || !Array.isArray(started['args']) || !started['args'].every((arg) => typeof arg === 'string')) return fail('a start record', started);
    launches.push({ args: started['args'], wire: wireOf(directory, program, start) });
  }
  return launches;
};

export const runInstalledFakeAcpAgent = (scriptFile: string, program: string, args: readonly string[]): void => {
  const directory = path.dirname(scriptFile);
  const launches = fakeAcpAgentLaunchesOf(JSON.parse(fs.readFileSync(scriptFile, 'utf8')));
  const start = recordFakeAcpStart(directory, program, args);
  const script = launches[start];
  if (script === undefined) {
    process.stderr.write(`the fake agent ${program} has no script for start ${start + 1}\n`);
    process.exitCode = 1;
    return;
  }
  const stdio = ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>);
  let nextWireEntry = 0;
  serveFakeAcpAgent(script, stdio, {
    record: (entry) => {
      recordFakeAcpWire(directory, program, start, nextWireEntry, entry);
      nextWireEntry += 1;
    },
    exit: (code) => process.stdout.write('', () => process.exit(code)),
    fail: (error) => {
      process.stderr.write(`the fake agent ${program} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.stdout.write('', () => process.exit(1));
    },
  });
};
