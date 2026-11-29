import type { ClientRecord } from '../client/client-record.ts';
import type { RuntimeClient } from '../client/runtime-client.ts';
import type { AcpClientRecords } from './agent.ts';

export type HeldRecord = { record: ClientRecord; client: RuntimeClient };

export const createAcpClientRecords = (recordOf: () => Promise<HeldRecord>): AcpClientRecords & { announceMoveAll(): Promise<void> } => {
  const records = new Map<string, Promise<HeldRecord>>();
  const heldFor = (sessionId: string): Promise<HeldRecord> => {
    const known = records.get(sessionId);
    if (known !== undefined) return known;
    const created = recordOf();
    records.set(sessionId, created);
    return created;
  };
  const settledNow = new Map<string, HeldRecord>();
  const taken = async (sessionId: string): Promise<HeldRecord> => {
    const held = await heldFor(sessionId);
    settledNow.set(sessionId, held);
    return held;
  };
  return {
    attach: async ({ sessionId, source }) => {
      const held = await taken(sessionId);
      await held.record.open({ sessionId, source });
      return held.client;
    },
    adopt: async ({ sessionId, clientId }) => {
      const held = await taken(sessionId);
      if (clientId === undefined) await held.record.open({ sessionId, source: 'resume' });
      else await held.record.adopt({ sessionId, clientId });
      return held.client;
    },
    detach: async (sessionId, reason) => {
      const held = records.get(sessionId);
      if (held === undefined) return;
      records.delete(sessionId);
      settledNow.delete(sessionId);
      await (await held).record.detach(reason);
    },
    detachAll: async (reason) => {
      const held = [...records.values()];
      records.clear();
      settledNow.clear();
      await Promise.all(held.map(async (each) => (await each).record.detach(reason)));
    },
    announceMoveAll: async () => {
      await Promise.all([...records.values()].map(async (each) => (await each).record.announceMove()));
    },
    clientIdOf: (sessionId) => {
      const clientId = settledNow.get(sessionId)?.record.clientId;
      if (clientId === undefined) throw new Error(`session ${sessionId} holds no client record`);
      return clientId;
    },
  };
};
