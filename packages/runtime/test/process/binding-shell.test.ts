import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { momongaPaths } from '@momonga/foundation';
import type { Sandbox } from '@momonga/sandbox';
import { DEFAULT_BWRAP_PATH } from '@momonga/sandbox';
import { TEST_CHILD_UNPROTECTED, createTempDir, removeTempDir, testKernelLock } from '@momonga/testkit';
import { nodeShellHost } from '@momonga/tools';
import type { ShellHost } from '@momonga/tools';
import { createSandboxOf, placeholderJournalDirectoryOf } from '../../src/process/sandbox-of.ts';
import type { SandboxBindings } from '../../src/ports.ts';
import { createRun, createSession, inertSandbox, makeRuntimeFixture, signalNever } from './helpers.ts';

type DeclaredShell = {
  readonly description: string;
  argvOf(script: string, env: Readonly<Record<string, string | undefined>>, positional?: readonly string[]): Promise<readonly string[]> | readonly string[];
  envOf(env: Readonly<Record<string, string>>): Record<string, string>;
  readonly builtins: ReadonlySet<string>;
};

type Bound = { sandbox: Sandbox; shellOf(env: Readonly<Record<string, string | undefined>>): Promise<DeclaredShell> };

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map(removeTempDir));
});

const onlyUsrBinBash = (asked: string[]): ShellHost => ({
  platform: 'linux',
  isExecutable: (file) => {
    asked.push(file);
    return file === '/usr/bin/bash';
  },
  child: nodeShellHost().child,
});

const sandboxOfOn = (shellHost: ShellHost, launcher?: string) => {
  const home = createTempDir();
  temps.push(home);
  const paths = momongaPaths(home, process.platform, {});
  fs.mkdirSync(paths.tmp.spawn, { recursive: true });
  return createSandboxOf({
    platform: process.platform,
    paths,
    env: { PATH: '/usr/bin:/bin' },
    shellHost,
    kernelLock: testKernelLock(),
    journalDirectory: placeholderJournalDirectoryOf(paths),
    noneProtection: TEST_CHILD_UNPROTECTED,
    warn: () => undefined,
    ...(launcher === undefined ? {} : { sandboxExecPath: launcher }),
  });
};

const bound = async (kind: 'seatbelt' | 'bubblewrap' | 'none', shellHost: ShellHost, launcher?: string): Promise<Bound> =>
  (await sandboxOfOn(shellHost, launcher)(kind, new AbortController().signal)) as unknown as Bound;

const expectHostBash = async (result: Bound, kind: Sandbox['kind'], asked: string[]): Promise<void> => {
  expect(result.sandbox.kind).toBe(kind);
  expect(typeof result.sandbox.spawn).toBe('function');
  const shell = await result.shellOf({ PATH: '/usr/bin:/bin' });
  expect(shell.description).toBe('/usr/bin/bash');
  expect(await shell.argvOf('echo hi', { PATH: '/usr/bin:/bin' })).toEqual(['/usr/bin/bash', '-c', 'echo hi']);
  expect(shell.envOf({ PATH: '/usr/bin:/bin', LANG: 'C' })).toEqual({ PATH: '/usr/bin:/bin', LANG: 'C' });
  expect([...shell.builtins]).toEqual([]);
  expect(asked).toContain('/usr/bin/bash');
};

describe('createSandboxOf returns the sandbox together with the host bash shell it runs', () => {
  it('none declares the host bash found through its shell host, with no builtins', async () => {
    const asked: string[] = [];
    await expectHostBash(await bound('none', onlyUsrBinBash(asked)), 'none', asked);
  });

  it('seatbelt declares the host bash found through its shell host, with no builtins', async () => {
    const asked: string[] = [];
    await expectHostBash(await bound('seatbelt', onlyUsrBinBash(asked), process.execPath), 'seatbelt', asked);
  });

  it.runIf(process.platform === 'linux' && fs.existsSync(DEFAULT_BWRAP_PATH))('bubblewrap declares the host bash found through its shell host, with no builtins', async () => {
    const asked: string[] = [];
    await expectHostBash(await bound('bubblewrap', { ...nodeShellHost(), isExecutable: (file) => (asked.push(file), file === '/usr/bin/bash' && fs.existsSync(file)) }), 'bubblewrap', asked);
  });
});

