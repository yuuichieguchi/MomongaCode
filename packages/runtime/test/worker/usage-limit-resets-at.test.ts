import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@momonga/protocol';
import { GatewayRequestError } from '../../src/gateway-client.ts';
import { dispositionOf, responseFailureDisposition, terminalOf } from '../../src/worker/gateway-policy.ts';
import { makeEnv } from './harness.ts';
import { failedStep, textStep } from './scripts.ts';
import type { ScriptStep } from './fake-gateway.ts';

const NOW_MS = 1_800_000_000_000;
const PLAN = { profile: 'claude-code', account: 'claude-code' };

const failedWithRetryAfter = (code: string, retryAfterMs: number): ScriptStep => {
  const step = failedStep(code, 'too_many_requests', PLAN);
  return {
    ...step,
    events: step.events.map((event): StreamEvent =>
      event.type === 'response.failed' ? { ...event, response: { ...event.response, error: { ...event.response.error, retryAfterMs } } } : event,
    ),
  };
};

describe('a usage stop records the end of the usage window the answer stated as the run error resetsAt (sign-in.md 7.2)', () => {
  it('gives a response.failed usage failure with retryAfterMs a stop disposition and a terminal patch carrying resetsAt', () => {
    const disposition = responseFailureDisposition({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, retryAfterMs: 90_000 }, NOW_MS);
    expect(disposition).toEqual({ kind: 'stop', reason: 'usage_limit', code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, resetsAt: NOW_MS + 90_000 });
    expect(terminalOf(disposition)).toEqual({
      to: 'STOPPED',
      patch: { stopReason: 'usage_limit', error: { code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, resetsAt: NOW_MS + 90_000 } },
    });
    expect(responseFailureDisposition({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN }, NOW_MS)).toEqual({
      kind: 'stop',
      reason: 'usage_limit',
      code: 'plan_usage_limit',
      message: 'Usage limit reached',
      plan: PLAN,
    });
    expect(
      dispositionOf(new GatewayRequestError({ status: 429, type: 'too_many_requests', code: 'plan_usage_limit', message: 'Usage limit reached' }), 0, NOW_MS),
    ).toEqual({ kind: 'stop', reason: 'usage_limit', code: 'plan_usage_limit', message: 'Usage limit reached' });
  });

  it('gives a response.failed failure that is not a usage limit no resetsAt even with retryAfterMs', () => {
    expect(responseFailureDisposition({ code: 'plan_not_eligible', message: 'not eligible', plan: PLAN, retryAfterMs: 90_000 }, NOW_MS)).toEqual({
      kind: 'fail',
      code: 'plan_not_eligible',
      message: 'not eligible',
      plan: PLAN,
    });
    expect(responseFailureDisposition({ code: 'plan_usage_limit', message: 'Usage limit reached', retryAfterMs: 90_000 }, NOW_MS)).toMatchObject({ resetsAt: NOW_MS + 90_000 });
  });

  it('stops a run on a thrown usage limit with retryAfterMs and stores resetsAt = clock + retryAfterMs', async () => {
    const env = await makeEnv();
    env.gateway.script.push(
      { events: [], error: new GatewayRequestError({ status: 429, type: 'too_many_requests', code: 'plan_usage_limit', message: 'Usage limit reached', retryAfterMs: 3_600_000, plan: PLAN } as ConstructorParameters<typeof GatewayRequestError>[0]) },
      textStep('never sent'),
    );
    const run = await env.enqueue('Work', { limits: { maxSteps: 5 } });
    const stoppedAt = env.clock.now();

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'usage_limit' });
    expect(env.run(run.id).error).toEqual({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, resetsAt: stoppedAt + 3_600_000 });
  });

  it('stops a run on a response.failed usage limit with retryAfterMs and stores resetsAt = clock + retryAfterMs', async () => {
    const env = await makeEnv();
    env.gateway.script.push(failedWithRetryAfter('plan_usage_limit', 1_800_000), textStep('never sent'));
    const run = await env.enqueue('Work', { limits: { maxSteps: 5 } });
    const stoppedAt = env.clock.now();

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'usage_limit' });
    expect(env.run(run.id).error).toEqual({ code: 'plan_usage_limit', message: 'upstream failed with plan_usage_limit', plan: PLAN, resetsAt: stoppedAt + 1_800_000 });
    expect(env.gateway.streams).toHaveLength(1);
  });
});

