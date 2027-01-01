import { encodeSse } from '@momonga/foundation';
import { isFactoryLane } from '@momonga/protocol';
import type {
  FactoryApproveRequest,
  FactoryCreateItemRequest,
  FactoryDispatchRequest,
  FactoryRejectRequest,
  FactoryUpdateConfigRequest,
} from '@momonga/protocol';
import type { Handler, RouteRegistrar } from './app.ts';
import { invalidRequest, notFound } from './errors.ts';
import { STREAM_HEADERS } from './event-stream.ts';
import type { FactoryService } from './factory-service.ts';
import { JSON_MEDIA_TYPES, readJson } from './request.ts';
import type { ServiceTimers } from './timers.ts';

export type FactoryRoutesDeps = {
  readonly factory: FactoryService;
  readonly maxBodyBytes: number;
  readonly closeSignal: AbortSignal;
  readonly refuseWhileRetiring: () => void;
  readonly timers?: ServiceTimers;
  readonly keepAliveMs?: number;
};

const encoder = new TextEncoder();
const KEEP_ALIVE_FRAME = encoder.encode(': keep-alive\n\n');
const FACTORY_SSE_KEEP_ALIVE_MS = 15_000;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const asRecord = (value: unknown, message = 'request body must be a JSON object'): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidRequest(message);
  }
  return value as Record<string, unknown>;
};

export const registerFactoryRoutes = (route: RouteRegistrar, deps: FactoryRoutesDeps): void => {
  const { factory, maxBodyBytes, closeSignal, refuseWhileRetiring } = deps;

  const getStatus: Handler = async () => json(factory.snapshot());

  const streamEvents: Handler = (context) => {
    const reqSignal = context.req.raw.signal;
    const signal = AbortSignal.any([reqSignal, closeSignal]);
    let seq = 0;
    let closed = false;
    let unsubscribe: (() => void) | undefined;
    let keepAliveHandle: unknown;
    const timers = deps.timers;
    const keepAliveMs = deps.keepAliveMs ?? FACTORY_SSE_KEEP_ALIVE_MS;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const cleanup = (): void => {
          if (closed) return;
          closed = true;
          if (keepAliveHandle !== undefined && timers !== undefined) {
            timers.clearTimeout(keepAliveHandle);
            keepAliveHandle = undefined;
          }
          unsubscribe?.();
          unsubscribe = undefined;
          signal.removeEventListener('abort', onAbort);
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        };
        const armKeepAlive = (): void => {
          if (closed || timers === undefined) return;
          if (keepAliveHandle !== undefined) timers.clearTimeout(keepAliveHandle);
          keepAliveHandle = timers.setTimeout(() => {
            if (closed) return;
            try {
              controller.enqueue(KEEP_ALIVE_FRAME);
              armKeepAlive();
            } catch {
              cleanup();
            }
          }, keepAliveMs);
        };
        const pushSnapshot = (snapshot: unknown): void => {
          if (closed) return;
          seq += 1;
          try {
            controller.enqueue(encoder.encode(encodeSse({ id: String(seq), event: 'factory.status', data: JSON.stringify(snapshot) })));
            armKeepAlive();
          } catch {
            cleanup();
          }
        };
        const onAbort = (): void => cleanup();
        if (signal.aborted) {
          cleanup();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        pushSnapshot(factory.snapshot());
        unsubscribe = factory.subscribe((next) => pushSnapshot(next));
      },
      cancel() {
        closed = true;
        if (keepAliveHandle !== undefined && timers !== undefined) {
          timers.clearTimeout(keepAliveHandle);
          keepAliveHandle = undefined;
        }
        unsubscribe?.();
        unsubscribe = undefined;
      },
    });

    return new Response(stream, { status: 200, headers: STREAM_HEADERS });
  };

  const getItem: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const item = factory.getItem(id);
    if (item === undefined) throw notFound(`no factory item found with id or number "${id}"`);
    return json({ item });
  };

  const createItem: Handler = async (context) => {
    refuseWhileRetiring();
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as FactoryCreateItemRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const res = await factory.createItem(body, signal);
    return json(res, res.dryRun ? 200 : 201);
  };

  const deleteItem: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    await factory.deleteItem(id, signal);
    return json({ ok: true });
  };

  const dispatchItem: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    let body: FactoryDispatchRequest = {};
    try {
      body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as FactoryDispatchRequest;
    } catch {
      body = {};
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    const res = await factory.dispatchItem(id, body, signal);
    return json(res, res.dryRun ? 200 : 202);
  };

  const approveItem: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    let body: FactoryApproveRequest = {};
    try {
      body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as FactoryApproveRequest;
    } catch {
      body = {};
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await factory.approveItem(id, body, signal));
  };

  const rejectItem: Handler = async (context) => {
    refuseWhileRetiring();
    const id = context.req.param('id') ?? '';
    let body: FactoryRejectRequest = {};
    try {
      body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as FactoryRejectRequest;
    } catch {
      body = {};
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await factory.rejectItem(id, body, signal));
  };

  const approveAll: Handler = async (context) => {
    refuseWhileRetiring();
    let lane: 'build' | 'improve' | undefined;
    try {
      const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes));
      if (typeof body['lane'] === 'string') {
        if (!isFactoryLane(body['lane'])) {
          throw invalidRequest('lane must be build or improve', 'lane');
        }
        lane = body['lane'];
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('lane must be')) throw error;
      // Allow empty body.
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await factory.approveAllEligible(lane, signal));
  };

  const pause: Handler = async (context) => {
    refuseWhileRetiring();
    let reason: string | undefined;
    try {
      const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes));
      if (typeof body['reason'] === 'string') reason = body['reason'];
    } catch {
      // Allow empty body.
    }
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await factory.pause(reason, signal));
  };

  const resume: Handler = async (context) => {
    refuseWhileRetiring();
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await factory.resume(signal));
  };

  const updateConfig: Handler = async (context) => {
    refuseWhileRetiring();
    const body = asRecord(await readJson(context.req.raw, JSON_MEDIA_TYPES, maxBodyBytes)) as unknown as FactoryUpdateConfigRequest;
    const signal = AbortSignal.any([context.req.raw.signal, closeSignal]);
    return json(await factory.updateConfig(body, signal));
  };

  route('/v1/factory/status', { GET: getStatus });
  route('/v1/factory/events', { GET: streamEvents });
  route('/v1/factory/items', { POST: createItem }, { person: ['POST'] });
  route('/v1/factory/items/:id', { GET: getItem, DELETE: deleteItem }, { person: ['DELETE'] });
  route('/v1/factory/items/:id/dispatch', { POST: dispatchItem }, { person: ['POST'] });
  route('/v1/factory/items/:id/approve', { POST: approveItem }, { person: ['POST'] });
  route('/v1/factory/items/:id/reject', { POST: rejectItem }, { person: ['POST'] });
  route('/v1/factory/approve-all', { POST: approveAll }, { person: ['POST'] });
  route('/v1/factory/pause', { POST: pause }, { person: ['POST'] });
  route('/v1/factory/resume', { POST: resume }, { person: ['POST'] });
  route('/v1/factory/config', { PATCH: updateConfig }, { person: ['PATCH'] });
};
