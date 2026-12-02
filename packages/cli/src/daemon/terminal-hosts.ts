import { LOCAL_REQUEST_HEADERS_TIMEOUT_MS, OperationLimitError, inspectProcessLock, listHeldTerminalHosts, operationLimit, resolveLayoutLocks } from '@momonga/foundation';
import type { HeldTerminalHost, KernelLockMechanism, MomongaPaths } from '@momonga/foundation';
import { TerminalHostClosedError, TerminalHostProtocolError, TerminalHostRequestError } from '@momonga/terminal';
import { DAEMON_POLL_INTERVAL_MS } from '../constants.ts';
import type { CliPorts } from '../ports.ts';
import { PollTimeout, pollUntil } from '../poll.ts';
import { DaemonStopTimeout, STOP_WAIT_DESCRIPTION, STOP_WAIT_WHEN_UNKNOWN_MS } from './ensure-daemon.ts';

export type TerminalHostStopPorts = Pick<CliPorts, 'clock' | 'timers' | 'process' | 'personCapability' | 'terminalHost' | 'home'>;

type Stopping = { host: HeldTerminalHost; answered: boolean; signalled: Set<number>; holder: number | undefined };

const SOCKET_ATTEMPT_LABEL = 'the stop request to a terminal host';

const isAnsweredByClose = (error: unknown): boolean => error instanceof TerminalHostClosedError;

const isGoneProcess = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'ESRCH';

const isUnanswered = (error: unknown): boolean =>
  error instanceof TerminalHostClosedError || error instanceof TerminalHostProtocolError || error instanceof TerminalHostRequestError || error instanceof OperationLimitError || (error instanceof Error && 'code' in error && typeof error.code === 'string');

const askToStop = async (ports: TerminalHostStopPorts, host: HeldTerminalHost, capability: string): Promise<boolean> => {
  const limit = operationLimit(new AbortController().signal, LOCAL_REQUEST_HEADERS_TIMEOUT_MS, SOCKET_ATTEMPT_LABEL, ports.timers);
  let greeted = false;
  try {
    const client = await ports.terminalHost.connect({ socketPath: host.socketPath, capability }, limit.signal);
    greeted = true;
    try {
      await client.stop(limit.signal);
      return true;
    } finally {
      client.dispose();
    }
  } catch (error) {
    if (greeted && isAnsweredByClose(error)) return true;
    if (isUnanswered(error)) return false;
    throw error;
  } finally {
    limit.dispose();
  }
};

const terminate = (ports: TerminalHostStopPorts, pid: number): void => {
  try {
    ports.process.kill(pid, 'SIGTERM');
  } catch (error) {
    if (!isGoneProcess(error)) throw error;
  }
};

const isGone = async (ports: TerminalHostStopPorts, stopping: Stopping, lock: KernelLockMechanism): Promise<boolean> => {
  const inspection = await inspectProcessLock(stopping.host.lockPath, { mechanism: lock });
  if (inspection.state === 'free') return true;
  if (inspection.state === 'unreadable') {
    stopping.holder = undefined;
    return false;
  }
  stopping.holder = inspection.pid;
  if (!stopping.answered && !stopping.signalled.has(inspection.pid)) {
    stopping.signalled.add(inspection.pid);
    terminate(ports, inspection.pid);
  }
  return false;
};

export const stopTerminalHosts = async (ports: TerminalHostStopPorts, paths: MomongaPaths, options: { stopMs?: number; lock?: KernelLockMechanism }): Promise<{ stopped: number }> => {
  const lock = options.lock ?? resolveLayoutLocks(paths).mechanism;
  const hosts = await listHeldTerminalHosts(paths, { lock });
  if (hosts.length === 0) return { stopped: 0 };
  const stopMs = options.stopMs ?? STOP_WAIT_WHEN_UNKNOWN_MS;
  const capability = await ports.personCapability(ports.home);
  const stopping = await Promise.all(
    hosts.map(async (host): Promise<Stopping> => {
      const answered = await askToStop(ports, host, capability);
      return { host, answered, signalled: new Set<number>(), holder: undefined };
    }),
  );
  const remaining = async (): Promise<Stopping[]> => {
    const left: Stopping[] = [];
    for (const entry of stopping) if (!(await isGone(ports, entry, lock))) left.push(entry);
    return left;
  };
  try {
    await pollUntil(ports.clock, async () => ((await remaining()).length === 0 ? true : undefined), { boundMs: stopMs, intervalMs: DAEMON_POLL_INTERVAL_MS, description: STOP_WAIT_DESCRIPTION });
  } catch (error) {
    if (!(error instanceof PollTimeout)) throw error;
    throw new DaemonStopTimeout((await remaining()).map((entry) => ({ version: entry.host.version, pid: entry.holder })), stopMs);
  }
  return { stopped: hosts.length };
};
