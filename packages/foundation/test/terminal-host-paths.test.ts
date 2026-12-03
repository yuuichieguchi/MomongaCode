import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generationOfDirectoryName, momongaPaths, terminalHostPathsOf } from '@momonga/foundation';

const HOME = path.join(path.sep, 'h');

describe('terminalHostPathsOf', () => {
  it('names the socket and the process lock of a version directly in the run directory', () => {
    const paths = momongaPaths(HOME, 'darwin', {});
    expect(terminalHostPathsOf(paths, '0.5.0')).toEqual({ socketPath: path.join(paths.run, 'terminal-host-v0.5.0.sock'), lockPath: path.join(paths.run, 'terminal-host-v0.5.0.lock') });
  });

  it('gives names the generation filter never takes for a generation', () => {
    const { socketPath, lockPath } = terminalHostPathsOf(momongaPaths(HOME, 'linux', {}), '1');
    expect([generationOfDirectoryName(path.basename(socketPath)), generationOfDirectoryName(path.basename(lockPath))]).toEqual([undefined, undefined]);
  });
});
