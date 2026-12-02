import { describe, expect, it } from 'vitest';
import { EXTERNAL_CLI_PATH_ENV, externalCliEnv, hostUsername } from '../src/index.ts';

describe('the environment of plan-profile commands, one definition for the gateway and the runtime', () => {
  it('looks commands up on MOMONGA_EXTERNAL_CLI_PATH and never passes the name itself on', () => {
    const built = externalCliEnv({ PATH: '/usr/bin:/bin', HOME: '/home/fixture-user', USER: 'fixture-user', [EXTERNAL_CLI_PATH_ENV]: '/opt/agent-bin:/usr/bin:/bin' }, hostUsername);
    expect(built['PATH']).toBe('/opt/agent-bin:/usr/bin:/bin');
    expect(built[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
  });
});
