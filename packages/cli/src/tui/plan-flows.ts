import { agentReadiness, MODEL_SETTINGS_ROW, PLAN_LABEL_REFUSAL, messageOf, SIGN_IN_REQUIRED_CODE, isPlanLabel, PLAN_DISABLED_STATE, RETRY_OUTCOME, SIGNED_IN_OUTCOME, IDENTITY_UNCONFIRMED_OUTCOME } from '@momonga/protocol';
import type { AgentProfileView, ExternalCliProfileView, RequestProfileView, ReasoningEffort, DetectedManagedServer, GatewayHealth, MomongaModelEntry, PlanAccountRef, PlanAgentModel, PlanAccountView, PlanAccountsResponse, PlanModelsResponse, PlanProfileView, PlanSignInCompleteResponse, PlanSignInIdentity, TargetHealth } from '@momonga/protocol';
import { displayMapOf, modelsForJob } from '@momonga/protocol';
import { GatewayAnswerError, listingViewsOf } from '../client/gateway-client.ts';
import { EMPTY_SERVER_MODEL_AVAILABILITY, boundedServerModelAvailabilityOf, isLocalServer, offeredServers } from '../commands/models.ts';
import { NO_SERVER_ANSWERED_TEXT } from '../models-texts.ts';
import { addBuiltIn, addByAddress, addBySearch, addFoundModel, addFromFound, addProgram, addService, builtInRowOf, foundNotConfigured, searchServers } from './models/add.ts';
import type { Added } from './models/add.ts';
import { hostOf, openEdit, restingHost } from './models/context.ts';
import type { FoundServers, ModelsFlowContext } from './models/context.ts';
import { planServesAccount } from './models/plan-account.ts';
import { accountConnectionOf, repointAccountConnections, runModelsHub, runRemoveServingConnection, runServerActions } from './models/hub.ts';
import { modelListRows } from './models/model-list.ts';
import { accountOfRef, continuesWith, planAccountPaused } from './models/continue-list.ts';
import type { PlanListRow } from './models/model-list.ts';
import { addPlanModel, planProfileOf } from '@momonga/config';
import { writeStart } from './models/order.ts';
import { chooseEffort, writeModelEffort } from './commands/effort.ts';
import { acceptedEffortsOf, declaredReasoning, sentEffort } from './effort.ts';
import { followMeasurement, modelUnreadText, notReadyNoticeOf } from '../readiness.ts';
import type { MeasurementPorts } from '../readiness.ts';
import { ALSO_AT_START_LABEL, MODEL_CHANGE_NOTE, NO_OTHER_MODEL_TEXT, SIGN_IN_SUBSCRIPTION_ROW, START_ONE_TEXT, startingModelSetText } from './models/texts.ts';
import { couldNotOpenBrowser } from '../browser-text.ts';
import { externalLoginCommandOf } from '../policy-messages.ts';
import { SANDBOX_OFF_NOTICE, accountRowLabel, accountsOf, nextAccountLabel, agentNotConnectedLines, externalCliNotConnectedLines, profileOf, profileStateText, savedAccountAction, signOutAccounts, usageLines } from '../plan/accounts.ts';
import type { SignInProfileView } from '../plan/accounts.ts';
import { SignInListenerError, SignInListenerFailedError, SignInNotFinishedError, signIn, waitForPaste } from '../plan/sign-in.ts';
import type { SignInShown } from '../plan/sign-in.ts';
import { NO_ACCOUNT_SAVED_TEXT, IDENTITY_CANCEL, IDENTITY_CHOICES, IDENTITY_SAVE, SIGN_IN_WORD, accountInUseLine, cancelledText, catalogUnreadHint, codeNotAcceptedLine, identityNotConfirmedLine, identityQuestion, listProblemLine, planDisabledLines, recordUnreadableLine, resumeLine, signInFailureLine, signedInLine, signedOutLines } from '../plan/texts.ts';
import type { TuiBackend } from './backend.ts';
import { LOADING_HINTS } from './picker.tsx';
import type { OverlayPorts, PickRequest, PickRow, PickUpdate } from './picker.tsx';
import { Abandoned, chooseThen, currentStep, runInStep } from './flow-step.ts';
import { NOT_NOW_LABEL, invitationKeyOf, isInvited } from './screen/menu.tsx';

export type PlanFlowPorts = OverlayPorts & {
  readonly backend: TuiBackend;
  info(text: string): void;
  failed(text: string): void;
  warn(text: string): void;
  toast(text: string): void;
  connected(model: string): Promise<void>;
  switchedThen(model: string, effort: ReasoningEffort | undefined, then: () => Promise<void>): Promise<void>;
  readonly effort: () => ReasoningEffort | undefined;
  setEffort(effort: ReasoningEffort | null): Promise<void>;
  shownModel(model: string): string;
  readonly timers: MeasurementPorts['timers'];
  refreshConnection(): Promise<void>;
  signedIn(): Promise<void>;
  readonly found: FoundServers;
  readonly model: () => string | undefined;
  wait<T>(phase: string, work: (signal: AbortSignal, updatePhase?: (phase: string) => void) => Promise<T>): Promise<T>;
  cancellable?<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  invitationAnswered(): void;
  untilNextKey(): AbortSignal;
};

export type AddModelWay =
  | { readonly kind: 'sign-in' }
  | { readonly kind: 'search' }
  | { readonly kind: 'address' }
  | { readonly kind: 'service' }
  | { readonly kind: 'program' }
  | { readonly kind: 'built-in'; readonly serverId: string };

export type PlanFlows = {
  login(args: string): Promise<void>;
  logout(): Promise<void>;
  modelPicker(current: string | undefined): Promise<void>;
  addModelWay(way: AddModelWay): Promise<void>;
  providerFlow(profile: PlanProfileView): Promise<void>;
  catalogPicker(profile: PlanProfileView, account: string): Promise<boolean>;
  welcome(profiles: readonly PlanProfileView[]): Promise<void>;
  usageLimit(profile: RequestProfileView): Promise<void>;
  providerUsageLimit(): Promise<void>;
  planUseNotEnabled(profile: RequestProfileView, account: string | undefined): Promise<void>;
  notEligible(profile: RequestProfileView): Promise<void>;
};

