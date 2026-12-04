import type { LspStatusView, McpAuthorizationView, McpServerView } from '@momonga/protocol';
import { McpElicitationAnswerError, parseElicitationAnswers } from '@momonga/mcp';
import { cleanFailureMessage, hostPaths } from '@momonga/foundation';
import type { RuntimeStore } from '@momonga/store';
import { conflict, invalidRequest, notFound } from './errors.ts';
import type { Handler, RouteRegistrar } from './app.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';
import type { LspFolderBody, McpFolderBody, ResolveElicitationBody } from './request.ts';
import { routeClientOf } from './route-client.ts';
import type { RouteScope } from './route-client.ts';
import { storedRunView } from './views.ts';

export type McpAdminPort = {
  servers(sessionId: string, signal: AbortSignal, clientId?: string): Promise<McpServerView[]>;
  startAuthorization(sessionId: string, name: string, signal: AbortSignal, clientId?: string): Promise<McpAuthorizationView>;
  authorization(sessionId: string, name: string): McpAuthorizationView | undefined;
  cancelAuthorization(sessionId: string, name: string): boolean;
  folderServers(folder: McpFolderBody, signal: AbortSignal, clientId?: string): Promise<McpServerView[]>;
  startFolderAuthorization(folder: McpFolderBody, name: string, signal: AbortSignal, clientId?: string): Promise<McpAuthorizationView>;
  folderAuthorization(cwd: string, name: string): McpAuthorizationView | undefined;
  cancelFolderAuthorization(cwd: string, name: string): boolean;
};

export type LspAdminPort = {
  status(folder: McpFolderBody, signal: AbortSignal): Promise<LspStatusView>;
  restart(folder: McpFolderBody, server: string | undefined, signal: AbortSignal): Promise<string[]>;
  stop(folder: McpFolderBody, server: string | undefined, signal: AbortSignal): Promise<string[]>;
};

