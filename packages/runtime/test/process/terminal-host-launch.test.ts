import { EventEmitter } from 'node:events';
import type { ChildProcess } from '@momonga/testkit/child-process';
import { describe, expect, it } from 'vitest';
import type { launchApart } from '@momonga/foundation';
import { terminalHostLauncher } from '../../src/process/terminal-host-launch.ts';

type Launched = { file: string; args: readonly string[]; options: Parameters<typeof launchApart>[2] };

const fakeLaunch = () => {
  const launched: Launched[] = [];
  const child = Object.assign(new EventEmitter(), { unrefs: 0, unref() { child.unrefs += 1; } });
  const launch = ((file, args, options) => {
    launched.push({ file, args, options });
    return child as unknown as ChildProcess;
  }) satisfies typeof launchApart;
  return { launched, child, launch };
};

const SOURCE = { HOME: '/not/the/home', PATH: '/bin', LANG: 'C', MOMONGA_LOCK_FD: '5', OPENAI_API_KEY: 'k' };

describe('terminalHostLauncher', () => {
  it('E16 the started child gets the internal command, the built environment, ignored stdio, and is unref\'d', () => {
    const { launched, child, launch } = fakeLaunch();
    terminalHostLauncher({ execPath: '/usr/bin/node', script: '/m/main.js' }, SOURCE, '/home/p', launch)('/x/relay');
    expect(launched).toEqual([{ file: '/usr/bin/node', args: ['/m/main.js', '__terminal-host', '--relay=/x/relay'], options: { env: { HOME: '/home/p', PATH: '/bin', LANG: 'C' }, stdio: ['ignore', 'ignore', 'ignore'] } }]);
    expect(child.unrefs).toBe(1);
  });

  it('E16 a single binary has no script argument', () => {
    const { launched, launch } = fakeLaunch();
    terminalHostLauncher({ execPath: '/opt/momonga' }, {}, '/home/p', launch)('/x/relay');
    expect(launched[0]?.args).toEqual(['__terminal-host', '--relay=/x/relay']);
    expect(launched[0]?.options.env).toEqual({ HOME: '/home/p' });
  });

  it('the exit of the child settles exited with its code and signal', async () => {
    const { child, launch } = fakeLaunch();
    const started = terminalHostLauncher({ execPath: '/opt/momonga' }, {}, '/home/p', launch)('/x/relay');
    child.emit('exit', 0, null);
    expect(await started.exited).toEqual({ kind: 'exited', code: 0, signal: null });
  });

  it('E6 a spawn error settles exited as failed', async () => {
    const { child, launch } = fakeLaunch();
    const started = terminalHostLauncher({ execPath: '/opt/momonga' }, {}, '/home/p', launch)('/x/relay');
    const error = Object.assign(new Error('spawn /opt/momonga ENOENT'), { code: 'ENOENT' });
    child.emit('error', error);
    expect(await started.exited).toEqual({ kind: 'failed', error });
  });
});
