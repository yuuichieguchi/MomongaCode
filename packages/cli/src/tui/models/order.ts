import { INHERITED_CLASSIFIER, LOCAL_GUARD_PROVIDER, durationText, editModelsSettings, localGuardCatalogForJob, localGuardPlatformOf, writeMemoryAutoReview } from '@momonga/config';
import type { LocalGuardCatalogEntry, ModelsEditResult, ModelsOperation, ModelsOperations } from '@momonga/config';
import { isRecord } from '@momonga/foundation';
import { canDoJob, canonOf, modelsForJob } from '@momonga/protocol';
import type { ModelJob, TargetBilling } from '@momonga/protocol';
import { describeFailure } from '../../failure.ts';
import type { MemoryAutoReviewState } from '../../memory/format.ts';
import { SEPARATOR, START_MARK, billingRows, displayIn, fallbackRows, proposeForm, roleRows } from '../../commands/models.ts';
import type { ModelsEdit, ModelsHost, ModelsProposal } from '../../commands/models.ts';
import type { LocalGuardStatus } from '../../commands/local-guard-port.ts';
import { chooseThen, isAbandoned } from '../flow-step.ts';
import { cancellable, chosenOf, chosenThen, confirmAndWrite, confirmedBy, openEdit, proposeAndWrite, refusedSentence, writeConfirmed } from './context.ts';
import type { Cancellable, ModelsFlowContext, Opened, WriteOptions } from './context.ts';
import {
  BILLING_TITLE,
  DOWNLOAD_PREFIX,
  EVERY_MODEL_ROW,
  FALLBACK_ACTIONS,
  FALLBACK_ADD_ROW,
  FALLBACK_TITLE,
  FIRST_MODEL_ROW,
  FORBID_ROW,
  MINUTES_PROBLEM,
  MEMORY_REVIEW_MODEL_TITLE,
  MEMORY_REVIEW_ROW,
  MINUTES_PROMPT,
  NOT_SET,
  ROLE_ROWS,
  ROLE_TITLE,
  SAVING_PHASE,
  SESSION_MODEL_ROW,
  START_TITLE,
  TIMEOUTS_TITLE,
  billingQuestion,
  billingScopeQuestion,
  downloadingGuardPhase,
  formatGuardSize,
  guardProgressPhase,
  headersWaitRow,
  idleWaitRow,
  onlyModelRow,
} from './texts.ts';

const CHAIN_ARROW = ' → ';

const canonsOf = (edit: ModelsEdit, job?: ModelJob): string[] =>
  (job === undefined ? edit.resolved.views : modelsForJob(edit.resolved.views, job)).map((view) => view.canon);

export const runStartFlow = async (context: ModelsFlowContext): Promise<boolean> => {
  const opened = await openEdit(context);
  const { edit } = opened;
  const canons = canonsOf(edit, 'start');
  const rows = [...canons.map((canon) => ({ label: `${displayIn(edit, canon)}${canon === edit.resolved.start ? `${SEPARATOR}${START_MARK}` : ''}` })), { label: FIRST_MODEL_ROW }];
  const acted = await chosenThen(context, { title: START_TITLE, rows }, async (index) => {
    const canon = canons[index];
    const written = await proposeAndWrite(opened, context, 'start', canon === undefined ? { args: [], options: { clear: true } } : { args: [canon], options: {} });
    return written !== undefined;
  });
  return acted?.value === true;
};

export const writeStart = async (context: Pick<ModelsFlowContext, 'backend' | 'info' | 'wait'>, model: string): Promise<void> => {
  const host = context.backend.modelsHost(new AbortController().signal, context.info);
  await context.wait(SAVING_PHASE, (signal) => editModelsSettings(host.home, host.settingsFile, [{ kind: 'setStart', model }], { lock: host.lock(), signal, planProfiles: host.planProfiles }));
};

export const sessionChainText = (edit: ModelsEdit, model: string | undefined): string | undefined => {
  const chain = model === undefined ? undefined : edit.resolved.chains.get(model);
  return chain === undefined ? undefined : chain.map((canon) => displayIn(edit, canon)).join(CHAIN_ARROW);
};

type BillingStep = { from: TargetBilling; to: TargetBilling; server: string };

