import { describe, expect, it } from 'vitest';
import { MODEL_JOBS, MODEL_OUTPUT_KINDS, answersRequest, canDoJob, modelJobRefusal, modelRequestRefusal, modelsForJob } from '../src/index.ts';
import type { ModelJob, ModelOutputKind } from '../src/index.ts';

type Listed = { readonly canon: string; readonly outputKind?: ModelOutputKind };

const EXPECTED_JOBS: Readonly<Record<ModelOutputKind, readonly ModelJob[]>> = {
  text: ['start', 'fallback', 'compaction', 'reflection', 'analysis', 'subagent', 'session', 'billing', 'classifier', 'memoryReview'],
  choice: ['classifier', 'memoryReview'],
  permission: ['classifier'],
  memory: ['memoryReview'],
  conversation: ['start', 'session'],
};

const PHRASES: Readonly<Record<ModelJob, string>> = {
  start: 'new sessions',
  fallback: 'fallback',
  compaction: 'summaries',
  reflection: 'reflection',
  analysis: 'analysis',
  subagent: 'subagents',
  session: 'a session',
  billing: 'a billing rule',
  classifier: 'approvals',
  memoryReview: 'memory auto review',
};

describe('model output kinds and the jobs each one does', () => {
  it('lists text, choice, permission, memory and conversation', () => {
    expect([...MODEL_OUTPUT_KINDS]).toEqual(['text', 'choice', 'permission', 'memory', 'conversation']);
  });

  for (const kind of MODEL_OUTPUT_KINDS) {
    for (const job of MODEL_JOBS) {
      const expected = EXPECTED_JOBS[kind].includes(job);
      it(`a ${kind} model ${expected ? 'does' : 'does not do'} the ${job} job`, () => {
        expect(canDoJob({ outputKind: kind }, job)).toBe(expected);
      });
    }
  }

  it('treats a model without an output kind as text', () => {
    for (const job of MODEL_JOBS) expect(canDoJob({}, job)).toBe(true);
  });

  it('keeps only the conversation models that can start a session and run it', () => {
    const conversation: Listed = { canon: 'agent/model', outputKind: 'conversation' };
    const choice: Listed = { canon: 'judge/model', outputKind: 'choice' };
    const text: Listed = { canon: 'plain/model' };
    const all = [conversation, choice, text];
    expect(modelsForJob(all, 'start')).toEqual([conversation, text]);
    expect(modelsForJob(all, 'session')).toEqual([conversation, text]);
    expect(modelsForJob(all, 'classifier')).toEqual([choice, text]);
    expect(modelsForJob(all, 'compaction')).toEqual([text]);
  });

  for (const job of MODEL_JOBS.filter((candidate) => !EXPECTED_JOBS.choice.includes(candidate))) {
    it(`refuses a choice model for ${job} with the unchanged phrase`, () => {
      expect(modelJobRefusal('typesafe/jev-1.14', job, { outputKind: 'choice' })).toBe(`typesafe/jev-1.14 only judges approvals; it cannot be the model for ${PHRASES[job]}.`);
    });
  }

  for (const job of MODEL_JOBS.filter((candidate) => !EXPECTED_JOBS.conversation.includes(candidate))) {
    it(`refuses a conversation model for ${job} with the conversation phrase`, () => {
      expect(modelJobRefusal('agent/model', job, { outputKind: 'conversation' })).toBe(`agent/model runs a whole session by itself; it cannot be the model for ${PHRASES[job]}.`);
    });
  }
});

describe('the model requests each output kind answers', () => {
  it('a text model answers every request', () => {
    expect(answersRequest({}, {})).toBe(true);
    expect(answersRequest({ outputKind: 'text' }, {})).toBe(true);
    expect(answersRequest({ outputKind: 'text' }, { choices: true })).toBe(true);
  });

  it('a choice model answers only choice requests', () => {
    expect(answersRequest({ outputKind: 'choice' }, { choices: true })).toBe(true);
    expect(answersRequest({ outputKind: 'choice' }, {})).toBe(false);
  });

  it('a conversation model answers no request', () => {
    expect(answersRequest({ outputKind: 'conversation' }, {})).toBe(false);
    expect(answersRequest({ outputKind: 'conversation' }, { choices: true })).toBe(false);
  });

  it('words the refusal of each kind that refuses', () => {
    expect(modelRequestRefusal('typesafe/jev-1.14', { outputKind: 'choice' })).toBe('typesafe/jev-1.14 only judges approvals; it cannot be the model for a session.');
    expect(modelRequestRefusal('agent/model', { outputKind: 'conversation' })).toBe('agent/model runs a whole session by itself; MomongaCode sends it no model request.');
  });
});
