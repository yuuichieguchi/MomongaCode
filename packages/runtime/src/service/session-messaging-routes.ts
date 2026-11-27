import { PEER_MESSAGE_STATES } from '@momonga/protocol';
import type { PeerMessageState, ResolvePeerMessageRequest, SendSessionMessageRequest } from '@momonga/protocol';
import type { Handler, RouteRegistrar } from './app.ts';
import { invalidRequest } from './errors.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';
import type { SessionMessagingService } from './session-messaging.ts';

export type SessionMessagingRoutesDeps = {
  service: SessionMessagingService;
  maxBodyBytes: number;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const parseBooleanQuery = (value: string | undefined): boolean => value === '1' || value === 'true';

const parsePeerMessageState = (value: string | undefined): PeerMessageState | undefined => {
  if (value === undefined || value === '') return undefined;
  const matched = PEER_MESSAGE_STATES.find((state) => state === value);
  if (matched === undefined) {
    throw invalidRequest(`state must be one of ${PEER_MESSAGE_STATES.join(', ')}, got ${JSON.stringify(value)}`, 'state');
  }
  return matched;
};

export const registerSessionMessagingRoutes = (route: RouteRegistrar, deps: SessionMessagingRoutesDeps): void => {
  const { service } = deps;

  const listActive: Handler = async (context) => {
    const callerSessionId = context.req.query('callerSessionId');
    const includeSelf = parseBooleanQuery(context.req.query('includeSelf'));
    const sessions = await service.listActive({
      ...(callerSessionId === undefined || callerSessionId === '' ? {} : { callerSessionId }),
      includeSelf,
      signal: context.req.raw.signal,
    });
    return json({ sessions });
  };

  const sendMessage: Handler = async (context) => {
    const body = validateBody<SendSessionMessageRequest>('SendSessionMessageRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const result = await service.send({
      to: body.to,
      text: body.text,
      ...(body.delivery === undefined ? {} : { delivery: body.delivery }),
      ...(body.fromSessionId === undefined ? {} : { fromSessionId: body.fromSessionId }),
      byPerson: true,
      signal: context.req.raw.signal,
    });
    return json(result);
  };

  const listMessages: Handler = (context) => {
    const sessionId = context.req.param('id') ?? '';
    const state = parsePeerMessageState(context.req.query('state'));
    return json({ messages: service.listMessages(sessionId, state) });
  };

  const resolveMessage: Handler = async (context) => {
    const sessionId = context.req.param('id') ?? '';
    const messageId = context.req.param('messageId') ?? '';
    const body = validateBody<ResolvePeerMessageRequest>('ResolvePeerMessageRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const resolved = await service.resolveMessage(sessionId, messageId, body.decision, context.req.raw.signal);
    return json(resolved);
  };

  // Static /v1/sessions/active and /v1/sessions/messages must precede /v1/sessions/:id in Hono.
  route('/v1/sessions/active', { GET: listActive });
  route('/v1/sessions/messages', { POST: sendMessage }, { person: ['POST'] });
  route('/v1/sessions/:id/messages', { GET: listMessages });
  route('/v1/sessions/:id/messages/:messageId/resolve', { POST: resolveMessage }, { person: ['POST'] });
};
