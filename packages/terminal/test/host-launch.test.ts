import { describe, expect, it } from 'vitest';
import { TERMINAL_HOST_COMMAND, terminalHostArgs, terminalHostEnvOf } from '@momonga/terminal';

describe('terminal host launch', () => {
  it('terminalHostArgs names the internal command and the relay', () => {
    expect(TERMINAL_HOST_COMMAND).toBe('__terminal-host');
    expect(terminalHostArgs('/x/momonga-pty-relay')).toEqual(['__terminal-host', '--relay=/x/momonga-pty-relay']);
  });

  it('terminalHostEnvOf keeps exactly HOME, PATH, TMPDIR, LANG, LC_ALL and LC_CTYPE, HOME being the given home', () => {
    const source = {
      HOME: '/elsewhere',
      PATH: '/bin',
      TMPDIR: '/tmp/x',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'C',
      LC_CTYPE: 'UTF-8',
      MOMONGA_LOCK_FD: '5',
      MOMONGA_LOCK_NONCE: 'n',
      MOMONGA_SETTINGS_APPLIED: '/s',
      MOMONGACODE: '1',
      OPENAI_API_KEY: 'k',
      TERM: 'xterm',
      UNSET: undefined,
    };
    expect(terminalHostEnvOf(source, '/home/p')).toEqual({ HOME: '/home/p', PATH: '/bin', TMPDIR: '/tmp/x', LANG: 'en_US.UTF-8', LC_ALL: 'C', LC_CTYPE: 'UTF-8' });
  });

  it('terminalHostEnvOf leaves out the names that are not set', () => {
    expect(terminalHostEnvOf({ PATH: undefined, LANG: 'C' }, '/home/p')).toEqual({ HOME: '/home/p', LANG: 'C' });
  });
});