const billingStepOf = (edit: ModelsEdit, added: string): BillingStep | undefined => {
  const before = edit.resolved.fallback.filter((canon) => canon !== added).at(-1) ?? edit.resolved.start;
  const from = before === undefined ? undefined : edit.resolved.models.get(before);
  const to = edit.resolved.models.get(added);
  if (from === undefined || to === undefined || from.billing === to.billing) return undefined;
  const allowed = edit.resolved.billingChanges.some((change) => change.from === from.billing && change.to === to.billing && (change.model === undefined || change.model === added));
  return allowed ? undefined : { from: from.billing, to: to.billing, server: to.provider };
};

const withBillingChange = async (context: ModelsFlowContext, edit: ModelsEdit, added: string, proposal: ModelsProposal): Promise<ModelsProposal> => {
  const step = billingStepOf(edit, added);
  if (step === undefined || !(await confirmedBy(context, billingQuestion(step.from, step.to, step.server)))) return proposal;
  const display = displayIn(edit, added);
  const scope = await chosenOf(context, { title: billingScopeQuestion(display), rows: [{ label: EVERY_MODEL_ROW }, { label: onlyModelRow(display) }] });
  if (scope === undefined) return proposal;
  return { operations: [...proposal.operations, { kind: 'allowBillingChange', from: step.from, to: step.to, ...(scope === 1 ? { model: added } : {}) }], confirm: proposal.confirm };
};

const addFallback = async (context: ModelsFlowContext, opened: Opened): Promise<void> => {
  const { edit, host } = opened;
  const offered = canonsOf(edit, 'fallback').filter((canon) => !edit.resolved.fallback.includes(canon));
  await chosenThen(context, { title: FALLBACK_ADD_ROW, rows: offered.map((canon) => ({ label: displayIn(edit, canon) })) }, async (index) => {
    const added = offered[index];
    if (added === undefined) return;
    const proposal = await refusedSentence(context, () => proposeForm(host, edit, 'fallback add', { args: [added], options: {} }));
    if (proposal === undefined) return;
    await confirmAndWrite(opened, context, await withBillingChange(context, edit, added, proposal.value));
  });
};

const changeFallback = async (context: ModelsFlowContext, opened: Opened, position: number): Promise<void> => {
  const { edit } = opened;
  const member = edit.resolved.fallback[position];
  if (member === undefined) return;
  await chosenThen(context, { title: displayIn(edit, member), rows: FALLBACK_ACTIONS.map((label) => ({ label })) }, async (action) => {
    const chosen = FALLBACK_ACTIONS[action];
    if (chosen === undefined) return;
    if (chosen === 'Remove') {
      await proposeAndWrite(opened, context, 'fallback remove', { args: [member], options: {} });
      return;
    }
    const to = chosen === 'Move up' ? position : position + 2;
    if (to < 1 || to > edit.resolved.fallback.length) return;
    await proposeAndWrite(opened, context, 'fallback move', { args: [member], options: { to: String(to) } });
  });
};

export const runFallbackFlow = async (context: ModelsFlowContext): Promise<void> => {
  for (;;) {
    const opened = await openEdit(context);
    const { edit } = opened;
    const members = edit.resolved.fallback;
    const chain = sessionChainText(edit, context.model);
    const lines = [...(members.length === 0 ? fallbackRows(edit) : []), ...(chain === undefined ? [] : [chain])];
    const rows = [...(members.length === 0 ? [] : fallbackRows(edit)).map((label) => ({ label })), { label: FALLBACK_ADD_ROW }];
    const acted = await chosenThen(context, { title: FALLBACK_TITLE, lines, rows }, async (index) => {
      if (index === members.length) await addFallback(context, opened);
      else await changeFallback(context, opened, index);
    });
    if (acted === undefined) return;
  }
};

export const runBillingFlow = async (context: ModelsFlowContext): Promise<void> => {
  for (;;) {
    const opened = await openEdit(context);
    const { edit } = opened;
    const changes = edit.resolved.billingChanges;
    if (changes.length === 0) {
      context.info(billingRows(edit).join('\n'));
      return;
    }
    const acted = await chosenThen(context, { title: BILLING_TITLE, rows: billingRows(edit).map((label) => ({ label })) }, async (index) => {
      const change = changes[index];
      if (change === undefined) return;
      await chosenThen(context, { title: billingRows(edit)[index] ?? BILLING_TITLE, rows: [{ label: FORBID_ROW }] }, async () => {
        await proposeAndWrite(opened, context, 'billing forbid', { args: [change.from, change.to], options: change.model === undefined ? {} : { model: change.model } });
      });
    });
    if (acted === undefined) return;
  }
};

