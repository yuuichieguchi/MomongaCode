import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import { createTempDir, removeTempDir } from '@momonga/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliPorts } from '../src/ports.ts';
import { desktopStateFileOf, loadDesktopState, recordRecentFolder } from '../src/webui/desktop-state.ts';

let tempRoot = '';
let stateDir = '';
let realDir = '';
let otherDir = '';
let linkDir = '';
let realDirCanonical = '';
let otherDirCanonical = '';

const makePorts = (): CliPorts =>
  ({
    interrupt: new AbortController().signal,
    files: {
      readTextIfPresent: async (file: string) => {
        try {
          return await fsp.readFile(file, 'utf8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        }
      },
      writeTextAtomically: async (file: string, text: string, mode: number) => {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, text, { encoding: 'utf8', mode });
      },
    },
  }) as unknown as CliPorts;

const makePaths = (): MomongaPaths => ({ state: stateDir }) as unknown as MomongaPaths;

beforeEach(() => {
  tempRoot = createTempDir({ prefix: 'momonga-ds-' });
  stateDir = path.join(tempRoot, 'state');
  realDir = path.join(tempRoot, 'real-project');
  otherDir = path.join(tempRoot, 'other-project');
  linkDir = path.join(tempRoot, 'link-project');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(realDir, { recursive: true });
  fs.mkdirSync(otherDir, { recursive: true });
  fs.symlinkSync(realDir, linkDir);
  realDirCanonical = fs.realpathSync(realDir);
  otherDirCanonical = fs.realpathSync(otherDir);
});

afterEach(async () => {
  if (tempRoot !== '') {
    await removeTempDir(tempRoot);
    tempRoot = '';
  }
});

describe('desktop-state canonical folder deduplication', () => {
  it('deduplicates symlink, real path, and trailing slash in recordRecentFolder', async () => {
    const ports = makePorts();
    const paths = makePaths();

    await recordRecentFolder(ports, paths, linkDir);
    await recordRecentFolder(ports, paths, realDir);
    const state = await recordRecentFolder(ports, paths, `${linkDir}/`);

    expect(state.lastFolder).toBe(realDirCanonical);
    expect(state.recentFolders).toEqual([realDirCanonical]);

    const reloaded = await loadDesktopState(ports, paths);
    expect(reloaded.lastFolder).toBe(realDirCanonical);
    expect(reloaded.recentFolders).toEqual([realDirCanonical]);
  });

  it('deduplicates pre-existing alias entries and canonicalizes lastFolder in loadDesktopState', async () => {
    const ports = makePorts();
    const paths = makePaths();

    await fsp.writeFile(
      desktopStateFileOf(paths),
      JSON.stringify({
        version: 1,
        lastFolder: linkDir,
        recentFolders: [linkDir, realDir, otherDir, `${linkDir}/`],
        launchAtLogin: false,
      }),
      'utf8',
    );

    const state = await loadDesktopState(ports, paths);
    expect(state.lastFolder).toBe(realDirCanonical);
    expect(state.recentFolders).toEqual([realDirCanonical, otherDirCanonical]);
  });

  it('does not throw for non-existent paths and canonicalizes existing symlinked prefix', async () => {
    const ports = makePorts();
    const paths = makePaths();
    const missingUnderLink = path.join(linkDir, 'missing-child');
    const expected = path.join(realDirCanonical, 'missing-child');

    const state = await recordRecentFolder(ports, paths, missingUnderLink);
    expect(state.lastFolder).toBe(expected);
    expect(state.recentFolders).toEqual([expected]);
  });
});
