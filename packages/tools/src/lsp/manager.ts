import path from 'node:path';
import type { Clock, FileSystem, JsonLogger, ProcessGroupPort, Timing } from '@momonga/foundation';
import { systemClock, systemTiming } from '@momonga/foundation';
import type { LspServerStatusView, LspStatusView } from '@momonga/protocol';
import { ToolExecutionError } from '../types.ts';
import { findExecutable, findWorkspaceRoot, resolveServerSpecs } from './catalog.ts';
import { LspClient } from './client.ts';
import type { LspLaunch } from './client.ts';
import type {
  LspConfigSnapshot,
  LspDiagnostic,
  LspHost,
  LspQueryRequest,
  LspQueryResult,
  LspServerSpec,
} from './types.ts';

export const LSP_IDLE_TIMEOUT_MS = 5 * 60_000;

const CLIENT_INHERITED_ENV_KEYS: readonly string[] = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'NODE_EXTRA_CA_CERTS',
  'GOPATH',
  'GOMODCACHE',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'VIRTUAL_ENV',
  'CONDA_PREFIX',
  'UV_CACHE_DIR',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'SYSTEMROOT',
  'COMSPEC',
  'MOMONGA_TEST_TOOL_MARKER',
];

const serverEnvOf = (baseEnv: Readonly<Record<string, string>>, overrides?: Readonly<Record<string, string>>): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const key of CLIENT_INHERITED_ENV_KEYS) {
    const value = baseEnv[key];
    if (value !== undefined && !value.startsWith('()')) env[key] = value;
  }
  return overrides === undefined ? env : { ...env, ...overrides };
};

type LiveEntry = {
  readonly key: string;
  readonly spec: LspServerSpec;
  readonly workspaceRoot: string;
  readonly client: LspClient;
  lastUsedMs: number;
};

export type LspManagerOptions = {
  readConfig(): LspConfigSnapshot;
  files: Pick<FileSystem, 'stat' | 'access'>;
  launch?: LspLaunch;
  port?: ProcessGroupPort;
  clock?: Clock;
  timing?: Timing;
  logger?: Pick<JsonLogger, 'warn'>;
};

export type LspManager = {
  forWorkspace(options: { cwd: string; env: Readonly<Record<string, string>>; isTrusted: () => Promise<boolean> | boolean }): LspHost;
  status(cwd: string, env: Readonly<Record<string, string>>, trusted: boolean): Promise<LspStatusView>;
  restart(cwd: string, serverId?: string): Promise<string[]>;
  stop(cwd: string, serverId?: string): Promise<string[]>;
  evictIdle(nowMs?: number): Promise<void>;
  closeAll(): Promise<void>;
};

