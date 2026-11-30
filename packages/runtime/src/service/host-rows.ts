import { ConfigError } from '@momonga/config';
import { HOOK_MATCH_TARGETS } from '@momonga/protocol';
import type { HookEvent, HookRunMode, HooksSettings, SessionEndReason } from '@momonga/protocol';
import type { HostRowInput, HostRowKind, RuntimeStore } from '@momonga/store';
import { hookRunModeOf, selectHookCommands } from '@momonga/tools';

const ROW_KIND_OF_MODE: Readonly<Record<HookRunMode, HostRowKind>> = { awaited: 'event', async: 'queue', rewake: 'wake' };

export type EventShell = Pick<HostRowInput, 'cwd' | 'permissionMode'>;

export type HostRowOrigin = EventShell & { runId: string | null; clientId: string | null };

export type ShellFolderOf = (sessionId: string) => string;

export const eventShellOf = (store: Pick<RuntimeStore, 'getSession'>, shellFolderOf: ShellFolderOf, sessionId: string): EventShell => {
  const session = store.getSession(sessionId);
  if (session === undefined) throw new Error(`session ${sessionId} does not exist`);
  return { cwd: shellFolderOf(sessionId), permissionMode: session.permissionMode };
};

export const hookMatchValueOf = (event: HookEvent, payload: Readonly<Record<string, unknown>>): string | undefined => {
  const key = HOOK_MATCH_TARGETS[event];
  if (key === undefined) return undefined;
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
};

export const hostRowsOf = (hooks: HooksSettings, event: HookEvent, payload: Record<string, unknown>, origin: HostRowOrigin): HostRowInput[] =>
  selectHookCommands(hooks, event, hookMatchValueOf(event, payload)).map((command) => ({
    kind: ROW_KIND_OF_MODE[hookRunModeOf(command)],
    event,
    command: command.command,
    payload,
    runId: origin.runId,
    clientId: origin.clientId,
    cwd: origin.cwd,
    permissionMode: origin.permissionMode,
    ...(command.timeout === undefined ? {} : { timeout: command.timeout }),
    ...(command.hosts === undefined ? {} : { hosts: command.hosts }),
    ...(command.keepEnv === undefined ? {} : { keepEnv: command.keepEnv }),
  }));

export type SessionEndSource = { store: Pick<RuntimeStore, 'getSession'>; hooksOf(sessionId: string): Promise<HooksSettings>; shellFolderOf: ShellFolderOf };

export const sessionEndRowsOf = async (source: SessionEndSource, sessionId: string | null, clientId: string, reason: SessionEndReason): Promise<HostRowInput[] | ConfigError> => {
  if (sessionId === null) return [];
  const hooks = await source.hooksOf(sessionId).catch((error: unknown) => {
    if (error instanceof ConfigError) return error;
    throw error;
  });
  if (hooks instanceof ConfigError) return hooks;
  return hostRowsOf(hooks, 'SessionEnd', { reason }, { runId: null, clientId, ...eventShellOf(source.store, source.shellFolderOf, sessionId) });
};

export const rowsOfEnding = (ending: HostRowInput[] | ConfigError): HostRowInput[] => (ending instanceof ConfigError ? [] : ending);

export const reportUnreadAfterClose = (ending: HostRowInput[] | ConfigError, closed: boolean, onError: (error: unknown) => void): void => {
  if (closed && ending instanceof ConfigError) onError(ending);
};
