import { describe, expect, it } from 'vitest';
import type { PlanAccountView } from '@momonga/protocol';
import { continuesWith, planAccountPaused } from '../../src/tui/models/continue-list.ts';

const view = (profile: string, label: string, active: boolean, paused?: { until?: string }): PlanAccountView => ({
  profile,
  label,
  state: 'active',
  active,
  pinnedBy: [],
  ...(paused === undefined ? {} : { paused }),
});

const WORK_PAUSED = view('chatgpt', 'work', true, {});
const WORK_PAUSED_UNTIL = view('chatgpt', 'work', true, { until: '2026-12-01T13:01:00.000Z' });
const HOME = view('chatgpt', 'home', false);
const HOME_ACTIVE = view('chatgpt', 'home', true);
const WORK_INACTIVE_PAUSED = view('chatgpt', 'work', false, {});
const CLAUDE_WORK = view('claude-code', 'work', true);

describe('planAccountPaused (sign-in.md 13.5)', () => {
  it('is true for a ref pinned to a paused account, with or without until', () => {
    expect(planAccountPaused({ profile: 'chatgpt', account: 'work' }, [HOME, WORK_PAUSED])).toBe(true);
    expect(planAccountPaused({ profile: 'chatgpt', account: 'work' }, [HOME, WORK_PAUSED_UNTIL])).toBe(true);
  });

  it('is false for a ref pinned to an unpaused account while another account of the profile is paused', () => {
    expect(planAccountPaused({ profile: 'chatgpt', account: 'home' }, [HOME, WORK_PAUSED])).toBe(false);
  });

  it('is true for an unpinned ref whose profile has its active account paused', () => {
    expect(planAccountPaused({ profile: 'chatgpt' }, [HOME, WORK_PAUSED])).toBe(true);
  });

  it('is false for an unpinned ref whose active account is not paused while an inactive one is', () => {
    expect(planAccountPaused({ profile: 'chatgpt' }, [HOME_ACTIVE, WORK_INACTIVE_PAUSED])).toBe(false);
  });

  it('is false for an unpinned ref whose profile has no active account', () => {
    expect(planAccountPaused({ profile: 'chatgpt' }, [WORK_INACTIVE_PAUSED])).toBe(false);
  });

  it('is false for a ref naming an account that is not in the listing', () => {
    expect(planAccountPaused({ profile: 'chatgpt', account: 'gone' }, [WORK_PAUSED])).toBe(false);
  });

  it('reads the account of the ref profile only, never the same label under another profile', () => {
    expect(planAccountPaused({ profile: 'claude-code', account: 'work' }, [WORK_PAUSED, CLAUDE_WORK])).toBe(false);
    expect(planAccountPaused({ profile: 'claude-code' }, [WORK_PAUSED, CLAUDE_WORK])).toBe(false);
    expect(planAccountPaused({ profile: 'chatgpt', account: 'work' }, [CLAUDE_WORK, WORK_PAUSED])).toBe(true);
  });
});

describe('continuesWith (sign-in.md 13.5)', () => {
  const ACCOUNTS = [HOME, WORK_PAUSED];

  it('keeps a model with no plan', () => {
    expect(continuesWith({ id: 'openai/keyed', chain: [{}] }, 'ollama/qwen', ACCOUNTS)).toBe(true);
  });

  it('keeps a model when no model is current', () => {
    expect(continuesWith({ id: 'openai/keyed', chain: [{}] }, undefined, ACCOUNTS)).toBe(true);
  });

  it('leaves out the current model', () => {
    expect(continuesWith({ id: 'openai/keyed', chain: [{}] }, 'openai/keyed', ACCOUNTS)).toBe(false);
  });

  it('leaves out a model whose first member is pinned to a paused account', () => {
    expect(continuesWith({ id: 'chatgpt/luna', chain: [{ plan: { profile: 'chatgpt', account: 'work' } }] }, 'ollama/qwen', ACCOUNTS)).toBe(false);
  });

  it('keeps a model whose first member is pinned to an unpaused account of a profile whose other account is paused', () => {
    expect(continuesWith({ id: 'chatgpt/luna', chain: [{ plan: { profile: 'chatgpt', account: 'home' } }] }, 'ollama/qwen', ACCOUNTS)).toBe(true);
  });

  it('leaves out an unpinned plan model whose profile has its active account paused', () => {
    expect(continuesWith({ id: 'chatgpt/luna', chain: [{ plan: { profile: 'chatgpt' } }] }, 'ollama/qwen', ACCOUNTS)).toBe(false);
  });

  it('keeps an unpinned plan model whose profile has no active account', () => {
    expect(continuesWith({ id: 'chatgpt/luna', chain: [{ plan: { profile: 'chatgpt' } }] }, 'ollama/qwen', [WORK_INACTIVE_PAUSED])).toBe(true);
  });

  it('keeps a model whose first member is not paused even when a later member is', () => {
    const chain = [{ plan: { profile: 'chatgpt', account: 'home' } }, { plan: { profile: 'chatgpt', account: 'work' } }];
    expect(continuesWith({ id: 'chatgpt/luna', chain }, 'ollama/qwen', ACCOUNTS)).toBe(true);
  });

  it('leaves out a model whose first member is paused even when a later member is not', () => {
    const chain = [{ plan: { profile: 'chatgpt', account: 'work' } }, { plan: { profile: 'chatgpt', account: 'home' } }];
    expect(continuesWith({ id: 'chatgpt/luna', chain }, 'ollama/qwen', ACCOUNTS)).toBe(false);
  });

  it('keeps a model with an empty chain that is not current', () => {
    expect(continuesWith({ id: 'odd/empty', chain: [] }, 'ollama/qwen', ACCOUNTS)).toBe(true);
  });
});
