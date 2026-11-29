import type { AttachClientRequest, SessionEndReason } from '@momonga/protocol';
import type { ClientAttached, RuntimeClient } from '../src/client/runtime-client.ts';

export type ClientRecordMethods = Pick<RuntimeClient, 'attachClient' | 'detachClient' | 'announceClientMove'>;

export const heldClientRecord = (log: string[] = []): ClientRecordMethods => {
  let issued = 0;
  return {
    attachClient: async function* (body: AttachClientRequest, options: { signal?: AbortSignal } = {}): AsyncGenerator<ClientAttached> {
      issued += 1;
      const clientId = `client-${issued}`;
      log.push(`attach:${body.source}:${body.sessionId ?? 'none'}:${clientId}`);
      yield { type: 'client.attached', clientId };
      await new Promise<void>((resolve) => {
        if (options.signal?.aborted === true) resolve();
        options.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    },
    detachClient: async (clientId: string, reason: SessionEndReason) => void log.push(`detach:${clientId}:${reason}`),
    announceClientMove: async (clientId: string) => void log.push(`move:${clientId}`),
  };
};
