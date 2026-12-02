import { describe, expect, it } from 'vitest';
import { EXTERNAL_CLI_PATH_ENV, externalCliEnv, hostUsername, takeExternalCliEnv } from '../src/index.ts';

describe('the environment of plan-profile commands, one definition for the gateway and the runtime', () => {
  it('looks commands up on MOMONGA_EXTERNAL_CLI_PATH and never passes the name itself on', () => {
    const built = externalCliEnv({ PATH: '/usr/bin:/bin', HOME: '/home/fixture-user', USER: 'fixture-user', [EXTERNAL_CLI_PATH_ENV]: '/opt/agent-bin:/usr/bin:/bin' }, hostUsername);
    expect(built['PATH']).toBe('/opt/agent-bin:/usr/bin:/bin');
    expect(built[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
  });

  it('taking it out of an environment answers the same environment and leaves the name out of the environment it was taken from', () => {
    const own: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: '/home/fixture-user', USER: 'fixture-user', [EXTERNAL_CLI_PATH_ENV]: '/opt/agent-bin:/usr/bin:/bin' };
    const expected = externalCliEnv({ ...own }, hostUsername);
    expect(takeExternalCliEnv(own, hostUsername)).toEqual(expected);
    expect(EXTERNAL_CLI_PATH_ENV in own).toBe(false);
    expect(own['PATH']).toBe('/usr/bin:/bin');
  });
});
