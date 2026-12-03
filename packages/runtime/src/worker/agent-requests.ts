import type { CreateElicitationResponse, RequestPermissionResponse } from '@agentclientprotocol/sdk';
import { canonicalJson, isRecord, sha256Hex } from '@momonga/foundation';
import type { ElicitationAnswerRecord, ElicitationRequestView, PermissionOption } from '@momonga/protocol';
import type { Claim, Run, RuntimeStore } from '@momonga/store';
import type { AgentLive, AgentTurn, TurnEvent } from '../acp-agent/sessions.ts';
import type { AgentRefusal } from '../acp-agent/connection.ts';
import type { ClaimControl } from './claim-control.ts';
import type { Journal } from './journal.ts';
import { readRunLimits } from './limits.ts';
import type { WorkerOptions } from './types.ts';

export type AgentRequestContext = {
  readonly options: WorkerOptions;
  readonly claim: Claim;
  readonly run: Run;
  readonly journal: Journal;
  readonly control: ClaimControl;
  readonly live: AgentLive;
  readonly turn: AgentTurn;
  readonly profile: string;
};

type AskedEvent = Extract<TurnEvent, { readonly kind: 'permission' | 'elicitation' }>;

const INVALID_PARAMS: AgentRefusal = { code: -32_602, message: 'Invalid params' };

const OPTION_KINDS: readonly PermissionOption['kind'][] = ['allow_once', 'allow_always', 'reject_once', 'reject_always'];

const optionsOf = (value: unknown): PermissionOption[] | undefined => {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const options: PermissionOption[] = [];
  for (const option of value) {
    if (!isRecord(option) || typeof option['optionId'] !== 'string' || typeof option['name'] !== 'string') return undefined;
    const kind = OPTION_KINDS.find((known) => known === option['kind']);
    if (kind === undefined) return undefined;
    options.push({ optionId: option['optionId'], name: option['name'], kind });
  }
  return options;
};

const CANCELLED_PERMISSION: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };

const CANCELLED_ELICITATION: CreateElicitationResponse = { action: 'cancel' };

const malformed = (context: AgentRequestContext, event: AskedEvent, what: string): void => {
  event.refuse(INVALID_PARAMS);
  context.journal.append([{ type: 'notice', level: 'warning', message: `the agent sent a request that was refused as malformed: ${what}` }]);
};

const askPermission = async (context: AgentRequestContext, event: Extract<AskedEvent, { readonly kind: 'permission' }>): Promise<void> => {
  const { options, claim, journal, control, live } = context;
  const { params } = event;
  const toolCall = isRecord(params) ? params['toolCall'] : undefined;
  const callId = isRecord(toolCall) ? toolCall['toolCallId'] : undefined;
  const offered = isRecord(params) ? optionsOf(params['options']) : undefined;
  if (!isRecord(toolCall) || typeof callId !== 'string' || offered === undefined) return malformed(context, event, 'session/request_permission');
  if (journal.state.agentCalls[callId] === undefined) return malformed(context, event, `session/request_permission names the call ${callId}, which is not one the agent reported`);
  const title = typeof toolCall['title'] === 'string' ? toolCall['title'] : callId;
  const created = await options.store.requestApproval(claim, {
    callId,
    options: offered,
    event: { subjectDigest: sha256Hex(canonicalJson({ callId, options: offered })), reason: title, shown: { title, input: toolCall['rawInput'] ?? null } },
    humanOnly: true,
  });
  if (created.kind === 'lease_lost') return control.lost();
  if (created.kind === 'run_cancelled') {
    event.reply(CANCELLED_PERMISSION);
    return;
  }
  journal.sync();
  live.registerPending({ ...event, approvalId: created.approval.id, generation: live.generation });
};

const formRequestOf = (params: unknown): ElicitationRequestView | undefined => {
  if (!isRecord(params) || params['mode'] !== 'form' || typeof params['message'] !== 'string' || !isRecord(params['requestedSchema'])) return undefined;
  return { key: 'form', mode: 'form', message: params['message'], requestedSchema: params['requestedSchema'] };
};

const askElicitation = async (context: AgentRequestContext, event: Extract<AskedEvent, { readonly kind: 'elicitation' }>): Promise<void> => {
  const { options, claim, run, journal, control, live } = context;
  const request = formRequestOf(event.params);
  if (!isRecord(event.params)) return malformed(context, event, 'elicitation/create');
  if (event.params['mode'] === 'url') {
    event.reply({ action: 'decline' });
    return;
  }
  const callId = event.params['toolCallId'];
  if (request === undefined || typeof callId !== 'string') return malformed(context, event, 'elicitation/create');
  const limits = readRunLimits(run.limits, options.defaults);
  const created = await options.store.requestElicitation(claim, { callId, expiresAt: Math.min(options.clock.now() + limits.approvalTtlMs, run.deadlineAt), server: context.profile, requests: [request] });
  if (created.kind === 'lease_lost') return control.lost();
  if (created.kind === 'run_cancelled') {
    event.reply(CANCELLED_ELICITATION);
    return;
  }
  journal.sync();
  live.registerPending({ ...event, approvalId: created.approval.id, generation: live.generation });
};

export const askOfAgent = (context: AgentRequestContext, event: AskedEvent): Promise<void> => (event.kind === 'permission' ? askPermission(context, event) : askElicitation(context, event));

const answerOfElicitation = (store: RuntimeStore, runId: string, inputId: string): CreateElicitationResponse => {
  const resolved = store.readRunEventsOfTypes(runId, ['tool.elicitation.resolved']).find((event) => event.type === 'tool.elicitation.resolved' && event.inputId === inputId);
  const answer: ElicitationAnswerRecord | undefined = resolved?.type === 'tool.elicitation.resolved' ? Object.values(resolved.responses)[0] : undefined;
  if (answer === undefined || answer.action === 'cancel') return CANCELLED_ELICITATION;
  if (answer.action === 'decline') return { action: 'decline' };
  return answer.content === undefined ? { action: 'accept' } : { action: 'accept', content: answer.content };
};

export const settlePending = async (context: AgentRequestContext): Promise<number> => {
  const { options, run, live, turn } = context;
  const { store } = options;
  let answered = 0;
  for (const pending of [...turn.pending.values()]) {
    if (pending.generation !== live.generation) throw new Error(`the request ${pending.approvalId} was asked of generation ${pending.generation} of the agent, which is not the live generation ${live.generation}`);
    if (pending.signal.aborted) {
      live.clearPending(pending.approvalId);
      await store.withdrawApprovals(run.id);
      answered += 1;
      continue;
    }
    if (pending.kind === 'permission') {
      const view = await store.approvalView(pending.approvalId);
      if (view?.status === 'pending') continue;
      live.clearPending(pending.approvalId);
      pending.reply(view?.status === 'resolved' && view.optionId !== undefined ? { outcome: { outcome: 'selected', optionId: view.optionId } } : CANCELLED_PERMISSION);
      answered += 1;
      continue;
    }
    const view = await store.elicitationView(pending.approvalId);
    if (view?.status === 'pending') continue;
    live.clearPending(pending.approvalId);
    pending.reply(view?.status === 'resolved' ? answerOfElicitation(store, run.id, pending.approvalId) : CANCELLED_ELICITATION);
    answered += 1;
  }
  return answered;
};
