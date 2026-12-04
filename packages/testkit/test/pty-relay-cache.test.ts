import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ptyRelayCachePath } from '../src/pty-relay.ts';

const SOURCE = new TextEncoder().encode('int main(void) { return 0; }\n');
const OTHER_SOURCE = new TextEncoder().encode('int main(void) { return 1; }\n');

describe('the cache of a source-built terminal relay', () => {
  it('names the target, so a binary built for another platform is never found', () => {
    expect(ptyRelayCachePath(SOURCE, 'darwin-arm64')).not.toBe(ptyRelayCachePath(SOURCE, 'linux-arm64'));
    expect(ptyRelayCachePath(SOURCE, 'linux-x64').split(path.sep)).toContain('linux-x64');
  });

  it('gives the same target and source the same path, and another source another path', () => {
    expect(ptyRelayCachePath(SOURCE, 'linux-x64')).toBe(ptyRelayCachePath(Uint8Array.from(SOURCE), 'linux-x64'));
    expect(ptyRelayCachePath(SOURCE, 'linux-x64')).not.toBe(ptyRelayCachePath(OTHER_SOURCE, 'linux-x64'));
  });
});
