import { ConfigError } from '@momonga/config';
import type { ComputerUseDoctorView, ComputerUseSessionView, ComputerUseStatusView, ComputerUseVerifyResponse, ComputerUseViewerCommand } from '@momonga/protocol';
import type { SlashCommand, SlashContext, SlashSubcommand } from '../slash.ts';
import { noSubcommandRows } from './shell-commands.ts';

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

export const formatComputerUseVerify = (result: ComputerUseVerifyResponse): string => {
  if (result.report !== undefined) return result.report.summary;
  return result.message ?? (result.ok ? 'GUI E2E verification passed.' : 'GUI E2E verification failed.');
};

export const formatComputerUseDoctor = (doctor: ComputerUseDoctorView): string => {
  const lines = [
    `Computer Use support: ${doctor.supported ? 'supported' : 'unsupported'} (${doctor.platform})`,
    `Helper available: ${doctor.helperAvailable ? 'yes' : 'no'}`,
    `Accessibility permission: ${doctor.accessibility}`,
    `Screen Recording permission: ${doctor.screenRecording}`,
  ];
  if (doctor.appPath !== undefined) lines.push(`Helper app: ${doctor.appPath}`);
  if (doctor.reason !== undefined) lines.push(`Reason: ${doctor.reason}`);
  if (doctor.guidance !== undefined) lines.push(`Next step: ${doctor.guidance}`);
  return lines.join('\n');
};

export const formatComputerUseSessions = (sessions: readonly ComputerUseSessionView[]): string => {
  if (sessions.length === 0) return 'No active Computer Use desktop sessions.';
  return sessions
    .map(
      (entry) =>
        `  ${entry.sessionKey}  ${entry.label}  ${entry.appName || '(idle)'}${entry.windowTitle ? ` — "${entry.windowTitle}"` : ''}  [${entry.state}]${entry.approvedForSession ? ' (approved)' : ''}`,
    )
    .join('\n');
};

export const formatComputerUseStatus = (status: ComputerUseStatusView): string => {
  const lines = [
    `Computer Use: ${status.enabled ? 'on' : 'off'} (saved default: ${status.configuredEnabled ? 'on' : 'off'})`,
    `Viewer window: ${status.viewerOpen ? 'open' : 'closed'}`,
    `Approved apps for this session: ${status.approvedApps.length === 0 ? 'none' : status.approvedApps.join(', ')}`,
    formatComputerUseDoctor(status.doctor),
  ];
  if (status.sessions.length > 0) {
    lines.push('Active desktop sessions:', formatComputerUseSessions(status.sessions));
  }
  return lines.join('\n');
};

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
    const tokens = args.split(/\s+/).filter((word) => word !== '');
    const [sub, ...rest] = tokens;
    const port = requirePort(context);
    if (port === undefined) return;

    if (sub === undefined || sub === 'status') {
      const status = await context.background('checking computer-use status', (signal) => port.status(signal));
      context.info(formatComputerUseStatus(status));
      return;
    }

    if (sub === 'doctor') {
      const prompt = rest.includes('--request');
      const doctor = await context.background('running computer-use diagnostics', (signal) => port.doctor(signal, prompt ? { prompt: true } : undefined));
      context.info(formatComputerUseDoctor(doctor));
      return;
    }

    if (sub === 'on' || sub === 'off') {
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
      const arg = rest[0];
      const action: ComputerUseViewerCommand =
        arg === 'open' || arg === 'close' ? arg : arg === undefined ? 'toggle' : (context.info(noSubcommandRows('computer-use', COMPUTER_USE_SUBCOMMANDS, COMPUTER_USE_USAGE, `viewer ${arg}`)), 'toggle');
      if (arg !== undefined && arg !== 'open' && arg !== 'close') return;
      const result = await context.background('updating computer-use viewer', (signal) => port.viewer(action, signal));
      context.info(result.ok ? `Computer Use viewer window is now ${result.status.viewerOpen ? 'open' : 'closed'}.` : (result.message ?? 'Could not update viewer window.'));
      return;
    }

    if (sub === 'sessions') {
      const status = await context.background('listing computer-use sessions', (signal) => port.status(signal));
      context.info(formatComputerUseSessions(status.sessions));
      return;
    }

    if (sub === 'takeover') {
      const result = await context.background('taking control of desktop session', (signal) => port.takeover(rest[0], signal));
      context.info(result.message ?? (result.ok ? 'Took control of the desktop session.' : 'No active desktop session to take over.'));
      return;
    }

    if (sub === 'resume') {
      const result = await context.background('resuming desktop session', (signal) => port.resume(rest[0], signal));
      context.info(result.message ?? (result.ok ? 'Resumed the desktop session.' : 'No paused desktop session to resume.'));
      return;
    }

    if (sub === 'stop') {
      const result = await context.background('stopping all computer-use operations', (signal) => port.stop(signal));
      context.info(result.message ?? 'Stopped all Computer Use operations.');
      return;
    }

    if (sub === 'verify') {
      const specPath = rest.join(' ').trim();
      if (specPath === '') {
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
