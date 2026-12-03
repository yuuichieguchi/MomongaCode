import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES, SHIPPED_PLAN_PROFILES, agentPlanProfilesOf } from '../src/index.ts';

describe('the shipped Antigravity profile', () => {
  it('is an agent profile that agy runs, with the settled texts', () => {
    const [profile] = agentPlanProfilesOf(SHIPPED_PLAN_PROFILES);
    expect(profile?.id).toBe('antigravity');
    expect(profile?.acpAgent).toEqual({
      command: 'agy',
      args: ['acp', '--sandbox'],
      installText: 'Install the Antigravity CLI (https://antigravity.google/docs/getting-started?tab=cli) and run agy to sign in',
      signInText: 'Not signed in; run agy and sign in, or run agy acp --login',
    });
    expect(profile?.loginLabel).toBe('Use Google Antigravity');
    expect(profile?.messages.pickerLabel).toBe('Google (Antigravity subscription)');
    expect(profile?.messages.signInRequiredMessage).toBe('Not signed in to Google Antigravity');
  });

  it('is not a request profile, so the gateway never sees it', () => {
    expect(Object.keys(PLAN_PROFILES)).not.toContain('antigravity');
    expect(Object.keys(SHIPPED_PLAN_PROFILES)).toContain('antigravity');
  });
});
