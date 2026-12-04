import type { OpenTerminalRequest, OpenTerminalResponse, TerminalView } from '@momonga/protocol';
import type { RuntimeStore, Session } from '@momonga/store';
import type { OpenedTerminal, TerminalPlace, TerminalPort } from '../ports.ts';
import { TerminalStartError } from '../terminal-start-error.ts';
import type { Handler, RouteRegistrar } from './app.ts';
import { notFound, terminalStartFailed, terminalUnsupportedPlatform } from './errors.ts';
import { JSON_MEDIA_TYPES, readJson, validateBody } from './request.ts';

export type TerminalRoutesDeps = {
  store: Pick<RuntimeStore, 'getSession'>;
  terminal: TerminalPort;
  platform: NodeJS.Platform;
  maxBodyBytes: number;
  closeSignal: AbortSignal;
  refuseWhileRetiring(): void;
};

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

const viewOf = (place: TerminalPlace): TerminalView => ({ terminalId: place.terminalId, socket: place.socket, version: place.version });

const openedBodyOf = (opened: OpenedTerminal): OpenTerminalResponse =>
  opened.existing
    ? { terminal: viewOf(opened.place) }
    : { terminal: viewOf(opened.place), notices: { rules: true, ...(opened.unprotected === undefined ? {} : { unprotected: opened.unprotected }) } };

export const registerTerminalRoutes = (route: RouteRegistrar, deps: TerminalRoutesDeps): void => {
  const { store, terminal } = deps;
  const onWindows = deps.platform === 'win32';

  const requireSession = (id: string): Session => {
    const session = store.getSession(id);
    if (session === undefined) throw notFound(`session ${id} does not exist`);
    return session;
  };

  const signalOf = (request: Request): AbortSignal => AbortSignal.any([request.signal, deps.closeSignal]);

  const read: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    if (onWindows) return json({ terminal: null });
    const place = await terminal.find(session.id, signalOf(context.req.raw));
    return json({ terminal: place === undefined ? null : viewOf(place) });
  };

  const open: Handler = async (context) => {
    deps.refuseWhileRetiring();
    const session = requireSession(context.req.param('id') ?? '');
    const size = validateBody<OpenTerminalRequest>('OpenTerminalRequest', await readJson(context.req.raw, JSON_MEDIA_TYPES, deps.maxBodyBytes));
    if (onWindows) throw terminalUnsupportedPlatform();
    try {
      return json(openedBodyOf(await terminal.open(session, { cols: size.cols, rows: size.rows }, { signal: signalOf(context.req.raw), admit: deps.refuseWhileRetiring })));
    } catch (error) {
      if (error instanceof TerminalStartError) throw terminalStartFailed(error.message);
      throw error;
    }
  };

  const close: Handler = async (context) => {
    const session = requireSession(context.req.param('id') ?? '');
    if (onWindows) return json({ closed: false });
    return json({ closed: await terminal.close(session.id, signalOf(context.req.raw)) });
  };

  const list: Handler = async (context) => {
    if (onWindows) return json({ terminals: [] });
    const places = await terminal.all(signalOf(context.req.raw));
    return json({ terminals: places.map((place) => ({ sessionId: place.sessionId, ...viewOf(place) })) });
  };

  route('/v1/sessions/:id/terminal', { GET: read, POST: open, DELETE: close }, { person: ['GET', 'POST', 'DELETE'] });
  route('/v1/terminals', { GET: list }, { person: ['GET'] });
};
