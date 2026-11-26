import type { FileSystem, FileSystemSync } from '@momonga/foundation';
import type { ExecutableCheck, ShellPorts, ShellPortsNow } from '@momonga/policy';
import type { CommandShell } from '@momonga/sandbox';
import type { ChildPorts } from '../ports.ts';

import { ShellNotFoundError, resolveBashPath } from '@momonga/policy';

export { ShellNotFoundError, resolveBashPath, resolveBashPathNow } from '@momonga/policy';
export type { ExecutableCheck, ShellPorts, ShellPortsNow } from '@momonga/policy';

export const SHELL_ADDED_ENV: Readonly<Record<string, string>> = { CDPATH: '', GIT_TERMINAL_PROMPT: '0', PAGER: 'cat', GIT_PAGER: 'cat' };

export type ShellHost = { platform: NodeJS.Platform; isExecutable: ExecutableCheck; child: ChildPorts };

const absentOrThrown = (error: unknown): false => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
  throw error;
};

export const executableCheckOn =
  (files: Pick<FileSystem, 'access' | 'stat'>): ExecutableCheck =>
  async (file) => {
    try {
      await files.access(file, 'execute');
      return (await files.stat(file)).isFile();
    } catch (error) {
      return absentOrThrown(error);
    }
  };

export const executableCheckNowOn =
  (files: Pick<FileSystemSync, 'accessSync' | 'statSync'>): ShellPortsNow['isExecutable'] =>
  (file) => {
    try {
      files.accessSync(file, 'execute');
      return files.statSync(file).isFile();
    } catch (error) {
      return absentOrThrown(error);
    }
  };

const NO_BUILTINS: ReadonlySet<string> = new Set();

const hostBashDescriptionOf = async (shellHost: Pick<ShellHost, 'platform' | 'isExecutable'>, env: ShellPorts['env']): Promise<string> => {
  try {
    return await resolveBashPath(shellHost.platform, { isExecutable: shellHost.isExecutable, env });
  } catch (error) {
    if (error instanceof ShellNotFoundError) return `bash, which this machine does not have (${error.message}), so every call fails until it is installed,`;
    throw error;
  }
};

export const hostBashShell = async (shellHost: Pick<ShellHost, 'platform' | 'isExecutable'>, env: ShellPorts['env']): Promise<CommandShell> => ({
  description: await hostBashDescriptionOf(shellHost, env),
  argvOf: async (script, argvEnv, positional = []) => [await resolveBashPath(shellHost.platform, { isExecutable: shellHost.isExecutable, env: argvEnv }), '-c', script, ...positional],
  envOf: (given) => ({ ...given }),
  builtins: NO_BUILTINS,
});
