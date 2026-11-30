import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { BUSY_WAIT_LIMIT_MS, settledOrAborted, createUdsClient, fixedSocket, nodeFileSystem, nodeFileSystemSync, systemRandom } from '@momonga/foundation';
import type { GenerationRole } from '@momonga/foundation';
import type { HooksSettings } from '@momonga/protocol';
import { openRuntimeStore } from '@momonga/store';
import type { RuntimeStore, Session } from '@momonga/store';
import { createFakeClock, createFakeTimers, testKernelLock } from '@momonga/testkit';
import type { FakeClock, FakeTimers } from '@momonga/testkit';
import { mutableRole } from '../shared/mutable-role.ts';
import { TOOL_ENVIRONMENT, fakeRunner, shellFolderOfSession } from './hook-host-fixtures.ts';
import { journalReaderPreparer } from '../worker/harness.ts';
import { UNASKED_COMMANDS } from '../../../store/test/support/unasked.ts';
import {
  LEASE_MS,
  PERSON_CAPABILITY_TEST_HEADER,
  START_MS,
  createFakePorts,
  createNotifier,
  launchService,
  makeLayout,
  onCleanup,
  parseSse,
  personCapabilityFileOf,
  pollFor,
  sendJson,
  serviceOptions,
} from './helpers.ts';
import type { JsonResponse, RequestInit, SseFrame } from './helpers.ts';

export const CLIENT_ID_HEADER = 'momonga-client-id';
export const CLIENTS_PATH = '/v1/clients';
export const CLIENT_ATTACHED_EVENT = 'client.attached';
export const READY_BOUND_MS = 120_000;
export const SWEEP_MS = 1_000;
export const KEEP_ALIVE_MS = 15_000;
export const NEVER_ISSUED = '0190f000-0000-7000-8000-000000000000';
export const CLIENT_STARTED_AT = '2026-11-28T11:34:59.845Z';

export type AttachBody = {
  sessionId?: string;
  kind: 'tui' | 'print' | 'acp' | 'command';
  source: 'startup' | 'resume' | 'clear' | 'reconnect' | 'command';
  follows: boolean;
  values: Record<string, string>;
  pid: number;
  startedAt: string;
  clientId?: string;
  replaces?: string;
};

export const attachBody = (sessionId: string | undefined, overrides: Partial<AttachBody> = {}): AttachBody => ({
  ...(sessionId === undefined ? {} : { sessionId }),
  kind: 'tui',
  source: 'startup',
  follows: true,
  values: { SURFACE_ID: 'surface-1' },
  pid: 4242,
  startedAt: CLIENT_STARTED_AT,
  ...overrides,
});

export type ClientStream = {
  status: number;
  json: any;
  frames: SseFrame[];
  ended: Promise<void>;
  isEnded(): boolean;
  nextFrame(): Promise<SseFrame>;
  close(): void;
};

export type ClientsEnvOptions = {
  generation?: number;
  dbPath?: string;
  clock?: FakeClock;
  role?: GenerationRole;
  hooks?: HooksSettings;
  goneGenerations?: readonly number[];
  notLiveGenerations?: readonly number[];
  lifetime?: AbortSignal;
  held?: readonly ('generations' | 'reap')[];
  generationsFailure?: Error;
  reapFailure?: Error;
  endOnStop?: boolean;
  shellFolderOf?: (sessionId: string) => string;
  sweepIntervalMs?: number;
};

