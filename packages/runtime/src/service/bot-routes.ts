import { isBotInboxResolveDecision } from '@momonga/protocol';
import type {
  BotCreateRequest,
  BotHandoffRequest,
  BotRoutineCreateRequest,
  BotRoutineUpdateRequest,
  BotTriggerRequest,
  BotUpdateRequest,
} from '@momonga/protocol';
import type { Handler, RouteRegistrar } from './app.ts';
import type { BotService } from './bot-service.ts';
import { invalidRequest, notFound } from './errors.ts';
import { JSON_MEDIA_TYPES, readJson } from './request.ts';

export type BotRoutesDeps = {
  readonly bots: BotService;
  readonly maxBodyBytes: number;
  readonly closeSignal: AbortSignal;
  readonly refuseWhileRetiring: () => void;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const asRecord = (value: unknown, message = 'request body must be a JSON object'): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidRequest(message);
  }
  return value as Record<string, unknown>;
};

const bearerOf = (request: Request): string | undefined => {
  const header = request.headers.get('authorization');
  if (header === null) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim();
};

export const registerBotRoutes = (route: RouteRegistrar, deps: BotRoutesDeps): void => {
  const { bots, maxBodyBytes, closeSignal, refuseWhileRetiring } = deps;

  const getStatus: Handler = async () => json(bots.snapshot());

  const listBots: Handler = async () => json({ bots: bots.listBots() });

  const createBot: Handler = async (context) => {
    refuseWhileRetiring();
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as BotCreateRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.createBot(body, signal), 201);
  };

  const getBot: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const bot = bots.getBot(id);
    if (bot === undefined) throw notFound(`no bot found with id or name "${id}"`);
    const memory = await bots.getBotMemory(bot.id);
    return json({ bot, memory });
  };

  const updateBot: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as BotUpdateRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.updateBot(id, body, signal));
  };

  const deleteBot: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    await bots.deleteBot(id, signal);
    return json({ ok: true });
  };

  const triggerBot: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as BotTriggerRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const res = await bots.triggerBot(id, body, signal);
    return json(res, res.dryRun ? 200 : res.accepted ? 202 : 200);
  };

  const createRoutine: Handler = async (context) => {
    refuseWhileRetiring();
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as BotRoutineCreateRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const res = await bots.createRoutine(body, signal);
    return json(res, res.dryRun ? 200 : 201);
  };

  const updateRoutine: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as BotRoutineUpdateRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.updateRoutine(id, body, signal));
  };

  const deleteRoutine: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    await bots.deleteRoutine(id, signal);
    return json({ ok: true });
  };

  const pauseAll: Handler = async (context) => {
    refuseWhileRetiring();
    let reason: string | undefined;
    try {
      const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes));
      if (typeof body['reason'] === 'string') reason = body['reason'];
    } catch {
      // Allow empty POST body.
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.pauseAll(reason, signal));
  };

  const resumeAll: Handler = async (context) => {
    refuseWhileRetiring();
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.resumeAll(signal));
  };

  const handoff: Handler = async (context) => {
    refuseWhileRetiring();
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as BotHandoffRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const res = await bots.handoff(body, signal);
    return json(res, res.dryRun ? 200 : res.accepted ? 202 : 200);
  };

  const webhook: Handler = async (context) => {
    refuseWhileRetiring();
    const slug = context.req.param('slug') ?? '';
    let payload: unknown;
    try {
      payload = await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes);
    } catch {
      payload = undefined;
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const res = await bots.triggerWebhook(slug, bearerOf(context.req.raw), payload, signal);
    return json(res, res.status);
  };

  const listInbox: Handler = async (context) => {
    const unreadOnly = context.req.query('unread') === '1' || context.req.query('unread') === 'true';
    return json({ items: bots.listInbox(unreadOnly) });
  };

  const markInboxRead: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.markInboxRead(id, signal));
  };

  const resolveInbox: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes));
    const decision = body['decision'];
    if (typeof decision !== 'string' || !isBotInboxResolveDecision(decision)) {
      throw invalidRequest('decision must be one of allow_once, always_allow, deny', 'decision');
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await bots.resolveInboxApproval(id, decision, signal));
  };

  route('/v1/bots/status', { GET: getStatus });
  route('/v1/bots', { GET: listBots, POST: createBot });
  route('/v1/bots/pause-all', { POST: pauseAll });
  route('/v1/bots/resume-all', { POST: resumeAll });
  route('/v1/bots/handoff', { POST: handoff });
  route('/v1/bots/routines', { POST: createRoutine });
  route('/v1/bots/routines/:id', { PATCH: updateRoutine, DELETE: deleteRoutine });
  route('/v1/bots/inbox', { GET: listInbox });
  route('/v1/bots/inbox/:id/read', { POST: markInboxRead });
  route('/v1/bots/inbox/:id/resolve', { POST: resolveInbox }, { person: ['POST'] });
  route('/v1/bots/webhook/:slug', { POST: webhook });
  route('/v1/bots/:id/run', { POST: triggerBot });
  route('/v1/bots/:id', { GET: getBot, PATCH: updateBot, DELETE: deleteBot });
};
