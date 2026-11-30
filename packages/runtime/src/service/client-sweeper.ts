import type { HooksSettings } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { reportUnreadAfterClose, rowsOfEnding, sessionEndRowsOf } from './host-rows.ts';
import type { ShellFolderOf } from './host-rows.ts';
import type { ServiceTimers } from './timers.ts';

export type ClientSweeperOptions = {
  store: Pick<RuntimeStore, 'clients' | 'getSession'>;
  timers: ServiceTimers;
  intervalMs: number;
  clientReadyBoundMs: number;
  hooksOf(sessionId: string): Promise<HooksSettings>;
  shellFolderOf: ShellFolderOf;
  hookWork(): Promise<void>;
  onError: (error: unknown) => void;
};

export const closeExpiredClients = async (options: Pick<ClientSweeperOptions, 'store' | 'clientReadyBoundMs' | 'hooksOf' | 'shellFolderOf' | 'onError'>): Promise<string[]> => {
  const closed: string[] = [];
  for (const record of options.store.clients.expired(options.clientReadyBoundMs)) {
    try {
      const ending = await sessionEndRowsOf(options, record.sessionId, record.clientId, 'other');
      const closedNow = options.store.clients.closeExpiredOne(record.clientId, options.clientReadyBoundMs, rowsOfEnding(ending));
      reportUnreadAfterClose(ending, closedNow, options.onError);
      if (closedNow) closed.push(record.clientId);
    } catch (error) {
      options.onError(error);
    }
  }
  return closed;
};

export const startClientSweeper = (options: ClientSweeperOptions): { close(): Promise<void> } => {
  const { timers, intervalMs, onError } = options;
  let closed = false;
  let handle: unknown;
  let current: Promise<void> = Promise.resolve();

  const sweepOnce = async (): Promise<void> => {
    try {
      await closeExpiredClients(options);
    } catch (error) {
      onError(error);
    }
    try {
      await options.hookWork();
    } catch (error) {
      onError(error);
    }
  };

  const arm = (): void => {
    handle = timers.setTimeout(() => {
      current = sweepOnce().then(() => {
        if (!closed) arm();
      });
    }, intervalMs);
  };

  arm();
  return {
    close: async () => {
      closed = true;
      timers.clearTimeout(handle);
      await current;
    },
  };
};
