import { describe, expect, it } from 'vitest';
import type { ErrorRule } from '@momonga/protocol';
import { createUpstreamClassifier } from '../src/adapters/shared/classify.ts';
import { StreamFailure } from '../src/adapters/shared/failures.ts';

const rule = (extra: Partial<ErrorRule>): ErrorRule => ({
  match: { kind: 'code', codes: ['quota_hit'] },
  type: 'too_many_requests',
  code: 'plan_usage_limit',
  retryable: false,
  verdict: 'neutral',
  fallback: 'stop',
  credential: 'keep',
  message: 'The rule sentence',
  ...extra,
});

describe('the shared classifier honours keepMessage on any rule (sign-in.md 13.9 Texts)', () => {
  it('keeps the failure message unchanged under a keepMessage rule, and uses the rule sentence without it', () => {
    const failure = (): StreamFailure => new StreamFailure('quota_hit', 'server_error', 'Usage limit reached — Review your plan or usage in Claude settings.');

    const kept = createUpstreamClassifier('test route', [rule({ keepMessage: true } as Partial<ErrorRule>)])(failure());
    const ruled = createUpstreamClassifier('test route', [rule({})])(failure());

    expect(kept.error).toEqual({ type: 'too_many_requests', code: 'plan_usage_limit', message: 'Usage limit reached — Review your plan or usage in Claude settings.', param: null });
    expect(ruled.error).toEqual({ type: 'too_many_requests', code: 'plan_usage_limit', message: 'The rule sentence.', param: null });
  });
});
