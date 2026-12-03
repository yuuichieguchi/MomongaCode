import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES, assertRequestPlanProfile, planProfileOf } from '@momonga/config';

describe('a plan error rule can keep the message its adapter composed (sign-in.md 13.9 Texts)', () => {
  it('sets keepMessage on every claude-code rule and on no rule of the other shipped profiles', () => {
    expect(planProfileOf(PLAN_PROFILES, 'claude-code').errorRules.map((rule) => [rule.match, rule.keepMessage])).toEqual([
      [{ kind: 'status', status: 401 }, true],
      [{ kind: 'status', status: 403 }, true],
      [{ kind: 'status', status: 429 }, true],
      [{ kind: 'status', status: 503 }, true],
    ]);
    const keeping = Object.values(PLAN_PROFILES)
      .filter((profile) => profile.id !== 'claude-code')
      .flatMap((profile) => profile.errorRules.filter((rule) => 'keepMessage' in rule).map((rule) => `${profile.id}:${rule.code}`));
    expect(keeping).toEqual([]);
  });

  it('accepts a profile whose rule sets keepMessage true and refuses one whose keepMessage is not true', () => {
    const shipped = structuredClone(planProfileOf(PLAN_PROFILES, 'chatgpt'));
    const [first, ...rest] = shipped.errorRules;
    if (first === undefined) throw new Error('the chatgpt profile has no rule');
    const kept = assertRequestPlanProfile({ ...shipped, errorRules: [{ ...first, keepMessage: true }, ...rest] }, 'test profile');
    expect(kept.errorRules[0]?.keepMessage).toBe(true);
    expect(() => assertRequestPlanProfile({ ...shipped, errorRules: [{ ...first, keepMessage: 'yes' }, ...rest] }, 'test profile')).toThrow();
  });
});
