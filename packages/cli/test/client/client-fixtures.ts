import http from 'node:http';
import path from 'node:path';
import { createElement } from 'react';
import { registerCleanup, withTempDir } from '@momonga/testkit';
import { systemTiming } from '@momonga/foundation';
import type { TestContext } from 'vitest';
import { RunApiError, createRuntimeClient } from '../../src/client/runtime-client.ts';
import type { RuntimeClient } from '../../src/client/runtime-client.ts';
import type { SessionView } from '../../src/client/views.ts';
import { App } from '../../src/tui/app.tsx';
import type { AppProps, TuiOutcome } from '../../src/tui/app.tsx';
import type { TuiBackend } from '../../src/tui/backend.ts';
import { fakeBackend } from '../fake-backend.ts';
import type { FakeBackend, FakeBackendOptions } from '../fake-backend.ts';
import { renderObservable } from '../ink-helpers.ts';
import { WIDE_TEST_SCREEN, fakeScreenTerminal } from '../tui/screen-fakes.ts';

export const CLIENT_ID_HEADER = 'momonga-client-id';
export const FAKE_PERSON_CAPABILITY = 'f'.repeat(32);
export const CLIENT_PID = 4242;
export const ADOPTING_PID = 5353;
export const CLIENT_STARTED_AT = '2026-11-28T11:34:59.845Z';
export const ADOPTING_STARTED_AT = '2026-11-28T11:40:00.001Z';
export const REPORT = { values: { HOST_SURFACE_ID: 'surface-1' }, pid: CLIENT_PID, startedAt: CLIENT_STARTED_AT } as const;

export type SeenRequest = { method: string; url: string; headers: http.IncomingHttpHeaders; body: unknown };

export type AttachAnswer = { kind: 'attached'; clientId: string } | { kind: 'refused'; status: number; code: string; retryAfter?: string };

export type RouteAnswer = { status: number; code: string };

export type FakeDaemon = {
  readonly socketPath: string;
  readonly seen: SeenRequest[];
  answerAttach(...answers: AttachAnswer[]): void;
  refuseNext(method: string, url: string, answer: RouteAnswer): void;
  dropStreams(): void;
  heldStreams(): number;
};

const errorText = (code: string): string => JSON.stringify({ error: { type: 'invalid_request_error', code, message: `refused: ${code}` } });

