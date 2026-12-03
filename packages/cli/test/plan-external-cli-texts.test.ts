import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import { TEST_AGENT_PROFILE_ID, testAgentProfileData } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { describeRunError, signInRemedyOf } from '../src/policy-messages.ts';
import { describeRunEnd, endReasonLines, resultOf } from '../src/run/headless.ts';
import { runView } from './fake-backend.ts';

const CLAUDE = { profile: 'claude-code', account: 'claude-code' };
const REJECTED = { code: 'plan_credential_rejected', message: 'Claude Code sign-in required', plan: CLAUDE };
const NOT_FOUND_MESSAGE = 'Claude Code CLI (claude) was not found. Install Claude Code (https://code.claude.com/docs) and run claude auth login';
const NOT_FOUND = { code: 'sign_in_required', message: NOT_FOUND_MESSAGE, plan: CLAUDE };
const NOT_ELIGIBLE_MESSAGE = 'Claude Code plan usage is unavailable for the selected account or subscription tier.';
const NOT_ELIGIBLE = { code: 'plan_not_eligible', message: NOT_ELIGIBLE_MESSAGE, plan: CLAUDE };

describe('the texts of a profile that signs in through its own CLI name its login command (sign-in.md 13.5)', () => {
  it.each(['tui', 'cli'] as const)('a refused credential names claude auth login in a terminal, with the cause on a second line (%s)', (surface) => {
    expect(describeRunError(REJECTED, surface, PLAN_PROFILES)).toEqual(['Claude Code sign-in required · Run claude auth login in a terminal to sign in again', 'cause: plan_credential_rejected']);
  });

  it.each(['tui', 'cli'] as const)('a CLI that was not found keeps its own message with nothing appended (%s)', (surface) => {
    expect(describeRunError(NOT_FOUND, surface, PLAN_PROFILES)).toEqual([NOT_FOUND_MESSAGE, 'cause: sign_in_required']);
  });

  it('a headless not-eligible stop names claude auth login instead of a new momonga account label', () => {
    expect(describeRunError(NOT_ELIGIBLE, 'cli', PLAN_PROFILES)).toEqual([NOT_ELIGIBLE_MESSAGE, 'cause: plan_not_eligible', 'Run claude auth login in a terminal to use another account, or use an API key.']);
  });

  it('the headless end of a failed run carries the same lines under its head line', () => {
    const run = runView({ status: 'FAILED', error: REJECTED });
    expect(endReasonLines(run, 'cli', PLAN_PROFILES)).toEqual(['Claude Code sign-in required · Run claude auth login in a terminal to sign in again', 'cause: plan_credential_rejected']);
    expect(describeRunEnd(run, 'cli', PLAN_PROFILES)).toContain('Claude Code sign-in required · Run claude auth login in a terminal to sign in again');
    expect(describeRunEnd(run, 'cli', PLAN_PROFILES)).not.toContain('momonga auth login');
  });

  it('the TUI end line of a subagent run that failed on a refused credential names claude auth login, not /login', () => {
    const text = describeRunEnd(runView({ status: 'FAILED', error: REJECTED, parentRunId: 'run-0', parentCallId: 'call-1', agent: 'reviewer' }), 'tui', PLAN_PROFILES);
    expect(text).toContain('Claude Code sign-in required · Run claude auth login in a terminal to sign in again');
    expect(text).not.toContain('/login');
  });

  it('a profile id that is not shipped keeps the texts of the other plans', () => {
    const acme = { profile: 'acme', account: 'work' };
    expect(describeRunError({ code: 'plan_credential_rejected', message: 'Expired', plan: acme }, 'tui', PLAN_PROFILES)).toEqual(['Expired · Run /login to sign in again', 'cause: plan_credential_rejected']);
    expect(describeRunError({ code: 'plan_credential_rejected', message: 'Expired', plan: acme }, 'cli', PLAN_PROFILES)).toEqual(['Expired · Run momonga auth login acme --account work to sign in again', 'cause: plan_credential_rejected']);
    expect(describeRunError({ code: 'plan_not_eligible', message: 'Not eligible.', plan: acme }, 'cli', PLAN_PROFILES)).toEqual(['Not eligible.', 'cause: plan_not_eligible', 'Run momonga auth login acme --account <new label> to use another account, or use an API key.']);
    expect(describeRunError(REJECTED, 'tui', PLAN_PROFILES)[0]).not.toBe('Expired · Run /login to sign in again');
  });
});

describe('headless output of a usage stop that states its reset time (sign-in.md 7.2, D16)', () => {
  const stopped = runView({ status: 'STOPPED', stopReason: 'usage_limit', error: { code: 'plan_usage_limit', message: 'Usage limit reached — Review your plan or usage in Claude settings.', plan: CLAUDE, resetsAt: 1_796_130_060_000 } } as never);

  it('the JSON result carries error.resetsAt as it is', () => {
    expect(resultOf(stopped, '').error).toEqual({ code: 'plan_usage_limit', message: 'Usage limit reached — Review your plan or usage in Claude settings.', plan: CLAUDE, resetsAt: 1_796_130_060_000 });
  });

  it('the text lines do not change', () => {
    expect(endReasonLines(stopped, 'cli', PLAN_PROFILES)).toEqual(['plan_usage_limit: Usage limit reached — Review your plan or usage in Claude settings.']);
  });
});

describe('the texts of a profile whose agent program signs in by itself are its message and its cause, never a command of this app', () => {
  const PROFILES = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile(testAgentProfileData(), 'test profile') };
  const AGENT = { profile: TEST_AGENT_PROFILE_ID };

  it.each(['tui', 'cli'] as const)('a missing program and a signed-out program keep their own message with the cause and nothing appended, /login never named (%s)', (surface) => {
    expect(describeRunError({ code: 'sign_in_required', message: 'Sign in with the Test Agent program itself.', plan: AGENT }, surface, PROFILES)).toEqual(['Sign in with the Test Agent program itself.', 'cause: sign_in_required']);
  });

  it('the one lookup tells the three kinds of sign-in remedy apart', () => {
    expect(signInRemedyOf(PROFILES, TEST_AGENT_PROFILE_ID)).toEqual({ kind: 'own-program' });
    expect(signInRemedyOf(PROFILES, 'claude-code')).toEqual({ kind: 'program-login', command: 'claude auth login' });
    expect(signInRemedyOf(PROFILES, 'chatgpt')).toEqual({ kind: 'app' });
  });
});
