import { ConfigError } from '@momonga/config';
import { ShellNotFoundError } from '@momonga/policy';
import type { Session } from '@momonga/store';
import { TerminalHostClosedError } from '@momonga/terminal';
import type { TerminalLaunch, TerminalPort, UserInputPort } from '../ports.ts';
import { TerminalStartError } from '../terminal-start-error.ts';
import type { TerminalHostStarts, TerminalHosts } from './terminal-hosts.ts';

export type TerminalPortOptions = { hosts: TerminalHosts; userInput: Pick<UserInputPort, 'terminal'>; platform: NodeJS.Platform };

const isHostGone = (error: unknown): boolean => error instanceof TerminalHostClosedError;

const launchOf = async (userInput: Pick<UserInputPort, 'terminal'>, session: Session, signal: AbortSignal): Promise<TerminalLaunch> => {
  try {
    return await userInput.terminal(session, { signal });
  } catch (error) {
    if (error instanceof ShellNotFoundError || error instanceof ConfigError) throw new TerminalStartError(error.message, { cause: error });
    throw error;
  }
};

export const createTerminalPort = ({ hosts, userInput, platform }: TerminalPortOptions): TerminalPort => {
  const onWindows = platform === 'win32';
  return {
    find: (sessionId, signal) => (onWindows ? Promise.resolve(undefined) : hosts.find(sessionId, signal)),
    findAll: (sessionId, signal) => (onWindows ? Promise.resolve([]) : hosts.findAll(sessionId, signal)),
    all: (signal) => (onWindows ? Promise.resolve([]) : hosts.all(signal)),
    open: async (session, size, { signal, admit }) => {
      const found = await hosts.find(session.id, signal);
      if (found !== undefined) return { place: found, existing: true };
      const launch = await launchOf(userInput, session, signal);
      const starts: TerminalHostStarts = { made: 0 };
      for (;;) {
        const client = await hosts.own(signal, starts);
        try {
          admit();
          const answer = await client.create({ sessionId: session.id, file: launch.file, args: launch.args, cwd: launch.cwd, env: launch.env, cols: size.cols, rows: size.rows }, signal);
          if (answer.kind === 'error') throw new TerminalStartError(answer.cause);
          const place = { terminalId: answer.terminalId, sessionId: session.id, socket: client.socketPath, version: client.version };
          if (answer.existing) return { place, existing: true };
          return { place, existing: false, ...(launch.unprotected === undefined ? {} : { unprotected: launch.unprotected }) };
        } catch (error) {
          signal.throwIfAborted();
          if (!isHostGone(error)) throw error;
        } finally {
          client.dispose();
        }
      }
    },
    close: async (sessionId, signal) => {
      if (onWindows) return false;
      const places = await hosts.findAll(sessionId, signal);
      const closed = await Promise.all(places.map((place) => hosts.closeAt(place, signal)));
      return closed.includes(true);
    },
  };
};
