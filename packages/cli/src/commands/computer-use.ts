import type { MomongaPaths } from '@momonga/foundation';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime, environmentSnapshot } from '../run/open-session.ts';
import { formatComputerUseDoctor, formatComputerUseVerify } from '../tui/commands/computer-use.ts';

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