type Job = (typeof ROLE_ROWS)[number]['job'];

const sessionModelChoice = (opened: Opened, context: ModelsFlowContext, job: Job, options?: WriteOptions): Promise<ModelsEditResult | undefined> =>
  job === 'classifier' ? proposeAndWrite(opened, context, 'role set', { args: [job, INHERITED_CLASSIFIER], options: {} }, options) : proposeAndWrite(opened, context, 'role clear', { args: [job], options: {} }, options);

type GuardChoice =
  | { readonly kind: 'configured'; readonly canon: string }
  | { readonly kind: 'builtin'; readonly entry: LocalGuardCatalogEntry; readonly status: Exclude<LocalGuardStatus, 'unsupported'> }
  | { readonly kind: 'session' };

const localGuardProviderOf = (edit: ModelsEdit): string =>
  edit.resolved.connections.find((candidate) => candidate.adapter === 'local-guard')?.provider ?? LOCAL_GUARD_PROVIDER;

const guardChoicesOf = async (
  edit: ModelsEdit,
  host: ModelsHost,
  job: 'classifier' | 'memoryReview',
  options: { readonly includeSessionRow: boolean },
): Promise<{ readonly items: GuardChoice[]; readonly rows: { readonly label: string; readonly value?: string }[] }> => {
  const canons = canonsOf(edit, job);
  const configuredGuardIds = new Set(
    [...edit.resolved.models.values()].filter((target) => target.adapter === 'local-guard').map((target) => target.model),
  );
  const items: GuardChoice[] = canons.map((canon) => ({ kind: 'configured', canon }));
  const rows: { readonly label: string; readonly value?: string }[] = canons.map((canon) => ({ label: displayIn(edit, canon) }));
  const guardPort = host.localGuard;
  if (guardPort !== undefined && localGuardPlatformOf(host.platform, guardPort.arch) !== undefined) {
    for (const entry of localGuardCatalogForJob(job)) {
      if (configuredGuardIds.has(entry.id)) continue;
      const status = await guardPort.inspect(entry.id);
      if (status === 'unsupported') continue;
      items.push({ kind: 'builtin', entry, status });
      rows.push(status === 'missing' ? { label: entry.id, value: `${DOWNLOAD_PREFIX}${formatGuardSize(entry.totalBytes)}` } : { label: entry.id });
    }
  }
  if (options.includeSessionRow) {
    items.push({ kind: 'session' });
    rows.push({ label: SESSION_MODEL_ROW });
  }
  return { items, rows };
};

const ensureBuiltinGuard = async (
  context: ModelsFlowContext,
  opened: Opened,
  entry: LocalGuardCatalogEntry,
  status: Exclude<LocalGuardStatus, 'unsupported'>,
): Promise<string | undefined> => {
  if (status === 'missing') {
    const guardPort = opened.host.localGuard;
    if (guardPort === undefined) return undefined;
    let lastPhase = '';
    let downloaded: Cancellable<void>;
    try {
      downloaded = await cancellable(context, downloadingGuardPhase(entry.id), (signal, updatePhase) =>
        guardPort.ensure(entry.id, {
          signal,
          onProgress: (progress) => {
            const phase = guardProgressPhase(entry.id, progress);
            if (phase === lastPhase) return;
            lastPhase = phase;
            updatePhase?.(phase);
          },
        }),
      );
    } catch (error) {
      if (isAbandoned(error)) throw error;
      context.info(describeFailure(error));
      return undefined;
    }
    if (downloaded === undefined) return undefined;
  }
  return canonOf(localGuardProviderOf(opened.edit), entry.id);
};

const chooseBuiltinGuard = async (
  context: ModelsFlowContext,
  opened: Opened,
  entry: LocalGuardCatalogEntry,
  status: Exclude<LocalGuardStatus, 'unsupported'>,
  options?: WriteOptions,
): Promise<boolean> => {
  const canon = await ensureBuiltinGuard(context, opened, entry, status);
  if (canon === undefined) return false;
  if (options?.closeOnConfirm === true) context.overlays.closeScreen?.();
  const provider = localGuardProviderOf(opened.edit);
  const written = await writeConfirmed(opened, context, {
    operations: [
      { kind: 'addModel', choice: { connection: { adapter: 'local-guard', provider }, model: { id: entry.id } } },
      { kind: 'setClassifier', model: canon },
    ],
    confirm: () => '',
  });
  return written !== undefined;
};

