import type { CliFiles } from '../ports.ts';

const isAbsence = (error: unknown): boolean => error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

export const folderExistsIn =
  (files: Pick<CliFiles, 'stat'>) =>
  async (folder: string): Promise<boolean> => {
    try {
      return (await files.stat(folder)).isDirectory();
    } catch (error) {
      if (isAbsence(error)) return false;
      throw error;
    }
  };
