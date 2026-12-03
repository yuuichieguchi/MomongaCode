import { declaredEnvNamesOf, loadUserSettings } from '@momonga/config';
import type { ClientKind } from '@momonga/protocol';
import type { CliPorts } from '../ports.ts';
import { clientReportOf } from './client-report.ts';
import type { ClientReport } from './client-report.ts';
import { createClientRecord } from './client-record.ts';
import type { ClientRecord } from './client-record.ts';
import type { RuntimeClient } from './runtime-client.ts';

export type OwnRecordPlace = {
  readonly client: RuntimeClient;
  readonly kind: ClientKind;
  readonly follows: boolean;
  readonly reconnectBoundMs: number;
  restoreConnection(signal: AbortSignal | undefined): Promise<void>;
  readonly signal: AbortSignal;
};

export const ownReportOf = async (ports: Pick<CliPorts, 'env' | 'process' | 'planProfiles'>, home: string, signal: AbortSignal): Promise<() => ClientReport> => {
  const { settings } = await loadUserSettings({ env: ports.env, home, signal, planProfiles: ports.planProfiles, sections: { hooks: true, mcpServers: true } });
  const declaredNames = [...declaredEnvNamesOf({ layer: { settings } })];
  return () => clientReportOf({ declaredNames, env: ports.env, pid: ports.process.pid, timeOrigin: performance.timeOrigin });
};

export const ownClientRecord = async (ports: Pick<CliPorts, 'env' | 'process' | 'clock' | 'random' | 'planProfiles'>, home: string, place: OwnRecordPlace): Promise<ClientRecord> =>
  createClientRecord({
    client: place.client,
    kind: place.kind,
    follows: place.follows,
    report: await ownReportOf(ports, home, place.signal),
    clock: ports.clock,
    random: ports.random,
    reconnectBoundMs: place.reconnectBoundMs,
    restoreConnection: place.restoreConnection,
    signal: place.signal,
  });
