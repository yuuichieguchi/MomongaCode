import type { AttachClientRequest, ClientKind, ClientSource, SessionEndReason } from '@momonga/protocol';
import { DaemonMoved, RunApiError, CLIENT_REFUSAL_CODES } from './runtime-client.ts';
import type { RuntimeClient } from './runtime-client.ts';
import type { ClientReport } from './client-report.ts';
import { createReconnector, isTransientStreamError } from '../run/follow.ts';
import type { CliClock } from '../ports.ts';

export type ClientRecordOptions = {
  client: RuntimeClient;
  kind: ClientKind;
  follows: boolean;
  report: () => ClientReport;
  clock: CliClock;
  random: () => number;
  reconnectBoundMs: number;
  restoreConnection(signal: AbortSignal | undefined): Promise<void>;
  signal: AbortSignal;
};

export type ClientRecord = {
  open(target: { sessionId?: string; source: 'startup' | 'resume' | 'clear' | 'command' }): Promise<string | undefined>;
  adopt(target: { sessionId: string; clientId: string }): Promise<string | undefined>;
  detach(reason: SessionEndReason): Promise<void>;
  announceMove(): Promise<void>;
  ready(): Promise<string | undefined>;
  readonly clientId: string | undefined;
};

export class ClientStreamLost extends Error {
  constructor(boundMs: number, cause: unknown) {
    super(`lost the stream of the client record and could not reconnect within ${boundMs} ms`, { cause });
    this.name = 'ClientStreamLost';
  }
}

export class AttachEndedEarly extends Error {
  constructor() {
    super('the stream of the client record ended before it named the record');
    this.name = 'AttachEndedEarly';
  }
}

type Stream = { clientId: string; ended: Promise<void> };

type Held = { clientId: string; ended: Promise<void>; life: AbortController };

const refusalCodeOf = (error: unknown): string | undefined => (error instanceof RunApiError ? error.code : undefined);

export const createClientRecord = (options: ClientRecordOptions): ClientRecord => {
  const { client, kind, follows } = options;
  let sessionId: string | undefined;
  let held: Held | undefined;
  let lost = false;
  let pending: Promise<unknown> = Promise.resolve();
  let ended = false;

  const bodyOf = (source: ClientSource, extra: Partial<AttachClientRequest> = {}): AttachClientRequest => ({
    ...(sessionId === undefined ? {} : { sessionId }),
    kind,
    source,
    follows,
    ...options.report(),
    ...extra,
  });

  const attach = async (body: AttachClientRequest, life: AbortSignal): Promise<Stream> => {
    const stream = client.attachClient(body, { signal: AbortSignal.any([options.signal, life]) });
    const first = await stream.next();
    if (first.done === true) throw new AttachEndedEarly();
    const streamEnded = (async (): Promise<void> => {
      for (;;) if ((await stream.next()).done === true) return;
    })();
    return { clientId: first.value.clientId, ended: streamEnded };
  };

  const freshSource = (): ClientSource => (kind === 'command' ? 'command' : 'resume');

  const reattach = async (clientId: string, life: AbortSignal): Promise<Stream> => {
    try {
      return await attach(bodyOf('reconnect', { clientId }), life);
    } catch (error) {
      if (!CLIENT_REFUSAL_CODES.has(refusalCodeOf(error))) throw error;
      return attach(bodyOf(freshSource()), life);
    }
  };

  const serialized = <T>(work: () => Promise<T>): Promise<T | undefined> => {
    const run = pending.then(
      () => (ended ? undefined : work()),
      () => (ended ? undefined : work()),
    );
    pending = run;
    return run;
  };

  const follow = (current: Held): void => {
    const signal = AbortSignal.any([options.signal, current.life.signal]);
    void (async (): Promise<void> => {
      const reconnector = createReconnector({
        clock: options.clock,
        random: options.random,
        reconnectBoundMs: options.reconnectBoundMs,
        boundExceeded: (boundMs, cause) => new ClientStreamLost(boundMs, cause),
        restoreConnection: options.restoreConnection,
        signal,
      });
      let ending: Promise<void> = current.ended;
      const stopped = (): boolean => signal.aborted || held !== current;
      for (;;) {
        let failure: unknown;
        let moved = false;
        try {
          await ending;
        } catch (error) {
          if (stopped()) return;
          if (error instanceof DaemonMoved) moved = true;
          else if (isTransientStreamError(error) || error instanceof AttachEndedEarly || refusalCodeOf(error) === 'client_attached') failure = error;
          else throw error;
        }
        if (stopped()) return;
        if (moved) await options.restoreConnection(signal);
        else {
          try {
            await reconnector.reconnect(failure);
          } catch (error) {
            if (error instanceof ClientStreamLost) {
              lost = true;
              return;
            }
            throw error;
          }
        }
        if (stopped()) return;
        try {
          const next = await serialized(() => reattach(current.clientId, current.life.signal));
          if (next === undefined) return;
          reconnector.delivered();
          current.clientId = next.clientId;
          ending = next.ended;
        } catch (error) {
          ending = Promise.reject(error);
        }
      }
    })().catch(() => {
      if (held === current) lost = true;
    });
  };

  const take = (life: AbortController, next: Stream): string => {
    const previous = held;
    held = { clientId: next.clientId, ended: next.ended, life };
    lost = false;
    previous?.life.abort();
    follow(held);
    return next.clientId;
  };

  const attachedAnew = async (attaching: (life: AbortSignal) => Promise<Stream>): Promise<string> => {
    const life = new AbortController();
    return take(life, await attaching(life.signal));
  };

  const undeliveredDetachClosesByStreamEnd = (): void => undefined;

  const undeliveredMoveIgnored = (): void => undefined;

  const restored = async (): Promise<string | undefined> => {
    const current = held;
    if (current === undefined || !lost) return current?.clientId;
    return attachedAnew((life) => reattach(current.clientId, life));
  };

  const record: ClientRecord = {
    open: (target) =>
      serialized(() => {
        const replaces = held?.clientId;
        sessionId = target.sessionId;
        return attachedAnew((life) => attach(bodyOf(target.source, replaces === undefined ? {} : { replaces }), life));
      }),
    adopt: (target) =>
      serialized(() => {
        sessionId = target.sessionId;
        return attachedAnew((life) => reattach(target.clientId, life));
      }),
    detach: (reason) =>
      serialized(async () => {
        ended = true;
        const current = held;
        if (current === undefined) return;
        held = undefined;
        await client.detachClient(current.clientId, reason).then(undefined, undeliveredDetachClosesByStreamEnd);
        current.life.abort();
      }),
    announceMove: async () => {
      if (held !== undefined) await client.announceClientMove(held.clientId).then(undefined, undeliveredMoveIgnored);
    },
    ready: () => serialized(restored),
    get clientId() {
      return held?.clientId;
    },
  };

  client.clientRecord = {
    ready: () => record.ready(),
    renew: () => serialized(() => attachedAnew((life) => attach(bodyOf(freshSource()), life))),
  };
  return record;
};
