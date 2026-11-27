import type { MomongaPaths } from '@momonga/foundation';
import { PEER_MESSAGE_STATES, SESSION_INBOUND_POLICIES, SESSION_NAME_MAX_CHARS, escapeTerminalLine } from '@momonga/protocol';
import type { ActiveSessionView, InboxDelivery, PeerMessageState, PeerMessageView, SendSessionMessageResult, SessionInboundPolicy } from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { UsageError } from '../usage-error.ts';

const withRuntime = async <T>(ports: CliPorts, paths: MomongaPaths, use: (client: ReturnType<typeof connectRuntime>) => Promise<T>): Promise<T> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    return await use(client);
  } finally {
    await client.close();
  }
};

export const formatActiveSessions = (sessions: readonly ActiveSessionView[]): string => {
  if (sessions.length === 0) return 'no live sessions';
  return sessions
    .map((session) => {
      const label = session.name === null ? '(unnamed)' : escapeTerminalLine(session.name);
      const summary = session.summary === '' ? '' : `  ${escapeTerminalLine(session.summary)}`;
      return `${session.id}  ${label}  ${session.state}  ${session.relation}  inbound=${session.inbound}  mode=${session.permissionMode}  ${escapeTerminalLine(session.cwd)}${summary}`;
    })
    .join('\n');
};

export const formatSendSessionMessageResult = (result: SendSessionMessageResult): string => {
  const target = result.toName === null ? result.toSessionId : `${escapeTerminalLine(result.toName)} (${result.toSessionId})`;
  switch (result.outcome) {
    case 'delivered':
      return `delivered message ${result.id} to ${target}`;
    case 'queued':
      return `queued message ${result.id} for ${target}`;
    case 'held':
      return `held message ${result.id} for approval by ${target}${result.reason === undefined ? '' : `: ${result.reason}`}`;
    case 'refused':
      return `refused by ${target}${result.reason === undefined ? '' : `: ${result.reason}`}`;
  }
};

export const formatPeerMessages = (messages: readonly PeerMessageView[]): string => {
  if (messages.length === 0) return 'no session messages';
  return messages
    .map((message) => {
      const sender = message.fromName === null ? (message.fromSessionId ?? 'cli') : `${escapeTerminalLine(message.fromName)} (${message.fromSessionId ?? 'cli'})`;
      const reason = message.reason === null ? '' : `  reason=${escapeTerminalLine(message.reason)}`;
      const preview = escapeTerminalLine(message.text.replace(/\s+/g, ' ').trim());
      return `${message.id}  ${message.state}  delivery=${message.delivery}  from=${sender}  folder=${escapeTerminalLine(message.fromCwd)}${reason}  ${preview}`;
    })
    .join('\n');
};

export const parseInboundSetting = (value: string): SessionInboundPolicy | null => {
  if (value === 'default') return null;
  const matched = SESSION_INBOUND_POLICIES.find((policy) => policy === value);
  if (matched === undefined) {
    throw new UsageError(`inbound policy must be one of ${SESSION_INBOUND_POLICIES.join(', ')}, or default`);
  }
  return matched;
};

export const parseSessionNameInput = (raw: string, clear: boolean): string | null => {
  if (clear) {
    if (raw.trim() !== '') throw new UsageError('pass a session name or --clear, not both');
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === '') throw new UsageError('pass a session name or --clear');
  if (trimmed.length > SESSION_NAME_MAX_CHARS) {
    throw new UsageError(`session name must be at most ${SESSION_NAME_MAX_CHARS} characters`);
  }
  return trimmed;
};

export const parsePeerMessageStateFilter = (value: string | undefined): PeerMessageState | undefined => {
  if (value === undefined) return undefined;
  const matched = PEER_MESSAGE_STATES.find((state) => state === value);
  if (matched === undefined) throw new UsageError(`state must be one of ${PEER_MESSAGE_STATES.join(', ')}`);
  return matched;
};

export const sessionsList = (ports: CliPorts, paths: MomongaPaths, options: { from?: string; includeSelf?: boolean; json: boolean }): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const sessions = await client.activeSessions({
      ...(options.from === undefined ? {} : { callerSessionId: options.from }),
      ...(options.includeSelf === true ? { includeSelf: true } : {}),
    });
    ports.stdout.write(`${options.json ? JSON.stringify(sessions) : formatActiveSessions(sessions)}\n`);
    return 0;
  });

export const sessionsSend = (
  ports: CliPorts,
  paths: MomongaPaths,
  target: string,
  text: string,
  options: { delivery?: InboxDelivery; from?: string; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const result = await client.sendSessionMessage({
      to: target,
      text,
      ...(options.delivery === undefined ? {} : { delivery: options.delivery }),
      ...(options.from === undefined ? {} : { fromSessionId: options.from }),
    });
    ports.stdout.write(`${options.json ? JSON.stringify(result) : formatSendSessionMessageResult(result)}\n`);
    return 0;
  });

export const sessionsInbound = (ports: CliPorts, paths: MomongaPaths, sessionId: string, policyText: string, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const inbound = parseInboundSetting(policyText);
    const updated = await client.setSessionInbound(sessionId, inbound);
    ports.stdout.write(`${json ? JSON.stringify(updated) : `session ${updated.id} inbound set to ${updated.inbound ?? 'default'}`}\n`);
    return 0;
  });

export const sessionsRename = (
  ports: CliPorts,
  paths: MomongaPaths,
  sessionId: string,
  nameText: string,
  options: { clear: boolean; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const name = parseSessionNameInput(nameText, options.clear);
    const updated = await client.renameSession(sessionId, name);
    const line = updated.name === undefined || updated.name === null ? `cleared name of session ${updated.id}` : `session ${updated.id} named ${updated.name}`;
    ports.stdout.write(`${options.json ? JSON.stringify(updated) : line}\n`);
    return 0;
  });

export const sessionsMessages = (
  ports: CliPorts,
  paths: MomongaPaths,
  sessionId: string,
  options: { state?: PeerMessageState; json: boolean },
): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const messages = await client.peerMessages(sessionId, options.state);
    ports.stdout.write(`${options.json ? JSON.stringify(messages) : formatPeerMessages(messages)}\n`);
    return 0;
  });

export const sessionsApprove = (ports: CliPorts, paths: MomongaPaths, sessionId: string, messageId: string, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const message = await client.resolvePeerMessage(sessionId, messageId, 'accept');
    ports.stdout.write(`${json ? JSON.stringify(message) : `approved message ${message.id}`}\n`);
    return 0;
  });

export const sessionsReject = (ports: CliPorts, paths: MomongaPaths, sessionId: string, messageId: string, json: boolean): Promise<number> =>
  withRuntime(ports, paths, async (client) => {
    const message = await client.resolvePeerMessage(sessionId, messageId, 'reject');
    ports.stdout.write(`${json ? JSON.stringify(message) : `rejected message ${message.id}`}\n`);
    return 0;
  });
