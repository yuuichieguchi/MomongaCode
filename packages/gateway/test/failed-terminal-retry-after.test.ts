import { describe, expect, it } from 'vitest';
import { planErrorStreamReply } from '@momonga/testkit';
import type { FakeUpstreamReply } from '@momonga/testkit';
import { postJson, readSse, userInput } from './gateway-helpers.ts';
import { RESOLVED_ACCOUNT, fakeAuth, startPlan } from './plan-auth-support.ts';

const USAGE_SENTENCE = 'This account has reached the usage its plan allows for now. Wait for the usage to reset, or manage the usage in the ChatGPT settings.';

const withRetryAfter = (reply: FakeUpstreamReply, seconds: string): FakeUpstreamReply => ({ ...reply, headers: { 'retry-after': seconds } }) as FakeUpstreamReply;

describe('a response.failed terminal for a usage limit keeps the stated wait (sign-in.md 5.5, failedTerminal)', () => {
  it('carries retryAfterMs 30000 on the response.failed error of a usage limit answered with Retry-After 30', async () => {
    const plan = await startPlan(fakeAuth(), () => true, [withRetryAfter(planErrorStreamReply('subscription_sharing_usage_limit_exceeded'), '30')]);

    const frames = await readSse(await postJson(plan.client, '/v1/responses', { model: 'scripted/plan-model', input: userInput('hi'), stream: true }));

    const last = frames.at(-1)?.data;
    expect(last?.type).toBe('response.failed');
    expect(last?.response.error).toEqual({ code: 'plan_usage_limit', message: USAGE_SENTENCE, type: 'too_many_requests', plan: RESOLVED_ACCOUNT, retryAfterMs: 30_000 });
  });
});
