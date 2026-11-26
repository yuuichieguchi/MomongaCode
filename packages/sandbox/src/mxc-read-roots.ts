import { settledOrAborted } from '@momonga/foundation';
import type { MxcReadRoots } from './mxc.ts';
import type { MxcFilesystemPort } from './mxc-plan.ts';

const DRIVE_ROOTS: readonly string[] = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`);

const isDirectory = async (port: Pick<MxcFilesystemPort, 'kindOf'>, root: string, signal: AbortSignal): Promise<boolean> => {
  try {
    return (await settledOrAborted(Promise.resolve().then(() => port.kindOf(root)), signal)) === 'directory';
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    return false;
  }
};

export const mxcReadRootsOf =
  (port: Pick<MxcFilesystemPort, 'kindOf'>): MxcReadRoots =>
  async (signal) => {
    const present = await Promise.all(DRIVE_ROOTS.map((root) => isDirectory(port, root, signal)));
    return DRIVE_ROOTS.filter((_root, index) => present[index] === true);
  };
