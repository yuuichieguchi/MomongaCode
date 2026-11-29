import { loadMcpServers } from '@momonga/config';
import type { FlagApproval, McpServerEntry, SettingsUse } from '@momonga/config';
import { AUTHORIZATION_WAIT_MS, CredentialStoreError, canonicalJson, nodeFileSystem, sha256Hex } from '@momonga/foundation';
import type { Clock, JsonLogger } from '@momonga/foundation';
import { McpAuthorizationError } from '@momonga/mcp';
import type { McpAuthorizingPool, McpHeadersHelper, McpMarkerOptions, McpPoolOptions, McpRemotePorts, StdioLaunch } from '@momonga/mcp';
import type { McpAuthorizationView, McpServerView } from '@momonga/protocol';
import type { RuntimeStore, Session } from '@momonga/store';
import type { ToolEnv } from '../ports.ts';
import { invalidRequest, notFound } from '../service/errors.ts';
import type { ServiceTimers } from '../service/timers.ts';
import { asError } from './as-error.ts';
import { POOL_IDLE_CLOSE_MS } from './constants.ts';
import type { NetworkOf } from './network-derivation.ts';
import type { SettingsComposition, UserSnapshot } from './settings-port.ts';
import { clientValuesOf, poolKeyPartsOf } from './client-values.ts';
import { createHeadersHelper } from './mcp-headers-helper.ts';
import type { HeadersHelperHost } from './mcp-headers-helper.ts';

export type McpFolder = { cwd: string; env: Readonly<Record<string, string>> };

export type McpScope = Pick<Session, 'id' | 'cwd' | 'env' | 'mcpServers'>;

const folderScopeId = (cwd: string): string => `folder:${sha256Hex(cwd)}`;

const folderScope = (folder: McpFolder): McpScope => ({ id: folderScopeId(folder.cwd), cwd: folder.cwd, env: { ...folder.env }, mcpServers: {} });

export type McpAdmin = {
  servers(sessionId: string, signal: AbortSignal, clientId?: string): Promise<McpServerView[]>;
  warnings(sessionId: string, signal: AbortSignal): Promise<string[]>;
  startAuthorization(sessionId: string, name: string, signal: AbortSignal, clientId?: string): Promise<McpAuthorizationView>;
  authorization(sessionId: string, name: string): McpAuthorizationView | undefined;
  cancelAuthorization(sessionId: string, name: string): boolean;
  folderServers(folder: McpFolder, signal: AbortSignal, clientId?: string): Promise<McpServerView[]>;
  startFolderAuthorization(folder: McpFolder, name: string, signal: AbortSignal, clientId?: string): Promise<McpAuthorizationView>;
  folderAuthorization(cwd: string, name: string): McpAuthorizationView | undefined;
  cancelFolderAuthorization(cwd: string, name: string): boolean;
  pendingAuthorizations(): number;
  close(graceMs: number): Promise<void>;
};

export type McpAdminOptions = {
  home: string;
  store: Pick<RuntimeStore, 'getSession' | 'clients'>;
  clock: Clock;
  timers: ServiceTimers;
  logger: JsonLogger;
  report(error: unknown): void;
  settings: Pick<SettingsComposition, 'envFor' | 'referenceEnvFor' | 'admitUserSnapshot' | 'keptLayers' | 'trustOracle' | 'recordFlagApprovals'>;
  helper: HeadersHelperHost;
  remote: Omit<McpRemotePorts, 'network'>;
  network: NetworkOf;
  createPool(options: McpPoolOptions): McpAuthorizingPool;
  clientVersion: string;
  readCloseGraceMs(): number;
  readConnectTimeoutMs(): number | undefined;
  markers?: McpMarkerOptions;
  launch: StdioLaunch;
  onAuthorizationEnded?: () => void;
};

type ProbePool = { pool: McpAuthorizingPool; users: number; idle?: unknown };

type Attempt = {
  view: McpAuthorizationView;
  controller: AbortController;
  surfaced: Promise<void>;
  settled: Promise<void>;
};

