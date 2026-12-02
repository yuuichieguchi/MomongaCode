import { describe, expect, it, vi } from 'vitest';
import { EXTERNAL_CLI_PATH_ENV } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, testHostPath } from '@momonga/testkit';
import { startHarness } from './fixtures/p3-harness.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('the path plan-profile commands are looked up on is handed to the gateway, which starts them, and to no other role', () => {
  it('the gateway is spawned with the PATH the supervisor was started with as MOMONGA_EXTERNAL_CLI_PATH, and the runtime without it', async (context) => {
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
    expect(h.fake.latest('runtime').options.env[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
  });
});
