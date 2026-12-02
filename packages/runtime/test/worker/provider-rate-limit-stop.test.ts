import { describe, expect, it } from 'vitest';
import { GatewayRequestError } from '../../src/gateway-client.ts';
import type { GatewayRequestErrorFields } from '../../src/gateway-client.ts';
import { dispositionOf, terminalOf } from '../../src/worker/gateway-policy.ts';
import { makeEnv } from './harness.ts';
import { textStep } from './scripts.ts';

const NOW_MS = 1_800_000_000_000;
const PLAN = { profile: 'chatgpt', account: 'chatgpt' };
const MESSAGE = 'Resource has been exhausted (e.g. check quota).';
const WAIT_MS = 3_600_000;

const errorOf = (fields: Partial<GatewayRequestErrorFields>): GatewayRequestError =>
  new GatewayRequestError({ status: 429, type: 'too_many_requests', code: 'provider_rate_limited', message: MESSAGE, retryAfterMs: WAIT_MS, deferred: true, ...fields });

describe('the gateway code provider_rate_limited stops the run, and every other deferral defers (gemini-api.md 3.9, 4.1c)', () => {
  it('gives a stop usage_limit with provider_rate_limited, the server message and resetsAt = now + the stated wait', () => {
    const disposition = dispositionOf(errorOf({}), 0, NOW_MS);
    expect(disposition).toEqual({ kind: 'stop', reason: 'usage_limit', code: 'provider_rate_limited', message: MESSAGE, resetsAt: NOW_MS + WAIT_MS });
    expect(terminalOf(disposition as Extract<typeof disposition, { kind: 'stop' }>)).toEqual({
      to: 'STOPPED',
      patch: { stopReason: 'usage_limit', error: { code: 'provider_rate_limited', message: MESSAGE, resetsAt: NOW_MS + WAIT_MS } },
    });
  });

  it('keeps a deferred 429 without the code a deferral, as from a keyless target', () => {
    expect(dispositionOf(errorOf({ code: 'rate_limit_exceeded' }), 0, NOW_MS)).toEqual({ kind: 'defer', code: 'rate_limited', message: MESSAGE, retryAfterMs: WAIT_MS });
  });

  it('keeps a deferred 429 that carries a plan and no code a deferral', () => {
    expect(dispositionOf(errorOf({ code: 'rate_limit_exceeded', plan: PLAN }), 0, NOW_MS)).toEqual({ kind: 'defer', code: 'rate_limited', message: MESSAGE, retryAfterMs: WAIT_MS });
  });

  it('keeps a deferred answer that is not a 429 a deferral', () => {
    expect(dispositionOf(errorOf({ status: 503, type: 'server_error', code: 'overloaded' }), 0, NOW_MS)).toEqual({ kind: 'defer', code: 'rate_limited', message: MESSAGE, retryAfterMs: WAIT_MS });
  });

  it('keeps a 429 that is not deferred a failure with its own code', () => {
    expect(dispositionOf(errorOf({ code: 'rate_limit_exceeded', deferred: false, retryAfterMs: 30_000 }), 0, NOW_MS)).toEqual({ kind: 'fail', code: 'rate_limit_exceeded', message: MESSAGE });
  });

  it('stores the stop on the run and sends nothing more', async () => {
    const env = await makeEnv();
    env.gateway.script.push({ events: [], error: errorOf({}) }, textStep('never sent'));
    const run = await env.enqueue('Work', { limits: { maxSteps: 5 } });
    const stoppedAt = env.clock.now();

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'usage_limit' });
    expect(env.run(run.id).error).toEqual({ code: 'provider_rate_limited', message: MESSAGE, resetsAt: stoppedAt + WAIT_MS });
    expect(env.gateway.streams).toHaveLength(1);
  });
});
