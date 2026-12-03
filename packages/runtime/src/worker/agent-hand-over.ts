import type { ContentBlock } from '@agentclientprotocol/sdk';
import { canDoJob, decodeCompactionSummary, displayMapOf, tokensForText, LOWEST_REASONING_EFFORT, marginFloorFor, outputTokensFor, summaryTokenCapFor } from '@momonga/protocol';
import type { InputItem } from '@momonga/protocol';
import { sessionFenceOf } from '@momonga/protocol';
import type { AgentSessionOpening } from '../acp-agent/sessions.ts';
import { handOverFitOf, handOverItemsOf, handOverTextOf, handOverTooLargeText, summaryHandOverTextOf } from '../acp-agent/hand-over.ts';
import { ownCapabilitiesOf } from '../model-capabilities.ts';
import { requestKey } from '../model-key.ts';
import { AdmissionRefusedError, ceilingOf, compactAdmitted, withAdmission } from './admitted-request.ts';
import { exhaustedMessage } from './admitted-request.ts';
import { EXACT_MODEL } from './exact-model.ts';
import type { HeldSession } from './known.ts';
import { readRunLimits } from './limits.ts';
import type { Journal } from './journal.ts';
import type { ClaimControl } from './claim-control.ts';
import type { WorkerOptions } from './types.ts';
import type { Claim, Run } from '@momonga/store';

export type HandOverInput = {
  readonly options: WorkerOptions;
  readonly claim: Claim;
  readonly run: Run;
  readonly session: HeldSession;
  readonly journal: Journal;
  readonly control: ClaimControl;
  readonly model: string;
  readonly profile: string;
  readonly opening: AgentSessionOpening;
  readonly known: { readonly profile: string; readonly throughRunId: string } | undefined;
  readonly promptText: string;
};

export type HandOver = { readonly kind: 'none' } | { readonly kind: 'sent'; readonly block: ContentBlock } | { readonly kind: 'refused'; readonly message: string };

const cutOf = async (input: HandOverInput): Promise<number | 'none'> => {
  if (input.opening === 'new' || input.opening === 'reopened' || input.known === undefined) return 0;
  if (input.known.throughRunId === input.run.previousRunId) return 'none';
  const through = await input.options.store.load(input.known.throughRunId, input.control.signal).catch(() => undefined);
  return through === undefined ? 0 : through.state.nextItemSeq;
};

const summarised = async (input: HandOverInput, items: readonly InputItem[], fence: string): Promise<{ kind: 'summary'; text: string } | { kind: 'none' } | { kind: 'refused'; message: string }> => {
  const { options, control, run, claim } = input;
  const found = await options.gateway.model(input.model, { signal: control.signal });
  const roleModel = found.roles.compaction;
  if (roleModel === undefined) return { kind: 'none' };
  const listing = await options.gateway.listing({ signal: control.signal });
  const view = listing.views.find((candidate) => candidate.canon === roleModel);
  if (view === undefined || !canDoJob(view, 'compaction')) return { kind: 'none' };
  const displays = displayMapOf(listing.views);
  const capabilities = ownCapabilitiesOf(await options.gateway.capabilities(roleModel, { signal: control.signal }), displays.get(roleModel) ?? roleModel);
  const cap = summaryTokenCapFor(capabilities);
  const limits = readRunLimits(run.limits, options.defaults);
  const request = {
    model: roleModel,
    input: [...items],
    momonga: { max_summary_tokens: cap, retains_user_request: true, ...EXACT_MODEL, fence },
  };
  const account = {
    limits: { maxTotalTokens: limits.maxTotalTokens, ...(limits.maxCostNano === undefined ? {} : { maxCostNano: limits.maxCostNano }) },
    quote: (model: string) => options.gateway.quote(model, { signal: control.signal }),
    spend: () => options.store.treeSpend(run.id),
    ledger: { admitModelRequest: (ask: Parameters<typeof options.store.admitModelRequest>[1]) => options.store.admitModelRequest(claim, ask) },
    tail: Promise.resolve(),
  };
  const output = outputTokensFor(capabilities, LOWEST_REASONING_EFFORT, cap);
  const sent = await withAdmission(account, { model: roleModel, size: { inputTokens: tokensForText(JSON.stringify(items)), marginTokens: marginFloorFor(capabilities.contextWindow), maxOutputTokens: output, outputFloor: output } }, ({ admitted, proof }) =>
    compactAdmitted(
      options.gateway,
      proof,
      { ...request, momonga: { ...request.momonga, ...ceilingOf(admitted) } },
      { idempotencyKey: requestKey(run.id, 'compact', request), deadlineAt: run.deadlineAt, signal: control.signal, runId: run.id, sessionId: run.sessionId },
      async () => undefined,
    ),
  );
  if (sent.kind !== 'sent') {
    const refusal = new AdmissionRefusedError(sent);
    return { kind: 'refused', message: sent.kind === 'exhausted' ? exhaustedMessage(sent.exhausted) : refusal.message };
  }
  const compaction = sent.value.output.find((item) => item.type === 'compaction');
  const text = compaction === undefined ? undefined : decodeCompactionSummary(compaction.encrypted_content);
  return text === undefined ? { kind: 'none' } : { kind: 'summary', text };
};

export const handOverOf = async (input: HandOverInput): Promise<HandOver> => {
  const cut = await cutOf(input);
  if (cut === 'none') return { kind: 'none' };
  const fence = sessionFenceOf(input.session);
  const items = handOverItemsOf(input.journal.state, cut, fence);
  if (items.length === 0) return { kind: 'none' };
  const text = handOverTextOf(items, fence);
  const estimate = tokensForText(text) + tokensForText(input.promptText);
  const fit = handOverFitOf(estimate, input.options.store.readAgentWindow(input.profile));
  if (fit.kind !== 'over') return { kind: 'sent', block: { type: 'text', text } };
  const shortened = await summarised(input, items, fence);
  if (shortened.kind === 'refused') return shortened;
  if (shortened.kind === 'none') {
    const display = displayMapOf((await input.options.gateway.listing({ signal: input.control.signal })).views).get(input.model) ?? input.model;
    return { kind: 'refused', message: handOverTooLargeText(display, fit.estimate, fit.window) };
  }
  return { kind: 'sent', block: { type: 'text', text: summaryHandOverTextOf(shortened.text, fence) } };
};