export const createLspManager = (options: LspManagerOptions): LspManager => {
  const clock = options.clock ?? systemClock;
  const timing = options.timing ?? systemTiming;
  const live = new Map<string, LiveEntry>();
  const starting = new Map<string, Promise<LiveEntry>>();

  const removeEntry = (entry: LiveEntry): void => {
    if (live.get(entry.key) === entry) live.delete(entry.key);
  };

  const getOrStartClient = async (
    spec: LspServerSpec,
    resolvedCommand: string,
    workspaceRoot: string,
    env: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<LspClient> => {
    const key = `${workspaceRoot}\0${spec.id}`;
    const existing = live.get(key);
    if (existing !== undefined && existing.client.isAlive) {
      existing.lastUsedMs = clock.now();
      return existing.client;
    }
    if (existing !== undefined) removeEntry(existing);

    let inflight = starting.get(key);
    if (inflight === undefined) {
      inflight = (async () => {
        const client = new LspClient({
          spec,
          resolvedCommand,
          workspaceRoot,
          env: serverEnvOf(env, spec.env),
          ...(options.launch === undefined ? {} : { launch: options.launch }),
          ...(options.port === undefined ? {} : { port: options.port }),
          timing,
          onExit: () => {
            const current = live.get(key);
            if (current?.client === client) live.delete(key);
          },
        });
        await client.start(signal);
        const entry: LiveEntry = { key, spec, workspaceRoot, client, lastUsedMs: clock.now() };
        live.set(key, entry);
        return entry;
      })().finally(() => {
        starting.delete(key);
      });
      starting.set(key, inflight);
    }
    const entry = await inflight;
    entry.lastUsedMs = clock.now();
    return entry.client;
  };

  const selectServerForFile = async (
    filePath: string,
    cwd: string,
    env: Readonly<Record<string, string>>,
    config: LspConfigSnapshot,
  ): Promise<{ spec: LspServerSpec; resolvedCommand: string } | { reason: string }> => {
    const ext = path.extname(filePath).toLowerCase();
    const specs = resolveServerSpecs(config.servers);
    const matching = specs.filter((spec) => ext !== '' && spec.extensions.includes(ext));
    if (matching.length === 0) {
      return { reason: `No language server configured for file extension ${ext === '' ? '(none)' : ext}` };
    }
    const enabled = matching.filter((spec) => !spec.disabled);
    if (enabled.length === 0) {
      return {
        reason: `Language server(s) for ${ext} are disabled in user settings (${matching.map((s) => s.id).join(', ')})`,
      };
    }
    const searchPath = env['PATH'] ?? '';
    const tried: string[] = [];
    for (const spec of enabled) {
      const resolved = await findExecutable(spec.command, cwd, searchPath, options.files, env);
      if (resolved !== undefined) return { spec, resolvedCommand: resolved };
      tried.push(spec.command);
    }
    return {
      reason: `No language server found for ${ext} (tried: ${tried.join(', ')}). Install one or configure lsp.servers in user settings.`,
    };
  };

  const queryInWorkspace = async (
    cwd: string,
    env: Readonly<Record<string, string>>,
    trusted: boolean,
    request: LspQueryRequest,
    signal: AbortSignal,
  ): Promise<LspQueryResult> => {
    const config = options.readConfig();
    if (!config.enabled) {
      throw new ToolExecutionError('LSP is disabled in user settings (lsp.enabled is false)');
    }
    if (!trusted) {
      throw new ToolExecutionError('LSP is disabled in untrusted workspaces; trust this folder first');
    }
    const picked = await selectServerForFile(request.filePath, cwd, env, config);
    if ('reason' in picked) {
      throw new ToolExecutionError(picked.reason);
    }
    const workspaceRoot = await findWorkspaceRoot(request.filePath, cwd, picked.spec.rootMarkers, options.files);
    const client = await getOrStartClient(picked.spec, picked.resolvedCommand, workspaceRoot, env, signal);
    return client.query(request, signal);
  };

  const diagnosticsAfterWriteInWorkspace = async (
    cwd: string,
    env: Readonly<Record<string, string>>,
    trusted: boolean,
    filePath: string,
    text: string,
    signal: AbortSignal,
  ): Promise<readonly LspDiagnostic[]> => {
    try {
      const config = options.readConfig();
      if (!config.enabled || !config.diagnosticsOnEdit || !trusted) return [];
      const picked = await selectServerForFile(filePath, cwd, env, config);
      if ('reason' in picked) return [];
      const workspaceRoot = await findWorkspaceRoot(filePath, cwd, picked.spec.rootMarkers, options.files);
      const client = await getOrStartClient(picked.spec, picked.resolvedCommand, workspaceRoot, env, signal);
      return await client.diagnosticsForWrite(filePath, text, signal);
    } catch (error) {
      options.logger?.warn(`LSP post-write diagnostics skipped for ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  };

  const matchesScope = (entry: LiveEntry, cwd: string, serverId?: string): boolean => {
    if (serverId !== undefined && entry.spec.id !== serverId) return false;
    const resolvedCwd = path.resolve(cwd);
    const sepCwd = resolvedCwd.endsWith(path.sep) ? resolvedCwd : `${resolvedCwd}${path.sep}`;
    return entry.workspaceRoot === resolvedCwd || entry.workspaceRoot.startsWith(sepCwd) || resolvedCwd.startsWith(`${entry.workspaceRoot}${path.sep}`);
  };

  const stop = async (cwd: string, serverId?: string): Promise<string[]> => {
    const targets = [...live.values()].filter((entry) => matchesScope(entry, cwd, serverId));
    const stopped: string[] = [];
    for (const entry of targets) {
      removeEntry(entry);
      stopped.push(entry.spec.id);
      await entry.client.close().catch(() => undefined);
    }
    return stopped;
  };

  return {
    forWorkspace: ({ cwd, env, isTrusted }): LspHost => ({
      query: async (request, signal) => queryInWorkspace(cwd, env, await isTrusted(), request, signal),
      diagnosticsAfterWrite: async (filePath, text, signal) =>
        diagnosticsAfterWriteInWorkspace(cwd, env, await isTrusted(), filePath, text, signal),
    }),

    status: async (cwd, env, trusted): Promise<LspStatusView> => {
      const config = options.readConfig();
      const specs = resolveServerSpecs(config.servers);
      const searchPath = env['PATH'] ?? '';
      const servers: LspServerStatusView[] = [];
      for (const spec of specs) {
        const running = [...live.values()].find((entry) => entry.spec.id === spec.id && entry.client.isAlive && matchesScope(entry, cwd));
        if (running !== undefined) {
          servers.push({
            id: spec.id,
            state: 'running',
            source: spec.source,
            command: spec.command,
            extensions: spec.extensions,
            ...(running.client.pid === undefined ? {} : { pid: running.client.pid }),
            workspaceRoot: running.workspaceRoot,
          });
          continue;
        }
        if (spec.disabled || !config.enabled) {
          servers.push({
            id: spec.id,
            state: 'disabled',
            source: spec.source,
            command: spec.command,
            extensions: spec.extensions,
            ...(spec.disabled ? { detail: 'disabled in user settings' } : { detail: 'lsp.enabled is false' }),
          });
          continue;
        }
        const found = await findExecutable(spec.command, cwd, searchPath, options.files, env);
        servers.push({
          id: spec.id,
          state: found === undefined ? 'missing' : 'detected',
          source: spec.source,
          command: spec.command,
          extensions: spec.extensions,
          ...(found === undefined ? {} : { detail: found }),
        });
      }
      return {
        enabled: config.enabled,
        diagnosticsOnEdit: config.diagnosticsOnEdit,
        trusted,
        servers,
      };
    },

    restart: async (cwd, serverId) => stop(cwd, serverId),

    stop,

    evictIdle: async (nowMs = clock.now()) => {
      const stale = [...live.values()].filter((entry) => nowMs - entry.lastUsedMs >= LSP_IDLE_TIMEOUT_MS);
      for (const entry of stale) {
        removeEntry(entry);
        await entry.client.close().catch(() => undefined);
      }
    },

    closeAll: async () => {
      const inflight = [...starting.values()];
      await Promise.allSettled(inflight);
      const entries = [...live.values()];
      live.clear();
      await Promise.allSettled(entries.map((entry) => entry.client.close()));
    },
  };
};