export const loadSessionMcpServers = (
  options: { home: string; settings: Pick<SettingsComposition, 'trustOracle' | 'keptLayers' | 'referenceEnvFor' | 'recordFlagApprovals'> },
  session: Pick<Session, 'cwd' | 'mcpServers' | 'env'>,
  env: ToolEnv,
  snapshot: UserSnapshot,
  use: SettingsUse,
  signal: AbortSignal,
  clientValues: Readonly<Record<string, string>>,
): ReturnType<typeof loadMcpServers> =>
  options.settings.referenceEnvFor(session, snapshot, signal).then((referenceEnv) => loadMcpServers({
    home: options.home,
    projectDir: session.cwd,
    trust: options.settings.trustOracle,
    env,
    referenceEnv,
    clientValues,
    signal,
    user: snapshot.user,
    kept: options.settings.keptLayers(use),
    sessionServers: session.mcpServers,
    ...(use === 'admit' ? { recordFlagApprovals: (approved: readonly FlagApproval[]) => options.settings.recordFlagApprovals(session.cwd, approved, signal) } : {}),
  }));

const failureOf = (server: string, error: unknown): { code: string; message: string } => {
  if (error instanceof McpAuthorizationError) return { code: error.failure, message: error.message };
  if (error instanceof CredentialStoreError) return { code: error.code, message: error.message };
  return { code: 'error', message: `the authorization of MCP server "${server}" failed: ${asError(error).message}` };
};

const connectTimeoutOf = (connectTimeoutMs: number | undefined): { connectTimeoutMs?: number } => (connectTimeoutMs === undefined ? {} : { connectTimeoutMs });

