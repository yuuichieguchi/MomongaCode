import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { SETTINGS_SCHEMA, SETTING_READ_POINTS, settingReadPointOf } from '@momonga/config';
import type { SettingsLayer, SettingsOperation } from '@momonga/config';
import type {
  AppProofRequest,
  BotCreateRequest,
  BotHandoffRequest,
  BotInboxResolveDecision,
  BotRoutineCreateRequest,
  BotRoutineUpdateRequest,
  BotStatusSnapshot,
  BotTriggerRequest,
  BotUpdateRequest,
  CodeGraphRequest,
  ElicitationAnswerRecord,
  FactoryApproveRequest,
  FactoryCreateItemRequest,
  FactoryDispatchRequest,
  FactoryLane,
  FactoryRejectRequest,
  FactoryStatusSnapshot,
  FactoryUpdateConfigRequest,
  ImageAttachment,
  InboxDelivery,
  InspectorContextExcludeRequest,
  InspectorMemoryControlRequest,
  OracleCheckRequest,
  OracleEvolveRequest,
  OracleMutateRequest,
  OutputStyle,
  PeerMessageDecision,
  PermissionMode,
  SessionForkRequest,
  SessionUndoRequest,
} from '@momonga/protocol';
import { JsonDepthError, isLoopbackAddress, isRecord, parseOutsideJson } from '@momonga/foundation';
import { describeFailure } from '../failure.ts';
import type { CliPorts } from '../ports.ts';
import type { MemoryFilter } from '../client/runtime-client.ts';
import type { TuiBackend } from '../tui/backend.ts';
import { SETTING_ROWS, SETTING_SECTIONS, currentOf, settingLeaves } from '../tui/settings-screen.tsx';
import { canonicalizeFolder } from './desktop-state.ts';
import { renderQrSvg, renderQrTerminal } from './qr.ts';
import {
  SECURITY_HEADERS,
  WEBUI_DEFAULT_PORT,
  WEBUI_MAX_BODY_OCTETS,
  constantTimeTokenEqual,
  extractRequestToken,
  isAllowedHost,
  isSameOriginMutation,
  sessionCookieHeader,
} from './security.ts';
import type { WebUiSessionHub } from './session-hub.ts';
import { isBotInboxResolveDecision, isFactoryLane } from '@momonga/protocol';
import type { RuntimeClient } from '../client/runtime-client.ts';
import type { WebUiEvent, WebUiServerInfo, WebUiSettingRowMeta } from './types.ts';
import { WEBUI_CSS, WEBUI_FAVICON_SVG, WEBUI_HTML, WEBUI_JS } from './webui-assets.generated.ts';

export type WebUiDesktopContext = {
  readonly desktopMode: boolean;
  readonly cwd: () => string;
  readonly recentFolders: () => readonly string[];
  readonly switchFolder: (folder: string) => Promise<{ readonly backend: TuiBackend; readonly hub: WebUiSessionHub; readonly cwd: string }>;
  readonly shutdown: () => void;
  readonly withBotClient: <T>(use: (client: RuntimeClient) => Promise<T>) => Promise<T>;
};

export type WebUiServerOptions = {
  readonly ports: CliPorts;
  readonly backend: TuiBackend;
  readonly hub: WebUiSessionHub;
  readonly lan: boolean;
  readonly port?: number;
  readonly token?: string;
  readonly desktop?: WebUiDesktopContext;
  readonly assets?: {
    readonly html: string;
    readonly js: string;
    readonly css: string;
    readonly faviconSvg: string;
  };
};

export type WebUiServerHandle = {
  info(): WebUiServerInfo;
  terminalQr(): string | undefined;
  close(): Promise<void>;
};

const SSE_KEEPALIVE_INTERVAL = 15_000;
const BOT_STREAM_RETRY_INITIAL_MS = 1_000;
const BOT_STREAM_RETRY_MAX_MS = 10_000;
const FACTORY_STREAM_RETRY_INITIAL_MS = 1_000;
const FACTORY_STREAM_RETRY_MAX_MS = 10_000;
const DESKTOP_SHUTDOWN_GRACE_MS = 50;

const MANIFEST_JSON = JSON.stringify({
  name: 'MomongaCode',
  short_name: 'MomongaCode',
  display: 'standalone',
  start_url: '/',
  background_color: '#0d1117',
  theme_color: '#0d1117',
  icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
});

class PayloadTooLargeError extends Error {}
class InvalidJsonError extends Error {}

const readJsonBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  let total = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > WEBUI_MAX_BODY_OCTETS) throw new PayloadTooLargeError('Request body exceeds maximum size.');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (text === '') return {};
  let parsed: unknown;
  try {
    parsed = parseOutsideJson(text);
  } catch (error) {
    if (error instanceof JsonDepthError) throw new InvalidJsonError('Request body JSON exceeds maximum nesting depth.');
    throw new InvalidJsonError('Request body is not valid JSON.');
  }
  if (!isRecord(parsed)) throw new InvalidJsonError('Request body must be a JSON object.');
  return parsed;
};

const sendHeaders = (res: ServerResponse, status: number, extra: Readonly<Record<string, string | string[]>> = {}): void => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.statusCode = status;
};

const sendJson = (res: ServerResponse, status: number, body: unknown, extraHeaders: Readonly<Record<string, string | string[]>> = {}): void => {
  sendHeaders(res, status, { 'content-type': 'application/json; charset=utf-8', ...extraHeaders });
  res.end(JSON.stringify(body));
};

const sendText = (res: ServerResponse, status: number, contentType: string, body: string): void => {
  sendHeaders(res, status, { 'content-type': contentType });
  res.end(body);
};

const listenOn = (server: Server, host: string, port: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Web UI server did not bind to a TCP port.'));
        return;
      }
      resolve(address.port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

const decodeSegment = (raw: string): string | undefined => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
};

const isLoopbackRemote = (remoteAddr: string): boolean => {
  if (remoteAddr === '') return false;
  try {
    return isLoopbackAddress(remoteAddr);
  } catch {
    return false;
  }
};

const stringField = (body: Record<string, unknown>, key: string): string | undefined => (typeof body[key] === 'string' ? body[key] : undefined);

