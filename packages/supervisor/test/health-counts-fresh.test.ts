import { describe, expect, it, vi } from 'vitest';
import type { SupervisorHealth } from '@momonga/protocol';
import { EXIT_RETIRED, HEALTH_CHILD_COUNTS_BOUND_MS, SUPERVISOR_RESPONSE_BOUND_MS, announceRetired } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, firstGeneration } from '@momonga/testkit';
import type { GenerationCounts } from '../src/child-counts.ts';
import { httpOver, pumpUntil, quiesce, settledFlag, startHarness } from './fixtures/p3-harness.ts';
import type { Harness } from './fixtures/p3-harness.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('the work counts in the supervisor health', () => {
  it('are read from the children when the health is asked, not taken from the last poll', async (context) => {
    let current: GenerationCounts = { steps: 1, jobs: 0, interrupts: [{ kind: 'run', id: 'run-1' }] };
    const h = await startHarness(context, { overrides: { childCounts: async (role) => (role === 'runtime' ? current : { calls: 0 }) } });
    await h.waitForState('runtime', 'ready');
    await h.waitForState('gateway', 'ready');
    const socket = firstGeneration(h.paths).sockets.supervisor;

    const busy = JSON.parse((await httpOver(context, socket, 'GET', '/v1/health')).text) as SupervisorHealth;
    expect({ steps: busy.steps, jobs: busy.jobs, interrupts: busy.interrupts }).toEqual({ steps: 1, jobs: 0, interrupts: [{ kind: 'run', id: 'run-1' }] });

    current = { steps: 0, jobs: 0, interrupts: [] };
    const idle = JSON.parse((await httpOver(context, socket, 'GET', '/v1/health')).text) as SupervisorHealth;
    expect({ steps: idle.steps, jobs: idle.jobs, interrupts: idle.interrupts }).toEqual({ steps: 0, jobs: 0, interrupts: [] });
  });

  it('answers within its own bound when the runtime never answers, and says the runtime counts are not known instead of a figure', async (context) => {
    const h = await startHarness(context, { overrides: { childCounts: (role) => (role === 'runtime' ? new Promise<GenerationCounts>(() => undefined) : Promise.resolve({ calls: 2 })) } });
    await h.waitForState('runtime', 'ready');
    await h.waitForState('gateway', 'ready');
    const startedAt = h.clock.now();

    const asked = settledFlag(h.realWork.run(() => httpOver(context, firstGeneration(h.paths).sockets.supervisor, 'GET', '/v1/health')));
    await pumpUntil(h.timers, () => asked.settled(), { realWork: h.realWork, maxMs: SUPERVISOR_RESPONSE_BOUND_MS, description: 'the health answer' });
    const health = JSON.parse((await asked.promise).text) as SupervisorHealth;

    expect(h.clock.now() - startedAt).toBeLessThanOrEqual(HEALTH_CHILD_COUNTS_BOUND_MS);
    expect(HEALTH_CHILD_COUNTS_BOUND_MS).toBeLessThan(SUPERVISOR_RESPONSE_BOUND_MS);
    expect({ countsNotKnown: health.countsNotKnown, steps: health.steps, jobs: health.jobs, interrupts: health.interrupts, calls: health.calls }).toEqual({
      countsNotKnown: ['runtime'],
      steps: undefined,
      jobs: undefined,
      interrupts: undefined,
      calls: 2,
    });
  });
});

const REFUSED = Object.assign(new Error('connect ECONNREFUSED the runtime socket'), { code: 'ECONNREFUSED' });

type Probe = { runtimeReads: number };

type HarnessBehaviours = NonNullable<Parameters<typeof startHarness>[1]>['behaviours'];

const readyHarness = async (context: Parameters<typeof startHarness>[0], probe: Probe, behaviours?: HarnessBehaviours): Promise<Harness> => {
  const h = await startHarness(context, {
    ...(behaviours === undefined ? {} : { behaviours }),
    overrides: {
      childCounts: async (role) => {
        if (role !== 'runtime') return { calls: 0 };
        probe.runtimeReads += 1;
        throw REFUSED;
      },
    },
  });
  await h.waitForState('runtime', 'ready');
  await h.waitForState('gateway', 'ready');
  await quiesce(h.realWork);
  return h;
};

const askHealth = async (h: Harness, context: Parameters<typeof startHarness>[0]): Promise<SupervisorHealth> => {
  const asked = settledFlag(h.realWork.run(() => httpOver(context, firstGeneration(h.paths).sockets.supervisor, 'GET', '/v1/health')));
  await pumpUntil(h.timers, () => asked.settled(), { realWork: h.realWork, maxMs: SUPERVISOR_RESPONSE_BOUND_MS, description: 'the health answer' });
  return JSON.parse((await asked.promise).text) as SupervisorHealth;
};

describe('the work counts of a child that has told the supervisor it is retired', () => {
  it('are not read from it and not reported as not known once it announced that it retired', async (context) => {
    const probe: Probe = { runtimeReads: 0 };
    const h = await readyHarness(context, probe);
    const child = h.fake.latest('runtime');
    announceRetired({ service: 'runtime', pid: child.pid }, { write: (chunk) => (child.stdout.write(chunk), true) });
    await pumpUntil(h.timers, () => h.child('runtime').state === 'stopping', { realWork: h.realWork, maxMs: 1000, description: 'the supervisor takes the retired announcement' });
    probe.runtimeReads = 0;

    const health = await askHealth(h, context);

    expect(health.countsNotKnown).toBeUndefined();
    expect(health.role).toBe('retiring');
    expect(probe.runtimeReads).toBe(0);
  });

  it('are not read from it and not reported as not known while the supervisor still collects the output of the retired exit', async (context) => {
    const probe: Probe = { runtimeReads: 0 };
    const h = await readyHarness(context, probe, { runtime: { holdPipes: true } });
    h.fake.latest('runtime').exit(EXIT_RETIRED);
    expect(h.child('runtime').state).toBe('stopping');
    probe.runtimeReads = 0;

    const health = await askHealth(h, context);

    expect(health.countsNotKnown).toBeUndefined();
    expect(probe.runtimeReads).toBe(0);
  });

  it('ignores an announcement of another process and keeps reporting a child whose socket is gone as not known', async (context) => {
    const probe: Probe = { runtimeReads: 0 };
    const h = await readyHarness(context, probe);
    const child = h.fake.latest('runtime');
    announceRetired({ service: 'gateway', pid: child.pid }, { write: (chunk) => (child.stdout.write(chunk), true) });
    announceRetired({ service: 'runtime', pid: child.pid + 1 }, { write: (chunk) => (child.stdout.write(chunk), true) });
    await quiesce(h.realWork);

    const health = await askHealth(h, context);

    expect(h.child('runtime').state).toBe('ready');
    expect(health.countsNotKnown).toEqual(['runtime']);
  });
});