export const chooseRoleModel = async (context: ModelsFlowContext, opened: Opened, job: Job, label: string, options?: WriteOptions): Promise<boolean> => {
  const { edit, host } = opened;
  if (job !== 'classifier') {
    const canons = canonsOf(edit, job);
    const acted = await chosenThen(context, { title: label, rows: [...canons.map((canon) => ({ label: displayIn(edit, canon) })), { label: SESSION_MODEL_ROW }] }, async (index) => {
      const canon = canons[index];
      const written = canon === undefined ? await sessionModelChoice(opened, context, job, options) : await proposeAndWrite(opened, context, 'role set', { args: [job, canon], options: {} }, options);
      return written !== undefined;
    });
    return acted?.value === true;
  }
  let current = await guardChoicesOf(edit, host, 'classifier', { includeSessionRow: true });
  const acted = await chooseThen(
    context.overlays.choose,
    async () => {
      current = await guardChoicesOf(edit, host, 'classifier', { includeSessionRow: true });
      return { decideOn: 'enter', escape: 'back', filter: false, title: label, rows: current.rows };
    },
    async (choice) => {
      const item = current.items[choice.index];
      if (item === undefined || item.kind === 'session') {
        return (await sessionModelChoice(opened, context, job, options)) !== undefined;
      }
      if (item.kind === 'configured') {
        return (await proposeAndWrite(opened, context, 'role set', { args: [job, item.canon], options: {} }, options)) !== undefined;
      }
      return chooseBuiltinGuard(context, opened, item.entry, item.status, options);
    },
  );
  return acted?.value === true;
};

export const runRoleFlow = async (context: ModelsFlowContext): Promise<void> => {
  for (;;) {
    const opened = await openEdit(context);
    const acted = await chosenThen(context, { title: ROLE_TITLE, rows: [...roleRows(opened.edit), memoryReviewRow(opened.edit)].map((label) => ({ label })) }, async (index) => {
      const row = ROLE_ROWS[index];
      if (row !== undefined) await chooseRoleModel(context, opened, row.job, row.label);
      else await runMemoryReviewModelFlow(context, opened);
    });
    if (acted === undefined) return;
  }
};

export const runClassifierFlow = async (context: ModelsFlowContext): Promise<boolean> => {
  const row = ROLE_ROWS.find((candidate) => candidate.job === 'classifier');
  if (row === undefined) throw new TypeError('the roles hold no classifier row');
  return chooseRoleModel(context, await openEdit(context), row.job, row.label, { closeOnConfirm: true });
};

export const memoryReviewStateOf = (edit: ModelsEdit): MemoryAutoReviewState => {
  const memory = edit.document['memory'];
  const model = isRecord(memory) ? memory['autoReviewModel'] : undefined;
  return { on: isRecord(memory) && memory['autoReview'] === true, model: edit.resolved.memoryReviewModel ?? (typeof model === 'string' ? model : undefined) };
};

export const sessionModelOf = (model: string | undefined): string | undefined => (model === '' ? undefined : model);

const memoryReviewRow = (edit: ModelsEdit): string => {
  const { model } = memoryReviewStateOf(edit);
  return `${MEMORY_REVIEW_ROW}${SEPARATOR}${model === undefined ? NOT_SET : displayIn(edit, model)}`;
};

type MemoryReviewChoice = { readonly model: string; readonly addBuiltin?: LocalGuardCatalogEntry };

const chooseMemoryReviewModel = async (context: ModelsFlowContext, opened: Opened): Promise<MemoryReviewChoice | undefined> => {
  const { edit, host } = opened;
  const { model } = memoryReviewStateOf(edit);
  let current = await guardChoicesOf(edit, host, 'memoryReview', { includeSessionRow: false });
  const initial = Math.max(0, current.items.findIndex((item) => item.kind === 'configured' && item.canon === model));
  let firstOpen = true;
  const acted = await chooseThen(
    context.overlays.choose,
    async () => {
      if (firstOpen) firstOpen = false;
      else current = await guardChoicesOf(edit, host, 'memoryReview', { includeSessionRow: false });
      return { decideOn: 'enter', escape: 'back', filter: false, title: MEMORY_REVIEW_MODEL_TITLE, rows: current.rows, initial };
    },
    async (choice): Promise<MemoryReviewChoice | undefined> => {
      const item = current.items[choice.index];
      if (item === undefined || item.kind === 'session') return undefined;
      if (item.kind === 'configured') return { model: item.canon };
      const canon = await ensureBuiltinGuard(context, opened, item.entry, item.status);
      return canon === undefined ? undefined : { model: canon, addBuiltin: item.entry };
    },
  );
  return acted?.value;
};