export type InputRoutesDeps = {
  store: Pick<RuntimeStore, 'getRun' | 'elicitationView' | 'pendingElicitationViews' | 'resolveElicitation' | 'clients' | 'modelSwitchOf'>;
  mcp: McpAdminPort;
  lsp?: LspAdminPort;
  maxBodyBytes: number;
  closeSignal: AbortSignal;
  refuseWhileRetiring(): void;
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const registerInputRoutes = (route: RouteRegistrar, deps: InputRoutesDeps): void => {
  const { store, mcp } = deps;

  const runElicitations: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    if (store.getRun(id) === undefined) throw notFound(`run ${id} does not exist`);
    return json({ elicitations: await store.pendingElicitationViews(id) });
  };

  const getElicitation: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const elicitation = await store.elicitationView(id);
    if (elicitation === undefined) throw notFound(`elicitation ${id} does not exist`);
    return json({ elicitation });
  };

  const resolveElicitation: Handler = async (context) => {
    const id = context.req.param('id') ?? '';
    const body = validateBody<ResolveElicitationBody>('ResolveElicitationRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    const view = await store.elicitationView(id);
    if (view === undefined) throw notFound(`elicitation ${id} does not exist`);
    let responses;
    const notices: string[] = [];
    try {
      responses = await parseElicitationAnswers(view.requests, body.responses, {
        server: view.server,
        signal: context.req.raw.signal,
        onValidatorFailure: (request, message) =>
          notices.push(`Elicitation ${JSON.stringify(cleanFailureMessage(request.key))} of MCP server ${JSON.stringify(cleanFailureMessage(view.server))} was declined: its requestedSchema validator failed: ${message}`),
      });
    } catch (error) {
      if (error instanceof McpElicitationAnswerError) throw invalidRequest(error.message, 'responses');
      throw error;
    }
    const result = await store.resolveElicitation(id, responses, notices);
    switch (result.kind) {
      case 'not_found':
      case 'wrong_kind':
        throw notFound(`elicitation ${id} does not exist`);
      case 'approval_not_pending':
        throw conflict('approval_not_pending', `elicitation ${id} is ${result.status}, not pending`);
      case 'request_missing':
        throw conflict('approval_not_pending', `elicitation ${id} has no recorded request`);
      case 'run_cancelled':
        throw conflict('run_cancelled', `the run of elicitation ${id} was cancelled`);
      case 'ok': {
        const resolved = await store.elicitationView(id);
        if (resolved === undefined) throw new Error(`elicitation ${id} vanished after it was answered`);
        return json({ elicitation: resolved, run: storedRunView(store, result.run) });
      }
    }
  };

  const clientIdOf = (context: Parameters<Handler>[0], scope: RouteScope): [] | [string] => {
    const clientId = routeClientOf(deps.store.clients, context.req.raw, scope);
    return clientId === undefined ? [] : [clientId];
  };

  const sessionScopeOf = (context: Parameters<Handler>[0]): RouteScope => ({ kind: 'session', sessionId: context.req.param('id') ?? '' });

  const listServers: Handler = async (context) =>
    json({ servers: await mcp.servers(context.req.param('id') ?? '', AbortSignal.any([deps.closeSignal, context.req.raw.signal]), ...clientIdOf(context, sessionScopeOf(context))) });

  const startAuthorization: Handler = async (context) => {
    deps.refuseWhileRetiring();
    return json({ authorization: await mcp.startAuthorization(context.req.param('id') ?? '', context.req.param('name') ?? '', context.req.raw.signal, ...clientIdOf(context, sessionScopeOf(context))) }, 202);
  };

  const getAuthorization: Handler = (context) => {
    const name = context.req.param('name') ?? '';
    const authorization = mcp.authorization(context.req.param('id') ?? '', name);
    if (authorization === undefined) throw notFound(`no authorization was started for MCP server ${name}`);
    return json({ authorization });
  };

  const cancelAuthorization: Handler = (context) => {
    const name = context.req.param('name') ?? '';
    if (!mcp.cancelAuthorization(context.req.param('id') ?? '', name)) throw notFound(`no authorization is waiting for MCP server ${name}`);
    return new Response(null, { status: 204 });
  };

  const realFolder = async (cwd: string, signal: AbortSignal): Promise<string> => {
    const result = await hostPaths(signal).canonicalDirectory(cwd);
    if (!result.ok) throw invalidRequest(`cwd ${cwd} ${result.reason}`, 'cwd');
    return result.path;
  };

  const folderOfBody = async (request: Request): Promise<McpFolderBody> => {
    const body = validateBody<McpFolderBody>('McpFolderRequest', await readJson(request, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    return { cwd: await realFolder(body.cwd, request.signal), env: body.env };
  };

  const folderOfQuery = (request: Request): Promise<string> => {
    const cwd = new URL(request.url).searchParams.get('cwd');
    if (cwd === null || cwd === '') throw invalidRequest('the cwd query parameter is required', 'cwd');
    return realFolder(cwd, request.signal);
  };

  const listFolderServers: Handler = async (context) =>
    json({ servers: await mcp.folderServers(await folderOfBody(context.req.raw), AbortSignal.any([deps.closeSignal, context.req.raw.signal]), ...clientIdOf(context, { kind: 'folder' })) });

  const startFolderAuthorization: Handler = async (context) => {
    deps.refuseWhileRetiring();
    return json({ authorization: await mcp.startFolderAuthorization(await folderOfBody(context.req.raw), context.req.param('name') ?? '', context.req.raw.signal, ...clientIdOf(context, { kind: 'folder' })) }, 202);
  };

  const getFolderAuthorization: Handler = async (context) => {
    const name = context.req.param('name') ?? '';
    const authorization = mcp.folderAuthorization(await folderOfQuery(context.req.raw), name);
    if (authorization === undefined) throw notFound(`no authorization was started for MCP server ${name}`);
    return json({ authorization });
  };

  const cancelFolderAuthorization: Handler = async (context) => {
    const name = context.req.param('name') ?? '';
    if (!mcp.cancelFolderAuthorization(await folderOfQuery(context.req.raw), name)) throw notFound(`no authorization is waiting for MCP server ${name}`);
    return new Response(null, { status: 204 });
  };

  route('/v1/mcp/servers', { POST: listFolderServers });
  route('/v1/mcp/servers/:name/authorization', { GET: getFolderAuthorization, POST: startFolderAuthorization, DELETE: cancelFolderAuthorization }, { person: ['POST', 'DELETE'] });
  route('/v1/runs/:id/elicitations', { GET: runElicitations });
  route('/v1/elicitations/:id', { GET: getElicitation, POST: resolveElicitation }, { person: ['POST'] });
  route('/v1/sessions/:id/mcp/servers', { GET: listServers });
  route('/v1/sessions/:id/mcp/servers/:name/authorization', { GET: getAuthorization, POST: startAuthorization, DELETE: cancelAuthorization }, { person: ['POST', 'DELETE'] });

  const { lsp } = deps;
  if (lsp !== undefined) {
    const lspBody = async (request: Request): Promise<{ folder: McpFolderBody; server?: string }> => {
      const body = validateBody<LspFolderBody>('LspFolderRequest', await readJson(request, JSON_MEDIA_TYPES, deps.maxBodyBytes));
      return {
        folder: { cwd: await realFolder(body.cwd, request.signal), env: body.env },
        ...(body.server === undefined ? {} : { server: body.server }),
      };
    };
    const statusLsp: Handler = async (context) => {
      const { folder } = await lspBody(context.req.raw);
      return json(await lsp.status(folder, AbortSignal.any([deps.closeSignal, context.req.raw.signal])));
    };
    const restartLsp: Handler = async (context) => {
      const { folder, server } = await lspBody(context.req.raw);
      return json({ restarted: await lsp.restart(folder, server, AbortSignal.any([deps.closeSignal, context.req.raw.signal])) });
    };
    const stopLsp: Handler = async (context) => {
      const { folder, server } = await lspBody(context.req.raw);
      return json({ stopped: await lsp.stop(folder, server, AbortSignal.any([deps.closeSignal, context.req.raw.signal])) });
    };
    route('/v1/lsp/status', { POST: statusLsp });
    route('/v1/lsp/restart', { POST: restartLsp }, { person: ['POST'] });
    route('/v1/lsp/stop', { POST: stopLsp }, { person: ['POST'] });
  }
};
