import { describe, expectTypeOf, it } from 'vitest';
import type { AgentStateFact, HookExecution, InboxChangeRow, PermissionMode, RunEventPayload, SessionEvent, SessionEventPayload, SessionInboundPolicy, Stored, UserShellRecord } from '@momonga/protocol';

type ExpectedSessionPayload =
  | { type: 'mode.changed'; mode: PermissionMode | 'unknown' }
  | { type: 'model.changed'; model: string; previousModel: string }
  | { type: 'inbox.changed'; pending: InboxChangeRow[] }
  | ({ type: 'user_shell' } & UserShellRecord)
  | { type: 'memory.judged'; memoryId: string }
  | { type: 'peer.message.held'; messageId: string; fromSessionId: string; fromName: string | null; fromCwd: string; preview: string; reason: string }
  | { type: 'peer.message.resolved'; messageId: string; decision: 'accept' | 'reject' }
  | { type: 'session.updated'; name?: string | null; inbound?: Stored<SessionInboundPolicy> | null }
  | ({ type: 'hook.completed' } & HookExecution)
  | { type: 'warnings.state'; messages: string[] }
  | ({ type: 'agent.state' } & AgentStateFact)
  | { type: 'agent.session'; profile: string; agentSessionId: string; throughRunId: string }
  | Extract<RunEventPayload, { type: 'notice' }>;

describe('session-scoped events', () => {
  it('defines SessionEventPayload as session-scoped events', () => {
    expectTypeOf<SessionEventPayload>().toEqualTypeOf<ExpectedSessionPayload>();
  });

  it('defines SessionEvent as the payload plus id, sessionId and createdAt', () => {
    expectTypeOf<SessionEvent>().toEqualTypeOf<ExpectedSessionPayload & { id: number; sessionId: string; createdAt: number }>();
    expectTypeOf<SessionEvent>().not.toHaveProperty('runId');
    expectTypeOf<SessionEvent>().not.toHaveProperty('seq');
    expectTypeOf<SessionEvent>().not.toHaveProperty('leaseToken');
  });

  it('keeps mode.changed, model.changed and inbox.changed out of the run event union', () => {
    expectTypeOf<Extract<RunEventPayload, { type: 'mode.changed' }>>().toBeNever();
    expectTypeOf<Extract<RunEventPayload, { type: 'model.changed' }>>().toBeNever();
    expectTypeOf<Extract<RunEventPayload, { type: 'inbox.changed' }>>().toBeNever();
  });
});
