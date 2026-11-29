import { readAgentPin } from '@momonga/agents';
import type { HookCommand, HookEvent, HooksSettings, PermissionMode, RunEventPayload } from '@momonga/protocol';
import { hookNotificationOf } from '@momonga/protocol';
import { carriesClientValues, wakeRowHolds } from '@momonga/store';
import type { AnnouncedRowInput, ClientRecord, DroppedHostRow, HostRowInput, Run, RuntimeStore } from '@momonga/store';
import { hookRunModeOf, selectHookCommands } from '@momonga/tools';
import type { HookDeferral, HookEventFacts } from '@momonga/tools';

export type RunRoot = { runId: string; sessionId: string };

export const rootOfRun = (store: Pick<RuntimeStore, 'getRun'>, run: Run): RunRoot => {
  let current = run;
  while (current.parentRunId !== null) {
    const parent = store.getRun(current.parentRunId);
    if (parent === undefined) throw new Error(`run ${current.id} names the unknown parent run ${current.parentRunId}`);
    current = parent;
  }
  return { runId: current.id, sessionId: current.sessionId };
};

export type RunHookIdentity = { root: RunRoot; agent?: { id: string; type: string } };

export const runHookIdentityOf = (store: Pick<RuntimeStore, 'getRun'>, run: Run): RunHookIdentity => {
  const root = rootOfRun(store, run);
  if (run.parentRunId === null) return { root };
  const pin = readAgentPin(run.pins);
  return { root, ...(pin === undefined ? {} : { agent: { id: run.sessionId, type: pin.name } }) };
};

export type EventShell = Pick<HostRowInput, 'cwd' | 'permissionMode'>;

const clientRecordOf = (store: Pick<RuntimeStore, 'clients'>, run: Run): ClientRecord | undefined => (run.clientId === null ? undefined : store.clients.get(run.clientId));

export const eventFactsOf = (store: Pick<RuntimeStore, 'clients' | 'hookHost'>, run: Run, root: RunRoot): HookEventFacts => {
  const eventId = store.hookHost.issueEventId();
  const record = clientRecordOf(store, run);
  if (record === undefined || !carriesClientValues(record.state)) return { stdin: { run_id: root.runId }, values: undefined, eventId };
  return {
    stdin: { run_id: root.runId, client_id: record.clientId, client_pid: record.pid, client_started_at: record.startedAt },
    values: record.values ?? undefined,
    eventId,
  };
};

type RowKinds = { awaited: HostRowInput['kind'] | undefined };

const itemOf = (command: HookCommand): Pick<HostRowInput, 'command' | 'timeout' | 'hosts' | 'keepEnv'> => ({
  command: command.command,
  ...(command.timeout === undefined ? {} : { timeout: command.timeout }),
  ...(command.hosts === undefined ? {} : { hosts: command.hosts }),
  ...(command.keepEnv === undefined ? {} : { keepEnv: command.keepEnv }),
});

const announcedRowsOf = (store: Pick<RuntimeStore, 'clients'>, run: Run, shell: EventShell, event: HookEvent, commands: readonly HookCommand[], payload: Record<string, unknown>, kinds: RowKinds): AnnouncedRowInput[] => {
  const wakes = wakeRowHolds(clientRecordOf(store, run));
  return commands.flatMap((command): AnnouncedRowInput[] => {
    const mode = hookRunModeOf(command);
    const kind = mode === 'async' ? 'queue' : mode === 'rewake' ? 'wake' : kinds.awaited;
    if (kind === undefined || (kind === 'wake' && !wakes)) return [];
    return [{ kind, event, ...itemOf(command), payload, clientId: run.clientId, cwd: shell.cwd, permissionMode: shell.permissionMode }];
  });
};

export const recordDropped = (append: (payloads: readonly RunEventPayload[]) => void, dropped: readonly DroppedHostRow[]): void => {
  const warnings = dropped.flatMap(({ warning }): RunEventPayload[] => (warning === null ? [] : [{ type: 'notice', level: 'warning', message: warning }]));
  if (warnings.length > 0) append(warnings);
};

export type DeferralSink = { run: Run; root: RunRoot; shell: EventShell; key: string; announceStart: boolean; append(payloads: readonly RunEventPayload[]): void };

export const writeDeferral = (store: Pick<RuntimeStore, 'clients' | 'hookHost'>, sink: DeferralSink, deferral: HookDeferral): void => {
  const rows = announcedRowsOf(store, sink.run, sink.shell, deferral.event, deferral.commands, deferral.payload, { awaited: undefined }).map((row): HostRowInput => ({ ...row, runId: sink.run.id }));
  if (rows.length === 0) return;
  const identity = { runId: sink.run.id, event: deferral.event, key: sink.key };
  const firing = { identity, eventId: deferral.eventId };
  const written = store.hookHost.write(sink.root.sessionId, rows, sink.announceStart ? { ...firing, announceStart: true } : firing);
  recordDropped(sink.append, written.dropped);
};

export type AnnouncedWait =
  | { kind: 'permission'; humanOnly: boolean; toolName: string; toolInput: unknown; permissionMode: PermissionMode }
  | { kind: 'unknown_effect'; toolName: string; others: number }
  | { kind: 'elicitation'; server: string; url: boolean };

export const announcementRowsOf = (store: Pick<RuntimeStore, 'clients'>, run: Run, shell: EventShell, hooks: HooksSettings, wait: AnnouncedWait): AnnouncedRowInput[] => {
  if (wait.kind === 'permission' && !wait.humanOnly) {
    const payload = { tool_name: wait.toolName, tool_input: wait.toolInput, permission_mode: wait.permissionMode };
    return announcedRowsOf(store, run, shell, 'PermissionRequest', selectHookCommands(hooks, 'PermissionRequest', wait.toolName), payload, { awaited: 'permission' });
  }
  const payload = hookNotificationOf(wait);
  return announcedRowsOf(store, run, shell, 'Notification', selectHookCommands(hooks, 'Notification', payload.notification_type), payload, { awaited: 'event' });
};
