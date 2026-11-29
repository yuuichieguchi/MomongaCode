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

type Held = { clientId: string; ended: Promise<void>; stop: AbortController };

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

  const attach = async (body: AttachClientRequest): Promise<Held> => {
    const stop = new AbortController();
    const stream = client.attachClient(body, { signal: AbortSignal.any([options.signal, stop.signal]) });
    const first = await stream.next();
    if (first.done === true) throw new AttachEndedEarly();
    const ended = (async (): Promise<void> => {
      for (;;) if ((await stream.next()).done === true) return;
    })();
    return { clientId: first.value.clientId, ended, stop };
  };

  const freshSource = (): ClientSource => (kind === 'command' ? 'command' : 'resume');

  const reattach = async (clientId: string): Promise<Held> => {
    try {
      return await attach(bodyOf('reconnect', { clientId }));
    } catch (error) {
      if (!CLIENT_REFUSAL_CODES.has(refusalCodeOf(error))) throw error;
      return attach(bodyOf(freshSource()));
    }
  };

  const follow = (current: Held): void => {
    void (async (): Promise<void> => {
      const reconnector = createReconnector({
        clock: options.clock,
        random: options.random,
        reconnectBoundMs: options.reconnectBoundMs,
        boundExceeded: (boundMs, cause) => new ClientStreamLost(boundMs, cause),
        restoreConnection: options.restoreConnection,
        signal: current.stop.signal,
      });
      let ending: Promise<void> = current.ended;
      const stopped = (): boolean => current.stop.signal.aborted || options.signal.aborted || held !== current;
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
        if (moved) await options.restoreConnection(current.stop.signal);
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
          const next = await reattach(current.clientId);
          reconnector.delivered();
          if (stopped()) {
            next.stop.abort();
            return;
          }
          if (next.clientId !== current.clientId) {
            current.stop.abort();
            held = next;
            follow(next);
            return;
          }
          current.stop = next.stop;
          ending = next.ended;
        } catch (error) {
          ending = Promise.reject(error);
        }
      }
    })().catch(() => {
      if (held === current) lost = true;
    });
  };

  const take = (next: Held): string => {
    const previous = held;
    held = next;
    lost = false;
    previous?.stop.abort();
    follow(next);
    return next.clientId;
  };

  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const run = pending.then(work, work);
    pending = run;
    return run;
  };

  const undeliveredDetachClosesByStreamEnd = (): void => undefined;

  const restored = async (): Promise<string | undefined> => {
    const current = held;
    if (current === undefined || !lost) return current?.clientId;
    return take(await reattach(current.clientId));
  };

  const whileHeld = (work: () => Promise<string>): Promise<string | undefined> => (ended ? Promise.resolve(undefined) : serialized(work));

  const record: ClientRecord = {
    open: (target) =>
      whileHeld(async () => {
        const replaces = held?.clientId;
        sessionId = target.sessionId;
        return take(await attach(bodyOf(target.source, replaces === undefined ? {} : { replaces })));
      }),
    adopt: (target) =>
      whileHeld(async () => {
        sessionId = target.sessionId;
        return take(await reattach(target.clientId));
      }),
    detach: (reason) => {
      ended = true;
      return serialized(async () => {
        const current = held;
        if (current === undefined) return;
        held = undefined;
        await client.detachClient(current.clientId, reason).then(undefined, undeliveredDetachClosesByStreamEnd);
        current.stop.abort();
      });
    },
    announceMove: async () => {
      if (held !== undefined) await client.announceClientMove(held.clientId);
    },
    ready: () => serialized(restored),
    get clientId() {
      return held?.clientId;
    },
  };

  client.clientRecord = {
    ready: () => record.ready(),
    renew: () => serialized(async () => take(await attach(bodyOf(freshSource())))),
  };
  return record;
};
