import { declaredNamesOfServer } from '@momonga/config';
import type { McpServerEntry } from '@momonga/config';
import { inheritedEnvOf } from '@momonga/mcp';
import type { ClientsStore } from '@momonga/store';

export type ClientValuesOf = (clientId: string | null | undefined) => Readonly<Record<string, string>>;

export const clientValuesOf =
  (clients: Pick<ClientsStore, 'get'>): ClientValuesOf =>
  (clientId) => {
    if (clientId === null || clientId === undefined) return {};
    const record = clients.get(clientId);
    if (record === undefined || record.state === 'closed' || record.values === null) return {};
    return record.values;
  };

export const declaredValuesOf = (servers: readonly McpServerEntry[], values: Readonly<Record<string, string>>): Record<string, Record<string, string>> =>
  Object.fromEntries(
    servers.map((entry) => [
      entry.name,
      Object.fromEntries(
        declaredNamesOfServer(entry.config).flatMap((name) => {
          const value = values[name];
          return value === undefined ? [] : [[name, value]];
        }),
      ),
    ]),
  );

export type PoolKeyParts = { servers: readonly McpServerEntry[]; values: Record<string, Record<string, string>>; env: Record<string, string>; helperEnv?: Readonly<Record<string, string>> };

export const poolKeyPartsOf = (servers: readonly McpServerEntry[], values: Readonly<Record<string, string>>, env: Readonly<Record<string, string>>): PoolKeyParts => ({
  servers,
  values: declaredValuesOf(servers, values),
  env: inheritedEnvOf(env),
  ...(servers.some((entry) => 'url' in entry.config && entry.config.headersHelper !== undefined) ? { helperEnv: env } : {}),
});
