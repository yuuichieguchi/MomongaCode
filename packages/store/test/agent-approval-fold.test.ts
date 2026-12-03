import { describe, expect, it } from 'vitest';
import type { RunEvent, RunEventPayload } from '@momonga/protocol';
import { foldRunState, initialRunState } from '@momonga/store';
import { FIXTURE_RUN_ID, FIXTURE_SESSION_ID, TEST_FENCE } from '@momonga/testkit';

const at = (payload: RunEventPayload, seq: number): RunEvent => ({ ...payload, seq, step: 0, id: seq, createdAt: seq }) as RunEvent;

const start = () => initialRunState({ runId: FIXTURE_RUN_ID, sessionId: FIXTURE_SESSION_ID, fence: TEST_FENCE });

const OPTIONS = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' as const }];

const asked: RunEventPayload[] = [
  { type: 'tool.permission.requested', approvalId: 'a1', callId: 'agy-1', options: OPTIONS, subjectDigest: 'd', reason: 'r', shown: { title: 't', input: {} } },
  { type: 'tool.permission.resolved', approvalId: 'a1', optionId: 'allow' },
  { type: 'tool.elicitation.requested', inputId: 'e1', callId: 'agy-2', server: 'agent', requests: [] },
  { type: 'tool.elicitation.resolved', inputId: 'e1', responses: { form: { action: 'decline' } } },
  { type: 'tool.permission.cancelled', approvalId: 'a2', reason: 'withdrawn' },
];

const fold = (pins: Record<string, unknown>, payloads: readonly RunEventPayload[]) =>
  [{ type: 'run.started', attempt: 1, now: 1, pins } as RunEventPayload, ...payloads].map((payload, index) => at(payload, index + 1)).reduce(foldRunState, start());

describe('the approval events of a conversation run', () => {
  it('belong to the calls of the agent: they change none of the pending calls of this build, whatever the call ids', () => {
    const state = fold({ model: 'm', outputKind: 'conversation', profile: 'p' }, asked);
    expect(state.pendingCalls).toEqual({});
    expect(state.lastSeq).toBe(asked.length + 1);
  });

  it('are refused for a call this build does not know in a run of its own model: the fold still checks every approval of an own run', () => {
    expect(() => fold({ model: 'm' }, asked)).toThrow(/unknown tool call agy-1/);
  });
});