export const startWebUiServer = async (options: WebUiServerOptions): Promise<WebUiServerHandle> => {
  const { ports, desktop } = options;
  let backend = options.backend;
  let hub = options.hub;
  const startedAllInterfaces = options.lan;
  let lan = options.lan;
  const assets = options.assets ?? { html: WEBUI_HTML, js: WEBUI_JS, css: WEBUI_CSS, faviconSvg: WEBUI_FAVICON_SVG };
  const token = options.token ?? ports.webuiHost?.randomHex(32) ?? `${ports.uuid().replaceAll('-', '')}${ports.uuid().replaceAll('-', '')}`;
  let lanAddresses = lan ? (ports.webuiHost?.lanAddresses() ?? []) : [];
  const sseClients = new Set<{ res: ServerResponse; send(event: WebUiEvent): void; rebind(): void; close(): void }>();
  const lanServers: Server[] = [];
  let boundPort = 0;

  const broadcastEvent = (event: WebUiEvent): void => {
    for (const client of sseClients) client.send(event);
  };

  const broadcastBotStatus = (snap: BotStatusSnapshot): void => {
    broadcastEvent({
      type: 'bot.status',
      pausedAll: snap.pausedAll,
      activeBots: snap.activeBots,
      runningBotRuns: snap.runningBotRuns,
      pendingApprovals: snap.pendingApprovals,
      unreadInbox: snap.unreadInbox,
    });
  };

  const broadcastFactoryStatus = (snap: FactoryStatusSnapshot): void => {
    broadcastEvent({
      type: 'factory.status',
      pausedEffective: snap.pausedEffective,
      toApproveCount: snap.kpis.toApproveCount,
      eligibleBatchApproveCount: snap.kpis.eligibleBatchApproveCount,
      workingCount: snap.kpis.workingCount,
      rulesLiveToday: snap.kpis.rulesLiveToday,
      shippedToday: snap.kpis.shippedToday,
      repeatsPerHour: snap.kpis.repeatsPerHour,
    });
  };

  const isAuthenticated = (req: IncomingMessage): boolean => {
    const given = extractRequestToken(req.headers);
    return given !== undefined && constantTimeTokenEqual(given, token);
  };

  const serverInfo = (): WebUiServerInfo => {
    const url = `http://127.0.0.1:${boundPort}/`;
    const tokenizedUrl = `${url}#token=${token}`;
    const lanUrls = lan ? lanAddresses.map((ip) => `http://${ip}:${boundPort}/`) : [];
    const tokenizedLanUrls = lanUrls.map((base) => `${base}#token=${token}`);
    const lanQrSvgs = tokenizedLanUrls.map((tokenized) => ({ url: tokenized, qrSvg: renderQrSvg(tokenized) }));
    const primaryQrSvg = lanQrSvgs[0]?.qrSvg;
    return {
      url,
      tokenizedUrl,
      lan,
      lanToggleable: !startedAllInterfaces,
      port: boundPort,
      lanUrls,
      tokenizedLanUrls,
      ...(primaryQrSvg === undefined ? {} : { primaryQrSvg }),
      lanQrSvgs,
      clients: sseClients.size,
    };
  };

  const closeLanServers = async (): Promise<void> => {
    const current = lanServers.splice(0, lanServers.length);
    await Promise.all(
      current.map((srv) => {
        srv.closeAllConnections?.();
        return new Promise<void>((resolve) => srv.close(() => resolve()));
      }),
    );
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    if (!isAllowedHost(req.headers.host, { port: boundPort, lan, lanAddresses })) {
      sendJson(res, 403, { error: 'Forbidden host.' });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && !isSameOriginMutation(req.headers.origin, req.headers.host)) {
      sendJson(res, 403, { error: 'Cross-origin mutation rejected.' });
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${boundPort}`);
    const pathname = parsedUrl.pathname;

    // Static assets (unauthenticated; JS holds no secrets)
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      sendText(res, 200, 'text/html; charset=utf-8', assets.html);
      return;
    }
    if (method === 'GET' && pathname === '/app.js') {
      sendText(res, 200, 'application/javascript; charset=utf-8', assets.js);
      return;
    }
    if (method === 'GET' && pathname === '/app.css') {
      sendText(res, 200, 'text/css; charset=utf-8', assets.css);
      return;
    }
    if (method === 'GET' && pathname === '/favicon.svg') {
      sendText(res, 200, 'image/svg+xml; charset=utf-8', assets.faviconSvg);
      return;
    }
    if (method === 'GET' && pathname === '/manifest.json') {
      sendText(res, 200, 'application/manifest+json; charset=utf-8', MANIFEST_JSON);
      return;
    }

    // Desktop readiness probe (unauthenticated loopback only)
    if (method === 'GET' && pathname === '/api/desktop/health') {
      if (!isLoopbackRemote(req.socket.remoteAddress ?? '')) {
        sendJson(res, 403, { error: 'Desktop health check accepts loopback requests only.' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        desktopMode: desktop?.desktopMode === true,
        version: ports.version,
      });
      return;
    }

    // Loopback Bot webhook ingress (Bearer-authenticated by BotService)
    if (method === 'POST' && pathname.startsWith('/api/bots/webhook/')) {
      if (!isLoopbackRemote(req.socket.remoteAddress ?? '')) {
        sendJson(res, 403, { error: 'Bot webhooks accept loopback requests only.' });
        return;
      }
      if (desktop === undefined) {
        sendJson(res, 501, { error: 'Bot runtime is unavailable.' });
        return;
      }
      const slug = decodeSegment(pathname.slice('/api/bots/webhook/'.length));
      if (slug === undefined || slug === '') {
        sendJson(res, 400, { error: 'Invalid webhook slug encoding.' });
        return;
      }
      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      const bearer = match?.[1]?.trim();
      let payload: Record<string, unknown> = {};
      try {
        payload = await readJsonBody(req);
      } catch {
        payload = {};
      }
      const answer = await desktop.withBotClient((client) => client.triggerBotWebhook(slug, bearer, payload, ports.interrupt));
      if (answer.accepted) {
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
      }
      sendJson(res, answer.status, answer);
      return;
    }

    // Auth endpoints
    if (method === 'POST' && pathname === '/api/auth/session') {
      const body = await readJsonBody(req);
      const given = stringField(body, 'token') ?? '';
      if (!constantTimeTokenEqual(given, token)) {
        sendJson(res, 401, { error: 'Invalid access token.' });
        return;
      }
      sendJson(res, 200, { authenticated: true }, { 'set-cookie': sessionCookieHeader(token) });
      return;
    }
    if (method === 'POST' && pathname === '/api/auth/logout') {
      sendJson(res, 200, { authenticated: false }, { 'set-cookie': sessionCookieHeader('', true) });
      return;
    }
    if (method === 'GET' && pathname === '/api/auth/check') {
      if (!isAuthenticated(req)) {
        sendJson(res, 401, { authenticated: false });
        return;
      }
      sendJson(res, 200, { authenticated: true });
      return;
    }

    if (!pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }

    if (!isAuthenticated(req)) {
      sendJson(res, 401, { error: 'Authentication required.' });
      return;
    }

    // SSE stream
    if (method === 'GET' && pathname === '/api/events') {
      sendHeaders(res, 200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.flushHeaders?.();
      const writeFrame = (eventName: string, data: unknown): void => {
        if (res.writableEnded) return;
        res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      let timer: unknown = undefined;
      const armKeepAlive = (): void => {
        if (timer !== undefined) ports.timers.clearTimeout(timer);
        timer = ports.timers.setTimeout(() => {
          if (!res.writableEnded) {
            res.write(': keep-alive\n\n');
            armKeepAlive();
          }
        }, SSE_KEEPALIVE_INTERVAL);
      };
      let unsubscribe = hub.subscribe((event) => {
        writeFrame(event.type, event);
        armKeepAlive();
      });
      const clientHandle = {
        res,
        send: (event: WebUiEvent) => {
          writeFrame(event.type, event);
          armKeepAlive();
        },
        rebind: () => {
          unsubscribe();
          unsubscribe = hub.subscribe((event) => {
            writeFrame(event.type, event);
            armKeepAlive();
          });
          writeFrame('snapshot', { type: 'snapshot', state: hub.snapshot() });
          armKeepAlive();
        },
        close: () => {
          unsubscribe();
          if (timer !== undefined) {
            ports.timers.clearTimeout(timer);
            timer = undefined;
          }
          sseClients.delete(clientHandle);
          if (!res.writableEnded) res.end();
        },
      };
      sseClients.add(clientHandle);
      req.on('close', clientHandle.close);
      res.on('close', clientHandle.close);
      writeFrame('snapshot', { type: 'snapshot', state: hub.snapshot() });
      armKeepAlive();
      return;
    }

    // State & info
    if (method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'GET' && pathname === '/api/server-info') {
      sendJson(res, 200, serverInfo());
      return;
    }
    if (method === 'POST' && pathname === '/api/server/lan') {
      const body = await readJsonBody(req);
      const enabled = body['enabled'];
      if (typeof enabled !== 'boolean') {
        sendJson(res, 400, { error: 'enabled must be a boolean.' });
        return;
      }
      if (!enabled) {
        if (startedAllInterfaces) {
          sendJson(res, 400, { error: 'Server was started with --lan on 0.0.0.0; restart without --lan to disable.' });
          return;
        }
        await closeLanServers();
        lan = false;
        lanAddresses = [];
        sendJson(res, 200, serverInfo());
        return;
      }
      if (!lan) {
        const candidates = ports.webuiHost?.lanAddresses() ?? [];
        if (candidates.length === 0) {
          sendJson(res, 400, { error: 'No non-loopback LAN IPv4 interface detected.' });
          return;
        }
        const boundIps: string[] = [];
        for (const ip of candidates) {
          const extra = createServer(requestListener);
          try {
            await listenOn(extra, ip, boundPort);
            lanServers.push(extra);
            boundIps.push(ip);
          } catch {
            extra.close();
          }
        }
        if (boundIps.length === 0) {
          await closeLanServers();
          sendJson(res, 500, { error: 'Could not bind to any LAN interface on this port.' });
          return;
        }
        lan = true;
        lanAddresses = boundIps;
      }
      sendJson(res, 200, serverInfo());
      return;
    }

    // Trust
    if (method === 'POST' && pathname === '/api/trust') {
      const body = await readJsonBody(req);
      const decision = stringField(body, 'decision');
      if (decision !== 'trusted' && decision !== 'untrusted') {
        sendJson(res, 400, { error: 'decision must be "trusted" or "untrusted".' });
        return;
      }
      sendJson(res, 200, await hub.decideTrust(decision));
      return;
    }
    if (method === 'POST' && pathname === '/api/trust/review') {
      void hub.reviewTrustItems();
      sendJson(res, 200, { ok: true });
      return;
    }

    // Chat, slash, approvals, elicitations, overlays, agents, inbox, history
    if (method === 'POST' && pathname === '/api/agents/select') {
      const body = await readJsonBody(req);
      const runId = body['runId'] === null ? null : stringField(body, 'runId');
      if (runId === undefined) {
        sendJson(res, 400, { error: 'runId must be a string or null.' });
        return;
      }
      hub.selectAgent(runId);
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'GET' && pathname === '/api/history') {
      sendJson(res, 200, { history: await hub.history() });
      return;
    }
    if (method === 'POST' && pathname === '/api/prompt') {
      const body = await readJsonBody(req);
      const text = stringField(body, 'text') ?? '';
      const images = Array.isArray(body['images']) ? (body['images'] as ImageAttachment[]) : undefined;
      const rawDelivery = stringField(body, 'delivery');
      const delivery: InboxDelivery | undefined = rawDelivery === 'steer' || rawDelivery === 'queue' ? rawDelivery : undefined;
      await hub.submitPrompt(text, images, delivery);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/inbox/') && pathname.endsWith('/withdraw')) {
      const id = decodeURIComponent(pathname.slice('/api/inbox/'.length, -'/withdraw'.length));
      await hub.withdrawInbox(id);
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname === '/api/slash') {
      const body = await readJsonBody(req);
      const input = stringField(body, 'input') ?? '';
      void hub.runSlash(input);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/cancel') {
      await hub.cancelRun();
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/compact') {
      const body = await readJsonBody(req);
      await hub.compact(stringField(body, 'instructions'));
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/thought/toggle') {
      const body = await readJsonBody(req);
      const itemId = stringField(body, 'itemId');
      if (itemId === undefined) {
        sendJson(res, 400, { error: 'itemId is required.' });
        return;
      }
      hub.toggleThoughtEntry(itemId);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/approvals/')) {
      const approvalId = decodeURIComponent(pathname.slice('/api/approvals/'.length));
      const body = await readJsonBody(req);
      const optionId = stringField(body, 'optionId');
      if (optionId === undefined) {
        sendJson(res, 400, { error: 'optionId is required.' });
        return;
      }
      await hub.resolveApproval(approvalId, optionId);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/elicitations/')) {
      const inputId = decodeURIComponent(pathname.slice('/api/elicitations/'.length));
      const body = await readJsonBody(req);
      const responses = isRecord(body['responses']) ? (body['responses'] as Readonly<Record<string, ElicitationAnswerRecord>>) : {};
      await hub.resolveElicitation(inputId, responses);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/overlays/')) {
      const overlayId = decodeURIComponent(pathname.slice('/api/overlays/'.length));
      const body = await readJsonBody(req);
      const result = await hub.resolveOverlay(overlayId, {
        ...(typeof body['index'] === 'number' ? { index: body['index'] } : {}),
        ...(typeof body['alt'] === 'boolean' ? { alt: body['alt'] } : {}),
        ...(typeof body['text'] === 'string' ? { text: body['text'] } : {}),
        ...(typeof body['cancel'] === 'boolean' ? { cancel: body['cancel'] } : {}),
        ...(typeof body['keySpec'] === 'string' ? { keySpec: body['keySpec'] } : {}),
        ...(typeof body['remove'] === 'boolean' ? { remove: body['remove'] } : {}),
      });
      sendJson(res, result.ok ? 200 : 400, result);
      return;
    }
    if (method === 'GET' && pathname.startsWith('/api/tool-result/')) {
      const parts = pathname.slice('/api/tool-result/'.length).split('/');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        sendJson(res, 400, { error: 'Expected /api/tool-result/:runId/:callId.' });
        return;
      }
      const offset = Number(parsedUrl.searchParams.get('offset') ?? '0');
      const page = await backend.toolResult(decodeURIComponent(parts[0]), decodeURIComponent(parts[1]), Number.isFinite(offset) ? offset : 0);
      sendJson(res, 200, page);
      return;
    }

    // Sessions
    if (method === 'GET' && pathname === '/api/sessions') {
      const [sessions, active, peerMessages] = await Promise.all([
        backend.sessions(),
        backend.activeSessions?.().catch(() => []) ?? Promise.resolve([]),
        backend.peerMessages?.().catch(() => []) ?? Promise.resolve([]),
      ]);
      hub.syncBackgroundSessions(sessions);
      const activity = hub.sessionActivity();
      const mergedSessions = sessions.map((s) => {
        const act = activity[s.id] ?? s.activity;
        return act === undefined ? s : { ...s, activity: act };
      });
      sendJson(res, 200, { sessions: mergedSessions, active, peerMessages });
      return;
    }
    if (method === 'POST' && pathname === '/api/sessions/new') {
      await hub.newSession();
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname === '/api/sessions/undo') {
      const body = await readJsonBody(req);
      const result = await hub.undoSession(body as SessionUndoRequest);
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && pathname === '/api/sessions/fork') {
      const body = await readJsonBody(req);
      const result = await hub.forkSession(body as SessionForkRequest);
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && pathname === '/api/sessions/send') {
      const body = await readJsonBody(req);
      const to = stringField(body, 'to');
      const text = stringField(body, 'text');
      const delivery = stringField(body, 'delivery') as InboxDelivery | undefined;
      if (to === undefined || text === undefined) {
        sendJson(res, 400, { error: 'to and text are required.' });
        return;
      }
      sendJson(res, 200, await hub.sendSessionMessage(to, text, delivery));
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/sessions/peer-messages/')) {
      const id = decodeURIComponent(pathname.slice('/api/sessions/peer-messages/'.length));
      const body = await readJsonBody(req);
      const decision = stringField(body, 'decision') as PeerMessageDecision | undefined;
      if (decision === undefined) {
        sendJson(res, 400, { error: 'decision is required.' });
        return;
      }
      sendJson(res, 200, await hub.resolvePeerMessage(id, decision));
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/sessions/') && pathname.endsWith('/resume')) {
      const id = decodeURIComponent(pathname.slice('/api/sessions/'.length, -'/resume'.length));
      await hub.resumeSession(id);
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/sessions/') && pathname.endsWith('/rename')) {
      const body = await readJsonBody(req);
      const name = body['name'] === null ? null : stringField(body, 'name') ?? null;
      await hub.renameSession(name);
      sendJson(res, 200, hub.snapshot());
      return;
    }

    // Models, mode, effort, style, login/logout
    if (method === 'GET' && pathname === '/api/models') {
      const [models, catalog, health] = await Promise.all([backend.models().catch(() => []), backend.modelList(), backend.health()]);
      sendJson(res, 200, { models, catalog, health });
      return;
    }
    if (method === 'GET' && pathname === '/api/models/dropdown') {
      sendJson(res, 200, await hub.modelDropdown());
      return;
    }
    if (method === 'POST' && pathname === '/api/models/dropdown/action') {
      const body = await readJsonBody(req);
      const actionId = stringField(body, 'actionId');
      if (actionId === undefined) {
        sendJson(res, 400, { error: 'actionId is required.' });
        return;
      }
      if (hub.isInteractiveModelDropdownAction(actionId)) {
        void hub.runModelDropdownAction(actionId);
        sendJson(res, 200, { ok: true });
        return;
      }
      await hub.runModelDropdownAction(actionId);
      sendJson(res, 200, { ok: true, state: hub.snapshot() });
      return;
    }
    if (method === 'POST' && pathname === '/api/model') {
      const body = await readJsonBody(req);
      const model = stringField(body, 'model');
      if (model === undefined) {
        sendJson(res, 400, { error: 'model is required.' });
        return;
      }
      const effort = stringField(body, 'effort') as Parameters<typeof hub.setModel>[1];
      await hub.setModel(model, effort);
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname === '/api/mode') {
      const body = await readJsonBody(req);
      const mode = stringField(body, 'mode');
      if (mode === undefined) {
        sendJson(res, 400, { error: 'mode is required.' });
        return;
      }
      if (hub.snapshot().availableAgentModes !== undefined) {
        await hub.setAgentMode(mode);
      } else {
        await hub.setMode(mode as PermissionMode);
      }
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname === '/api/effort') {
      const body = await readJsonBody(req);
      const effort = body['effort'] === null ? null : stringField(body, 'effort');
      if (effort === undefined) {
        sendJson(res, 400, { error: 'effort is required.' });
        return;
      }
      await hub.setEffort(effort);
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname === '/api/style') {
      const body = await readJsonBody(req);
      const style = body['style'] === null ? null : (stringField(body, 'style') as OutputStyle | undefined);
      if (style === undefined) {
        sendJson(res, 400, { error: 'style is required.' });
        return;
      }
      await hub.setOutputStyle(style);
      sendJson(res, 200, hub.snapshot());
      return;
    }
    if (method === 'POST' && pathname === '/api/login') {
      const body = await readJsonBody(req);
      const provider = stringField(body, 'provider') ?? '';
      void hub.runSlash(provider === '' ? '/login' : `/login ${provider}`);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/logout') {
      void hub.runSlash('/logout');
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/models/add') {
      const body = await readJsonBody(req);
      const kind = stringField(body, 'kind');
      if (kind === 'hub') {
        void hub.openModelSettings();
        sendJson(res, 200, { ok: true });
        return;
      }
      if (kind === 'sign-in' || kind === 'search' || kind === 'address' || kind === 'service' || kind === 'program') {
        void hub.addModelWay({ kind });
        sendJson(res, 200, { ok: true });
        return;
      }
      if (kind === 'built-in') {
        const serverId = stringField(body, 'serverId');
        if (serverId === undefined) {
          sendJson(res, 400, { error: 'serverId is required for built-in.' });
          return;
        }
        void hub.addModelWay({ kind: 'built-in', serverId });
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 400, { error: 'Unsupported model add kind.' });
      return;
    }

    // Inspector
    if (method === 'GET' && pathname === '/api/inspect') {
      sendJson(res, 200, await backend.inspector());
      return;
    }
    if (method === 'POST' && pathname === '/api/inspect/exclude') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.inspectorExcludeContextItem(body as InspectorContextExcludeRequest));
      return;
    }
    if (method === 'POST' && pathname === '/api/inspect/memory') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.inspectorControlMemory(body as InspectorMemoryControlRequest));
      return;
    }
    if (method === 'GET' && pathname === '/api/inspect/memory-search') {
      const q = parsedUrl.searchParams.get('q') ?? '';
      sendJson(res, 200, await backend.inspectorSearchMemories(q));
      return;
    }

    // CodeGraph
    if (method === 'POST' && pathname === '/api/codegraph') {
      if (backend.codeGraph === undefined) {
        sendJson(res, 501, { error: 'CodeGraph is not available.' });
        return;
      }
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.codeGraph(body as Omit<CodeGraphRequest, 'cwd'>));
      return;
    }

    // Oracles
    if (method === 'GET' && pathname === '/api/oracles') {
      if (backend.listOracles === undefined) {
        sendJson(res, 501, { error: 'Oracles are not available.' });
        return;
      }
      sendJson(res, 200, await backend.listOracles());
      return;
    }
    if (method === 'POST' && pathname === '/api/oracles/check') {
      if (backend.checkOracles === undefined) {
        sendJson(res, 501, { error: 'Oracles are not available.' });
        return;
      }
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.checkOracles(body as Omit<OracleCheckRequest, 'cwd'>));
      return;
    }
    if (method === 'POST' && pathname === '/api/oracles/evolve') {
      if (backend.evolveOracles === undefined) {
        sendJson(res, 501, { error: 'Oracles are not available.' });
        return;
      }
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.evolveOracles(body as Omit<OracleEvolveRequest, 'cwd'>));
      return;
    }
    if (method === 'POST' && pathname === '/api/oracles/mutate') {
      if (backend.mutateOracle === undefined) {
        sendJson(res, 501, { error: 'Oracles are not available.' });
        return;
      }
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.mutateOracle(body as Omit<OracleMutateRequest, 'cwd'>));
      return;
    }

    // Visual Proof & Workspace Changes
    if (method === 'POST' && pathname === '/api/proof/run') {
      if (backend.runAppProof === undefined) {
        sendJson(res, 501, { error: 'AppProof is not available.' });
        return;
      }
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.runAppProof(body as Omit<AppProofRequest, 'cwd'>));
      return;
    }
    if (method === 'GET' && pathname === '/api/proof/changes') {
      const requestedCwd = parsedUrl.searchParams.get('cwd')?.trim();
      if (requestedCwd !== undefined && requestedCwd !== '') {
        if (desktop === undefined) {
          sendJson(res, 403, { error: 'Cross-folder proof view is unavailable.' });
          return;
        }
        const activeCwd = desktop.cwd();
        const canonicalRequested = await canonicalizeFolder(requestedCwd, ports.interrupt);
        const canonicalActive = await canonicalizeFolder(activeCwd, ports.interrupt);
        if (canonicalRequested !== canonicalActive) {
          const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt));
          const allowedPaths = new Set<string>();
          for (const bot of snap.bots) {
            allowedPaths.add(await canonicalizeFolder(bot.cwd, ports.interrupt));
            if (bot.worktreePath !== undefined) {
              allowedPaths.add(await canonicalizeFolder(bot.worktreePath, ports.interrupt));
            }
          }
          for (const run of snap.runs) {
            if (run.worktreePath !== undefined) {
              allowedPaths.add(await canonicalizeFolder(run.worktreePath, ports.interrupt));
            }
          }
          if (!allowedPaths.has(canonicalRequested)) {
            const factorySnap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
            if (factorySnap !== undefined) {
              for (const item of factorySnap.items) {
                allowedPaths.add(await canonicalizeFolder(item.cwd, ports.interrupt));
                if (item.worktreePath !== undefined) {
                  allowedPaths.add(await canonicalizeFolder(item.worktreePath, ports.interrupt));
                }
              }
            }
          }
          if (!allowedPaths.has(canonicalRequested)) {
            sendJson(res, 403, { error: 'Requested folder is not an active workspace or bot worktree.' });
            return;
          }
        }
        sendJson(res, 200, await desktop.withBotClient((client) => client.workspaceChanges({ cwd: canonicalRequested }, ports.interrupt)));
        return;
      }
      if (backend.workspaceChanges === undefined) {
        sendJson(res, 501, { error: 'Workspace changes view is not available.' });
        return;
      }
      sendJson(res, 200, await backend.workspaceChanges());
      return;
    }
    if (method === 'GET' && pathname === '/api/worktrees') {
      if (backend.manageWorktree === undefined) {
        sendJson(res, 501, { error: 'Worktree management is not available.' });
        return;
      }
      sendJson(res, 200, await backend.manageWorktree({ action: 'compare', includePullRequests: false }));
      return;
    }
    if (method === 'POST' && pathname === '/api/worktrees') {
      if (backend.manageWorktree === undefined) {
        sendJson(res, 501, { error: 'Worktree management is not available.' });
        return;
      }
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.manageWorktree(body as import('@momonga/protocol').WorktreeActionRequest));
      return;
    }

    // Settings
    if (method === 'GET' && pathname === '/api/settings') {
      const [snapshot, mandate] = await Promise.all([
        backend.settings(),
        backend.projectMandate?.().catch(() => undefined) ?? Promise.resolve(undefined),
      ]);
      const hasSnapshotShape = isRecord(snapshot) && Array.isArray(snapshot.layers) && isRecord(snapshot.defaults);
      const rows: WebUiSettingRowMeta[] = settingLeaves(SETTINGS_SCHEMA).map((leaf) => {
        const meta = SETTING_ROWS[leaf.key];
        const rawEnums = Array.isArray(leaf.schema['enum'])
          ? (leaf.schema['enum'] as readonly unknown[]).map(String)
          : isRecord(leaf.schema['items']) && Array.isArray(leaf.schema['items']['enum'])
            ? (leaf.schema['items']['enum'] as readonly unknown[]).map(String)
            : undefined;
        const description = typeof leaf.schema['description'] === 'string' ? leaf.schema['description'] : undefined;
        const effective = hasSnapshotShape ? currentOf(snapshot, leaf.path) : undefined;
        return {
          key: leaf.key,
          label: meta?.label ?? leaf.key,
          section: meta?.section ?? 'Display',
          readPoint: settingReadPointOf(leaf.key, SETTING_READ_POINTS),
          kind: leaf.kind,
          ...(effective === undefined || effective.value === undefined ? {} : { value: effective.value }),
          ...(effective === undefined ? {} : { source: effective.source }),
          ...(rawEnums === undefined ? {} : { enumValues: rawEnums }),
          ...(description === undefined ? {} : { description }),
        };
      });
      sendJson(res, 200, {
        snapshot,
        layers: ['user', 'project', 'local'],
        sections: [...SETTING_SECTIONS],
        rows,
        ...(mandate === undefined ? {} : { mandate }),
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/settings') {
      const body = await readJsonBody(req);
      const layer = stringField(body, 'layer') as SettingsLayer | undefined;
      const operation = body['operation'] as SettingsOperation | undefined;
      if (layer === undefined || !isRecord(operation)) {
        sendJson(res, 400, { error: 'layer and operation are required.' });
        return;
      }
      const result = await backend.editSettings(layer, operation, new AbortController().signal);
      await hub.refreshDisplaySettings();
      sendJson(res, 200, result);
      return;
    }
    if (method === 'POST' && pathname === '/api/settings/mandate') {
      const body = await readJsonBody(req);
      const document = body['document'];
      if (!isRecord(document)) {
        sendJson(res, 400, { error: 'document must be a JSON object.' });
        return;
      }
      await backend.writeProjectMandate(document, new AbortController().signal);
      const mandate = await backend.projectMandate?.().catch(() => undefined);
      sendJson(res, 200, { ok: true, ...(mandate === undefined ? {} : { mandate }) });
      return;
    }

    // Memories & rules
    if (method === 'GET' && pathname === '/api/memories') {
      const scope = parsedUrl.searchParams.get('scope');
      const state = parsedUrl.searchParams.get('state');
      const filter: MemoryFilter = {
        ...(scope ? { scope: scope as NonNullable<MemoryFilter['scope']> } : {}),
        ...(state ? { state: state as NonNullable<MemoryFilter['state']> } : {}),
      };
      sendJson(res, 200, { memories: await backend.memories(filter), rules: await backend.rules().catch(() => []) });
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/memories/')) {
      const rest = pathname.slice('/api/memories/'.length);
      const slash = rest.lastIndexOf('/');
      if (slash <= 0) {
        sendJson(res, 400, { error: 'Expected /api/memories/:id/:action.' });
        return;
      }
      const id = decodeURIComponent(rest.slice(0, slash));
      const action = rest.slice(slash + 1);
      const body = await readJsonBody(req);
      if (action === 'accept') sendJson(res, 200, await backend.acceptMemory(id));
      else if (action === 'reject') sendJson(res, 200, await backend.rejectMemory(id));
      else if (action === 'restore') sendJson(res, 200, await backend.restoreMemory(id));
      else if (action === 'delete') {
        await backend.deleteMemory(id);
        sendJson(res, 200, { ok: true });
      } else if (action === 'edit') {
        const text = stringField(body, 'text');
        if (text === undefined) {
          sendJson(res, 400, { error: 'text is required.' });
          return;
        }
        sendJson(res, 200, await backend.editMemory(id, text));
      } else {
        sendJson(res, 400, { error: `Unknown memory action ${action}.` });
      }
      return;
    }
    if (method === 'GET' && pathname === '/api/rules') {
      sendJson(res, 200, await backend.rules());
      return;
    }
    if (method === 'POST' && pathname === '/api/rules') {
      const body = await readJsonBody(req);
      sendJson(res, 200, await backend.addRule(body as Parameters<TuiBackend['addRule']>[0]));
      return;
    }
    if (method === 'POST' && pathname.startsWith('/api/rules/') && pathname.endsWith('/retire')) {
      const id = decodeURIComponent(pathname.slice('/api/rules/'.length, -'/retire'.length));
      sendJson(res, 200, await backend.retireRule(id));
      return;
    }

    // Extensions & files & network
    if (method === 'GET' && pathname === '/api/extensions') {
      const [mcp, folderMcp, skills, agents, network] = await Promise.all([
        backend.mcpServers().catch(() => []),
        backend.folderMcpServers().catch(() => []),
        backend.skills().catch(() => ({ skills: [] })),
        backend.agents().catch(() => ({ agents: [], errors: [] })),
        backend.network(new AbortController().signal).catch(() => undefined),
      ]);
      sendJson(res, 200, { mcp, folderMcp, skills, agents, network });
      return;
    }
    if (method === 'GET' && pathname === '/api/files') {
      sendJson(res, 200, await backend.userInput.fileCandidates(new AbortController().signal));
      return;
    }
    if (method === 'GET' && pathname === '/api/network') {
      sendJson(res, 200, await backend.network(new AbortController().signal));
      return;
    }

    // Shell & Terminal
    if (method === 'POST' && pathname === '/api/shell') {
      const body = await readJsonBody(req);
      const command = stringField(body, 'command') ?? '';
      const include = body['include'] !== false;
      void hub.runUserShell(command, include);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/shell/stop') {
      await hub.stopUserShell();
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/terminal/open') {
      const body = await readJsonBody(req);
      const cols = typeof body['cols'] === 'number' ? body['cols'] : undefined;
      const rows = typeof body['rows'] === 'number' ? body['rows'] : undefined;
      sendJson(res, 200, await hub.openTerminal(cols, rows));
      return;
    }
    if (method === 'POST' && pathname === '/api/terminal/close') {
      sendJson(res, 200, await hub.closeTerminal());
      return;
    }
    if (method === 'POST' && pathname === '/api/terminal/input') {
      const body = await readJsonBody(req);
      const data = stringField(body, 'data') ?? '';
      hub.writeTerminal(data);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (method === 'POST' && pathname === '/api/terminal/resize') {
      const body = await readJsonBody(req);
      const cols = typeof body['cols'] === 'number' ? body['cols'] : 100;
      const rows = typeof body['rows'] === 'number' ? body['rows'] : 28;
      hub.resizeTerminal(cols, rows);
      sendJson(res, 200, { ok: true });
      return;
    }

    // Desktop & Bot Mode routes
    if (method === 'GET' && pathname === '/api/desktop/status') {
      let botCounts = { pausedAll: false, activeBots: 0, runningBotRuns: 0, pendingApprovals: 0, unreadInbox: 0 };
      if (desktop !== undefined) {
        try {
          const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt));
          botCounts = {
            pausedAll: snap.pausedAll,
            activeBots: snap.activeBots,
            runningBotRuns: snap.runningBotRuns,
            pendingApprovals: snap.pendingApprovals,
            unreadInbox: snap.unreadInbox,
          };
        } catch {
          // Bot status unavailable while daemon is stopped.
        }
      }
      sendJson(res, 200, {
        desktopMode: desktop?.desktopMode === true,
        cwd: desktop?.cwd() ?? hub.snapshot().cwd,
        recentFolders: desktop?.recentFolders() ?? [hub.snapshot().cwd],
        ...botCounts,
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/desktop/folder') {
      if (desktop === undefined) {
        sendJson(res, 501, { error: 'Folder switching is unavailable.' });
        return;
      }
      const body = await readJsonBody(req);
      const folder = stringField(body, 'folder')?.trim();
      if (folder === undefined || folder === '') {
        sendJson(res, 400, { error: 'folder is required.' });
        return;
      }
      const switched = await desktop.switchFolder(folder);
      backend = switched.backend;
      hub = switched.hub;
      for (const client of sseClients) client.rebind();
      sendJson(res, 200, {
        ok: true,
        cwd: switched.cwd,
        recentFolders: desktop.recentFolders(),
      });
      return;
    }
    if (method === 'POST' && pathname === '/api/desktop/shutdown') {
      if (desktop === undefined || !desktop.desktopMode) {
        sendJson(res, 403, { error: 'Shutdown route is only available in desktop mode.' });
        return;
      }
      sendJson(res, 200, { ok: true });
      ports.timers.setTimeout(() => desktop.shutdown(), DESKTOP_SHUTDOWN_GRACE_MS);
      return;
    }

    if (pathname.startsWith('/api/bots')) {
      if (desktop === undefined) {
        sendJson(res, 501, { error: 'Bot mode is unavailable.' });
        return;
      }
      if (method === 'GET' && pathname === '/api/bots/status') {
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt));
        sendJson(res, 200, snap);
        return;
      }
      if (method === 'POST' && pathname === '/api/bots') {
        const body = (await readJsonBody(req)) as unknown as BotCreateRequest;
        const created = await desktop.withBotClient((client) => client.createBot(body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
        sendJson(res, 201, created);
        return;
      }
      if (method === 'POST' && pathname === '/api/bots/pause-all') {
        const body = await readJsonBody(req);
        const reason = stringField(body, 'reason');
        const snap = await desktop.withBotClient((client) => client.pauseAllBots(reason, ports.interrupt));
        broadcastBotStatus(snap);
        sendJson(res, 200, snap);
        return;
      }
      if (method === 'POST' && pathname === '/api/bots/resume-all') {
        const snap = await desktop.withBotClient((client) => client.resumeAllBots(ports.interrupt));
        broadcastBotStatus(snap);
        sendJson(res, 200, snap);
        return;
      }
      if (method === 'POST' && pathname === '/api/bots/handoff') {
        const body = (await readJsonBody(req)) as unknown as BotHandoffRequest;
        const resBody = await desktop.withBotClient((client) => client.handoffBot(body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
        sendJson(res, 200, resBody);
        return;
      }
      if (method === 'POST' && pathname === '/api/bots/routines') {
        const body = (await readJsonBody(req)) as unknown as BotRoutineCreateRequest;
        const resBody = await desktop.withBotClient((client) => client.createBotRoutine(body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
        sendJson(res, resBody.dryRun ? 200 : 201, resBody);
        return;
      }
      if (pathname.startsWith('/api/bots/routines/')) {
        const routineId = decodeSegment(pathname.slice('/api/bots/routines/'.length));
        if (routineId === undefined || routineId === '') {
          sendJson(res, 400, { error: 'Invalid routine id encoding.' });
          return;
        }
        if (method === 'PATCH') {
          const body = (await readJsonBody(req)) as unknown as BotRoutineUpdateRequest;
          const resBody = await desktop.withBotClient((client) => client.updateBotRoutine(routineId, body, ports.interrupt));
          const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
          if (snap !== undefined) broadcastBotStatus(snap);
          sendJson(res, 200, resBody);
          return;
        }
        if (method === 'DELETE') {
          await desktop.withBotClient((client) => client.deleteBotRoutine(routineId, ports.interrupt));
          const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
          if (snap !== undefined) broadcastBotStatus(snap);
          sendJson(res, 200, { ok: true });
          return;
        }
      }
      if (method === 'GET' && pathname === '/api/bots/inbox') {
        const unread = parsedUrl.searchParams.get('unread') === '1' || parsedUrl.searchParams.get('unread') === 'true';
        sendJson(res, 200, await desktop.withBotClient((client) => client.listBotInbox(unread, ports.interrupt)));
        return;
      }
      if (method === 'POST' && pathname.startsWith('/api/bots/inbox/') && pathname.endsWith('/read')) {
        const itemId = decodeSegment(pathname.slice('/api/bots/inbox/'.length, -'/read'.length));
        if (itemId === undefined || itemId === '') {
          sendJson(res, 400, { error: 'Invalid inbox item id encoding.' });
          return;
        }
        const updated = await desktop.withBotClient((client) => client.markBotInboxRead(itemId, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
        sendJson(res, 200, updated);
        return;
      }
      if (method === 'POST' && pathname.startsWith('/api/bots/inbox/') && pathname.endsWith('/resolve')) {
        const itemId = decodeSegment(pathname.slice('/api/bots/inbox/'.length, -'/resolve'.length));
        if (itemId === undefined || itemId === '') {
          sendJson(res, 400, { error: 'Invalid inbox item id encoding.' });
          return;
        }
        const body = await readJsonBody(req);
        const decision = stringField(body, 'decision');
        if (decision === undefined || !isBotInboxResolveDecision(decision)) {
          sendJson(res, 400, { error: 'decision must be allow_once, always_allow, or deny.' });
          return;
        }
        const updated = await desktop.withBotClient((client) =>
          client.resolveBotInbox(itemId, decision as BotInboxResolveDecision, ports.interrupt),
        );
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
        sendJson(res, 200, updated);
        return;
      }
      if (method === 'POST' && pathname.startsWith('/api/bots/') && pathname.endsWith('/run')) {
        const botId = decodeSegment(pathname.slice('/api/bots/'.length, -'/run'.length));
        if (botId === undefined || botId === '') {
          sendJson(res, 400, { error: 'Invalid bot id encoding.' });
          return;
        }
        const body = (await readJsonBody(req)) as unknown as BotTriggerRequest;
        const resBody = await desktop.withBotClient((client) => client.triggerBot(botId, body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastBotStatus(snap);
        sendJson(res, resBody.dryRun ? 200 : resBody.accepted ? 202 : 200, resBody);
        return;
      }
      if (pathname.startsWith('/api/bots/')) {
        const botId = decodeSegment(pathname.slice('/api/bots/'.length));
        if (botId === undefined || botId === '') {
          sendJson(res, 400, { error: 'Invalid bot id encoding.' });
          return;
        }
        if (method === 'GET') {
          sendJson(res, 200, await desktop.withBotClient((client) => client.getBot(botId, ports.interrupt)));
          return;
        }
        if (method === 'PATCH') {
          const body = (await readJsonBody(req)) as unknown as BotUpdateRequest;
          const updated = await desktop.withBotClient((client) => client.updateBot(botId, body, ports.interrupt));
          const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
          if (snap !== undefined) broadcastBotStatus(snap);
          sendJson(res, 200, updated);
          return;
        }
        if (method === 'DELETE') {
          await desktop.withBotClient((client) => client.deleteBot(botId, ports.interrupt));
          const snap = await desktop.withBotClient((client) => client.botStatus(ports.interrupt)).catch(() => undefined);
          if (snap !== undefined) broadcastBotStatus(snap);
          sendJson(res, 200, { ok: true });
          return;
        }
      }
    }

    if (pathname.startsWith('/api/factory')) {
      if (desktop === undefined) {
        sendJson(res, 501, { error: 'MomongaFactory is not available in this session.' });
        return;
      }
      if (method === 'GET' && pathname === '/api/factory/status') {
        sendJson(res, 200, await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)));
        return;
      }
      if (method === 'POST' && pathname === '/api/factory/items') {
        const body = (await readJsonBody(req)) as unknown as FactoryCreateItemRequest;
        const result = await desktop.withBotClient((client) => client.createFactoryItem(body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastFactoryStatus(snap);
        sendJson(res, result.dryRun ? 200 : 201, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/factory/approve-all') {
        const body = await readJsonBody(req);
        let lane: FactoryLane | undefined;
        if (typeof body['lane'] === 'string') {
          if (!isFactoryLane(body['lane'])) {
            sendJson(res, 400, { error: 'lane must be build or improve.' });
            return;
          }
          lane = body['lane'];
        }
        const result = await desktop.withBotClient((client) => client.approveAllFactoryItems(lane, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastFactoryStatus(snap);
        sendJson(res, 200, result);
        return;
      }
      if (method === 'POST' && pathname === '/api/factory/pause') {
        const body = await readJsonBody(req);
        const reason = typeof body['reason'] === 'string' ? body['reason'] : undefined;
        const snap = await desktop.withBotClient((client) => client.pauseFactory(reason, ports.interrupt));
        broadcastFactoryStatus(snap);
        sendJson(res, 200, snap);
        return;
      }
      if (method === 'POST' && pathname === '/api/factory/resume') {
        const snap = await desktop.withBotClient((client) => client.resumeFactory(ports.interrupt));
        broadcastFactoryStatus(snap);
        sendJson(res, 200, snap);
        return;
      }
      if (method === 'PATCH' && pathname === '/api/factory/config') {
        const body = (await readJsonBody(req)) as unknown as FactoryUpdateConfigRequest;
        const config = await desktop.withBotClient((client) => client.updateFactoryConfig(body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastFactoryStatus(snap);
        sendJson(res, 200, config);
        return;
      }
      if (method === 'POST' && pathname.startsWith('/api/factory/items/') && pathname.endsWith('/dispatch')) {
        const itemId = decodeSegment(pathname.slice('/api/factory/items/'.length, -'/dispatch'.length));
        if (itemId === undefined || itemId === '') {
          sendJson(res, 400, { error: 'Invalid factory item id encoding.' });
          return;
        }
        const body = (await readJsonBody(req)) as unknown as FactoryDispatchRequest;
        const result = await desktop.withBotClient((client) => client.dispatchFactoryItem(itemId, body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastFactoryStatus(snap);
        sendJson(res, result.dryRun ? 200 : 202, result);
        return;
      }
      if (method === 'POST' && pathname.startsWith('/api/factory/items/') && pathname.endsWith('/approve')) {
        const itemId = decodeSegment(pathname.slice('/api/factory/items/'.length, -'/approve'.length));
        if (itemId === undefined || itemId === '') {
          sendJson(res, 400, { error: 'Invalid factory item id encoding.' });
          return;
        }
        const body = (await readJsonBody(req)) as unknown as FactoryApproveRequest;
        const result = await desktop.withBotClient((client) => client.approveFactoryItem(itemId, body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastFactoryStatus(snap);
        sendJson(res, 200, result);
        return;
      }
      if (method === 'POST' && pathname.startsWith('/api/factory/items/') && pathname.endsWith('/reject')) {
        const itemId = decodeSegment(pathname.slice('/api/factory/items/'.length, -'/reject'.length));
        if (itemId === undefined || itemId === '') {
          sendJson(res, 400, { error: 'Invalid factory item id encoding.' });
          return;
        }
        const body = (await readJsonBody(req)) as unknown as FactoryRejectRequest;
        const result = await desktop.withBotClient((client) => client.rejectFactoryItem(itemId, body, ports.interrupt));
        const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
        if (snap !== undefined) broadcastFactoryStatus(snap);
        sendJson(res, 200, result);
        return;
      }
      if (pathname.startsWith('/api/factory/items/')) {
        const itemId = decodeSegment(pathname.slice('/api/factory/items/'.length));
        if (itemId === undefined || itemId === '') {
          sendJson(res, 400, { error: 'Invalid factory item id encoding.' });
          return;
        }
        if (method === 'GET') {
          sendJson(res, 200, await desktop.withBotClient((client) => client.getFactoryItem(itemId, ports.interrupt)));
          return;
        }
        if (method === 'DELETE') {
          await desktop.withBotClient((client) => client.deleteFactoryItem(itemId, ports.interrupt));
          const snap = await desktop.withBotClient((client) => client.factoryStatus(ports.interrupt)).catch(() => undefined);
          if (snap !== undefined) broadcastFactoryStatus(snap);
          sendJson(res, 200, { ok: true });
          return;
        }
      }
    }

    sendJson(res, 404, { error: `Unknown API route ${method} ${pathname}.` });
  };

  const requestListener = (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(req, res).catch((error) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (error instanceof PayloadTooLargeError) sendJson(res, 413, { error: error.message });
      else if (error instanceof InvalidJsonError) sendJson(res, 400, { error: error.message });
      else sendJson(res, 500, { error: describeFailure(error) });
    });
  };

  const server = createServer(requestListener);

  const bindHost = lan ? '0.0.0.0' : '127.0.0.1';
  if (options.port !== undefined) {
    boundPort = await listenOn(server, bindHost, options.port);
  } else {
    try {
      boundPort = await listenOn(server, bindHost, WEBUI_DEFAULT_PORT);
    } catch (error) {
      const code = isRecord(error) && typeof error['code'] === 'string' ? error['code'] : undefined;
      if (code !== 'EADDRINUSE') throw error;
      boundPort = await listenOn(server, bindHost, 0);
    }
  }

  const botStreamAbort = new AbortController();
  let botStreamTask: Promise<void> | undefined;
  let botStreamStarted = false;
  const ensureBotStream = (): void => {
    if (desktop === undefined || botStreamStarted || botStreamAbort.signal.aborted) return;
    botStreamStarted = true;
    const loop = async (): Promise<void> => {
      let retryMs = BOT_STREAM_RETRY_INITIAL_MS;
      while (!botStreamAbort.signal.aborted && sseClients.size > 0) {
        try {
          await desktop.withBotClient(async (client) => {
            if (typeof client.streamBotEvents !== 'function') return;
            retryMs = BOT_STREAM_RETRY_INITIAL_MS;
            await client.streamBotEvents((snap) => broadcastBotStatus(snap), botStreamAbort.signal);
          });
        } catch {
          // Daemon may be stopped or restarting; retry with backoff while clients are attached.
        }
        if (botStreamAbort.signal.aborted || sseClients.size === 0) break;
        await new Promise<void>((resolve) => {
          const timer = ports.timers.setTimeout(() => {
            botStreamAbort.signal.removeEventListener('abort', onAbort);
            resolve();
          }, retryMs);
          const onAbort = (): void => {
            ports.timers.clearTimeout(timer);
            resolve();
          };
          botStreamAbort.signal.addEventListener('abort', onAbort, { once: true });
        });
        retryMs = Math.min(retryMs * 2, BOT_STREAM_RETRY_MAX_MS);
      }
      botStreamStarted = false;
    };
    botStreamTask = loop();
  };

  const factoryStreamAbort = new AbortController();
  let factoryStreamTask: Promise<void> | undefined;
  let factoryStreamStarted = false;
  const ensureFactoryStream = (): void => {
    if (desktop === undefined || factoryStreamStarted || factoryStreamAbort.signal.aborted) return;
    factoryStreamStarted = true;
    const loop = async (): Promise<void> => {
      let retryMs = FACTORY_STREAM_RETRY_INITIAL_MS;
      while (!factoryStreamAbort.signal.aborted && sseClients.size > 0) {
        try {
          await desktop.withBotClient(async (client) => {
            if (typeof client.streamFactoryEvents !== 'function') return;
            retryMs = FACTORY_STREAM_RETRY_INITIAL_MS;
            await client.streamFactoryEvents((snap) => broadcastFactoryStatus(snap), factoryStreamAbort.signal);
          });
        } catch {
          // Daemon may be stopped or restarting; retry with backoff while clients are attached.
        }
        if (factoryStreamAbort.signal.aborted || sseClients.size === 0) break;
        await new Promise<void>((resolve) => {
          const timer = ports.timers.setTimeout(() => {
            factoryStreamAbort.signal.removeEventListener('abort', onAbort);
            resolve();
          }, retryMs);
          const onAbort = (): void => {
            ports.timers.clearTimeout(timer);
            resolve();
          };
          factoryStreamAbort.signal.addEventListener('abort', onAbort, { once: true });
        });
        retryMs = Math.min(retryMs * 2, FACTORY_STREAM_RETRY_MAX_MS);
      }
      factoryStreamStarted = false;
    };
    factoryStreamTask = loop();
  };

  const originalSseAdd = sseClients.add.bind(sseClients);
  sseClients.add = (handle) => {
    const res = originalSseAdd(handle);
    ensureBotStream();
    ensureFactoryStream();
    return res;
  };

  return {
    info: serverInfo,
    terminalQr: () => {
      const primary = serverInfo().tokenizedLanUrls[0];
      return primary === undefined ? undefined : renderQrTerminal(primary);
    },
    close: async () => {
      botStreamAbort.abort();
      factoryStreamAbort.abort();
      for (const client of [...sseClients]) client.close();
      await botStreamTask?.catch(() => undefined);
      await factoryStreamTask?.catch(() => undefined);
      await closeLanServers();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
};