export const createMcpAdmin = (options: McpAdminOptions): McpAdmin => {
  const { clock, report } = options;
  const attempts = new Map<string, Attempt>();
  const probePools = new Map<string, ProbePool>();
  const closing = new Set<Promise<void>>();

  const sessionOf = (sessionId: string): Session => {
    const session = options.store.getSession(sessionId);
    if (session === undefined) throw notFound(`session ${sessionId} does not exist`);
    return session;
  };

  const serverOf = async (scope: McpScope, name: string, values: Readonly<Record<string, string>>, signal: AbortSignal): Promise<McpServerEntry> => {
    const snapshot = await options.settings.admitUserSnapshot(signal);
    const loaded = await loadSessionMcpServers(options, scope, await options.settings.envFor(scope, signal), snapshot, 'admit', signal, values);
    const entry = loaded.enabled.find((candidate) => candidate.name === name);
    if (entry === undefined) throw notFound(`${scope.cwd} has no enabled MCP server named ${name}`);
    return entry;
  };

  const warningsOf = async (scope: McpScope, signal: AbortSignal): Promise<string[]> => {
    const snapshot = await options.settings.admitUserSnapshot(signal);
    const loaded = await loadSessionMcpServers(options, scope, await options.settings.envFor(scope, signal), snapshot, 'admit', signal, {});
    return [...loaded.warnings];
  };

  const valuesOf = clientValuesOf(options.store.clients);

  const headersHelperOf = async (servers: McpServerEntry[], session: Pick<Session, 'cwd'>, env: ToolEnv, values: Readonly<Record<string, string>>, snapshot: UserSnapshot, signal: AbortSignal): Promise<{ headersHelper: McpHeadersHelper }> => {
    const { helper } = options;
    const folder = await helper.folderSettings(session.cwd, snapshot, signal);
    return { headersHelper: createHeadersHelper(helper, { cwd: session.cwd, env, values, ...folder, servers, connectTimeoutMs: options.readConnectTimeoutMs() }) };
  };

  const poolFor = (servers: McpServerEntry[], session: Pick<Session, 'cwd'>, env: ToolEnv, remote: McpRemotePorts, helper: { headersHelper: McpHeadersHelper }): McpAuthorizingPool =>
    options.createPool({
      servers,
      projectDir: session.cwd,
      baseEnv: { ...env },
      files: nodeFileSystem,
      launch: options.launch,
      clock,
      clientVersion: options.clientVersion,
      timers: options.timers,
      remote,
      closeGraceMs: options.readCloseGraceMs,
      ...connectTimeoutOf(options.readConnectTimeoutMs()),
      ...(options.markers === undefined ? {} : { markers: options.markers }),
      ...helper,
    });

  const keyOf = (scopeId: string, name: string): string => `${scopeId}/${name}`;

  const closeProbePool = (key: string, entry: ProbePool, graceMs: number): void => {
    if (probePools.get(key) !== entry) return;
    probePools.delete(key);
    const settled = entry.pool.close(graceMs).catch(report);
    const tracked = settled.finally(() => {
      closing.delete(tracked);
    });
    closing.add(tracked);
  };

  const acquireProbePool = (key: string, create: () => McpAuthorizingPool): ProbePool => {
    const existing = probePools.get(key);
    const entry = existing ?? { pool: create(), users: 0 };
    if (existing === undefined) probePools.set(key, entry);
    if (entry.idle !== undefined) {
      options.timers.clearTimeout(entry.idle);
      delete entry.idle;
    }
    entry.users += 1;
    return entry;
  };

  const releaseProbePool = (key: string, entry: ProbePool): void => {
    entry.users -= 1;
    if (entry.users === 0) entry.idle = options.timers.setTimeout(() => closeProbePool(key, entry, options.readCloseGraceMs()), POOL_IDLE_CLOSE_MS);
  };

  const serversOf = async (session: McpScope, signal: AbortSignal, clientId: string | undefined): Promise<McpServerView[]> => {
    const snapshot = await options.settings.admitUserSnapshot(signal);
    const env = await options.settings.envFor(session, signal);
    const values = valuesOf(clientId);
    const loaded = await loadSessionMcpServers(options, session, env, snapshot, 'admit', signal, values);
    const network = await options.network(signal);
    const helper = await headersHelperOf(loaded.enabled, session, env, values, snapshot, signal);
    const key = sha256Hex(canonicalJson({ session: session.id, cwd: session.cwd, ...poolKeyPartsOf(loaded.enabled, values, env), network: network.identity }));
    const held = acquireProbePool(key, () => poolFor(loaded.enabled, session, env, { ...options.remote, network: network.outbound }, helper));
    const { pool } = held;
    try {
      const views: McpServerView[] = [];
      for (const entry of loaded.enabled) {
        signal.throwIfAborted();
        const probe = await pool.authState(entry.name, signal);
        const attempt = attempts.get(keyOf(session.id, entry.name));
        const process = pool.diagnostics().find((diagnostics) => diagnostics.server === entry.name);
        views.push({
          name: entry.name,
          scope: entry.scope,
          transport: 'url' in entry.config ? 'http' : 'stdio',
          ...('url' in entry.config ? { url: entry.config.url } : {}),
          auth: probe.state,
          ...(probe.detail === undefined ? {} : { detail: probe.detail }),
          ...(entry.source === undefined ? {} : { source: entry.source }),
          ...(attempt === undefined ? {} : { authorization: { ...attempt.view } }),
          ...(process === undefined || process.stderrTail === '' ? {} : { stderrTail: process.stderrTail }),
          ...(process === undefined || process.exit === null ? {} : { exit: { code: process.exit.code, signal: process.exit.signal } }),
        });
      }
      for (const entry of loaded.pendingApproval) {
        views.push({
          name: entry.name,
          scope: entry.scope,
          transport: 'url' in entry.config ? 'http' : 'stdio',
          ...('url' in entry.config ? { url: entry.config.url } : {}),
          auth: 'not_applicable',
          detail: entry.changed ? 'changed since it was approved' : 'not approved',
          ...(entry.source === undefined ? {} : { source: entry.source }),
          approval: { digest: entry.digest, changed: entry.changed },
        });
      }
      return views;
    } finally {
      releaseProbePool(key, held);
    }
  };

  const startAuthorizationOf = async (session: McpScope, name: string, signal: AbortSignal, clientId: string | undefined): Promise<McpAuthorizationView> => {
    const values = valuesOf(clientId);
    const entry = await serverOf(session, name, values, signal);
    if (!('url' in entry.config)) throw invalidRequest(`MCP server ${name} is a stdio server and has no authorization`, 'name');
    const key = keyOf(session.id, name);
    const running = attempts.get(key);
    if (running?.view.status === 'awaiting_user') return { ...running.view };

    const startedAt = clock.now();
    const view: McpAuthorizationView = { server: name, status: 'awaiting_user', startedAt, expiresAt: startedAt + AUTHORIZATION_WAIT_MS };
    const controller = new AbortController();
    let surface: () => void = () => undefined;
    const surfaced = new Promise<void>((resolve) => {
      surface = resolve;
    });
    const network = await options.network(signal);
    const env = await options.settings.envFor(session, signal);
    const helper = await headersHelperOf([entry], session, env, values, await options.settings.admitUserSnapshot(signal), signal);
    const pool = poolFor([entry], session, env, {
      ...options.remote,
      network: network.outbound,
      openAuthorizationUrl: (url) => {
        view.url = url.href;
        surface();
        return Promise.resolve();
      },
    }, helper);
    const settled = (async (): Promise<void> => {
      try {
        await pool.authorize(name, controller.signal);
        view.status = 'completed';
      } catch (error) {
        view.status = 'failed';
        view.failure = failureOf(name, error);
      } finally {
        surface();
        try {
          await pool.close();
        } finally {
          options.onAuthorizationEnded?.();
        }
      }
    })();
    settled.catch(report);
    attempts.set(key, { view, controller, surfaced, settled });
    await surfaced;
    return { ...view };
  };

  const authorizationOf = (scopeId: string, name: string): McpAuthorizationView | undefined => {
    const key = keyOf(scopeId, name);
    const attempt = attempts.get(key);
    if (attempt === undefined) return undefined;
    if (attempt.view.status !== 'awaiting_user') attempts.delete(key);
    return { ...attempt.view };
  };

  const cancelAuthorizationOf = (scopeId: string, name: string): boolean => {
    const attempt = attempts.get(keyOf(scopeId, name));
    if (attempt === undefined || attempt.view.status !== 'awaiting_user') return false;
    attempt.controller.abort(new Error('authorization was cancelled by the client'));
    return true;
  };

  return {
    servers: async (sessionId, signal, clientId) => serversOf(sessionOf(sessionId), signal, clientId),
    warnings: async (sessionId, signal) => warningsOf(sessionOf(sessionId), signal),
    startAuthorization: async (sessionId, name, signal, clientId) => startAuthorizationOf(sessionOf(sessionId), name, signal, clientId),
    authorization: (sessionId, name) => authorizationOf(sessionOf(sessionId).id, name),
    cancelAuthorization: (sessionId, name) => cancelAuthorizationOf(sessionOf(sessionId).id, name),
    folderServers: (folder, signal, clientId) => serversOf(folderScope(folder), signal, clientId),
    startFolderAuthorization: (folder, name, signal, clientId) => startAuthorizationOf(folderScope(folder), name, signal, clientId),
    folderAuthorization: (cwd, name) => authorizationOf(folderScopeId(cwd), name),
    cancelFolderAuthorization: (cwd, name) => cancelAuthorizationOf(folderScopeId(cwd), name),
    pendingAuthorizations: () => [...attempts.values()].filter((attempt) => attempt.view.status === 'awaiting_user').length,
    close: async (graceMs) => {
      for (const attempt of attempts.values()) attempt.controller.abort(new Error('the runtime is shutting down'));
      for (const [key, entry] of [...probePools]) {
        if (entry.idle !== undefined) options.timers.clearTimeout(entry.idle);
        closeProbePool(key, entry, graceMs);
      }
      await Promise.all([...attempts.values()].map((attempt) => attempt.settled));
      await Promise.all(closing);
    },
  };
};
