import { NO_CHECK_DECLARED_CODE, isToolRowEvent, toolRowViewOf } from '@momonga/protocol';
import type { PublicRunEvent } from '@momonga/protocol';

export const noEventTypeLeft = (_event: never): undefined => undefined;

const qualified = (runId: string, callId: string): string => `${runId}/${callId}`;

export const asChildEvent = (event: PublicRunEvent, agent: string): PublicRunEvent | undefined => {
  if (isToolRowEvent(event)) {
    const { title } = toolRowViewOf(event);
    return { ...event, callId: qualified(event.runId, event.callId), ...(title === undefined ? {} : { title: `${agent}: ${title}` }) };
  }
  switch (event.type) {
    case 'hook.completed':
      return !('runId' in event) || event.callId === undefined ? event : { ...event, callId: qualified(event.runId, event.callId) };
    case 'tool.permission.classified':
    case 'tool.permission.requested':
    case 'tool.elicitation.requested':
    case 'tool.reconciled':
    case 'tool.held':
    case 'tool.held.resolved':
    case 'tool.waiting':
      return { ...event, callId: qualified(event.runId, event.callId) };
    case 'tool.unknown.requested':
      return { ...event, callIds: event.callIds.map((callId) => qualified(event.runId, callId)) };
    case 'tool.unknown.resolved':
    case 'tool.unknown.cancelled':
    case 'tool.permission.resolved':
    case 'tool.permission.cancelled':
    case 'tool.elicitation.resolved':
    case 'tool.elicitation.cancelled':
    case 'mcp.authorization.required':
    case 'verification.completed':
    case 'budget.exhausted':
      return event;
    case 'notice':
      return event.code === NO_CHECK_DECLARED_CODE ? undefined : event;
    case 'user.message':
    case 'run.started':
    case 'attempt.failed':
    case 'attempt.lost':
    case 'run.status':
    case 'model.requested':
    case 'model.responded':
    case 'agent.message.delta':
    case 'agent.thought.delta':
    case 'model.stream.restarted':
    case 'tool.permission.classifying':
    case 'tool.permission.hooks_ended':
    case 'tool.unclassified':
    case 'hook.started':
    case 'verification.started':
    case 'tool.loaded':
    case 'tool.offered':
    case 'loop.warned':
    case 'run.quiescent':
    case 'model.rejected':
    case 'meter.observed':
    case 'job.finished':
    case 'plan.updated':
    case 'mode.changed':
    case 'model.changed':
    case 'inbox.changed':
    case 'memory.judged':
    case 'warnings.state':
    case 'agent.state':
    case 'agent.session':
    case 'peer.message.held':
    case 'peer.message.resolved':
    case 'session.updated':
    case 'user_shell':
    case 'usage.updated':
    case 'usage.charged':
    case 'context.compacted':
    case 'context.inherited_compacted':
    case 'context.governing_loaded':
    case 'context.memories_loaded':
    case 'context.contribution':
    case 'context.compacting':
    case 'context.compaction_rejected':
    case 'context.inherited':
    case 'context.truncated':
    case 'instructions.loaded':
    case 'skill.activated':
    case 'approval.rule.persisted':
    case 'user.compact':
      return undefined;
    default:
      return noEventTypeLeft(event);
  }
};
