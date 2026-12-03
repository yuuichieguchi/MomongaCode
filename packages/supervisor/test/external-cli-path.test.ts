import { describe, expect, it, vi } from 'vitest';
import { EXTERNAL_CLI_PATH_ENV } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, testHostPath } from '@momonga/testkit';
import { startHarness } from './fixtures/p3-harness.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const PLAN_COMMAND_PATH_FLAG = '--plan-command-path=';

describe('the path plan-profile commands are looked up on reaches the gateway in its environment and the runtime as an entry flag, never in the runtime environment', () => {
  it('the gateway is spawned with the PATH the supervisor was started with as MOMONGA_EXTERNAL_CLI_PATH, the runtime with it as --plan-command-path', async (context) => {
    const startPath = testHostPath('/opt/agent-bin:/usr/bin:/bin');
    const startEnv: Record<string, string> = { PATH: startPath, LANG: 'C' };
    const h = await startHarness(context, {
      prepare: (home) => {
        startEnv['HOME'] = home;
      },
      overrides: { env: startEnv },
    });
    await h.waitForState('gateway', 'ready', 10_000);
    await h.waitForState('runtime', 'ready', 10_000);
    expect(h.fake.latest('gateway').options.env[EXTERNAL_CLI_PATH_ENV]).toBe(startPath);
    expect(h.fake.latest('gateway').args.filter((arg) => arg.startsWith(PLAN_COMMAND_PATH_FLAG))).toEqual([]);
    expect(h.fake.latest('runtime').options.env[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
    expect(h.fake.latest('runtime').args.filter((arg) => arg.startsWith(PLAN_COMMAND_PATH_FLAG))).toEqual([`${PLAN_COMMAND_PATH_FLAG}${startPath}`]);
  });

  it('a supervisor started with no PATH gives neither role a plan-command path', async (context) => {
    const startEnv: Record<string, string> = { LANG: 'C' };
    const h = await startHarness(context, {
      prepare: (home) => {
        startEnv['HOME'] = home;
      },
      overrides: { env: startEnv },
    });
    await h.waitForState('gateway', 'ready', 10_000);
    await h.waitForState('runtime', 'ready', 10_000);
    expect(h.fake.latest('gateway').options.env[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
    expect(h.fake.latest('runtime').args.filter((arg) => arg.startsWith(PLAN_COMMAND_PATH_FLAG))).toEqual([]);
  });
});
