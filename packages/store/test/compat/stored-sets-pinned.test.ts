import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, INBOX_DELIVERIES, INBOX_STATES, USAGE_CHARGE_PURPOSES } from '@momonga/protocol';
import { MIGRATIONS } from '../../src/schema.ts';

const RECORDED = {
  migration: 67,
  eventTypes: [
    'agent.message.delta',
    'agent.session',
    'agent.state',
    'agent.thought.delta',
    'agent.tool.call',
    'agent.tool.completed',
    'agent.tool.started',
    'agent.tool.updated',
    'approval.rule.persisted',
    'attempt.failed',
    'attempt.lost',
    'budget.exhausted',
    'context.compacted',
    'context.compacting',
    'context.compaction_rejected',
    'context.contribution',
    'context.governing_loaded',
    'context.inherited',
    'context.inherited_compacted',
    'context.memories_loaded',
    'context.truncated',
    'hook.completed',
    'hook.started',
    'inbox.changed',
    'instructions.loaded',
    'job.finished',
    'loop.warned',
    'mcp.authorization.required',
    'memory.judged',
    'meter.observed',
    'mode.changed',
    'model.changed',
    'model.rejected',
    'model.requested',
    'model.responded',
    'model.stream.restarted',
    'notice',
    'peer.message.held',
    'peer.message.resolved',
    'plan.updated',
    'run.quiescent',
    'run.started',
    'run.status',
    'session.updated',
    'skill.activated',
    'tool.call',
    'tool.completed',
    'tool.elicitation.cancelled',
    'tool.elicitation.requested',
    'tool.elicitation.resolved',
    'tool.held',
    'tool.held.resolved',
    'tool.loaded',
    'tool.offered',
    'tool.permission.cancelled',
    'tool.permission.classified',
    'tool.permission.classifying',
    'tool.permission.hooks_ended',
    'tool.permission.requested',
    'tool.permission.resolved',
    'tool.reconciled',
    'tool.started',
    'tool.unclassified',
    'tool.unknown.cancelled',
    'tool.unknown.requested',
    'tool.unknown.resolved',
    'tool.updated',
    'tool.waiting',
    'usage.charged',
    'usage.updated',
    'user.compact',
    'user.message',
    'user_shell',
    'verification.completed',
    'verification.started',
    'warnings.state',
  ],
  inboxDeliveries: ['steer', 'queue'],
  inboxStates: ['pending', 'delivered', 'withdrawn'],
  chargePurposes: ['compaction', 'memory_classifier', 'permission_classifier', 'reflection', 'rejected_answer', 'suggestion'],
};

const RULE = 'a build that writes a new event type, a new charge purpose or a new stored value also adds a migration, so that an older build reads the newer database with tolerance: add the migration, then record its number and the sets here';

describe('the stored closed sets are recorded with the migration that carries them', () => {
  it('writes no event type, no inbox value and no charge purpose beyond those recorded with the newest recording migration', () => {
    expect({ eventTypes: [...EVENT_TYPES].sort(), inboxDeliveries: [...INBOX_DELIVERIES], inboxStates: [...INBOX_STATES], chargePurposes: [...USAGE_CHARGE_PURPOSES].sort() }, RULE).toEqual({
      eventTypes: RECORDED.eventTypes,
      inboxDeliveries: RECORDED.inboxDeliveries,
      inboxStates: RECORDED.inboxStates,
      chargePurposes: RECORDED.chargePurposes,
    });
  });

  it('has the migration the sets are recorded with, and its name says what it records', () => {
    const migration = MIGRATIONS.find((candidate) => candidate.version === RECORDED.migration);
    expect(migration?.name).toMatch(/run event types agent\.tool\.call, agent\.tool\.started, agent\.tool\.updated, agent\.tool\.completed, .*session event types agent\.state, agent\.session/);
  });
});
