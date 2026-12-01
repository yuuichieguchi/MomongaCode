import { execFileSync } from '@momonga/testkit/child-process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '@momonga/testkit';
import { readRegularFileHead } from '../src/node-file-system.ts';

const mkfifoAvailable = (() => {
  try {
    execFileSync('mkfifo', ['--version'], { stdio: 'ignore' });
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
})();

let root: string;
const fifos: string[] = [];

beforeEach(() => {
  root = createTempDir();
});

afterEach(() => {
  for (const fifo of fifos.splice(0)) {
    try {
      fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
    } catch {}
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('readRegularFileHead', () => {
  it('reads the whole of a regular file shorter than the bound', async () => {
    const file = path.join(root, 'HEAD');
    fs.writeFileSync(file, 'ref: refs/heads/main\n');
    expect(Buffer.from((await readRegularFileHead(file, 4096)) ?? []).toString('utf8')).toBe('ref: refs/heads/main\n');
  });

  it('reads at most the bound of a longer regular file', async () => {
    const file = path.join(root, 'HEAD');
    fs.writeFileSync(file, 'abcdefgh');
    expect(Buffer.from((await readRegularFileHead(file, 3)) ?? []).toString('utf8')).toBe('abc');
  });

  it('gives an empty read for an empty regular file', async () => {
    const file = path.join(root, 'HEAD');
    fs.writeFileSync(file, '');
    expect((await readRegularFileHead(file, 4096))?.length).toBe(0);
  });

  it('gives undefined for a directory', async () => {
    const directory = path.join(root, 'HEAD');
    fs.mkdirSync(directory);
    expect(await readRegularFileHead(directory, 4096)).toBeUndefined();
  });

  it.runIf(mkfifoAvailable)('gives undefined at once for a FIFO that has no writer', async () => {
    const fifo = path.join(root, 'HEAD');
    execFileSync('mkfifo', [fifo]);
    fifos.push(fifo);
    expect(await readRegularFileHead(fifo, 4096)).toBeUndefined();
  });
});
