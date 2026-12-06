import type { MomongaPaths } from '@momonga/foundation';
import type {
  ComputerUseDoctorView,
  ComputerUseSessionView,
  ComputerUseStatusView,
  ComputerUseVerifyResponse,
} from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime, environmentSnapshot } from '../run/open-session.ts';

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

export const computerUseDoctor = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: { prompt: boolean; json: boolean },
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const runtime = connectRuntime(ports, paths);
  try {
    const doctor = await runtime.computerUseDoctor(ports.interrupt, options.prompt ? { prompt: true } : undefined);
    ports.stdout.write(options.json ? `${JSON.stringify(doctor)}\n` : `${formatComputerUseDoctor(doctor)}\n`);
    return doctor.supported && doctor.helperAvailable ? 0 : 1;
  } finally {
    await runtime.close();
  }
};

export const computerUseVerify = async (
  ports: CliPorts,
  paths: MomongaPaths,
  specPath: string,
  options: { sessionId?: string; enable: boolean; json: boolean },
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const runtime = connectRuntime(ports, paths);
  try {
    let sessionId = options.sessionId;
    if (sessionId === undefined) {
      const existing = await runtime.listSessions(ports.cwd);
      sessionId = existing[0]?.id;
    }
    if (sessionId === undefined) {
      const created = await runtime.createSession({
        cwd: ports.cwd,
        env: await environmentSnapshot(ports, ports.interrupt),
      });
      sessionId = created.session.id;
    }
    if (options.enable) {
      await runtime.computerUseToggle(sessionId, true, ports.interrupt);
    }
    const result = await runtime.computerUseVerify(sessionId, specPath, ports.interrupt);
    ports.stdout.write(options.json ? `${JSON.stringify(result)}\n` : `${formatComputerUseVerify(result)}\n`);
    return result.ok ? 0 : 1;
  } finally {
    await runtime.close();
  }
};
