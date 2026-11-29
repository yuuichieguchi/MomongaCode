import type { Context } from 'hono';
import type { ConfigError } from '@momonga/config';
import { encodeSse } from '@momonga/foundation';
import { CLIENT_ATTACHED_EVENT } from '@momonga/protocol';
import type { AttachClientRequest, ClientAttachedFrame, ClientSource, DetachClientRequest, HooksSettings, MoveClientRequest, SessionEndReason } from '@momonga/protocol';
import { clientRequestAnswer, detachAnswer } from '@momonga/store';
import type { AttachClientInput, HostRowInput, RuntimeStore } from '@momonga/store';
import { clientRefused } from './errors.ts';
import { eventShellOf, hostRowsOf, reportUnreadAfterClose, rowsOfEnding, sessionEndRowsOf } from './host-rows.ts';
import type { ShellFolderOf } from './host-rows.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';
import type { Handler, RouteRegistrar } from './app.ts';
import type { StreamEnding } from './event-stream.ts';

export const CLIENTS_ROUTE_PREFIX = '/v1/clients';

const ANNOUNCING_SOURCES: readonly ClientSource[] = ['startup', 'resume', 'clear'];

const STREAM_ENDED_REASON: SessionEndReason = 'other';

const encoder = new TextEncoder();

export type ClientStreamOptions = { opening: Uint8Array; holderSignals: readonly AbortSignal[]; onHolderEnded(): void; onClosed(ending: StreamEnding): void };

export type ClientRouteDeps = {
  store: RuntimeStore;
  hooksOf(sessionId: string): Promise<HooksSettings>;
  shellFolderOf: ShellFolderOf;
  refuseNewWork(): void;
  maxBodyBytes: number;
  holderSignals: readonly AbortSignal[];
  heldStreamOf(context: Context, options: ClientStreamOptions): Response;
  onError(error: unknown): void;
};

const attachInputOf = (body: AttachClientRequest): AttachClientInput => ({
  ...(body.sessionId === undefined ? {} : { sessionId: body.sessionId }),
  kind: body.kind,
  source: body.source,
  follows: body.follows,
  values: body.values,
  pid: body.pid,
  startedAt: body.startedAt,
  ...(body.clientId === undefined ? {} : { clientId: body.clientId }),
  ...(body.replaces === undefined ? {} : { replaces: body.replaces }),
});

export const registerClientRoutes = (route: RouteRegistrar, deps: ClientRouteDeps): void => {
  const { store } = deps;

  const startRowsOf = async (input: AttachClientInput): Promise<HostRowInput[]> =>
    input.sessionId === undefined || !ANNOUNCING_SOURCES.includes(input.source) ? [] : hostRowsOf(await deps.hooksOf(input.sessionId), 'SessionStart', { source: input.source }, { runId: null, clientId: null, ...eventShellOf(store, deps.shellFolderOf, input.sessionId) });

  const replacedEndingOf = async (input: AttachClientInput): Promise<HostRowInput[] | ConfigError> => {
    if (input.replaces === undefined || (input.source !== 'resume' && input.source !== 'clear')) return [];
    const leaving = store.clients.get(input.replaces);
    return leaving === undefined || detachAnswer(leaving.state) === 'unchanged' ? [] : sessionEndRowsOf(deps, leaving.sessionId, leaving.clientId, input.source);
  };

  const streamEndedByClient = async (clientId: string): Promise<void> => {
    const record = store.clients.get(clientId);
    if (record === undefined) throw new Error(`the stream of client record ${clientId} ended, and no such record was issued`);
    if (record.state === 'closed') return;
    const ending = await sessionEndRowsOf(deps, record.sessionId, clientId, STREAM_ENDED_REASON);
    reportUnreadAfterClose(ending, store.clients.streamEnded(clientId, 'client', rowsOfEnding(ending)) === 'closed', deps.onError);
  };

  const holderEnded = (clientId: string): void => {
    try {
      store.clients.streamEnded(clientId, 'holder');
    } catch (error) {
      deps.onError(error);
    }
  };

  const heldStream = (context: Context, clientId: string): Response => {
    const frame: ClientAttachedFrame = { clientId };
    const response = deps.heldStreamOf(context, {
      opening: encoder.encode(encodeSse({ event: CLIENT_ATTACHED_EVENT, data: JSON.stringify(frame) })),
      holderSignals: deps.holderSignals,
      onHolderEnded: () => holderEnded(clientId),
      onClosed: (ending) => {
        if (ending.holderEnded) return;
        streamEndedByClient(clientId).catch(deps.onError);
      },
    });
    return new Response(response.body, { status: 201, headers: response.headers });
  };

  const attach: Handler = async (context) => {
    deps.refuseNewWork();
    const input = attachInputOf(validateBody<AttachClientRequest>('AttachClientRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes)));
    const rows = await startRowsOf(input);
    const replacedEnding = await replacedEndingOf(input);
    deps.refuseNewWork();
    const result = store.clients.attach(input, { rows, replacedRows: rowsOfEnding(replacedEnding) });
    if (result.kind === 'refused') throw clientRefused(result.code, input.clientId ?? '');
    reportUnreadAfterClose(replacedEnding, result.replacedClosed, deps.onError);
    return heldStream(context, result.record.clientId);
  };

  const detach: Handler = async (context) => {
    const clientId = context.req.param('id') ?? '';
    const { reason } = validateBody<DetachClientRequest>('DetachClientRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const record = store.clients.get(clientId);
    const ending = record === undefined || detachAnswer(record.state) === 'unchanged' ? [] : await sessionEndRowsOf(deps, record.sessionId, clientId, reason);
    reportUnreadAfterClose(ending, store.clients.detach(clientId, reason, rowsOfEnding(ending)).kind === 'closed', deps.onError);
    return new Response(null, { status: 204 });
  };

  const announceMove: Handler = async (context) => {
    const clientId = context.req.param('id') ?? '';
    validateBody<MoveClientRequest>('MoveClientRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const answer = clientRequestAnswer(store.clients.get(clientId)?.state);
    if (answer.kind === 'refused') throw clientRefused(answer.code, clientId);
    store.clients.announceMove(clientId);
    return new Response(null, { status: 204 });
  };

  route(CLIENTS_ROUTE_PREFIX, { POST: attach }, { person: ['POST'] });
  route(`${CLIENTS_ROUTE_PREFIX}/:id`, { DELETE: detach, PATCH: announceMove }, { person: ['DELETE', 'PATCH'] });
};
