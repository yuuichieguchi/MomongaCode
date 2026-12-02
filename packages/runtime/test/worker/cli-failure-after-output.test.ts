import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@momonga/protocol';
import { responseResource } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import { textStep } from './scripts.ts';
import type { ScriptStep } from './fake-gateway.ts';

const PLAN = { profile: 'claude-code', account: 'claude-code' };

const routeUnavailableAfterText = (): ScriptStep => {
  const text = textStep('Partial answer').events;
  const firstDelta = text.findIndex((event) => event.type === 'response.output_text.delta');
  const base = responseResource({ id: 'resp_cli_overloaded', model: 'fm', status: 'failed' });
  const failed = {
    type: 'response.failed',
    sequence_number: firstDelta + 1,
    response: {
      ...base,
      error: { code: 'plan_route_unavailable', message: 'upstream overloaded', type: 'server_error', plan: PLAN },
      momonga: { model: 'fm', target: 'scripted', counter: 'scripted-counter', attempts: 1, usageSource: 'estimated', retryable: true },
    },
  } as unknown as StreamEvent;
  return { events: [...text.slice(0, firstDelta + 1), failed] };
};

describe('a claude CLI failure after streamed text with no sign of a limit, at the runtime (sign-in.md 13.9)', () => {
  it('requeues the run and makes no usage stop', async () => {
    const env = await makeEnv();
    env.gateway.script.push(routeUnavailableAfterText(), textStep('Recovered.'));
    const run = await env.enqueue('Work');

    expect(await env.runOnce(env.worker())).toBe('yielded');

    const released = env.run(run.id);
    expect(released.status).toBe('QUEUED');
    expect(released.stopReason ?? null).toBeNull();
    expect(released.error ?? null).toBeNull();
    expect(env.ofType(run.id, 'run.status').at(-1)).toMatchObject({ from: 'RUNNING', to: 'QUEUED' });

    env.clock.set(released.availableAt);
    expect(await env.runOnce(env.worker('worker-2'))).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
  });
});
