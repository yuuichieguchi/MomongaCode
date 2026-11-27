import {
  formatActiveSessions,
  formatPeerMessages,
  formatSendSessionMessageResult,
  parseInboundSetting,
  parsePeerMessageStateFilter,
} from '../../commands/sessions.ts';
import type { InboxDelivery } from '@momonga/protocol';
import type { SlashCommand } from '../slash.ts';

const USAGE =
  'usage: /sessions [list] | /sessions send [--delivery steer|queue] <session> <text> | /sessions inbound <auto|accept|hold|refuse|default> | /sessions messages [held|delivered|rejected|expired] | /sessions approve <message-id> | /sessions reject <message-id>';

const parseSendRest = (rest: string): { destination: string; text: string; delivery?: InboxDelivery } | undefined => {
  let remaining = rest.trimStart();
  let delivery: InboxDelivery | undefined;
  const flag = /^--delivery(?:=|\s+)(steer|queue)\b/.exec(remaining);
  if (flag !== null) {
    delivery = flag[1] as InboxDelivery;
    remaining = remaining.slice(flag[0].length).trimStart();
  }
  const match = /^(\S+)\s+([\s\S]+)$/.exec(remaining);
  if (match === null) return undefined;
  const [, destination = '', text = ''] = match;
  if (text.trim() === '') return undefined;
  return { destination, text, ...(delivery === undefined ? {} : { delivery }) };
};

export const sessionsCommand: SlashCommand = {
  name: 'sessions',
  usage: '[list|send <session> <text>|inbound <policy>|messages|approve <id>|reject <id>]',
  description: 'list live sessions, send messages between sessions, or approve held messages',
  standalone: true,
  subcommands: [
    { name: 'list', description: 'list live sessions, including sessions set to refuse' },
    { name: 'send', usage: '<session> <text>', description: 'send an asynchronous message to another live session' },
    { name: 'inbound', usage: '<auto|accept|hold|refuse|default>', description: 'set the inbound message policy for this session' },
    { name: 'messages', usage: '[state]', description: 'list held and settled incoming messages for this session' },
    { name: 'approve', usage: '<message-id>', description: 'approve a held incoming message' },
    { name: 'reject', usage: '<message-id>', description: 'reject a held incoming message' },
  ],
  run: async (args, context) => {
    const trimmed = args.trim();
    const { backend } = context;
    if (
      backend.activeSessions === undefined ||
      backend.sendSessionMessage === undefined ||
      backend.peerMessages === undefined ||
      backend.resolvePeerMessage === undefined ||
      backend.setSessionInbound === undefined
    ) {
      context.info('session messaging is not available in this interface');
      return;
    }

    if (trimmed === '' || trimmed === 'list') {
      context.info(formatActiveSessions(await backend.activeSessions()));
      return;
    }

    if (/^send(?:\s|$)/.test(trimmed)) {
      const parsed = parseSendRest(trimmed.slice('send'.length));
      if (parsed === undefined) {
        context.info(USAGE);
        return;
      }
      const result = await backend.sendSessionMessage(parsed.destination, parsed.text, parsed.delivery);
      context.info(formatSendSessionMessageResult(result));
      return;
    }

    const words = trimmed.split(/\s+/);
    const [action, arg, extra] = words;
    if (extra !== undefined) {
      context.info(USAGE);
      return;
    }

    if (action === 'inbound') {
      if (arg === undefined) {
        const current = await backend.session();
        context.info(`session inbound: ${current.inbound ?? 'default'}`);
        return;
      }
      const policy = parseInboundSetting(arg);
      const updated = await backend.setSessionInbound(policy);
      context.info(`session inbound set to ${updated.inbound ?? 'default'}`);
      return;
    }

    if (action === 'messages') {
      const state = parsePeerMessageStateFilter(arg);
      context.info(formatPeerMessages(await backend.peerMessages(state)));
      return;
    }

    if (action === 'approve' && arg !== undefined) {
      const resolved = await backend.resolvePeerMessage(arg, 'accept');
      context.info(`approved message ${resolved.id}`);
      return;
    }

    if (action === 'reject' && arg !== undefined) {
      const resolved = await backend.resolvePeerMessage(arg, 'reject');
      context.info(`rejected message ${resolved.id}`);
      return;
    }

    context.info(USAGE);
  },
};