export const startClientsService = async (options: ClientsEnvOptions = {}) => {
  const layout = makeLayout();
  const dbPath = options.dbPath ?? layout.dbPath;
  const clock = options.clock ?? createFakeClock(START_MS);
  const timers: FakeTimers = createFakeTimers(clock);
  const notifier = createNotifier();
  const store: RuntimeStore = openRuntimeStore({
    busyTimeoutMs: BUSY_WAIT_LIMIT_MS,
    lock: testKernelLock(),
    fileSystem: nodeFileSystem,
    fileSystemSync: nodeFileSystemSync,
    random: systemRandom,
    unaskedCommands: UNASKED_COMMANDS,
    path: dbPath,
    home: path.dirname(dbPath),
    clock,
    leaseMs: LEASE_MS,
    maxAttempts: 5,
    maxTotalAttempts: 50,
    preparer: journalReaderPreparer(dbPath),
    generation: options.generation ?? 1,
    onCommit: (touched: { runId?: string; sessionId: string }[]) => notifier.onCommit(touched),
  } as Parameters<typeof openRuntimeStore>[0]);
  onCleanup(() => store.close());
  const ports = createFakePorts();
  const errors: unknown[] = [];
  const role = mutableRole(options.role ?? 'serving');
  const hooks: { value: HooksSettings } = { value: options.hooks ?? {} };
  const hooksFailures = new Map<string, Error>();
  const hooksHeld = new Set<string>();
  const hooksWaiting: string[] = [];
  const gone = new Set<number>(options.goneGenerations ?? []);
  const hostLog: string[] = [];
  const runner = fakeRunner(hostLog, options.endOnStop === undefined ? {} : { endOnStop: options.endOnStop });
  const reaped: number[] = [];
  const notLive: number[] = [...(options.notLiveGenerations ?? [])];
  const lifetime = options.lifetime ?? new AbortController().signal;
  const held = new Set(options.held ?? []);
  const waiting: string[] = [];
  const heldOnLifetime = <T>(name: string): Promise<T> => {
    waiting.push(name);
    return settledOrAborted(new Promise<T>(() => {}), lifetime);
  };
  const service = await launchService({
    ...serviceOptions({ store, clock, home: layout.home, socketPath: layout.socketPath, ports, notifier, errors }, { timers, role: role.port, keepAliveMs: KEEP_ALIVE_MS, sweepIntervalMs: options.sweepIntervalMs ?? SWEEP_MS }),
    hooks: async (session: Session) => {
      const failure = hooksFailures.get(session.id);
      if (failure !== undefined) throw failure;
      if (hooksHeld.has(session.id)) {
        hooksWaiting.push(session.id);
        return settledOrAborted(new Promise<HooksSettings>(() => {}), lifetime);
      }
      return hooks.value;
    },
    lifetime,
    clientReadyBoundMs: READY_BOUND_MS,
    generationIsLive: async (generation: number) => !gone.has(generation),
    hookCommands: {
      toolEnvironmentOf: async () => TOOL_ENVIRONMENT,
      shellFolderOf: options.shellFolderOf ?? shellFolderOfSession(store),
      runCommand: runner.runCommand,
      notLiveGenerations: async (): Promise<readonly number[]> => {
        if (options.generationsFailure !== undefined) throw options.generationsFailure;
        if (held.has('generations')) return heldOnLifetime('generations');
        return notLive;
      },
      reapGeneration: async (generation: number): Promise<void> => {
        if (options.reapFailure !== undefined) throw options.reapFailure;
        if (held.has('reap')) return heldOnLifetime(`reap ${generation}`);
        reaped.push(generation);
      },
    },
  });
  let closed = false;
  const closeService = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await service.close();
  };
  onCleanup(closeService);
  const client = createUdsClient(fixedSocket(layout.socketPath), { connectTimeoutMs: 0 });
  onCleanup(() => client.close());
  const person = (): Record<string, string> => ({ [PERSON_CAPABILITY_TEST_HEADER]: fs.readFileSync(personCapabilityFileOf(layout.home), 'utf8') });

  const http = (method: string, target: string, init: RequestInit = {}): Promise<JsonResponse> => sendJson(client, method, target, { ...init, headers: { ...(init.person === false ? {} : person()), ...init.headers } });

  const as = (clientId: string): Record<string, string> => ({ [CLIENT_ID_HEADER]: clientId });

  const createSession = async (): Promise<any> => {
    const response = await http('POST', '/v1/sessions', { body: { cwd: layout.project, env: { PATH: '/usr/bin:/bin', LANG: 'C' } } });
    if (response.status !== 201) throw new Error(`session creation failed with ${response.status}: ${response.text}`);
    return response.json.session;
  };

  const openClient = async (body: AttachBody, init: { person?: boolean } = {}): Promise<ClientStream> => {
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const response = await client.request({
      method: 'POST',
      path: CLIENTS_PATH,
      headers: { ...(init.person === false ? {} : person()), accept: 'text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const frames: SseFrame[] = [];
    const queue: SseFrame[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    if (response.status !== 201) {
      const text = await response.text();
      const json = text !== '' && /json/.test(response.headers['content-type'] ?? '') ? JSON.parse(text) : undefined;
      return { status: response.status, json, frames, ended: Promise.resolve(), isEnded: () => true, nextFrame: async () => Promise.reject(new Error('no stream')), close: () => controller.abort() };
    }
    const done = (async () => {
      try {
        for await (const frame of parseSse(response.body)) {
          frames.push(frame);
          queue.push(frame);
          wake?.();
        }
      } catch {
        return;
      } finally {
        ended = true;
        wake?.();
      }
    })();
    const nextFrame = async (): Promise<SseFrame> => {
      for (;;) {
        const frame = queue.shift();
        if (frame !== undefined) return frame;
        if (ended) throw new Error('the client stream ended');
        await new Promise<void>((resolve) => (wake = resolve));
      }
    };
    return { status: response.status, json: undefined, frames, ended: done, isEnded: () => ended, nextFrame, close: () => controller.abort() };
  };

  const attached = async (body: AttachBody): Promise<{ clientId: string; stream: ClientStream }> => {
    const stream = await openClient(body);
    expect(stream.status).toBe(201);
    const first = await stream.nextFrame();
    expect(first.event).toBe(CLIENT_ATTACHED_EVENT);
    const data = JSON.parse(first.data ?? '{}') as { clientId: string };
    return { clientId: data.clientId, stream };
  };

  const detach = (clientId: string, reason: string): Promise<JsonResponse> => http('DELETE', `${CLIENTS_PATH}/${clientId}`, { body: { reason } });

  const announceMove = (clientId: string): Promise<JsonResponse> => http('PATCH', `${CLIENTS_PATH}/${clientId}`, { body: { moving: true } });

  const stateOf = (clientId: string): string | undefined => store.clients.get(clientId)?.state;

  const rowsOf = (sessionId: string, event: string) => store.hookHost.rowsOf(sessionId).filter((row) => row.event === event);

  const sweep = async (ms: number): Promise<void> => {
    await timers.advanceAsync(ms);
  };

  const waitForState = (clientId: string, state: string, description: string): Promise<void> => pollFor(() => stateOf(clientId) === state, 5000, description);

  return { runner, reaped, notLive, layout, dbPath, clock, timers, notifier, store, ports, errors, role, hooks, hooksFailures, hooksHeld, hooksWaiting, waiting, gone, service, client, closeService, http, as, createSession, openClient, attached, detach, announceMove, stateOf, rowsOf, sweep, waitForState };
};

export type ClientsEnv = Awaited<ReturnType<typeof startClientsService>>;

export const expectAccepted = (response: JsonResponse): void => {
  expect({ status: response.status, success: response.status >= 200 && response.status < 300 }).toMatchObject({ success: true });
};
