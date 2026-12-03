import { isRecord } from './json.ts';
import { terminalHostPathsOf, terminalHostVersionOfLockName } from './momonga-paths.ts';
import type { MomongaPaths } from './momonga-paths.ts';
import { nodeFileSystem } from './node-file-system.ts';
import type { KernelLockMechanism } from './platform/kernel-lock.ts';
import { lockPathNameOf } from './platform/lock-form.ts';
import { inspectProcessLock } from './process-lock.ts';
import { orderVersions } from './version-order.ts';

export type HeldTerminalHost = { version: string; socketPath: string; lockPath: string; holder: { kind: 'pid'; pid: number } | { kind: 'unreadable' } };

export type TerminalHostListing = { lock: KernelLockMechanism; readdir?: (directory: string) => Promise<string[]> };

const codeOf = (error: unknown): string | undefined => (isRecord(error) && typeof error['code'] === 'string' ? error['code'] : undefined);

const newestFirst = (left: string, right: string): number => {
  const order = orderVersions(left, right);
  if (order === 'newer') return -1;
  if (order === 'older') return 1;
  return left < right ? 1 : left > right ? -1 : 0;
};

const runNamesOf = async (run: string, readdir: (directory: string) => Promise<string[]>): Promise<string[]> => {
  try {
    return await readdir(run);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return [];
    throw error;
  }
};

export const listHeldTerminalHosts = async (paths: Pick<MomongaPaths, 'run'>, options: TerminalHostListing): Promise<HeldTerminalHost[]> => {
  const readdir = options.readdir ?? ((directory: string) => nodeFileSystem.readdir(directory));
  const lockPathNames = new Set((await runNamesOf(paths.run, readdir)).map((name) => lockPathNameOf(options.lock, name)));
  const versions = [...lockPathNames].map(terminalHostVersionOfLockName).filter((version): version is string => version !== undefined);
  const held: HeldTerminalHost[] = [];
  for (const version of versions.sort(newestFirst)) {
    const endpoint = terminalHostPathsOf(paths, version);
    const inspection = await inspectProcessLock(endpoint.lockPath, { mechanism: options.lock });
    if (inspection.state === 'free') continue;
    held.push({ version, ...endpoint, holder: inspection.state === 'held' ? { kind: 'pid', pid: inspection.pid } : { kind: 'unreadable' } });
  }
  return held;
};
