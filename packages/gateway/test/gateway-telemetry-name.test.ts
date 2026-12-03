import { PLAN_PROFILES } from '@momonga/config';
import { systemProcessPorts } from '../src/process-ports.ts';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startFake } from './cc-support.ts';
import { postJson, readJson, userInput, registerCleanup } from './gateway-helpers.ts';
import { PROCESS_VERSION, baseEnv, captureStdout, ccTarget, clientFor, homePaths, makeHome, writeSettings, modelsOf } from './gateway-process-helpers.ts';
import { startGatewayProcess } from '../src/process.ts';
import { FIRST_GENERATION } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, registerOwned, testLocks } from '@momonga/testkit';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const control = vi.hoisted(() => ({ serviceNames: [] as string[] }));

vi.mock('@momonga/observability', async (importOriginal) => {
  const original = await importOriginal<typeof import('@momonga/observability')>();
  return {
    ...original,
    createTelemetry: (options: Parameters<typeof original.createTelemetry>[0]) => {
      control.serviceNames.push(options.serviceName);
      return original.createTelemetry(options);
    },
  };
});

beforeEach(() => {
  control.serviceNames = [];
});

describe('gateway process telemetry name (system timers)', () => {
  it('the gateway process records spans with service.name momonga-gateway', async () => {
    const fake = await startFake({ scenario: 'tools-ok' });
    const home = makeHome();
    writeSettings(home, { models: modelsOf({ primary: ccTarget(fake.socketPath) }) });
    captureStdout();
    const handle = await registerOwned(registerCleanup, () => startGatewayProcess({ planProfiles: PLAN_PROFILES, ...systemProcessPorts, signal: new AbortController().signal,  platform: process.platform, locks: testLocks(), generation: FIRST_GENERATION, home, env: baseEnv(home), version: PROCESS_VERSION }));
    const client = clientFor(handle.socketPath);
    const response = await readJson(await postJson(client, '/v1/responses', { model: 'primary/system', input: userInput('hi') }));
    expect(response.status).toBe(200);
    await handle.close();
    const traces = new DatabaseSync(path.join(homePaths(home).root, 'state', 'traces', 'gateway.db'), { readOnly: true });
    try {
      expect((traces.prepare('SELECT COUNT(*) AS count FROM spans').get() as { count: number }).count).toBeGreaterThan(0);
    } finally {
      traces.close();
    }
    expect(control.serviceNames).toEqual(['momonga-gateway']);
  });
});