describe('resetsAt is a whole number of milliseconds, the stated time rounded up (sign-in.md 7.2)', () => {
  const USAGE_ERROR = (retryAfterMs: number) =>
    new GatewayRequestError({ status: 429, type: 'too_many_requests', code: 'plan_usage_limit', message: 'Usage limit reached', retryAfterMs, plan: PLAN } as ConstructorParameters<typeof GatewayRequestError>[0]);

  it.each([
    [1234.4, 2235],
    [0.2, 1001],
    [1234.5, 2235],
    [1234, 2234],
    [0, 1000],
  ])('responseFailureDisposition at now 1000 with retryAfterMs %s gives resetsAt %s', (retryAfterMs, resetsAt) => {
    expect(responseFailureDisposition({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, retryAfterMs }, 1000)).toEqual({
      kind: 'stop',
      reason: 'usage_limit',
      code: 'plan_usage_limit',
      message: 'Usage limit reached',
      plan: PLAN,
      resetsAt,
    });
  });

  it.each([
    [1234.4, 2235],
    [0.2, 1001],
    [1234, 2234],
  ])('dispositionOf at now 1000 with retryAfterMs %s gives resetsAt %s', (retryAfterMs, resetsAt) => {
    expect(dispositionOf(USAGE_ERROR(retryAfterMs), 0, 1000)).toEqual({ kind: 'stop', reason: 'usage_limit', code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, resetsAt });
  });

  it('stores a thrown usage stop with a fractional retryAfterMs as STOPPED with the rounded-up resetsAt', async () => {
    const env = await makeEnv();
    env.gateway.script.push({ events: [], error: USAGE_ERROR(3_600_000.5) }, textStep('never sent'));
    const run = await env.enqueue('Work', { limits: { maxSteps: 5 } });
    const stoppedAt = env.clock.now();

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'usage_limit' });
    expect(env.run(run.id).error).toEqual({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, resetsAt: stoppedAt + 3_600_001 });
  });

  it('stores a response.failed usage stop with a fractional retryAfterMs as STOPPED with the rounded-up resetsAt', async () => {
    const env = await makeEnv();
    env.gateway.script.push(failedWithRetryAfter('plan_usage_limit', 1_800_000.25), textStep('never sent'));
    const run = await env.enqueue('Work', { limits: { maxSteps: 5 } });
    const stoppedAt = env.clock.now();

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'usage_limit' });
    expect(env.run(run.id).error).toEqual({ code: 'plan_usage_limit', message: 'upstream failed with plan_usage_limit', plan: PLAN, resetsAt: stoppedAt + 1_800_001 });
  });
});

describe('resetsAt is recorded only when the end is a date (sign-in.md 7.2)', () => {
  const MAX_DATE_MS = 8.64e15;
  const STOP = { kind: 'stop', reason: 'usage_limit', code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN };
  const usageError = (retryAfterMs: number) =>
    new GatewayRequestError({ status: 429, type: 'too_many_requests', code: 'plan_usage_limit', message: 'Usage limit reached', retryAfterMs, plan: PLAN } as ConstructorParameters<typeof GatewayRequestError>[0]);

  it.each([
    ['an end past the largest date', MAX_DATE_MS],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('records no resetsAt for %s and still stops for the usage limit', (_case, retryAfterMs) => {
    expect(responseFailureDisposition({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, retryAfterMs }, NOW_MS)).toEqual(STOP);
    expect(dispositionOf(usageError(retryAfterMs), 0, NOW_MS)).toEqual(STOP);
  });

  it('records an end that is exactly the largest date', () => {
    const retryAfterMs = MAX_DATE_MS - NOW_MS;
    expect(responseFailureDisposition({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN, retryAfterMs }, NOW_MS)).toEqual({ ...STOP, resetsAt: MAX_DATE_MS });
    expect(dispositionOf(usageError(retryAfterMs), 0, NOW_MS)).toEqual({ ...STOP, resetsAt: MAX_DATE_MS });
  });

  it('stores a usage stop whose end is past the largest date as STOPPED without resetsAt', async () => {
    const env = await makeEnv();
    env.gateway.script.push({ events: [], error: usageError(MAX_DATE_MS) }, textStep('never sent'));
    const run = await env.enqueue('Work', { limits: { maxSteps: 5 } });

    await env.runOnce(env.worker());

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'usage_limit' });
    expect(env.run(run.id).error).toEqual({ code: 'plan_usage_limit', message: 'Usage limit reached', plan: PLAN });
  });
});
