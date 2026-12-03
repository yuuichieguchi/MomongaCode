import { describe, expect, it } from 'vitest';
import { planTargetRefsOf, profileRowPinnedBy } from '../src/index.ts';

describe('plan target references from settings', () => {
  it('a target of an agent-kind profile is listed, and pins only the row of its own profile', () => {
    const refs = planTargetRefsOf([
      ['claude-code/fable', { profile: 'claude-code' }],
      ['test-agent/gemini-4-neon', { profile: 'test-agent' }],
      ['chatgpt/gpt-5', { profile: 'chatgpt', account: 'work' }],
      ['local/qwen', undefined],
    ]);
    expect(refs).toEqual([
      { name: 'claude-code/fable', profile: 'claude-code' },
      { name: 'test-agent/gemini-4-neon', profile: 'test-agent' },
      { name: 'chatgpt/gpt-5', profile: 'chatgpt', account: 'work' },
    ]);
    expect(profileRowPinnedBy(refs, 'claude-code')).toEqual(['claude-code/fable']);
    expect(profileRowPinnedBy(refs, 'test-agent')).toEqual(['test-agent/gemini-4-neon']);
    expect(profileRowPinnedBy(refs, 'chatgpt')).toEqual([]);
  });
});
