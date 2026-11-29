import type { HooksSettings } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import { eventShellOf, hostRowsOf } from './host-rows.ts';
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

class SettingsNotRead extends Error {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(`the hook settings of session ${sessionId} were not read before the sweep`);
    this.sessionId = sessionId;
  }
}

export const closeExpiredClients = async (options: Pick<ClientSweeperOptions, 'store' | 'clientReadyBoundMs' | 'hooksOf' | 'shellFolderOf'>): Promise<string[]> => {
  const settings = new Map<string, HooksSettings>();
  for (;;) {
    try {
      return options.store.clients.closeExpired(options.clientReadyBoundMs, (record) => {
        if (record.sessionId === null) return [];
        const hooks = settings.get(record.sessionId);
        if (hooks === undefined) throw new SettingsNotRead(record.sessionId);
        return hostRowsOf(hooks, 'SessionEnd', { reason: 'other' }, { runId: null, clientId: record.clientId, ...eventShellOf(options.store, options.shellFolderOf, record.sessionId) });
      });
    } catch (error) {
      if (!(error instanceof SettingsNotRead)) throw error;
      settings.set(error.sessionId, await options.hooksOf(error.sessionId));
    }
  }
};

export const startClientSweeper = (options: ClientSweeperOptions): { close(): Promise<void> } => {
  const { timers, intervalMs, onError } = options;
  let closed = false;
  let handle: unknown;
  let current: Promise<void> = Promise.resolve();

  const sweepOnce = async (): Promise<void> => {
    try {
      await closeExpiredClients(options);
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
