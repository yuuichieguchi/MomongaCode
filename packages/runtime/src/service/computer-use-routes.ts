import type {
  ComputerUseActionResponse,
  ComputerUseSessionControlRequest,
  ComputerUseToggleRequest,
  ComputerUseVerifyRequest,
  ComputerUseVerifyResponse,
  ComputerUseViewerRequest,
} from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import type { ComputerUseAdminPort } from '../process/computer-use-manager.ts';
import type { Handler, RouteRegistrar } from './app.ts';
import { notFound } from './errors.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';

export type ComputerUseRoutesDeps = {
  store: Pick<RuntimeStore, 'getSession' | 'rootSessionId'>;
  computerUse?: ComputerUseAdminPort;
  platform: NodeJS.Platform;
  maxBodyBytes: number;
  closeSignal: AbortSignal;
  refuseWhileRetiring(): void;
};

const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

export const registerComputerUseRoutes = (route: RouteRegistrar, deps: ComputerUseRoutesDeps): void => {
  const { store } = deps;

  const requireRootSessionId = (id: string): string => {
    const session = store.getSession(id);
    if (session === undefined) throw notFound(`session ${id} does not exist`);
    return store.rootSessionId(session.id);
  };

  const signalOf = (request: Request): AbortSignal => AbortSignal.any([request.signal, deps.closeSignal]);

  const unsupportedDoctor = () => ({
    supported: false,
    platform: deps.platform,
    helperAvailable: false,
    accessibility: 'unsupported' as const,
    screenRecording: 'unsupported' as const,
    reason: `Desktop Computer Use is not supported on ${deps.platform}; currently supported on macOS, Windows, and Linux.`,
    guidance: 'Desktop Computer Use is currently supported on macOS, Windows, and Linux.',
  });

  const unsupportedStatus = () => ({
    enabled: false,
    configuredEnabled: false,
    supported: false,
    viewerOpen: false,
    doctor: unsupportedDoctor(),
    sessions: [],
    approvedApps: [],
  });

  const getStatus: Handler = async (context) => {
    const rootId = requireRootSessionId(context.req.param('id') ?? '');
    if (deps.computerUse === undefined) return json(unsupportedStatus());
    return json(await deps.computerUse.status(rootId, signalOf(context.req.raw)));
  };

  const getDoctor: Handler = async (context) => {
    if (deps.computerUse === undefined) return json(unsupportedDoctor());
    const url = new URL(context.req.raw.url);
    const promptParam = url.searchParams.get('prompt');
    const prompt = promptParam === '1' || promptParam === 'true';
    return json(await deps.computerUse.doctor(signalOf(context.req.raw), prompt ? { prompt: true } : undefined));
  };

  const toggle: Handler = async (context) => {
    deps.refuseWhileRetiring();
    const rootId = requireRootSessionId(context.req.param('id') ?? '');
    const body = validateBody<ComputerUseToggleRequest>(
      'ComputerUseToggleRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes),
    );
    if (deps.computerUse === undefined) {
      const response: ComputerUseActionResponse = {
        ok: false,
        status: unsupportedStatus(),
        message: `Desktop Computer Use is not supported on ${deps.platform}; currently supported on macOS, Windows, and Linux.`,
      };
      return json(response);
    }
    const status = await deps.computerUse.toggle(rootId, body.enabled, signalOf(context.req.raw));
    const response: ComputerUseActionResponse = {
      ok: body.enabled ? status.supported && status.enabled : true,
      status,
      ...(body.enabled && !status.supported ? { message: status.doctor.reason ?? 'Computer Use is not supported on this host.' } : {}),
    };
    return json(response);
  };

  const viewer: Handler = async (context) => {
    deps.refuseWhileRetiring();
    const rootId = requireRootSessionId(context.req.param('id') ?? '');
    const body = validateBody<ComputerUseViewerRequest>(
      'ComputerUseViewerRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes),
    );
    if (deps.computerUse === undefined) {
      return json({ ok: false, status: unsupportedStatus(), message: `Desktop Computer Use is not supported on ${deps.platform}.` });
    }
    const status = await deps.computerUse.viewer(rootId, body.action, signalOf(context.req.raw));
    return json({ ok: true, status } satisfies ComputerUseActionResponse);
  };

  const takeover: Handler = async (context) => {
    const rootId = requireRootSessionId(context.req.param('id') ?? '');
    const body = validateBody<ComputerUseSessionControlRequest>(
      'ComputerUseSessionControlRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes),
    );
    if (deps.computerUse === undefined) {
      return json({ ok: false, status: unsupportedStatus(), message: `Desktop Computer Use is not supported on ${deps.platform}.` });
    }
    const res = await deps.computerUse.takeover(rootId, body.sessionKey, signalOf(context.req.raw));
    return json({
      ok: res.session !== undefined,
      status: res.status,
      ...(res.session === undefined ? { message: 'No active Computer Use session matched.' } : { message: `Took control of ${res.session.label} (${res.session.appName || 'desktop'}).` }),
    } satisfies ComputerUseActionResponse);
  };

  const resume: Handler = async (context) => {
    const rootId = requireRootSessionId(context.req.param('id') ?? '');
    const body = validateBody<ComputerUseSessionControlRequest>(
      'ComputerUseSessionControlRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes),
    );
    if (deps.computerUse === undefined) {
      return json({ ok: false, status: unsupportedStatus(), message: `Desktop Computer Use is not supported on ${deps.platform}.` });
    }
    const res = await deps.computerUse.resume(rootSessionIdFor(rootId), body.sessionKey, signalOf(context.req.raw));
    return json({
      ok: res.session !== undefined,
      status: res.status,
      ...(res.session === undefined ? { message: 'No paused Computer Use session matched.' } : { message: `Resumed ${res.session.label} (${res.session.appName || 'desktop'}).` }),
    } satisfies ComputerUseActionResponse);
  };

  const stop: Handler = async (context) => {
    const rootId = requireRootSessionId(context.req.param('id') ?? '');
    if (deps.computerUse === undefined) {
      return json({ ok: true, status: unsupportedStatus() } satisfies ComputerUseActionResponse);
    }
    const status = await deps.computerUse.stopAll(rootId, signalOf(context.req.raw));
    return json({ ok: true, status, message: 'Stopped all Computer Use sessions for this session.' } satisfies ComputerUseActionResponse);
  };

  const verify: Handler = async (context) => {
    deps.refuseWhileRetiring();
    const sessionId = context.req.param('id') ?? '';
    const session = store.getSession(sessionId);
    if (session === undefined) throw notFound(`session ${sessionId} does not exist`);
    const rootId = store.rootSessionId(session.id);
    const body = validateBody<ComputerUseVerifyRequest>(
      'ComputerUseVerifyRequest',
      await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes),
    );
    if (deps.computerUse === undefined) {
      return json({
        ok: false,
        message: `Desktop Computer Use is not supported on ${deps.platform}; currently supported on macOS, Windows, and Linux.`,
      } satisfies ComputerUseVerifyResponse);
    }
    const result = await deps.computerUse.verify(rootId, session.cwd, body.specPath, signalOf(context.req.raw));
    return json(result);
  };

  route('/v1/computer-use/doctor', { GET: getDoctor }, { person: ['GET'] });
  route('/v1/sessions/:id/computer-use', { GET: getStatus }, { person: ['GET'] });
  route('/v1/sessions/:id/computer-use/toggle', { POST: toggle }, { person: ['POST'] });
  route('/v1/sessions/:id/computer-use/viewer', { POST: viewer }, { person: ['POST'] });
  route('/v1/sessions/:id/computer-use/takeover', { POST: takeover }, { person: ['POST'] });
  route('/v1/sessions/:id/computer-use/resume', { POST: resume }, { person: ['POST'] });
  route('/v1/sessions/:id/computer-use/stop', { POST: stop }, { person: ['POST'] });
  route('/v1/sessions/:id/computer-use/verify', { POST: verify }, { person: ['POST'] });
};

const rootSessionIdFor = (id: string): string => id;