export const fakeDaemon = async (context: TestContext): Promise<FakeDaemon> => {
  const socketPath = path.join(withTempDir(context), 'runtime.sock');
  const seen: SeenRequest[] = [];
  const attachAnswers: AttachAnswer[] = [];
  const refusals: { method: string; url: string; answer: RouteAnswer }[] = [];
  const held = new Set<http.ServerResponse>();
  let issued = 0;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const method = request.method ?? '';
      const url = request.url ?? '';
      seen.push({ method, url, headers: request.headers, body: text === '' ? undefined : JSON.parse(text) });
      if (method === 'POST' && url === '/v1/clients') {
        issued += 1;
        const answer = attachAnswers.shift() ?? { kind: 'attached', clientId: `client-${issued}` };
        if (answer.kind === 'refused') {
          response.writeHead(answer.status, { 'content-type': 'application/json', ...(answer.retryAfter === undefined ? {} : { 'retry-after': answer.retryAfter }) }).end(errorText(answer.code));
          return;
        }
        response.writeHead(201, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        response.write(`event: client.attached\ndata: ${JSON.stringify({ clientId: answer.clientId })}\n\n`);
        held.add(response);
        response.on('close', () => held.delete(response));
        return;
      }
      if (url.startsWith('/v1/clients/') && (method === 'DELETE' || method === 'PATCH')) {
        response.writeHead(204).end();
        return;
      }
      const refusal = refusals.findIndex((entry) => entry.method === method && entry.url === url);
      if (refusal >= 0) {
        const [entry] = refusals.splice(refusal, 1);
        if (entry !== undefined) response.writeHead(entry.answer.status, { 'content-type': 'application/json' }).end(errorText(entry.answer.code));
        return;
      }
      response.writeHead(500, { 'content-type': 'application/json' }).end(errorText('fake_daemon_has_no_answer'));
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  registerCleanup(context, async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return {
    socketPath,
    seen,
    answerAttach: (...answers) => void attachAnswers.push(...answers),
    refuseNext: (method, url, answer) => void refusals.push({ method, url, answer }),
    dropStreams: () => {
      for (const response of held) response.destroy();
      held.clear();
    },
    heldStreams: () => held.size,
  };
};

export const runtimeClientOf = (context: TestContext, daemon: FakeDaemon): RuntimeClient => {
  const client = createRuntimeClient({
    personCapability: async () => FAKE_PERSON_CAPABILITY,
    resolveSocket: async () => daemon.socketPath,
    clock: { now: () => 0, sleep: async () => undefined },
    restoreConnection: async () => undefined,
  });
  registerCleanup(context, () => client.close());
  return client;
};

export const clientRequests = (daemon: FakeDaemon): SeenRequest[] => daemon.seen.filter((entry) => entry.url === '/v1/clients' || entry.url.startsWith('/v1/clients/'));

export const otherRequests = (daemon: FakeDaemon): SeenRequest[] => daemon.seen.filter((entry) => !(entry.url === '/v1/clients' || entry.url.startsWith('/v1/clients/')));

export const refusal = (status: number, code: string): RunApiError => new RunApiError('POST /v1/clients', status, errorText(code));

export const errno = (code: string): Error => Object.assign(new Error(code), { code });

export type ScriptedAttach =
  | { kind: 'attached'; clientId: string; then: 'hold' | 'end' | Error }
  | { kind: 'thrown'; error: Error };

export type ScriptedClient = { client: RuntimeClient; bodies: Record<string, unknown>[]; detaches: { clientId: string; reason: string }[]; moves: string[]; holding(): number };

export const scriptedClient = (script: ScriptedAttach[]): ScriptedClient => {
  const bodies: Record<string, unknown>[] = [];
  const detaches: { clientId: string; reason: string }[] = [];
  const moves: string[] = [];
  let holding = 0;
  const client = {
    attachClient: async function* (body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
      bodies.push(body);
      const next = script.shift();
      if (next === undefined) throw errno('ECONNREFUSED');
      if (next.kind === 'thrown') throw next.error;
      yield { type: 'client.attached', clientId: next.clientId };
      if (next.then === 'end') return;
      if (next.then instanceof Error) throw next.then;
      holding += 1;
      try {
        await new Promise<void>((resolve) => {
          if (options.signal?.aborted === true) resolve();
          options.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      } finally {
        holding -= 1;
      }
    },
    detachClient: async (clientId: string, reason: string) => void detaches.push({ clientId, reason }),
    announceClientMove: async (clientId: string) => void moves.push(clientId),
  } as unknown as RuntimeClient;
  return { client, bodies, detaches, moves, holding: () => holding };
};

export type ClientRecordBackend = FakeBackend & {
  attachClient(source: 'startup' | 'resume' | 'clear'): Promise<void>;
  detachClient(reason: 'prompt_input_exit' | 'resume'): Promise<void>;
  announceClientMove(): Promise<void>;
  adoptClient(clientId: string): Promise<void>;
};

export const withClientRecordMethods = (backend: FakeBackend, log: string[]): ClientRecordBackend => {
  const open = backend.openSession.bind(backend);
  const resume = backend.resumeSession.bind(backend);
  const resumeNewest = backend.continueSession.bind(backend);
  let current: string | undefined;
  const opened = (session: SessionView): SessionView => {
    current = session.id;
    log.push(`opened:${session.id}`);
    return session;
  };
  return Object.assign(backend, {
    openSession: async (...given: Parameters<TuiBackend['openSession']>) => opened(await open(...given)),
    resumeSession: async (...given: Parameters<TuiBackend['resumeSession']>) => opened(await resume(...given)),
    continueSession: async (...given: Parameters<TuiBackend['continueSession']>) => opened(await resumeNewest(...given)),
    attachClient: async (source: 'startup' | 'resume' | 'clear') => void log.push(`attach:${source}:${current ?? 'none'}`),
    detachClient: async (reason: 'prompt_input_exit' | 'resume') => void log.push(`detach:${reason}`),
    announceClientMove: async () => void log.push('moving'),
    adoptClient: async (clientId: string) => void log.push(`adopt:${clientId}:${current ?? 'none'}`),
  });
};

type StartExtra = Partial<Omit<AppProps, 'backend' | 'terminal' | 'onExit'>>;

export const startRecorded = (options: FakeBackendOptions = {}, extra: StartExtra = {}) => {
  const base = fakeBackend(options);
  const log: string[] = [];
  const backend = withClientRecordMethods(base, log);
  const terminal = fakeScreenTerminal({ ...WIDE_TEST_SCREEN });
  const outcomes: TuiOutcome[] = [];
  const exited = Promise.withResolvers<TuiOutcome>();
  const app = renderObservable(
    createElement(App, {
      backend,
      terminal,
      initialMode: undefined,
      now: Date.now,
      ...extra,
      timers: extra.timers ?? systemTiming,
      onExit: (outcome: TuiOutcome) => {
        log.push(`exit:${JSON.stringify(outcome)}`);
        outcomes.push(outcome);
        exited.resolve(outcome);
      },
    } as AppProps),
  );
  return { backend, app, terminal, outcomes, exited: exited.promise, log };
};
