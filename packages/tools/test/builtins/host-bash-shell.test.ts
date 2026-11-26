import { describe, expect, it } from 'vitest';
import { ShellNotFoundError } from '@momonga/policy';
import { nodeShellHost } from '@momonga/tools';
import type { ShellHost } from '@momonga/tools';
import * as shellModule from '../../src/builtins/shell.ts';

type Env = Readonly<Record<string, string | undefined>>;

type HostShell = {
  readonly description: string;
  argvOf(script: string, env: Env, positional?: readonly string[]): Promise<readonly string[]> | readonly string[];
  envOf(env: Readonly<Record<string, string>>): Record<string, string>;
  readonly builtins: ReadonlySet<string>;
};

const hostBashShell = async (host: ShellHost, env: Env): Promise<HostShell> => {
  const found = (shellModule as Record<string, unknown>)['hostBashShell'];
  if (typeof found !== 'function') throw new Error('packages/tools/src/builtins/shell.ts does not export hostBashShell');
  return (await (found as (host: ShellHost, env: Env) => unknown)(host, env)) as HostShell;
};

const hostOn = (platform: NodeJS.Platform, executables: readonly string[], asked: string[] = []): ShellHost => ({
  platform,
  isExecutable: (file) => {
    asked.push(file);
    return executables.includes(file);
  },
  child: nodeShellHost().child,
});

describe('hostBashShell builds the shell of the host bash exactly as the Bash tool finds it today', () => {
  it('on darwin runs /bin/bash -c with the script and asks about no file', async () => {
    const asked: string[] = [];
    const shell = await hostBashShell(hostOn('darwin', [], asked), { PATH: '/usr/bin:/bin' });
    expect(await shell.argvOf('echo hi', { PATH: '/usr/bin:/bin' })).toEqual(['/bin/bash', '-c', 'echo hi']);
    expect(shell.description).toBe('/bin/bash');
    expect(asked).toEqual([]);
  });

  it('on linux takes /bin/bash first and /usr/bin/bash when /bin/bash is not executable', async () => {
    const first = await hostBashShell(hostOn('linux', ['/bin/bash', '/usr/bin/bash']), {});
    expect(await first.argvOf('true', {})).toEqual(['/bin/bash', '-c', 'true']);
    expect(first.description).toBe('/bin/bash');
    const second = await hostBashShell(hostOn('linux', ['/usr/bin/bash']), {});
    expect(await second.argvOf('true', {})).toEqual(['/usr/bin/bash', '-c', 'true']);
    expect(second.description).toBe('/usr/bin/bash');
  });

  it('appends the positional operands after the script', async () => {
    const shell = await hostBashShell(hostOn('darwin', []), {});
    expect(await shell.argvOf('"$0" "$@"', {}, ['/repo/.git/hooks/pre-push', 'origin', 'file:///srv/bare.git'])).toEqual(['/bin/bash', '-c', '"$0" "$@"', '/repo/.git/hooks/pre-push', 'origin', 'file:///srv/bare.git']);
  });

  it('on win32 finds bin\\bash.exe next to the git.exe on the PATH of the env given to argvOf', async () => {
    const host = hostOn('win32', ['C:\\Git\\cmd\\git.exe', 'C:\\Git\\bin\\bash.exe', 'D:\\Other\\cmd\\git.exe', 'D:\\Other\\bin\\bash.exe']);
    const shell = await hostBashShell(host, { Path: 'C:\\Git\\cmd' });
    expect(shell.description).toBe('C:\\Git\\bin\\bash.exe');
    expect(await shell.argvOf('ls', { Path: 'C:\\Git\\cmd' })).toEqual(['C:\\Git\\bin\\bash.exe', '-c', 'ls']);
    expect(await shell.argvOf('ls', { PATH: 'D:\\Other\\cmd' })).toEqual(['D:\\Other\\bin\\bash.exe', '-c', 'ls']);
  });

  it('describes a missing bash with the sentence the Bash tool shows today, and argvOf rejects with ShellNotFoundError', async () => {
    const shell = await hostBashShell(hostOn('linux', []), {});
    expect(shell.description).toBe('bash, which this machine does not have (Bash needs bash at /bin/bash or /usr/bin/bash; install bash), so every call fails until it is installed,');
    await expect(Promise.resolve().then(() => shell.argvOf('true', {}))).rejects.toBeInstanceOf(ShellNotFoundError);
  });

  it('describes a missing Git for Windows bash with the reason resolveBashPath gives', async () => {
    const shell = await hostBashShell(hostOn('win32', []), { Path: 'C:\\Windows\\System32' });
    expect(shell.description).toBe('bash, which this machine does not have (Bash needs Git for Windows: no bin\\bash.exe was found next to a git.exe on PATH; install Git for Windows and put git.exe on PATH), so every call fails until it is installed,');
  });

  it('passes the environment through unchanged as a new object', async () => {
    const shell = await hostBashShell(hostOn('darwin', []), {});
    const env = { PATH: '/usr/bin:/bin', LANG: 'C', CDPATH: 'kept' };
    const given = shell.envOf(env);
    expect(given).toEqual({ PATH: '/usr/bin:/bin', LANG: 'C', CDPATH: 'kept' });
    expect(given).not.toBe(env);
  });

  it('declares no builtins', async () => {
    const shell = await hostBashShell(hostOn('darwin', []), {});
    expect([...shell.builtins]).toEqual([]);
  });
});