export type MemoryReviewSave = <T>(work: (signal: AbortSignal) => Promise<T>) => Promise<T>;

export const savingIn =
  (context: ModelsFlowContext): MemoryReviewSave =>
  (work) =>
    context.wait(SAVING_PHASE, work);

const writeMemoryReviewChoice = (opened: Opened, choice: MemoryReviewChoice, signal: AbortSignal): Promise<ModelsEditResult> => {
  const { host, edit } = opened;
  const provider = localGuardProviderOf(edit);
  const setOp: ModelsOperation = { kind: 'setMemoryReviewModel', model: choice.model };
  const operations: ModelsOperations =
    choice.addBuiltin === undefined
      ? [setOp]
      : [{ kind: 'addModel', choice: { connection: { adapter: 'local-guard', provider }, model: { id: choice.addBuiltin.id } } }, setOp];
  return editModelsSettings(host.home, host.settingsFile, operations, { lock: host.lock(), signal, planProfiles: host.planProfiles });
};

const writeMemoryReviewSwitch = ({ host }: Opened, value: boolean, signal: AbortSignal): Promise<void> => writeMemoryAutoReview(host.home, host.settingsFile, value, { lock: host.lock(), signal });

export const runMemoryReviewModelFlow = async (context: ModelsFlowContext, opened: Opened, options?: WriteOptions): Promise<void> => {
  const chosen = await chooseMemoryReviewModel(context, opened);
  if (chosen === undefined) return;
  if (options?.closeOnConfirm === true) context.overlays.closeScreen?.();
  const written = await refusedSentence(context, () => savingIn(context)((signal) => writeMemoryReviewChoice(opened, chosen, signal)));
  if (written !== undefined) context.info(written.value.summaries.join('\n'));
};

export const setMemoryAutoReview = async (context: ModelsFlowContext, save: MemoryReviewSave, opened: Opened, on: boolean, options?: WriteOptions): Promise<MemoryAutoReviewState | undefined> => {
  const current = memoryReviewStateOf(opened.edit).model;
  if (!on) {
    await save((signal) => writeMemoryReviewSwitch(opened, false, signal));
    return { on, model: current };
  }
  const sessionCandidate = sessionModelOf(context.model);
  const sessionView = sessionCandidate === undefined ? undefined : opened.edit.resolved.views.find((candidate) => candidate.canon === sessionCandidate);
  const eligibleSession = sessionCandidate !== undefined && (sessionView === undefined || canDoJob(sessionView, 'memoryReview')) ? sessionCandidate : undefined;
  const existing = current ?? eligibleSession;
  const chosen: MemoryReviewChoice | undefined = existing !== undefined ? { model: existing } : await chooseMemoryReviewModel(context, opened);
  if (chosen === undefined) return undefined;
  if (options?.closeOnConfirm === true) context.overlays.closeScreen?.();
  const written = await refusedSentence(context, () =>
    save(async (signal) => {
      if (current === undefined) await writeMemoryReviewChoice(opened, chosen, signal);
      await writeMemoryReviewSwitch(opened, true, signal);
    }),
  );
  return written === undefined ? undefined : { on, model: chosen.model };
};

const WHOLE_MINUTES = /^[1-9]\d*$/;

export const runTimeoutsFlow = async (context: ModelsFlowContext): Promise<void> => {
  for (;;) {
    const opened = await openEdit(context);
    const { resolved } = opened.edit;
    const rows = [{ label: headersWaitRow(durationText(resolved.headersTimeoutMs)) }, { label: idleWaitRow(durationText(resolved.idleTimeoutMs)) }];
    const acted = await chosenThen(context, { title: TIMEOUTS_TITLE, rows }, async (index) => {
      const minutes = await context.overlays.promptText({ title: MINUTES_PROMPT, validate: (text) => (WHOLE_MINUTES.test(text.trim()) ? undefined : MINUTES_PROBLEM) });
      if (minutes === undefined) return;
      await proposeAndWrite(opened, context, 'timeouts', { args: [], options: { [index === 0 ? 'headers' : 'idle']: minutes.trim() } });
    });
    if (acted === undefined) return;
  }
};
