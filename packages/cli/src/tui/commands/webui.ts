import { formatWebUiBanner } from '../../webui/banner.ts';
import type { SlashCommand, SlashContext, SlashSubcommand, WebUiStartOptions } from '../slash.ts';

const WEBUI_USAGE = '[--lan] [--port <port>] [--no-browser] | status | stop';

const WEBUI_SUBCOMMANDS: readonly SlashSubcommand[] = [
  { name: 'status', description: 'show the running Web UI status and addresses' },
  { name: 'stop', description: 'stop the running Web UI server' },
];

type ParsedArgs =
  | { readonly kind: 'status' }
  | { readonly kind: 'stop' }
  | { readonly kind: 'start'; readonly options: WebUiStartOptions }
  | { readonly kind: 'error'; readonly message: string };

export const parseWebUiSlashArgs = (raw: string): ParsedArgs => {
  const words = raw.split(/\s+/).filter((word) => word !== '');
  if (words.length === 1 && words[0] === 'status') return { kind: 'status' };
  if (words.length === 1 && words[0] === 'stop') return { kind: 'stop' };

  let lan = false;
  let port: number | undefined;
  let openBrowser = true;
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i]!;
    if (word === '--lan') {
      lan = true;
    } else if (word === '--no-browser') {
      openBrowser = false;
    } else if (word === '--port') {
      const next = words[i + 1];
      if (next === undefined) return { kind: 'error', message: 'usage: /webui [--lan] [--port <port>] [--no-browser] | status | stop' };
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        return { kind: 'error', message: `invalid port ${next}: expected an integer from 0 to 65535` };
      }
      port = parsed;
      i += 1;
    } else {
      return { kind: 'error', message: `unknown argument ${word}; usage: /webui ${WEBUI_USAGE}` };
    }
  }
  return {
    kind: 'start',
    options: {
      lan,
      openBrowser,
      ...(port === undefined ? {} : { port }),
    },
  };
};

export const webuiCommand: SlashCommand = {
  name: 'webui',
  description: 'open or manage the local browser Web UI for this session',
  usage: WEBUI_USAGE,
  standalone: true,
  needsSession: false,
  subcommands: WEBUI_SUBCOMMANDS,
  run: async (args, context: SlashContext) => {
    const port = context.webui;
    if (port === undefined) {
      context.info('Web UI server is not available in this interface.');
      return;
    }
    const parsed = parseWebUiSlashArgs(args);
    if (parsed.kind === 'error') {
      context.info(parsed.message);
      return;
    }
    if (parsed.kind === 'status') {
      const status = port.status();
      if (!status.running) {
        context.info('Web UI is not running. Start it with /webui [--lan].');
        return;
      }
      context.info([formatWebUiBanner(status), `Clients connected: ${status.clients}`].join('\n'));
      return;
    }
    if (parsed.kind === 'stop') {
      const stopped = await port.stop();
      context.info(stopped ? 'Web UI stopped.' : 'Web UI is not running.');
      return;
    }
    const started = await port.start(parsed.options);
    context.info(formatWebUiBanner(started));
    if (parsed.options.openBrowser !== false) {
      context.backend.openUrl(new URL(started.tokenizedUrl), new AbortController().signal, (message) => {
        context.info(`Could not open browser (${message}); open ${started.tokenizedUrl}`);
      });
    }
  },
};