describe('the tool offer names the shell of the sandbox binding', () => {
  it('the Bash tool of a tool set describes shell.description of the binding and not the host bash', async () => {
    const shell: DeclaredShell = { description: 'fake-shell', argvOf: (script) => ['/fake/sh', '-c', script], envOf: (env) => ({ ...env }), builtins: new Set() };
    const sandboxes = { acquire: async () => ({ value: { sandbox: inertSandbox, ruleEnforcement: 'seatbelt-profile', shellOf: () => shell }, release: () => undefined }) } as unknown as SandboxBindings;
    const f = await makeRuntimeFixture({ sandboxes });
    const session = createSession(f.store, f.temp.project, { env: { PATH: '/usr/bin:/bin' } });
    const runId = await createRun(f.store, session.id);
    const env = await f.toolRuntime.port.envFor(session, signalNever());
    const toolSet = await f.toolRuntime.port.toolSet(runId, { signal: signalNever(), env });
    const bash = toolSet.get('Bash');
    expect(bash?.description.startsWith('Runs a shell command with fake-shell ')).toBe(true);
    expect(bash?.description).not.toContain('/bin/bash');
  });
});

describe('the Bash description of a tool set is resolved when the tool set is built', () => {
  const sandboxesOf = async (shellHost: ShellHost, hostEnv: Readonly<Record<string, string>>): Promise<SandboxBindings> => {
    const home = createTempDir();
    temps.push(home);
    const paths = momongaPaths(home, process.platform, {});
    fs.mkdirSync(paths.tmp.spawn, { recursive: true });
    const derived = await createSandboxOf({
      platform: process.platform,
      paths,
      env: hostEnv,
      shellHost,
      kernelLock: testKernelLock(),
      journalDirectory: placeholderJournalDirectoryOf(paths),
      noneProtection: TEST_CHILD_UNPROTECTED,
      warn: () => undefined,
    })('none', new AbortController().signal);
    const binding = { ...derived, ruleEnforcement: 'prompt' };
    return { acquire: async () => ({ value: binding, release: () => undefined }) } as unknown as SandboxBindings;
  };

  const offeredBashOf = async (sandboxes: SandboxBindings, sessionEnv: Record<string, string>): Promise<string | undefined> => {
    const f = await makeRuntimeFixture({ sandboxes });
    const session = createSession(f.store, f.temp.project, { env: sessionEnv });
    const runId = await createRun(f.store, session.id);
    const env = await f.toolRuntime.port.envFor(session, signalNever());
    return (await f.toolRuntime.port.toolSet(runId, { signal: signalNever(), env })).get('Bash')?.description;
  };

  it('names the bash installed after the binding was derived', async () => {
    let installed = false;
    const shellHost: ShellHost = { platform: 'linux', isExecutable: (file) => installed && file === '/usr/bin/bash', child: nodeShellHost().child };
    const sandboxes = await sandboxesOf(shellHost, { PATH: '/usr/bin:/bin' });
    installed = true;
    const description = await offeredBashOf(sandboxes, { PATH: '/usr/bin:/bin' });
    expect(description?.startsWith('Runs a shell command with /usr/bin/bash ')).toBe(true);
    expect(description).not.toContain('does not have');
  });

  it('finds the bash through the PATH of the tool set environment, not the host environment at derive time', async () => {
    const present = new Set(['C:\\Git\\cmd\\git.exe', 'C:\\Git\\bin\\bash.exe']);
    const shellHost: ShellHost = { platform: 'win32', isExecutable: (file) => present.has(file), child: nodeShellHost().child };
    const sandboxes = await sandboxesOf(shellHost, { PATH: '' });
    const description = await offeredBashOf(sandboxes, { PATH: 'C:\\Git\\cmd' });
    expect(description?.startsWith('Runs a shell command with C:\\Git\\bin\\bash.exe ')).toBe(true);
    expect(description).not.toContain('does not have');
  });
});
