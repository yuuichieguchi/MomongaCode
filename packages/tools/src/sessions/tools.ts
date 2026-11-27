import { INBOX_DELIVERIES } from '@momonga/protocol';
import type { ActiveSessionView, InboxDelivery, SendSessionMessageResult } from '@momonga/protocol';
import { ToolExecutionError, ToolInputError, defineTool } from '../types.ts';
import type { AnyTool } from '../types.ts';
import {
  LIST_SESSIONS_TOOL_NAME,
  PEER_MESSAGE_MAX_BYTES,
  SEND_MESSAGE_TOOL_NAME,
  SESSION_MESSAGING_TOOL_TIMEOUT_MS,
} from './constants.ts';
import type { SessionMessagingSelf, SessionMessagingToolsOptions } from './port.ts';

type ListInput = Record<string, never>;
type SendInput = { to: string; text: string; delivery?: InboxDelivery };

const formatSelfLabel = (self: SessionMessagingSelf): string =>
  `id=${self.id}, name=${self.name === null ? '(unnamed)' : self.name}`;

const formatActiveSession = (session: ActiveSessionView): string => {
  const label = session.name === null ? '(unnamed)' : session.name;
  const summary = session.summary === '' ? '' : ` | summary: ${session.summary}`;
  return `- id=${session.id} | name=${label} | relation=${session.relation} | state=${session.state} | inbound=${session.inbound} | mode=${session.permissionMode} | cwd=${session.cwd}${summary}`;
};

const formatSendResult = (result: SendSessionMessageResult): string => {
  const target = result.toName === null ? result.toSessionId : `${result.toName} (${result.toSessionId})`;
  switch (result.outcome) {
    case 'delivered':
      return `Message delivered to ${target} (id=${result.id}). Any reply sent via SendMessage will arrive here automatically; end your turn if you are waiting for a reply.`;
    case 'queued':
      return `Message queued for ${target} (id=${result.id}); it will run after the current run finishes. Any reply sent via SendMessage will arrive here automatically.`;
    case 'held':
      return `Message held for approval by ${target} (messageId=${result.id})${result.reason === undefined ? '.' : `: ${result.reason}.`}`;
    case 'refused':
      return `Message refused by ${target}${result.reason === undefined ? '.' : `: ${result.reason}.`}`;
  }
};

export const createSessionMessagingTools = ({ port, self }: SessionMessagingToolsOptions): AnyTool[] => {
  const listSessions = defineTool<ListInput>({
    name: LIST_SESSIONS_TOOL_NAME,
    tier: 'optional',
    output: 'harness',
    description:
      'Lists all other currently live sessions visible to this session (excluding this session itself), including other active root sessions and live subagent sessions in the same root session tree (never subagents of other root sessions). Shows session id, optional name, state, relation (peer, child, parent, sibling), inbound policy (including sessions set to refuse), permissionMode, cwd, and summary.',
    conciseDescription:
      'Lists other live visible sessions (excluding this session: root peers and own live subagents) with id, name, state, relation, inbound policy, permissionMode, cwd, and summary.',
    kind: 'other',
    sideEffect: 'read_only',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    timeoutMs: SESSION_MESSAGING_TOOL_TIMEOUT_MS,
    title: () => 'List active sessions',
    subject: () => ({ kind: 'none', tool: LIST_SESSIONS_TOOL_NAME }),
    execute: async (_input, ctx) => {
      const sessions = await port.listActive(ctx.signal);
      if (sessions.length === 0) {
        const output =
          self === undefined
            ? 'No other live sessions are currently open.'
            : `No other live sessions are currently open (this session: ${formatSelfLabel(self)}).`;
        return { status: 'completed', output };
      }
      const header =
        self === undefined
          ? 'Other live sessions (excluding this session):'
          : `Other live sessions (excluding this session ${formatSelfLabel(self)}):`;
      return { status: 'completed', output: `${header}\n${sessions.map(formatActiveSession).join('\n')}` };
    },
  });

  const sendMessage = defineTool<SendInput>({
    name: SEND_MESSAGE_TOOL_NAME,
    tier: 'optional',
    output: 'harness',
    description:
      'Sends an asynchronous plain-text message to another live session identified by id or exact name. Returns immediately once delivered, queued, held for receiver approval, or refused; never blocks waiting for a reply. There is no inbox-reading or polling tool: when the other session replies with SendMessage, its reply is delivered automatically into this session (waking this session for a new turn if idle, or injecting at the next step if running). To wait for a reply, send your message and end your turn. Delivery "steer" (default) injects at the receiver\'s next step boundary or wakes an idle root session. Delivery "queue" schedules a follow-up run after the current run finishes. Running subagent sessions only accept "steer".',
    conciseDescription:
      'Sends an async plain-text message to another live session by id or name. No inbox/wait tool exists: replies via SendMessage arrive automatically (waking this session when idle); end your turn to receive a reply. delivery: steer (default) or queue (root only).',
    kind: 'other',
    sideEffect: 'read_only',
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          type: 'string',
          minLength: 1,
          description: 'Receiving live session id or exact session name from ListSessions.',
        },
        text: {
          type: 'string',
          minLength: 1,
          description: `Plain-text message body (maximum ${PEER_MESSAGE_MAX_BYTES} bytes).`,
        },
        delivery: {
          type: 'string',
          enum: [...INBOX_DELIVERIES],
          description: 'Delivery mode: "steer" (default; inject at next step or wake idle root session) or "queue" (queue for next run; root sessions only).',
        },
      },
      required: ['to', 'text'],
      additionalProperties: false,
    },
    conciseParameterDescriptions: {
      to: 'Receiving session id or exact name.',
      text: 'Plain-text message body (max 32 KiB).',
      delivery: '"steer" (default) or "queue" (root only).',
    },
    timeoutMs: SESSION_MESSAGING_TOOL_TIMEOUT_MS,
    title: (input) => `Send message to ${input.to}`,
    subject: () => ({ kind: 'none', tool: SEND_MESSAGE_TOOL_NAME }),
    execute: async (input, ctx) => {
      if (input.text.trim() === '') throw new ToolInputError('Message text must not be empty.');
      if (Buffer.byteLength(input.text, 'utf8') > PEER_MESSAGE_MAX_BYTES) {
        throw new ToolInputError(`Message text exceeds the ${PEER_MESSAGE_MAX_BYTES}-byte maximum.`);
      }
      try {
        const result = await port.send(
          {
            to: input.to,
            text: input.text,
            ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
          },
          ctx.signal,
        );
        return { status: 'completed', output: formatSendResult(result) };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        if (error instanceof ToolInputError || error instanceof ToolExecutionError) throw error;
        throw new ToolExecutionError(error instanceof Error ? error.message : String(error));
      }
    },
  });

  return [listSessions, sendMessage];
};
