import { describe, expect, it } from 'vitest';
import * as foundation from '@momonga/foundation';

type ChildEnvironmentOn = (platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>) => Record<string, string>;

const childEnvironmentOn = (platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>): Record<string, string> =>
  (foundation as unknown as { childEnvironmentOn: ChildEnvironmentOn }).childEnvironmentOn(platform, env);

describe('(R1) the environment a child process receives', () => {
  it('(R1) on win32 keeps only PATH of Path and PATH, the first name in the default sort order', () => {
    expect(childEnvironmentOn('win32', { Path: 'a', PATH: 'b' })).toStrictEqual({ PATH: 'b' });
  });

  it('(R1) on win32 keeps only Path of Path and path', () => {
    expect(childEnvironmentOn('win32', { Path: 'a', path: 'b' })).toStrictEqual({ Path: 'a' });
  });

  it('(R1) on win32 keeps only SYSTEMROOT of SystemRoot and SYSTEMROOT, and leaves single names alone', () => {
    expect(childEnvironmentOn('win32', { SystemRoot: 'x', SYSTEMROOT: 'y', HOME: 'h' })).toStrictEqual({ SYSTEMROOT: 'y', HOME: 'h' });
  });

  it.each(['darwin', 'linux'] as const)('(R1) on %s keeps names that differ only in letter case', (platform) => {
    expect(childEnvironmentOn(platform, { Path: 'a', PATH: 'b' })).toStrictEqual({ Path: 'a', PATH: 'b' });
  });

  it('(R1) on win32 an undefined PATH still wins its group over Path in the sort, and is dropped only afterwards', () => {
    expect(childEnvironmentOn('win32', { PATH: undefined, Path: 'a' })).toStrictEqual({});
  });

  it.each(['darwin', 'linux'] as const)('(R1) on %s an undefined PATH is dropped and Path is kept', (platform) => {
    expect(childEnvironmentOn(platform, { PATH: undefined, Path: 'a' })).toStrictEqual({ Path: 'a' });
  });
});
