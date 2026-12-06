import { ConfigError } from '@momonga/config';
import type { ComputerUseViewerCommand } from '@momonga/protocol';
import {
  formatComputerUseDoctor,
  formatComputerUseSessions,
  formatComputerUseStatus,
  formatComputerUseVerify,
} from '../../commands/computer-use.ts';
import { commandWords } from '../command-words.ts';
import type { SlashCommand, SlashContext, SlashSubcommand } from '../slash.ts';
import { noSubcommandRows } from './shell-commands.ts';

export { formatComputerUseDoctor, formatComputerUseSessions, formatComputerUseStatus, formatComputerUseVerify };

const COMPUTER_USE_USAGE = 'on [--save] | off [--save] | status | viewer [open|close] | sessions | takeover [id] | resume [id] | stop | verify <spec-path> | doctor [--request]';

const COMPUTER_USE_SUBCOMMANDS: readonly SlashSubcommand[] = [
  { name: 'on', usage: '[--save]', description: 'Enable desktop Computer Use for this session (or save in user settings with --save)' },
  { name: 'off', usage: '[--save]', description: 'Disable desktop Computer Use and stop active desktop sessions' },
  { name: 'status', description: 'Show Computer Use state, permissions, viewer state, and active desktop sessions' },
  { name: 'viewer', usage: '[open|close]', description: 'Open, close, or toggle the dedicated desktop viewer window' },
  { name: 'sessions', description: 'List active desktop Computer Use sessions' },
  { name: 'takeover', usage: '[id]', description: 'Pause an agent desktop session and bring its app window to the front' },
  { name: 'resume', usage: '[id]', description: 'Resume a paused desktop session after taking control' },
  { name: 'stop', description: 'Immediately stop all active desktop Computer Use operations' },
  { name: 'verify', usage: '<spec-path>', description: 'Run a 3-OS GUI E2E verification spec against a live desktop app' },
  { name: 'doctor', usage: '[--request]', description: 'Diagnose OS support, helper binary/app bundle, and desktop permissions' },
];

const requirePort = (context: SlashContext) => {
  const port = context.backend.computerUse;
  if (port === undefined) {
    context.info('Computer Use is unavailable in this session.');
    return undefined;
  }
  return port;
};

export const computerUseCommand: SlashCommand = {
  name: 'computer-use',
  description: 'Manage desktop Computer Use, permissions, and the dedicated viewer window',
  usage: COMPUTER_USE_USAGE,
  standalone: true,
  needsSession: true,
  subcommands: COMPUTER_USE_SUBCOMMANDS,
  run: async (args, context) => {
    const parsed = commandWords(args);
    if (parsed.kind === 'refused') {
      context.info(`/computer-use was not run: ${parsed.reason}`);
      return;
    }
    const [sub, ...rest] = parsed.words;
    const port = requirePort(context);
    if (port === undefined) return;

    if (sub === undefined || sub === 'status') {
      if (rest.length > 0) {
        context.info('usage: /computer-use status');
        return;
      }
      const status = await context.background('checking computer-use status', (signal) => port.status(signal));
      context.info(formatComputerUseStatus(status));
      return;
    }

    if (sub === 'doctor') {
      if (rest.some((arg) => arg !== '--request')) {
        context.info('usage: /computer-use doctor [--request]');
        return;
      }
      const prompt = rest.includes('--request');
      const doctor = await context.background('running computer-use diagnostics', (signal) => port.doctor(signal, prompt ? { prompt: true } : undefined));
      context.info(formatComputerUseDoctor(doctor));
      return;
    }

    if (sub === 'on' || sub === 'off') {
      if (rest.some((arg) => arg !== '--save')) {
        context.info(`usage: /computer-use ${sub} [--save]`);
        return;
      }
      const enabled = sub === 'on';
      const save = rest.includes('--save');
      const result = await context.background(`${enabled ? 'enabling' : 'disabling'} computer-use`, (signal) => port.toggle(enabled, signal));
      if (!result.ok) {
        context.info(result.message ?? formatComputerUseStatus(result.status));
        return;
      }
      if (save) {
        try {
          await context.background('saving the setting', (signal) =>
            context.backend.editSettings('user', { kind: 'set', path: ['computerUse', 'enabled'], value: enabled }, signal),
          );
        } catch (error) {
          if (!(error instanceof ConfigError)) throw error;
          context.info(`Computer Use is ${enabled ? 'on' : 'off'} for this session, but saving user settings failed: ${error.message}`);
          return;
        }
      }
      const lines = [
        `Computer Use is now ${enabled ? 'on' : 'off'}${save ? ' (saved to user settings)' : ' for this session'}.`,
      ];
      if (enabled && (result.status.doctor.accessibility !== 'granted' || result.status.doctor.screenRecording !== 'granted')) {
        lines.push(formatComputerUseDoctor(result.status.doctor));
      }
      context.info(lines.join('\n'));
      return;
    }

    if (sub === 'viewer') {
      const [arg, extra] = rest;
      if (extra !== undefined || (arg !== undefined && arg !== 'open' && arg !== 'close')) {
        context.info('usage: /computer-use viewer [open|close]');
        return;
      }
      const action: ComputerUseViewerCommand = arg ?? 'toggle';
      const result = await context.background('updating computer-use viewer', (signal) => port.viewer(action, signal));
      context.info(result.ok ? `Computer Use viewer window is now ${result.status.viewerOpen ? 'open' : 'closed'}.` : (result.message ?? 'Could not update viewer window.'));
      return;
    }

    if (sub === 'sessions') {
      if (rest.length > 0) {
        context.info('usage: /computer-use sessions');
        return;
      }
      const status = await context.background('listing computer-use sessions', (signal) => port.status(signal));
      context.info(formatComputerUseSessions(status.sessions));
      return;
    }

    if (sub === 'takeover') {
      if (rest.length > 1) {
        context.info('usage: /computer-use takeover [id]');
        return;
      }
      const result = await context.background('taking control of desktop session', (signal) => port.takeover(rest[0], signal));
      context.info(result.message ?? (result.ok ? 'Took control of the desktop session.' : 'No active desktop session to take over.'));
      return;
    }

    if (sub === 'resume') {
      if (rest.length > 1) {
        context.info('usage: /computer-use resume [id]');
        return;
      }
      const result = await context.background('resuming desktop session', (signal) => port.resume(rest[0], signal));
      context.info(result.message ?? (result.ok ? 'Resumed the desktop session.' : 'No paused desktop session to resume.'));
      return;
    }

    if (sub === 'stop') {
      if (rest.length > 0) {
        context.info('usage: /computer-use stop');
        return;
      }
      const result = await context.background('stopping all computer-use operations', (signal) => port.stop(signal));
      context.info(result.message ?? 'Stopped all Computer Use operations.');
      return;
    }

    if (sub === 'verify') {
      const [specPath, extra] = rest;
      if (specPath === undefined || specPath.trim() === '' || extra !== undefined) {
        context.info('usage: /computer-use verify <spec-path>');
        return;
      }
      const result = await context.background(`running GUI E2E verification (${specPath})`, (signal) => port.verify(specPath, signal));
      context.info(formatComputerUseVerify(result));
      return;
    }

    context.info(noSubcommandRows('computer-use', COMPUTER_USE_SUBCOMMANDS, COMPUTER_USE_USAGE, sub));
  },
};