const AGAIN = 'again';
type ModelChosen = { readonly backTo: string } | undefined;
type ChosenRead = { readonly kind: 'read'; readonly entries: readonly MomongaModelEntry[]; readonly entry: MomongaModelEntry | undefined } | { readonly kind: 'cancelled' } | { readonly kind: 'failed'; readonly error: unknown };
type Measured = { readonly kind: 'read'; readonly entry: MomongaModelEntry } | { readonly kind: 'failed'; readonly error: unknown };
type Acted = typeof AGAIN | undefined;
type Choice = { row: PickRow; act(): Promise<Acted | void> };

const USE_API_KEY = 'Use an API key';
export const CONTINUE_WITH_ANOTHER_MODEL = 'Continue with another model';
type ModelListScope = 'every' | 'others';
export const MODEL_LIST_REREAD_BOUND_MS = 15_000;
export const MODEL_LIST_NO_ANSWER_REASON = 'no answer within 15 seconds';
export const modelListNotCurrent = (reason: string): string => `the list of models is not current: ${reason}`;
const LOADING_PHASE = 'Loading models…';
const CONNECT_TITLE = 'Connect a model';

const SANDBOX_OFF_ROWS = [{ label: 'Continue' }, { label: 'Cancel' }] as const;
const SANDBOX_OFF_CONTINUE = 0;
const SANDBOX_OFF_CANCEL = 1;

const isSignInRequired = (health: TargetHealth | undefined): boolean => health?.reason === SIGN_IN_REQUIRED_CODE;

