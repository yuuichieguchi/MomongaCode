import { CLIENT_ID_HEADER } from '@momonga/protocol';
import type { ClientsStore } from '@momonga/store';
import { clientRefused } from './errors.ts';

export type RouteScope = { kind: 'session'; sessionId: string } | { kind: 'folder' };

export const routeClientOf = (clients: Pick<ClientsStore, 'get'>, request: Request, scope: RouteScope): string | undefined => {
  const clientId = request.headers.get(CLIENT_ID_HEADER) ?? undefined;
  if (clientId === undefined || scope.kind === 'folder') return clientId;
  const record = clients.get(clientId);
  if (record !== undefined && record.sessionId !== scope.sessionId) throw clientRefused('client_unknown', clientId);
  return clientId;
};
