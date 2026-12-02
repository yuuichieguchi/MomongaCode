import { describe, expect, it, vi } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import type { ChildProtection } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import type { SandboxPolicy, SandboxedProcess } from '@momonga/sandbox';
import { TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { launch } from '../src/process.ts';
import type { LaunchOptions } from '../src/process.ts';

vi.mock('../src/process.ts', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/process.ts')>()), launch: vi.fn() }));

const POLICY: SandboxPolicy = { writableRoots: [], writeDenied: [], writeDeniedLiterals: [], readDenied: [], readAllowed: ['/readable'], network: 'allow', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET };

const HOME_DENIED: ChildProtection = { kind: 'home-denied', home: '/home/p', denied: ['/home/p/.momonga'] };

const launched = async (protection: ChildProtection, platform: NodeJS.Platform, tmpDir: string | undefined): Promise<{ given: { file: string; args: string[] }; spawned: { file: string; args: readonly string[] } }> => {
  const calls: LaunchOptions[] = [];
  vi.mocked(launch).mockImplementation(async (options) => {
    calls.push(options);
    return {} as SandboxedProcess;
  });
  const sandbox = createUnsandboxed({ protection, platform, sandboxExecPath: '/usr/bin/sandbox-exec', bwrapPath: '/usr/bin/bwrap' });
  const command = { argv: ['/bin/zsh', '-l'], cwd: '/work', env: {}, ...(tmpDir === undefined ? {} : { tmpDir }) };
  await sandbox.spawn(command, POLICY, new AbortController().signal);
  const [options] = calls;
  if (options === undefined) throw new Error('spawn launched nothing');
  return { given: sandbox.commandOf(command, POLICY), spawned: { file: options.file, args: options.args } };
};

describe('ProtectionOnlySandbox.commandOf', () => {
  it.for([
    ['home-denied on darwin', HOME_DENIED, 'darwin', undefined],
    ['home-denied on darwin with a scratch', HOME_DENIED, 'darwin', '/scratch'],
    ['home-denied on linux', HOME_DENIED, 'linux', undefined],
    ['home-denied on linux with a scratch', HOME_DENIED, 'linux', '/scratch'],
    ['unprotected', TEST_CHILD_UNPROTECTED, 'darwin', undefined],
  ] as const)('%s: the same file and args that spawn launches', async ([, protection, platform, tmpDir]) => {
    const { given, spawned } = await launched(protection, platform, tmpDir);
    expect(given).toEqual({ file: spawned.file, args: [...spawned.args] });
  });

  it('the readable list of the policy reaches the profile', async () => {
    const { given } = await launched(HOME_DENIED, 'darwin', undefined);
    expect(given.file).toBe('/usr/bin/sandbox-exec');
    expect(given.args.join(' ')).toContain('/readable');
    expect(given.args.slice(-3)).toEqual(['--', '/bin/zsh', '-l']);
  });
});
