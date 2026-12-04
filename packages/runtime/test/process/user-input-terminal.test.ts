import { describe, expect, it, vi } from 'vitest';
import { EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import type { ChildLaunch, ChildProtection } from '@momonga/foundation';
import { ShellNotFoundError } from '@momonga/policy';
import { DEFAULT_BWRAP_PATH, DEFAULT_SANDBOX_EXEC_PATH, createUnsandboxed, planProtection } from '@momonga/sandbox';
import type { SandboxPolicy } from '@momonga/sandbox';
import type { Session } from '@momonga/store';
import type { ToolSessionState } from '@momonga/tools';
import { createUserInputPort, terminalEnvOf, terminalShellOf } from '../../src/process/user-input.ts';
import type { UserInputOptions } from '../../src/process/user-input.ts';

const HOME = '/home/p';
const DENIED: ChildProtection = { kind: 'home-denied', home: HOME, denied: [`${HOME}/.momonga`] };
const UNPROTECTED: ChildProtection = { kind: 'unprotected', reason: 'bubblewrap is not installed, so the home is not protected' };
const SANDBOX_POLICY: SandboxPolicy = { writableRoots: [], writeDenied: [], writeDeniedLiterals: [], readDenied: [], readAllowed: ['/opt/readable'], network: 'allow', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET };
const SESSION: Session = {
  id: 's1',
  name: null,
  inboundPolicy: null,
  cwd: '/created/at',
  env: {},
  permissionMode: 'manual',
  agentMode: null,
  model: 'm',
  effort: null,
  outputStyle: null,
  bypassAllowed: false,
  sandboxNetwork: null,
  additionalDirectories: [],
  mcpServers: {},
  createdAt: 0,
  fenceNonce: 'n',
  startAnnounced: true,
};

type Setup = {
  env?: Record<string, string>;
  executable?: (file: string) => Promise<boolean>;
  platform?: NodeJS.Platform;
  protection?: ChildProtection;
  sandboxPolicy?: SandboxPolicy;
  envFor?: () => Promise<Record<string, string>>;
};

const noChild = (): never => {
  throw new Error('the pane starts no child here');
};

const NO_CHILD = { spawn: noChild, setTimeout: noChild, clearTimeout: noChild };

const NO_LAUNCH: ChildLaunch = {
  protection: UNPROTECTED,
  commandOf: () => {
    throw new Error('the pane does not launch through ChildLaunch.commandOf');
  },
};

const portOf = (setup: Setup = {}): { port: ReturnType<typeof createUserInputPort>; userRefusal: ReturnType<typeof vi.fn>; rules: ReturnType<typeof vi.fn>; spawn: ReturnType<typeof vi.spyOn> } => {
  const platform = setup.platform ?? 'darwin';
  const userRefusal = vi.fn(async () => 'refused by a rule');
  const rules = vi.fn(async () => []);
  const unsandboxed = createUnsandboxed({ protection: setup.protection ?? DENIED, platform });
  const spawn = vi.spyOn(unsandboxed, 'spawn');
  const sessionState: ToolSessionState = { cwd: '/session/state/cwd', workingDirectory: '/session/state/cwd', readLedger: new Map() };
  const options: UserInputOptions = {
    tools: {
      envFor: setup.envFor ?? (async () => ({ MOMONGACODE: '1', ...setup.env })),
      policyFor: async (_session, { env }) => ({ roots: ['/root'], sandboxPolicy: setup.sandboxPolicy ?? SANDBOX_POLICY, tmpDir: '/tmp/s', env }),
      sandboxes: { acquire: async () => ({ value: { sandbox: unsandboxed, ruleEnforcement: 'exact-paths', shellOf: () => Promise.reject(new Error('no shell')) }, release: () => undefined }) },
      sessionState: () => sessionState,
      shellHost: { platform, isExecutable: setup.executable ?? (async () => true), child: NO_CHILD },
    },
    policy: { userRefusal },
    store: { governing: { list: () => [] } } as unknown as UserInputOptions['store'],
    settings: { rules, trusted: async () => true, tools: () => Promise.reject(new Error('no tools settings')) } as unknown as UserInputOptions['settings'],
    clock: { now: () => 0 },
    home: HOME,
    unsandboxed,
    files: {} as UserInputOptions['files'],
    childLaunch: NO_LAUNCH,
  };
  return { port: createUserInputPort(options), userRefusal, rules, spawn };
};

const signal = new AbortController().signal;

describe('UserInputPort.terminal (table U)', () => {
  it('U1 an absolute SHELL that passes the executable check is the shell, run as a login shell', async () => {
    const { port } = portOf({ env: { SHELL: '/bin/zsh' }, protection: UNPROTECTED });
    expect(await port.terminal(SESSION, { signal })).toMatchObject({ file: '/bin/zsh', args: ['-l'] });
  });

  it('U2 SHELL unset or empty: the ! shell', async () => {
    expect(await portOf({ protection: UNPROTECTED }).port.terminal(SESSION, { signal })).toMatchObject({ file: '/bin/bash', args: ['-l'] });
    expect(await portOf({ env: { SHELL: '' }, protection: UNPROTECTED }).port.terminal(SESSION, { signal })).toMatchObject({ file: '/bin/bash', args: ['-l'] });
  });

  const checks: ReadonlyArray<readonly [string, () => Promise<boolean>]> = [
    ['answers false', async () => false],
    ['throws EACCES', () => Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))],
    ['throws ENOTDIR', () => Promise.reject(Object.assign(new Error('not a directory'), { code: 'ENOTDIR' }))],
  ];

  it.for(checks)('U3 a SHELL whose check %s: the ! shell', async ([, check]) => {
    const executable = (file: string): Promise<boolean> => (file === '/opt/missing/zsh' ? check() : Promise.resolve(true));
    expect(await terminalShellOf({ SHELL: '/opt/missing/zsh' }, { platform: 'darwin', isExecutable: executable })).toBe('/bin/bash');
  });

  it('U4 a relative SHELL: the ! shell, the check is not asked', async () => {
    const executable = vi.fn(async () => true);
    expect(await terminalShellOf({ SHELL: 'zsh' }, { platform: 'darwin', isExecutable: executable })).toBe('/bin/bash');
    expect(executable).not.toHaveBeenCalledWith('zsh');
  });

  it('U5 the ! shell: /bin/bash on macOS unchecked; on Linux /bin/bash, else /usr/bin/bash, else ShellNotFoundError', async () => {
    const never = vi.fn(async () => false);
    expect(await terminalShellOf({}, { platform: 'darwin', isExecutable: never })).toBe('/bin/bash');
    expect(never).not.toHaveBeenCalled();
    expect(await terminalShellOf({}, { platform: 'linux', isExecutable: async (file) => file === '/bin/bash' })).toBe('/bin/bash');
    expect(await terminalShellOf({}, { platform: 'linux', isExecutable: async (file) => file === '/usr/bin/bash' })).toBe('/usr/bin/bash');
    await expect(terminalShellOf({}, { platform: 'linux', isExecutable: async () => false })).rejects.toBeInstanceOf(ShellNotFoundError);
  });

  it('U6 home-denied on macOS: sandbox-exec around the login shell, no unprotected', async () => {
    const launch = await portOf({ env: { SHELL: '/bin/zsh' }, platform: 'darwin' }).port.terminal(SESSION, { signal });
    expect(launch.file).toBe(DEFAULT_SANDBOX_EXEC_PATH);
    expect(launch.args[0]).toBe('-p');
    expect(launch.args.slice(-3)).toEqual(['--', '/bin/zsh', '-l']);
    expect(launch).not.toHaveProperty('unprotected');
  });

  it('U7 home-denied on Linux with bubblewrap: bwrap with the planned arguments around the login shell, no unprotected', async () => {
    const launch = await portOf({ env: { SHELL: '/bin/zsh' }, platform: 'linux' }).port.terminal(SESSION, { signal });
    expect(launch.file).toBe(DEFAULT_BWRAP_PATH);
    expect(launch.args).toEqual([...planProtection(DENIED.denied, [], ['/opt/readable']), '--', '/bin/zsh', '-l']);
    expect(launch).not.toHaveProperty('unprotected');
  });

  it('U8 unprotected: the shell itself and the reason of the protection', async () => {
    const launch = await portOf({ env: { SHELL: '/bin/zsh' }, protection: UNPROTECTED, platform: 'linux' }).port.terminal(SESSION, { signal });
    expect(launch).toMatchObject({ file: '/bin/zsh', args: ['-l'], unprotected: UNPROTECTED.kind === 'unprotected' ? UNPROTECTED.reason : '' });
  });

  it('U9 the readable list is the policy one and no scratch is given', async () => {
    const launch = await portOf({ env: { SHELL: '/bin/zsh' }, platform: 'linux' }).port.terminal(SESSION, { signal });
    expect(launch.args).toEqual([...planProtection(DENIED.denied, [], SANDBOX_POLICY.readAllowed ?? []), '--', '/bin/zsh', '-l']);
    expect(launch.args).not.toContain('/tmp/s');
    const withoutReadable = await portOf({ env: { SHELL: '/bin/zsh' }, platform: 'linux', sandboxPolicy: { writableRoots: [], writeDenied: [], writeDeniedLiterals: [], readDenied: [], network: 'allow', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET } }).port.terminal(SESSION, { signal });
    expect(withoutReadable.args).toEqual([...planProtection(DENIED.denied, [], []), '--', '/bin/zsh', '-l']);
  });

  it('U10 the environment is the ! one plus TERM=xterm-256color, without the non-interactive overrides', async () => {
    const launch = await portOf({ env: { TERM: 'dumb', PAGER: 'less', LANG: 'C' } }).port.terminal(SESSION, { signal });
    expect(launch.env).toEqual({ MOMONGACODE: '1', TERM: 'xterm-256color', PAGER: 'less', LANG: 'C' });
    expect(launch.env).not.toHaveProperty('CDPATH');
    expect(launch.env).not.toHaveProperty('GIT_TERMINAL_PROMPT');
    expect(launch.env).not.toHaveProperty('GIT_PAGER');
    expect(terminalEnvOf({ A: '1', TERM: 'vt100' })).toEqual({ A: '1', TERM: 'xterm-256color' });
  });

  it('U11 the cwd is the session state cwd', async () => {
    expect((await portOf().port.terminal(SESSION, { signal })).cwd).toBe('/session/state/cwd');
  });

  it('U12 the rules are read for the facts and never asked for a refusal', async () => {
    const { port, userRefusal, rules } = portOf();
    await port.terminal(SESSION, { signal });
    expect(rules).toHaveBeenCalledOnce();
    expect(userRefusal).not.toHaveBeenCalled();
  });

  it('U13 an abort while the facts are read throws the abort reason', async () => {
    const controller = new AbortController();
    const reason = new Error('the request ended');
    const { port } = portOf({
      envFor: async () => {
        controller.abort(reason);
        throw reason;
      },
    });
    await expect(port.terminal(SESSION, { signal: controller.signal })).rejects.toBe(reason);
  });

  it('U14 nothing is started: a launcher that fails later is not an error of the launch', async () => {
    const { port, spawn } = portOf({ platform: 'linux' });
    await port.terminal(SESSION, { signal });
    expect(spawn).not.toHaveBeenCalled();
  });
});