export const createPlanFlows = (ports: PlanFlowPorts): PlanFlows => {
  const { backend } = ports;
  const runCancellable = <T,>(work: (signal: AbortSignal) => Promise<T>): Promise<T> =>
    ports.cancellable === undefined ? work(new AbortController().signal) : ports.cancellable(work);

  const flowContext = (): ModelsFlowContext => ({
    backend,
    overlays: { choose: ports.choose, promptText: ports.promptText },
    found: ports.found,
    model: ports.model(),
    info: ports.info,
    wait: ports.wait,
  });

  const connectAdded = async (added: Added | undefined): Promise<void> => {
    if (added?.model !== undefined) await ports.connected(added.model);
  };

  const chosenRead = async (model: string): Promise<ChosenRead> => {
    let ended = false;
    let stop = (): void => undefined;
    const measuredEntry = (retryAfterSeconds: number): Promise<Measured> =>
      new Promise<Measured>((resolve) => {
        stop = followMeasurement({ read: () => backend.modelOf(model), timers: ports.timers }, retryAfterSeconds, (read) => resolve({ kind: 'read', entry: read }), (error) => resolve({ kind: 'failed', error }), () => undefined);
      });
    const loaded = await ports.loading(
      LOADING_PHASE,
      async (): Promise<Exclude<ChosenRead, { kind: 'cancelled' }>> => {
        const listed = await backend.models().then(
          (entries): { readonly kind: 'listed'; readonly entries: readonly MomongaModelEntry[] } => ({ kind: 'listed', entries }),
          (error: unknown): { readonly kind: 'failed'; readonly error: unknown } => ({ kind: 'failed', error }),
        );
        if (listed.kind === 'failed') return listed;
        const { entries } = listed;
        const entry = entries.find((candidate) => candidate.id === model);
        const readiness = entry === undefined ? undefined : agentReadiness(entry.capabilities);
        if (ended || readiness?.state !== 'probing') return { kind: 'read', entries, entry };
        const measured = await measuredEntry(readiness.retryAfterSeconds);
        if (measured.kind === 'failed') return measured;
        const read = measured.entry;
        return { kind: 'read', entries: [...entries.filter((other) => other.id !== read.id), read], entry: read };
      },
      LOADING_HINTS.none,
    );
    ended = true;
    stop();
    return loaded.kind === 'cancelled' ? loaded : loaded.value;
  };

  const chosenWithEffort = async (model: string, atSwitch: () => Promise<void>): Promise<ModelChosen> => {
    const read = await chosenRead(model);
    if (read.kind === 'cancelled') return { backTo: model };
    if (read.kind === 'failed') {
      ports.warn(modelUnreadText(read.error));
      return undefined;
    }
    const readiness = read.entry === undefined ? undefined : agentReadiness(read.entry.capabilities);
    if (readiness?.state === 'unavailable') {
      ports.warn(notReadyNoticeOf(readiness, 'tui'));
      return undefined;
    }
    const accepted = acceptedEffortsOf(declaredReasoning(read.entries, model));
    if (accepted.length === 0) {
      await ports.switchedThen(model, undefined, atSwitch);
      return undefined;
    }
    const sessionModel = ports.model();
    const chosen = await chooseEffort({ choose: ports.choose }, accepted, sentEffort(read.entries, model, sessionModel === undefined || sessionModel === model ? ports.effort() : undefined));
    if (chosen === undefined) return { backTo: model };
    await ports.switchedThen(model, chosen.level, async () => {
      await atSwitch();
      if (chosen.scope === 'saved') await writeModelEffort({ backend, info: ports.info, wait: ports.wait }, model, chosen.level);
    });
    return undefined;
  };

  const chooseFrom = async (request: { title?: string; lines?: readonly string[] }, choices: readonly Choice[]): Promise<boolean> => {
    for (;;) {
      const acted = await chooseThen(ports.choose, () => ({ ...request, rows: choices.map((choice) => choice.row) }), async (choice) => choices[choice.index]?.act());
      if (acted === undefined) return false;
      if (acted.value !== AGAIN) return true;
    }
  };

  const readBetween = async <T>(read: () => Promise<T>): Promise<T> => {
    const loaded = await ports.read(read);
    if (loaded.kind === 'cancelled') throw new Abandoned();
    return loaded.value;
  };

  const addApiKey = async (): Promise<void> => {
    await connectAdded(await addService(flowContext()));
  };

  type AccountModelChoice =
    | { kind: 'selected'; model: string }
    | { kind: 'already' }
    | { kind: 'unread'; failed?: string; info?: string }
    | { kind: 'cancelled' };

  const reportUnread = (choice: Extract<AccountModelChoice, { kind: 'unread' }>): void => {
    if (choice.failed !== undefined) ports.failed(choice.failed);
    if (choice.info !== undefined) ports.info(choice.info);
  };

  type OfferedModel = { readonly label: string; add(signal: AbortSignal): Promise<string> } | { readonly label: string; readonly disabled: true };

  const offerModels = async (profile: PlanProfileView, account: string, offered: readonly OfferedModel[]): Promise<Extract<AccountModelChoice, { kind: 'selected' | 'unread' | 'cancelled' }>> => {
    if (offered.length === 0) {
      return profile.kind === 'acpAgent' ? { kind: 'unread' } : { kind: 'unread', info: `${profile.messages.identityLabel} lists no model for ${account}` };
    }
    let createdModel: string | undefined;
    await chooseFrom(
      { title: `Choose a model of ${account}` },
      offered.map((entry) =>
        'add' in entry
          ? {
              row: { label: entry.label },
              act: async () => {
                ports.closeScreen();
                createdModel = await runCancellable((signal) => entry.add(signal));
              },
            }
          : { row: { label: entry.label, disabled: true }, act: async () => undefined },
      ),
    );
    return createdModel === undefined ? { kind: 'cancelled' } : { kind: 'selected', model: createdModel };
  };

  const catalogModelsOf = async (profile: PlanProfileView, account: string): Promise<readonly OfferedModel[] | Extract<AccountModelChoice, { kind: 'unread' }>> => {
    let catalog: PlanModelsResponse;
    try {
      catalog = await backend.plan.accountModels(account, { profile: profile.id });
    } catch (error) {
      if (!(error instanceof GatewayAnswerError)) throw error;
      return { kind: 'unread', failed: error.message, info: catalogUnreadHint(profile.id, account) };
    }
    return catalog.models.map((entry): OfferedModel =>
      entry.usable
        ? { label: `${entry.slug} · ${entry.displayName} · ${profile.messages.pickerLabel}`, add: async () => (await backend.plan.addTarget(account, { profile: profile.id, slug: entry.slug })).model }
        : { label: `${entry.slug} · ${entry.reason}`, disabled: true },
    );
  };

  const addReportedModel = (profile: string, model: string, signal: AbortSignal): Promise<string> => {
    const host = restingHost(flowContext());
    const known = Object.hasOwn(host.planProfiles, profile) ? host.planProfiles[profile] : undefined;
    if (known === undefined) throw new Error(`unknown subscription provider ${JSON.stringify(profile)}; the providers are ${Object.keys(host.planProfiles).join(', ')}`);
    return addPlanModel(host.home, host.settingsFile, { adapter: known.adapter, profile, model }, { lock: host.lock(), signal, planProfiles: host.planProfiles });
  };

  const reportedModelsOf = (profile: PlanProfileView, models: readonly PlanAgentModel[]): readonly OfferedModel[] =>
    models.map((model): OfferedModel => ({ label: `${model.id} · ${model.name} · ${profile.messages.pickerLabel}`, add: (signal) => addReportedModel(profile.id, model.id, signal) }));

  const catalogPickerSelect = async (profile: PlanProfileView, account: string, reported: readonly PlanAgentModel[] | undefined): Promise<Extract<AccountModelChoice, { kind: 'selected' | 'unread' | 'cancelled' }>> => {
    const offered = reported === undefined ? await catalogModelsOf(profile, account) : reportedModelsOf(profile, reported);
    return 'kind' in offered ? offered : offerModels(profile, account, offered);
  };

  const catalogPicker = async (profile: PlanProfileView, account: string): Promise<boolean> => {
    const picked = await catalogPickerSelect(profile, account, undefined);
    if (picked.kind === 'unread') {
      reportUnread(picked);
      return false;
    }
    if (picked.kind !== 'selected') return false;
    await ports.connected(picked.model);
    return true;
  };

  const selectAccountModel = async (profile: PlanProfileView, account: PlanAccountView): Promise<AccountModelChoice> => {
    const entries = await backend.models();
    const serving = entries.filter((entry) =>
      entry.chain.some((member) => member.plan !== undefined && planServesAccount(member.plan, account)),
    );
    const configured = [...new Set([...account.pinnedBy, ...serving.map((entry) => entry.id)])];
    const current = ports.model();
    if (current !== undefined && configured.includes(current)) return { kind: 'already' };
    if (configured.length === 0) return catalogPickerSelect(profile, account.label, account.models);
    if (configured.length === 1) return { kind: 'selected', model: configured[0]! };
    const displays = displayMapOf(listingViewsOf(entries));
    let chosenModel: string | undefined;
    await chooseFrom(
      { title: `Choose a model of ${account.label}` },
      configured.map((id) => ({
        row: { label: displays.get(id) ?? id },
        act: async () => {
          ports.closeScreen();
          chosenModel = id;
        },
      })),
    );
    return chosenModel === undefined ? { kind: 'cancelled' } : { kind: 'selected', model: chosenModel };
  };

  const accountInUse = async (profile: PlanProfileView, account: PlanAccountView, connect: (model: string) => Promise<void> = ports.connected): Promise<void> => {
    const picked = await selectAccountModel(profile, account);
    if (picked.kind === 'selected') await connect(picked.model);
    else if (picked.kind === 'already') await ports.refreshConnection();
  };

  const afterSignIn = async (profile: SignInProfileView, account: PlanAccountView, firstSignIn: boolean): Promise<AccountModelChoice> => {
    if (firstSignIn) {
      const { title, body, action } = profile.messages.firstSignIn;
      await ports.pick({ title, lines: [body, `${profile.messages.manageUsageLabel}: ${profile.usageUrl}`], rows: [{ label: action }] });
    }
    return selectAccountModel(profile, account);
  };

  const sandboxAccepted = async (): Promise<boolean> => {
    if ((await readBetween(() => backend.sandbox())) !== 'none') return true;
    return (await ports.pick({ title: 'The sandbox is off', lines: SANDBOX_OFF_NOTICE, rows: SANDBOX_OFF_ROWS, initial: SANDBOX_OFF_CANCEL, decideOn: 'enter', escape: SANDBOX_OFF_CANCEL })) === SANDBOX_OFF_CONTINUE;
  };

  const signInRow = (profile: PlanProfileView, label: string): PickRow => ({ label, opensBrowser: true, description: profile.messages.description });

  const runSignInFlow = async (profile: SignInProfileView, account: string, reconsent: boolean, keepOnCancel: boolean, connect: (model: string) => Promise<void> = ports.connected): Promise<Acted> => {
    if (!(await sandboxAccepted())) return undefined;
    const step = currentStep();
    const cancel = new AbortController();
    const left = (): boolean => cancel.signal.aborted || step?.signal.aborted === true;
    const notKept = async (label: string): Promise<undefined> => {
      if (keepOnCancel) return undefined;
      await backend.plan.signOut({ profile: profile.id, account: label });
      ports.info(cancelledText(SIGN_IN_WORD));
      return undefined;
    };
    let deliver: (text: string) => void = () => undefined;
    const deliveries = new Promise<string>((resolve) => {
      deliver = resolve;
    });
    const handlers = { cancel: () => cancel.abort(), deliver: (text: string) => deliver(text) };
    const authorize = async ({ url, state }: SignInShown, waiting: AbortSignal): Promise<void> => {
      const lines = [profile.messages.description, 'Open this URL in your browser if it does not open by itself:', url.href];
      ports.waiting({ title: profile.loginLabel, lines, url, state }, handlers);
      backend.openUrl(url, waiting, (message) => {
        ports.waiting({ title: profile.loginLabel, lines: [...lines, `${couldNotOpenBrowser(message)} Copy the URL and continue manually.`], url, state }, handlers);
      });
    };
    const confirmIdentity = async (identity: PlanSignInIdentity, waiting: AbortSignal): Promise<boolean> => {
      waiting.throwIfAborted();
      const chosen = await ports.pick({
        title: profile.loginLabel,
        lines: [identityQuestion('tui', profile, account, identity)],
        rows: IDENTITY_CHOICES.map((label) => ({ label })),
        initial: IDENTITY_CANCEL,
        decideOn: 'enter',
        escape: IDENTITY_CANCEL,
      });
      waiting.throwIfAborted();
      return chosen === IDENTITY_SAVE;
    };
    let answer: PlanSignInCompleteResponse;
    try {
      answer = await signIn(
        {
          planProfiles: backend.planProfiles,
          plan: backend.plan,
          startListener: backend.startSignInListener,
          authorize,
          pasted: (_state, signal) => waitForPaste(deliveries, signal),
          confirmIdentity,
          signal: cancel.signal,
          timers: backend.signInTimers,
          delivered: () => ports.delivered(),
          warn: (text) => ports.info(text),
        },
        { profile: profile.id, account, reconsent },
      );
    } catch (error) {
      if (cancel.signal.aborted && error === cancel.signal.reason) {
        ports.info(cancelledText(SIGN_IN_WORD));
        return undefined;
      }
      if (error instanceof SignInListenerError || error instanceof SignInListenerFailedError) {
        ports.failed(error.message);
        return undefined;
      }
      if (error instanceof SignInNotFinishedError) {
        ports.failed(signInFailureLine('tui', { profile: profile.id, account }, error));
        return undefined;
      }
      throw error;
    } finally {
      ports.closeWaiting();
    }
    switch (answer.outcome) {
      case RETRY_OUTCOME:
        ports.failed(codeNotAcceptedLine('tui', profile, account));
        return AGAIN;
      case IDENTITY_UNCONFIRMED_OUTCOME:
        ports.info(identityNotConfirmedLine('tui', { profile: profile.id, account }, answer.identity));
        return undefined;
      case PLAN_DISABLED_STATE:
        for (const line of planDisabledLines('tui', profile, answer.account.label)) ports.info(line);
        await planUseNotEnabled(profile, answer.account.label);
        return undefined;
      case SIGNED_IN_OUTCOME: {
        if (left()) return notKept(answer.account.label);
        const after = await afterSignIn(profile, answer.account, answer.firstSignIn).then(
          (choice) => ({ kind: 'ok' as const, choice }),
          (error: unknown) => ({ kind: 'err' as const, error }),
        );
        if (left()) return notKept(answer.account.label);
        if (after.kind === 'ok' && after.choice.kind === 'cancelled') {
          if (!keepOnCancel) return notKept(answer.account.label);
          ports.info(cancelledText(SIGN_IN_WORD));
          return undefined;
        }
        ports.info(signedInLine(answer.account));
        if (after.kind === 'ok') {
          if (after.choice.kind === 'selected') await connect(after.choice.model);
          else {
            if (after.choice.kind === 'unread') reportUnread(after.choice);
            await ports.refreshConnection();
          }
        }
        await ports.signedIn();
        if (after.kind === 'err') throw after.error;
        return undefined;
      }
    }
  };

  const signInFlow = (profile: SignInProfileView, account: string, reconsent: boolean, keepOnCancel = false, connect: (model: string) => Promise<void> = ports.connected): Promise<Acted> =>
    currentStep() === undefined ? runInStep(() => runSignInFlow(profile, account, reconsent, keepOnCancel, connect)) : runSignInFlow(profile, account, reconsent, keepOnCancel, connect);

  const savedAccount = async (profile: SignInProfileView, account: PlanAccountView, connect: (model: string) => Promise<void> = ports.connected): Promise<Acted> => {
    switch (savedAccountAction(account)) {
      case 'activate': {
        const picked = await selectAccountModel(profile, account);
        ports.closeScreen();
        if (picked.kind === 'cancelled') return undefined;
        await runCancellable(() => backend.plan.setActive({ profile: profile.id, account: account.label }));
        ports.info(accountInUseLine(profile, account.label));
        if (picked.kind === 'selected') await connect(picked.model);
        else {
          if (picked.kind === 'unread') reportUnread(picked);
          await ports.refreshConnection();
        }
        return undefined;
      }
      case 'sign-in':
        return signInFlow(profile, account.label, account.state === PLAN_DISABLED_STATE, true, connect);
      case 'replace':
        ports.info(recordUnreadableLine('tui', account));
        return signInFlow(profile, account.label, false, true, connect);
      case 'none':
        ports.info(`${accountRowLabel(account)}${account.cause === undefined ? '' : `: ${account.cause}`}`);
        return undefined;
    }
  };

  const newAccount = async (profile: SignInProfileView, listed: PlanAccountsResponse, connect: (model: string) => Promise<void> = ports.connected): Promise<Acted> => {
    const taken = new Set(accountsOf(profile.id, listed.accounts).map((account) => account.label));
    const label = await ports.promptText({
      title: 'Label for the new account or workspace',
      lines: ['The workspace is chosen in the browser; each account or workspace is saved under its own label.'],
      initial: nextAccountLabel(profile.id, listed.accounts),
      validate: (text) => {
        if (!isPlanLabel(text)) return PLAN_LABEL_REFUSAL;
        if (taken.has(text)) return `${text} is already saved; choose another label`;
        return undefined;
      },
    });
    if (label === undefined) return undefined;
    return signInFlow(profile, label, false, false, connect);
  };

  const renameAccount = async (profile: SignInProfileView, listed: PlanAccountsResponse, account: PlanAccountView): Promise<void> => {
    const taken = new Set(accountsOf(profile.id, listed.accounts).map((record) => record.label));
    const to = await ports.promptText({
      title: `Rename account ${account.label}`,
      initial: account.label,
      validate: (text) => {
        if (!isPlanLabel(text)) return PLAN_LABEL_REFUSAL;
        if (taken.has(text)) return `${text} is already saved; choose another label`;
        return undefined;
      },
    });
    if (to === undefined || to === account.label) return;
    ports.closeScreen();
    await runCancellable(() => backend.plan.rename({ profile: profile.id, account: account.label, to }));
    let repointed = false;
    try {
      repointed = await repointAccountConnections(flowContext(), profile.id, account.label, to);
    } finally {
      if (!repointed) await backend.plan.rename({ profile: profile.id, account: to, to: account.label });
    }
    await runCancellable(() => ports.refreshConnection());
  };

  const removeAccount = async (profile: SignInProfileView, account: PlanAccountView): Promise<Acted> => {
    const confirmed = await ports.pick({ title: `Remove account ${account.label}`, rows: [{ label: `Remove account ${account.label}` }], confirm: (_row, decideKey) => `press ${decideKey} again to sign out ${account.label}` });
    if (confirmed === undefined) return AGAIN;
    ports.closeScreen();
    const provider = await runCancellable(() => accountConnectionOf(flowContext(), account));
    const report = await runCancellable(() => backend.plan.signOut({ profile: profile.id, account: account.label }));
    for (const line of signedOutLines(profile, account.label, report)) ports.info(line);
    if (provider !== undefined) await runRemoveServingConnection(flowContext(), provider);
    await runCancellable(() => ports.refreshConnection());
    return undefined;
  };

  const accountActionRows = (profile: SignInProfileView, listed: PlanAccountsResponse, records: readonly PlanAccountView[]): Choice[] =>
    records.flatMap((account): Choice[] => [
      { row: { label: `Rename account ${account.label}` }, act: () => renameAccount(profile, listed, account) },
      { row: { label: `Remove account ${account.label}` }, act: () => removeAccount(profile, account) },
    ]);

  const accountPicker = async (profile: SignInProfileView, listed: PlanAccountsResponse, connect: (model: string) => Promise<void> = ports.connected): Promise<void> => {
    const records = accountsOf(profile.id, listed.accounts);
    const actions = accountActionRows(profile, listed, records);
    await chooseFrom({ title: profile.messages.pickerLabel }, [
      ...records.map((account) => {
        const label = `${accountRowLabel(account)}${account.active ? ' (current)' : ''}`;
        const action = savedAccountAction(account);
        return { row: action === 'sign-in' || action === 'replace' ? signInRow(profile, label) : { label }, act: () => savedAccount(profile, account, connect) };
      }),
      ...records
        .filter((account) => account.paused !== undefined)
        .map((account) => ({
          row: { label: `Resume plan use for ${account.label}` },
          act: async () => {
            ports.closeScreen();
            const answer = await runCancellable(() => backend.plan.resume(account.label, { profile: profile.id }));
            ports.info(resumeLine(account.label, answer.resumed));
            if (answer.resumed && account.active) await accountInUse(profile, account, connect);
          },
        })),
      ...actions,
      { row: { label: 'Add another account or workspace' }, act: () => newAccount(profile, listed, connect) },
    ]);
  };

  const connectedAccountOf = async (profile: AgentProfileView | ExternalCliProfileView, listed: PlanAccountsResponse): Promise<PlanAccountView | undefined> => {
    if (profile.kind === 'acpAgent') {
      const row = await readBetween(() => backend.plan.agentRow(profile, listed));
      if (row.state === 'active') return row;
      ports.closeScreen();
      for (const line of agentNotConnectedLines(row)) ports.info(line);
      return undefined;
    }
    const account = accountsOf(profile.id, listed.accounts)[0];
    if (account?.state === 'active') return account;
    ports.closeScreen();
    for (const line of externalCliNotConnectedLines(profile, account)) ports.info(line);
    return undefined;
  };

  const providerFlowOf = async (profile: PlanProfileView, listed: PlanAccountsResponse, connect: (model: string) => Promise<void> = ports.connected): Promise<Acted> => {
    for (const problem of listed.listProblems ?? []) ports.info(listProblemLine(problem));
    if (profile.kind !== 'oauth') {
      const account = await connectedAccountOf(profile, listed);
      if (account === undefined) return undefined;
      const picked = await selectAccountModel(profile, account);
      ports.closeScreen();
      if (picked.kind === 'cancelled') return undefined;
      if (picked.kind === 'selected') await connect(picked.model);
      else {
        if (picked.kind === 'unread') reportUnread(picked);
        await ports.refreshConnection();
      }
      ports.info(`${profile.messages.planInUseLabel}${account.email === undefined ? '' : ` · ${account.email}`}.`);
      for (const line of usageLines(profile)) ports.info(line);
      return undefined;
    }
    if (accountsOf(profile.id, listed.accounts).length === 0) return signInFlow(profile, nextAccountLabel(profile.id, listed.accounts), false, false, connect);
    await accountPicker(profile, listed, connect);
    return undefined;
  };

  const providerFlowRead = async (profile: PlanProfileView): Promise<Acted> => providerFlowOf(profile, await readBetween(() => backend.plan.accounts({ kind: 'profile', profile: profile.id })));

  const providerFlow = async (profile: PlanProfileView): Promise<void> => {
    await providerFlowRead(profile);
  };

  const managedChoice = (server: DetectedManagedServer): Choice => {
    if (server.refused !== undefined) {
      const remedy = server.refused.remedy === undefined ? '' : ` (${server.refused.remedy})`;
      return { row: { label: `${builtInRowOf(server)} · ${server.refused.message}${remedy}`, disabled: true }, act: async () => undefined };
    }
    return { row: { label: builtInRowOf(server) }, act: async () => connectAdded(await addBuiltIn(flowContext(), server.id)) };
  };

  const addLocalServer = async (): Promise<void> => {
    const context = flowContext();
    const found = await searchServers(context, []);
    if (found === undefined) return;
    const servers = offeredServers(found);
    const managed = found.filter((server): server is DetectedManagedServer => !isLocalServer(server));
    if (servers.length === 0 && managed.length === 0) {
      ports.info(`${NO_SERVER_ANSWERED_TEXT} ${START_ONE_TEXT}`);
      return;
    }
    if (managed.length === 0) {
      await connectAdded(await addFromFound(context, servers));
      return;
    }
    await chooseFrom({ title: 'Local model servers' }, [
      ...(servers.length === 0 ? [] : [{ row: { label: 'A model server that answered' }, act: async () => connectAdded(await addFromFound(context, servers)) }]),
      ...managed.map(managedChoice),
    ]);
  };

  const invitedProfiles = (listed: PlanAccountsResponse, dismissed: Readonly<Record<string, unknown>>): PlanProfileView[] =>
    listed.profiles.filter((profile) => isInvited(profile, dismissed));

  const answerNotNow = async (invited: readonly PlanProfileView[]): Promise<void> => {
    ports.closeScreen();
    await runCancellable(async () => {
      for (const profile of invited) await backend.dismissNotice(invitationKeyOf(profile.id));
    });
    ports.invitationAnswered();
  };

  const login = async (args: string): Promise<void> => {
    if (args !== '') {
      const read = await ports.loading(CONNECT_TITLE, () => backend.plan.accounts({ kind: 'profile', profile: args }), LOADING_HINTS.readingAndCancel);
      if (read.kind === 'read') await providerFlowOf(profileOf(read.value.profiles, args), read.value);
      return;
    }
    const read = await ports.loading(CONNECT_TITLE, () => Promise.all([backend.plan.accounts({ kind: 'all' }), backend.models(), backend.dismissedNotices()]), LOADING_HINTS.readingAndCancel);
    if (read.kind === 'cancelled') return;
    const [listed, entries, dismissed] = read.value;
    const invited = invitedProfiles(listed, dismissed);
    const keyed = [...new Set(entries.filter((entry) => entry.naming === 'account' && entry.chain[0]?.key !== undefined).map((entry) => entry.provider))];
    await chooseFrom({ title: CONNECT_TITLE }, [
      ...listed.profiles.map((profile) => {
        const label = `${profile.messages.pickerLabel} [subscription] · ${profileStateText(profile, listed.accounts)}`;
        return { row: accountsOf(profile.id, listed.accounts).length === 0 ? signInRow(profile, label) : { label }, act: async () => providerFlowOf(profile, await readBetween(() => backend.plan.accounts({ kind: 'visit', checked: listed }))) };
      }),
      ...keyed.map((provider) => ({
        row: { label: `${provider} [API key] · configured` },
        act: async () => {
          await runServerActions(flowContext(), provider);
          await ports.refreshConnection();
        },
      })),
      { row: { label: 'Add an API key' }, act: addApiKey },
      ...(invited.length === 0 ? [] : [{ row: { label: NOT_NOW_LABEL }, act: () => answerNotNow(invited) }]),
    ]);
  };

  const logout = async (): Promise<void> => {
    const read = await ports.loading('Sign out', () => backend.plan.accounts({ kind: 'none' }), LOADING_HINTS.readingAndCancel);
    if (read.kind === 'cancelled') return;
    const listed = read.value;
    const offered = signOutAccounts(listed);
    if (offered.length === 0) {
      ports.info(NO_ACCOUNT_SAVED_TEXT);
      return;
    }
    const index = await ports.pick({ title: 'Sign out', rows: offered.map(({ account }) => ({ label: accountRowLabel(account) })), confirm: (row, decideKey) => `press ${decideKey} again to sign out ${row.label}` });
    const chosen = index === undefined ? undefined : offered[index];
    if (chosen === undefined) return;
    ports.closeScreen();
    const report = await runCancellable(() => backend.plan.signOut({ profile: chosen.profile.id, account: chosen.account.label }));
    for (const line of signedOutLines(chosen.profile, chosen.account.label, report)) ports.info(line);
  };

  const targetSignIn = async (listed: PlanAccountsResponse, plan: PlanAccountRef): Promise<Acted> => {
    const profile = profileOf(listed.profiles, plan.profile);
    const record = accountOfRef(plan, listed.accounts);
    if (record === undefined || profile.kind === 'acpAgent') return providerFlowOf(profile, listed);
    return savedAccount(profile, record);
  };

  const blockedPlanOf = (entry: MomongaModelEntry, health: GatewayHealth): { profile: string; account?: string } | undefined =>
    entry.chain.find((member) => member.plan !== undefined && isSignInRequired(health.models[member.model]))?.plan;

  const useConfigured = async (entry: MomongaModelEntry, health: GatewayHealth, listed: PlanAccountsResponse, atStart: boolean, display: string): Promise<ModelChosen> => {
    const plan = blockedPlanOf(entry, health);
    if (plan !== undefined) await targetSignIn(listed, plan);
    return chosenWithEffort(entry.id, async () => {
      if (!atStart) return;
      await writeStart(flowContext(), entry.id);
      ports.toast(startingModelSetText(display));
    });
  };

  const catalogNotCurrent = (account: string, reason: string): string => `the list of models of ${account} is not current: ${reason}`;

  const modelPicker = async (current: string | undefined): Promise<void> => modelList(current, 'every');

  const readModelList = async (context: ModelsFlowContext) => {
    const openedResult = openEdit(context).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const [readListing, readHealth, readListed, settledOpen] = await Promise.all([backend.modelList(), backend.health(), backend.plan.accounts({ kind: 'none' }), openedResult]);
    const signedIn = readListed.accounts.filter((account) => account.state === 'active');
    const [readCatalogs, availability] = await Promise.all([
      Promise.all(
        signedIn.map(async (account) => {
          const profile = profileOf(readListed.profiles, account.profile);
          try {
            return { kind: 'read' as const, account, profile, catalog: await backend.plan.accountModels(account.label, { profile: account.profile }) };
          } catch (error) {
            return { kind: 'unread' as const, account, reason: error instanceof Error ? error.message : String(error) };
          }
        }),
      ),
      settledOpen.ok
        ? boundedServerModelAvailabilityOf((signal) => hostOf(context, signal), settledOpen.value.edit.resolved, ports.timers, MODEL_LIST_REREAD_BOUND_MS, currentStep()?.signal)
        : Promise.resolve(EMPTY_SERVER_MODEL_AVAILABILITY),
    ]);
    const remembered = ports.found.servers();
    if (!settledOpen.ok && remembered.length > 0) throw settledOpen.error;
    return {
      listing: readListing,
      health: readHealth,
      listed: readListed,
      catalogs: readCatalogs,
      remembered,
      opened: remembered.length === 0 || !settledOpen.ok ? undefined : settledOpen.value,
      availability,
    };
  };

  type ModelListRead = Awaited<ReturnType<typeof readModelList>>;

  type ShownModelList = { readonly rows: readonly PickRow[]; readonly keys: readonly string[]; readonly currentIndex: number; readonly lines: readonly string[]; readonly alt: boolean; choose(index: number, atStart: boolean): Promise<ModelChosen> };

  const modelListOf = (context: ModelsFlowContext, read: ModelListRead, current: string | undefined, scope: ModelListScope): ShownModelList => {
    const { listing, health, listed, remembered, opened } = read;
    const entries = listing.data;
    const catalogs = scope === 'every' ? read.catalogs : read.catalogs.filter((catalogRead) => !planAccountPaused({ profile: catalogRead.account.profile, account: catalogRead.account.label }, listed.accounts));
    const served = new Set(entries.flatMap((entry) => entry.chain.map((member) => member.upstream)));
    const nothingMore = async (): Promise<undefined> => undefined;
    const catalogChoices = catalogs.flatMap((catalogRead): { key: string; plan: PlanListRow; act(): Promise<ModelChosen> }[] => {
      if (catalogRead.kind === 'unread') return [{ key: `unread:${catalogRead.account.profile}:${catalogRead.account.label}`, plan: { kind: 'note', label: catalogNotCurrent(catalogRead.account.label, catalogRead.reason) }, act: nothingMore }];
      const { account, profile, catalog } = catalogRead;
      const billing = planProfileOf(backend.planProfiles, profile.id).targetDefaults.billing;
      const searchTextsOf = (entry: { readonly displayName: string }): readonly string[] => [entry.displayName, profile.messages.pickerLabel];
      return catalog.models
        .filter((entry) => !served.has(entry.slug))
        .map((entry) =>
          entry.usable
            ? {
                key: `model:${entry.slug}`,
                plan: { kind: 'model', slug: entry.slug, billing, searchTexts: searchTextsOf(entry) },
                act: async () => {
                  const created = await backend.plan.addTarget(account.label, { profile: profile.id, slug: entry.slug });
                  return chosenWithEffort(created.model, nothingMore);
                },
              }
            : { key: `model:${entry.slug}`, plan: { kind: 'model', slug: entry.slug, billing, reason: entry.reason, searchTexts: searchTextsOf(entry) }, act: nothingMore },
        );
    });
    const found = opened === undefined ? [] : foundNotConfigured(opened.edit, remembered);
    const sessionModels = modelsForJob(listing.data, 'session');
    const sessionListing = { ...listing, data: scope === 'every' ? sessionModels : sessionModels.filter((entry) => continuesWith(entry, current, listed.accounts)) };
    const { rows, listed: listedRows } = modelListRows({ listing: sessionListing, current, health, found, plan: catalogChoices.map((choice) => choice.plan), availability: read.availability });
    const displays = displayMapOf(listingViewsOf(entries));
    const allRows = [...rows, { label: MODEL_SETTINGS_ROW }];
    const keys = [
      ...listedRows.map((row) => (row.kind === 'configured' ? `model:${displays.get(row.entry.id) ?? row.entry.id}` : row.kind === 'separator' ? 'separator:found' : `model:${row.found.display}`)),
      ...catalogChoices.map((choice) => choice.key),
      'model-settings',
    ];
    const modelRowLeft =
      listedRows.some((row, index) => row.kind !== 'separator' && rows[index]?.disabled !== true) ||
      catalogChoices.some((choice) => choice.plan.kind === 'model' && choice.plan.reason === undefined);
    const currentRowIndex = current === undefined ? -1 : listedRows.findIndex((row) => row.kind === 'configured' && row.entry.id === current);
    const firstSelectableIndex = allRows.findIndex((row) => row.disabled !== true && row.separator !== true);
    const currentIndex = currentRowIndex !== -1 && allRows[currentRowIndex]?.disabled !== true ? currentRowIndex : firstSelectableIndex;
    return {
      rows: allRows,
      keys,
      currentIndex,
      lines: scope === 'others' && !modelRowLeft ? [NO_OTHER_MODEL_TEXT] : allRows.length === 1 ? [messageOf('noModelConnected', 'tui')] : [MODEL_CHANGE_NOTE],
      alt: allRows.length > 1,
      choose: async (index, atStart) => {
        const row = listedRows[index];
        if (row === undefined) return catalogChoices[index - listedRows.length]?.act();
        if (row.kind === 'configured') return useConfigured(row.entry, health, listed, atStart, displays.get(row.entry.id) ?? row.entry.id);
        if (row.kind === 'found' && opened !== undefined) {
          const added = await addFoundModel(context, opened, row.found.server, row.found.model, row.found.display);
          if (added?.model !== undefined) return chosenWithEffort(added.model, nothingMore);
        }
        return undefined;
      },
    };
  };

  const modelList = async (current: string | undefined, scope: ModelListScope): Promise<void> => {
    const context = flowContext();
    const first = await ports.loading('Models', () => readModelList(context), LOADING_HINTS.readingAndCancel);
    if (first.kind === 'cancelled') return;
    let shown = modelListOf(context, first.value, current, scope);
    let highlightedKey: string | undefined;
    let shownBefore = false;
    const indexOfKey = (key: string | undefined): number => (key === undefined ? -1 : shown.keys.indexOf(key));
    const highlightAfterReread = (): number => {
      const kept = indexOfKey(highlightedKey);
      if (kept !== -1 && shown.rows[kept]?.disabled !== true) return kept;
      return shown.currentIndex !== -1 ? shown.currentIndex : 0;
    };
    const reread = (show: (update: PickUpdate) => void): (() => void) => {
      let following = true;
      const notCurrent = (reason: string): void => {
        following = false;
        show({ rows: shown.rows, lines: [...shown.lines, modelListNotCurrent(reason)], alt: shown.alt ? { label: ALSO_AT_START_LABEL } : undefined, highlight: highlightAfterReread() });
      };
      const bound = ports.timers.setTimeout(() => {
        if (following) notCurrent(MODEL_LIST_NO_ANSWER_REASON);
      }, MODEL_LIST_REREAD_BOUND_MS);
      readModelList(context).then(
        (value) => {
          if (!following) return;
          following = false;
          ports.timers.clearTimeout(bound);
          shown = modelListOf(context, value, ports.model() ?? current, scope);
          show({ rows: shown.rows, lines: shown.lines, alt: shown.alt ? { label: ALSO_AT_START_LABEL } : undefined, highlight: highlightAfterReread() });
        },
        (error: unknown) => {
          if (!following) return;
          ports.timers.clearTimeout(bound);
          notCurrent(error instanceof Error ? error.message : String(error));
        },
      );
      return () => {
        following = false;
        ports.timers.clearTimeout(bound);
      };
    };
    const request = (): PickRequest => {
      const kept = indexOfKey(highlightedKey);
      const initial = kept !== -1 && shown.rows[kept]?.disabled !== true ? kept : shown.rows[0]?.disabled === true ? shown.currentIndex : -1;
      const again = shownBefore;
      shownBefore = true;
      return {
        title: 'Models',
        lines: shown.lines,
        rows: shown.rows,
        ...(shown.alt ? { alt: { label: ALSO_AT_START_LABEL } } : {}),
        ...(initial === -1 ? {} : { initial }),
        onHighlight: (index) => {
          highlightedKey = shown.keys[index];
        },
        ...(again ? { watch: reread } : {}),
      };
    };
    for (;;) {
      const acted = await chooseThen(ports.choose, request, async (choice): Promise<Acted> => {
        highlightedKey = shown.keys[choice.index];
        if (choice.index === shown.rows.length - 1) {
          await runModelsHub({ ...context, refreshConnection: ports.refreshConnection });
          return AGAIN;
        }
        const chosen = await shown.choose(choice.index, choice.alt);
        return chosen === undefined ? undefined : AGAIN;
      });
      if (acted?.value !== AGAIN) return;
    }
  };

  const welcome = async (profiles: readonly PlanProfileView[]): Promise<void> => {
    await chooseFrom({ title: 'Connect a model to start' }, [
      ...profiles.map((profile) => ({ row: signInRow(profile, profile.loginLabel), act: () => providerFlowRead(profile) })),
      { row: { label: USE_API_KEY }, act: addApiKey },
      { row: { label: 'Use a local server' }, act: addLocalServer },
    ]);
  };

  const usageRows = (profile: RequestProfileView): Choice[] => {
    const { usageUrl } = profile;
    const label = profile.messages.manageUsageLabel;
    return [{ row: { label, opensBrowser: true }, act: async () => backend.openUrl(new URL(usageUrl), ports.untilNextKey(), (message) => ports.info(`${couldNotOpenBrowser(message)} ${label}: ${usageUrl}`)) }];
  };

  const usageLimit = async (profile: RequestProfileView): Promise<void> => {
    await chooseFrom({}, [
      ...usageRows(profile),
      { row: { label: CONTINUE_WITH_ANOTHER_MODEL }, act: () => modelList(ports.model(), 'others') },
      { row: { label: 'Dismiss' }, act: async () => undefined },
    ]);
  };

  const providerUsageLimit = async (): Promise<void> => {
    await chooseFrom({}, [
      { row: { label: CONTINUE_WITH_ANOTHER_MODEL }, act: () => modelList(ports.model(), 'others') },
      { row: { label: 'Dismiss' }, act: async () => undefined },
    ]);
  };

  const planUseNotEnabled = async (profile: RequestProfileView, account: string | undefined): Promise<void> => {
    await chooseFrom({}, [
      { row: signInRow(profile, `Enable ${profile.messages.identityLabel} plan use`), act: () => (account === undefined ? providerFlowRead(profile) : signInFlow(profile, account, true, true)) },
      { row: { label: USE_API_KEY }, act: addApiKey },
    ]);
  };

  const notEligible = async (profile: RequestProfileView): Promise<void> => {
    await chooseFrom({}, [
      ...(externalLoginCommandOf(backend.planProfiles, profile.id) === undefined ? [{ row: { label: 'Use another account' }, act: () => providerFlow(profile) }] : []),
      { row: { label: USE_API_KEY }, act: addApiKey },
      { row: { label: 'Dismiss' }, act: async () => undefined },
    ]);
  };

  const connectAndSaveStart = async (model: string): Promise<void> => {
    await ports.switchedThen(model, undefined, () => writeStart(flowContext(), model));
  };

  const addModelWay = async (way: AddModelWay): Promise<void> => {
    if (way.kind === 'sign-in') {
      const read = await ports.loading(CONNECT_TITLE, () => backend.plan.accounts({ kind: 'all' }), LOADING_HINTS.readingAndCancel);
      if (read.kind === 'cancelled') return;
      const listed = read.value;
      if (listed.profiles.length === 0) return;
      await chooseFrom(
        { title: SIGN_IN_SUBSCRIPTION_ROW },
        listed.profiles.map((profile) => {
          const label = `${profile.messages.pickerLabel} [subscription] · ${profileStateText(profile, listed.accounts)}`;
          return {
            row: accountsOf(profile.id, listed.accounts).length === 0 ? signInRow(profile, label) : { label },
            act: async () =>
              providerFlowOf(profile, await readBetween(() => backend.plan.accounts({ kind: 'visit', checked: listed })), connectAndSaveStart),
          };
        }),
      );
      return;
    }
    const context = flowContext();
    let added: Added | undefined;
    switch (way.kind) {
      case 'search':
        added = await addBySearch(context);
        break;
      case 'address':
        added = await addByAddress(context);
        break;
      case 'service':
        added = await addService(context);
        break;
      case 'program':
        added = await addProgram(context);
        break;
      case 'built-in':
        added = await addBuiltIn(context, way.serverId);
        break;
    }
    if (added?.model !== undefined) await connectAndSaveStart(added.model);
  };

  return { login, logout, modelPicker, addModelWay, providerFlow, catalogPicker, welcome, usageLimit, providerUsageLimit, planUseNotEnabled, notEligible };
};
