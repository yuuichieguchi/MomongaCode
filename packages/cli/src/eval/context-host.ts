import type { PlanProfiles } from '@momonga/config';
import path from 'node:path';
import {
  MANAGED_SERVERS,
  SERVER_KINDS,
  TARGET_PROBING_MESSAGE,
  canDoJob,
  displayMapOf,
  escapeTerminalLine,
  isConversationCapabilities,
  isProbingCapabilities,
  isUnavailableCapabilities,
  modelJobRefusal,
  modelRefErrorOf,
  modelRequestRefusal,
  notListedMessage,
  resolveTypedModelRef,
  typedModelText,
} from '@momonga/protocol';
import type { Capabilities, ConversationCapabilities, ModelJob, ProbingCapabilities, UnavailableCapabilities } from '@momonga/protocol';
import { ADAPTERS, MODEL_ROLES, isConversationTarget, planModelsEdit, probeRecordKeyOf, registeredServer } from '@momonga/config';
import type { ModelRole, ConnectionDraft, EndpointProbeKey, ModelEntry, ModelsOperation, ModelsOperations, ModelsSettings, OpenResponsesTarget, ResolvedModel, ResolvedModels, ResolvedPlanTarget, SandboxSetting, UserModels } from '@momonga/config';
import { caseSettingsFor, expandContextDataset, failedWithCleanup, liveBoundsFor, runContextDataset } from '@momonga/eval';
import type { ContextCaseHost, ContextDataset, ExpandedCase, PolicyOverlay, Transcript, WorkspaceStep } from '@momonga/eval';
import { FIRST_GENERATION, claimPathOf, fixedSocket, generationLayout, isRecord, momongaLayout, SecretEmptyError, SecretUnavailableError, SocketPathUnsupportedError } from '@momonga/foundation';
import type { KernelLockMechanism, MomongaPaths } from '@momonga/foundation';
import { createGatewayClient } from '../client/gateway-client.ts';
import { goldenRunApi } from '../client/golden-run-api.ts';
import { daemonReadyBoundMs } from '../daemon/ensure-daemon.ts';
import { commandStoreFailureOf, withinCommandLimit } from '../command-limit.ts';
import type { EventFollow, ReflectionSettle } from '../client/golden-run-api.ts';
import type { RuntimeClient } from '../client/runtime-client.ts';

export class ContextHostError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ContextHostError';
  }
}

export type ContextRuntime = Pick<
  RuntimeClient,
  'createSession' | 'createRun' | 'streamEvents' | 'getRun' | 'runReflection' | 'runAnsweredBy' | 'reportCost' | 'resolveApproval' | 'cancel' | 'addRule' | 'retireRule' | 'addMemory' | 'adoptGuideline' | 'setTrust' | 'close'
>;

export type ContextHostEffects = {
  planProfiles: PlanProfiles;
  lock: KernelLockMechanism;
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  sessionEnv(root: string): Promise<Record<string, string>>;
  makeRoot(): Promise<string>;
  prepare(paths: MomongaPaths): Promise<void>;
  writeFile(file: string, text: string): Promise<void>;
  makeDirectory(directory: string): Promise<void>;
  canonical(directory: string): Promise<string>;
  refuseUnfitSockets(paths: MomongaPaths, generation: number): Promise<void>;
  startDaemon(root: string, paths: MomongaPaths, env: Readonly<Record<string, string>>): Promise<void>;
  terminate(paths: MomongaPaths): Promise<void>;
  remove(directory: string): Promise<void>;
  connect(paths: MomongaPaths): ContextRuntime;
  applyStep(cwd: string, step: WorkspaceStep): Promise<void>;
  after(milliseconds: number, signal: AbortSignal): Promise<void>;
  now(): number;
  random(): number;
  ownerPid: number;
  ownerHome: string;
  readSecret(name: string, signal: AbortSignal): Promise<string>;
  copyProbeRecord(source: ManagedRecordSource, paths: MomongaPaths, signal: AbortSignal): Promise<void>;
  copyEndpointProbeRecord(probe: EndpointProbe, paths: MomongaPaths): Promise<void>;
  copyGuardCache?(modelId: string, paths: MomongaPaths): Promise<void>;
  listRoots(): Promise<string[]>;
  readOwner(root: string): Promise<EvalOwner | 'legacy' | 'unreadable' | undefined>;
};

const WORKSPACE_DIRECTORY = 'w';

const initRepository = async (effects: Pick<ContextHostEffects, 'makeDirectory' | 'writeFile'>, workspace: string): Promise<void> => {
  const git = path.join(workspace, '.git');
  await effects.makeDirectory(path.join(git, 'objects'));
  await effects.makeDirectory(path.join(git, 'refs', 'heads'));
  await effects.makeDirectory(path.join(git, 'refs', 'tags'));
  await effects.writeFile(path.join(git, 'HEAD'), 'ref: refs/heads/main\n');
  await effects.writeFile(path.join(git, 'config'), '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n');
};

const ISOLATED_VARIABLES = ['XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'LOCALAPPDATA', 'APPDATA'] as const;

export const caseEnvironment = (base: Readonly<Record<string, string | undefined>>, root: string, platform: NodeJS.Platform): Record<string, string> => {
  const entries = Object.entries({ ...base, HOME: root, ...(platform === 'win32' ? { USERPROFILE: root } : {}) }).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !(ISOLATED_VARIABLES as readonly string[]).includes(entry[0]),
  );
  return Object.fromEntries(entries);
};

export const assertSocketsFit = async (paths: MomongaPaths, refuseUnfitSockets: ContextHostEffects['refuseUnfitSockets']): Promise<void> => {
  try {
    await refuseUnfitSockets(paths, FIRST_GENERATION);
  } catch (error) {
    if (!(error instanceof SocketPathUnsupportedError)) throw error;
    throw new ContextHostError(`the sockets of the temporary home do not fit: ${error.message}; the benchmark needs a shorter temporary directory`, { cause: error });
  }
};

export const pinnedModelOf = (user: UserModels, text: string, job: ModelJob = 'session'): string => {
  const { views } = user.resolved;
  const resolution = resolveTypedModelRef(typedModelText(text), views);
  if (resolution.kind !== 'found') throw modelRefErrorOf(text, resolution, views, 'cli');
  if (!canDoJob(resolution.model, job)) {
    throw new ContextHostError(modelJobRefusal(displayMapOf(views).get(resolution.model.canon) ?? resolution.model.canon, job, resolution.model));
  }
  return resolution.model.canon;
};

const chainMembersOf = (models: ResolvedModels, model: string): ResolvedModel[] => {
  const chain = models.chains.get(model);
  if (chain === undefined) throw new ContextHostError(modelRefErrorOf(model, { kind: 'not_found' }, models.views, 'cli').message);
  return chain.map((canon) => {
    const member = models.models.get(canon);
    if (member === undefined) throw new TypeError(`the chain of ${model} names ${canon}, which the resolved settings do not hold`);
    return member;
  });
};

export type SecretCredential = { envName: string; secretName: string };

export type EndpointProbe = EndpointProbeKey;

export type LiveSettings = {
  endpointProbes: EndpointProbe[];
  guardModels: string[];
  operations: ModelsOperations;
  models: ModelsSettings;
  sandbox?: SandboxSetting;
  credentials: SecretCredential[];
  managedTargets: ManagedRecordSource[];
};

const GENERATED_KEY_PREFIX = 'MOMONGA_EVAL_KEY_';

export type ManagedRecordSource = { model: string; server: string; binary: string; upstream: string };

export type ListedTargetCapabilities = Capabilities | ProbingCapabilities | UnavailableCapabilities | ConversationCapabilities;

export type PlanRelay = { planRelaySocket: string; listed: Readonly<Record<string, ListedTargetCapabilities>> };

export const readPlanRelay = async (planRelaySocket: string, signal: AbortSignal): Promise<PlanRelay> => {
  const gateway = createGatewayClient({ resolveSocket: fixedSocket(planRelaySocket) });
  try {
    const entries = await gateway.models(signal);
    return { planRelaySocket, listed: Object.fromEntries(entries.flatMap((entry) => entry.chain.map((member) => [member.model, member.capabilities]))) };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    await gateway.close();
  }
};

const roleModelsOf = (resolved: ResolvedModels): { job: ModelRole; canon: string }[] =>
  MODEL_ROLES.flatMap((job) => {
    const canon = resolved.roles[job];
    return canon === undefined ? [] : [{ job, canon }];
  });

export const needsPlanRelay = (user: UserModels, models: readonly string[]): boolean =>
  [...models, ...roleModelsOf(user.resolved).map(({ canon }) => canon)].some((model) => chainMembersOf(user.resolved, model).some((member) => 'plan' in member));

type ImagePairField = 'imageInput' | 'imageTokens';

type ListedField = Exclude<keyof ResolvedPlanTarget['capabilities'] & keyof Capabilities, 'contextWindow' | 'maxOutputTokens' | 'maxConcurrency' | ImagePairField>;

type RelayedCapabilities = OpenResponsesTarget['capabilities'];

type ImagePair = Pick<RelayedCapabilities, ImagePairField>;

const LISTED_FIELDS: Record<ListedField | 'imagePair', true> = {
  outputKind: true,
  promptCache: true,
  sampling: true,
  reasoning: true,
  structuredOutput: true,
  jsonMode: true,
  streaming: true,
  stopSequences: true,
  outputBoundField: true,
  systemRole: true,
  toolPlacement: true,
  inputKinds: true,
  parallelToolCalls: true,
  allowedTools: true,
  schemaDialect: true,
  tokenCounting: true,
  tokenErrorRatio: true,
  usageReported: true,
  source: true,
  imagePair: true,
};

const isListedField = (key: string): key is ListedField => key !== 'imagePair' && Object.hasOwn(LISTED_FIELDS, key);

const imagePairOf = (side: { imageInput: boolean | undefined; imageTokens: ImagePair['imageTokens'] | undefined }): ImagePair => ({
  ...(side.imageInput === undefined ? {} : { imageInput: side.imageInput }),
  ...(side.imageTokens === undefined ? {} : { imageTokens: side.imageTokens }),
});

const putField = <Holder, Field extends keyof Holder>(holder: Holder, field: Field, value: Holder[Field]): void => {
  holder[field] = value;
};

const describedEntryOf = (display: string, canon: string, relay: PlanRelay): Capabilities => {
  const entry = Object.hasOwn(relay.listed, canon) ? relay.listed[canon] : undefined;
  if (entry === undefined) throw new ContextHostError(`the model ${display} is not in the model list of the running gateway`);
  if (isConversationCapabilities(entry)) throw new ContextHostError(modelRequestRefusal(display, entry));
  if (isUnavailableCapabilities(entry)) throw new ContextHostError(notListedMessage(entry));
  if (isProbingCapabilities(entry)) throw new ContextHostError(TARGET_PROBING_MESSAGE);
  return entry;
};

const relayedCapabilitiesOf = (display: string, resolved: ResolvedModel & ResolvedPlanTarget, relay: PlanRelay): RelayedCapabilities => {
  const entry = describedEntryOf(display, resolved.canon, relay);
  const { maxConcurrency: _maxConcurrency, contextWindow: _contextWindow, maxOutputTokens: _maxOutputTokens, imageInput: _imageInput, imageTokens: _imageTokens, ...core } = resolved.capabilities;
  const capabilities: RelayedCapabilities = {
    ...core,
    contextWindow: entry.contextWindow,
    maxOutputTokens: entry.maxOutputTokens,
    ...imagePairOf({ imageInput: entry.imageInput, imageTokens: entry.imageTokens }),
  };
  const listed: Partial<Pick<RelayedCapabilities, ListedField>> = entry;
  for (const field of Object.keys(LISTED_FIELDS).filter(isListedField)) {
    if (capabilities[field] !== undefined && listed[field] !== undefined) putField(capabilities, field, listed[field]);
  }
  return capabilities;
};

type Json = Record<string, unknown>;

const declaredCapabilitiesOf = (member: ResolvedModel): Json | undefined => {
  if (member.capabilities === undefined) return undefined;
  if (!('maxConcurrency' in member.capabilities)) return { ...member.capabilities };
  const { maxConcurrency: _maxConcurrency, ...declared } = member.capabilities;
  return declared;
};

const entryOf = (member: ResolvedModel, capabilities: Json | undefined): Json => ({
  id: member.ownName,
  ...(capabilities === undefined ? {} : { capabilities }),
  ...('toolCalling' in member && ADAPTERS[member.adapter].toolCallingSetting ? { toolCalling: member.toolCalling } : {}),
  ...('outputBoundField' in member && member.outputBoundField !== undefined ? { outputBoundField: member.outputBoundField } : {}),
  maxConcurrency: member.maxConcurrency,
  admissionTimeoutMs: member.admissionTimeoutMs,
});

const sharedOf = (member: ResolvedModel): Json => ({ provider: member.provider, billing: member.billing, ...('answers' in member && member.answers !== undefined ? { answers: member.answers } : {}) });

const declaredProgramOf = (models: ResolvedModels, id: string): ModelsOperation | undefined => {
  if (MANAGED_SERVERS.some((server) => server.id === id)) return undefined;
  const description = registeredServer(models.servers, id);
  if (description === undefined) throw new ContextHostError(`the managed server ${id} is not registered in the user settings, so it cannot be copied into a case`);
  return { kind: 'declareServer', id, command: description.binary.defaultPath, args: description.launch.argv, readyPath: description.ready.path };
};

const addOperation = (connection: Json, model: Json): ModelsOperation => ({ kind: 'addModel', choice: { connection: connection as ConnectionDraft, model: model as ModelEntry } });

export const liveSettingsFor = (user: UserModels, models: readonly string[], relay?: PlanRelay): LiveSettings => {
  const { resolved } = user;
  const displays = displayMapOf(resolved.views);
  const displayOf = (canon: string): string => displays.get(canon) ?? canon;
  const operations: ModelsOperation[] = [];
  const credentials: SecretCredential[] = [];
  const credentialEnv = new Map<string, string>();
  const managedTargets: ManagedRecordSource[] = [];
  const endpointProbes: EndpointProbe[] = [];
  const guardModels: string[] = [];
  const declared = new Set<string>();
  const copied = new Set<string>();
  const keyOf = (member: ResolvedModel): Json => {
    if (!('apiKeySecret' in member) || member.apiKeySecret === undefined) return 'apiKeyEnv' in member && member.apiKeyEnv !== undefined ? { apiKeyEnv: member.apiKeyEnv } : {};
    const known = credentialEnv.get(member.provider);
    if (known !== undefined) return { apiKeyEnv: known };
    const envName = `${GENERATED_KEY_PREFIX}${credentials.length}`;
    credentials.push({ envName, secretName: member.apiKeySecret });
    credentialEnv.set(member.provider, envName);
    return { apiKeyEnv: envName };
  };
  const copyMember = (member: ResolvedModel): void => {
    if (copied.has(member.canon)) return;
    copied.add(member.canon);
    if (isConversationTarget(member)) throw new ContextHostError(modelRequestRefusal(displayOf(member.canon), member));
    if ('plan' in member) {
      if (relay === undefined) throw new ContextHostError(`the model ${displayOf(member.canon)} uses a ${member.plan.profile} plan sign-in, which a case home can reach only through the gateway of this home; this command has no relay for it`);
      operations.push(addOperation({ adapter: 'open-responses', socketPath: relay.planRelaySocket, ...sharedOf(member) }, entryOf(member, relayedCapabilitiesOf(displayOf(member.canon), member, relay))));
      return;
    }
    if ('server' in member) {
      managedTargets.push({ model: member.canon, server: member.server, binary: member.binary, upstream: member.model });
      const program = declared.has(member.server) ? undefined : declaredProgramOf(resolved, member.server);
      declared.add(member.server);
      if (program !== undefined) operations.push(program);
      operations.push(addOperation({ adapter: 'managed', server: member.server, binary: member.binary, readyTimeoutMs: member.readyTimeoutMs, ...sharedOf(member) }, entryOf(member, declaredCapabilitiesOf(member))));
      return;
    }
    if (member.outputKind === 'choice' || member.outputKind === 'permission' || member.outputKind === 'memory') {
      const traits = ADAPTERS[member.adapter];
      if ('guardCache' in traits && traits.guardCache && !guardModels.includes(member.model)) guardModels.push(member.model);
      operations.push(
        addOperation(
          { adapter: member.adapter, ...('baseUrl' in member && member.baseUrl !== undefined ? { baseUrl: member.baseUrl } : {}), ...keyOf(member), ...sharedOf(member) },
          {
            id: member.ownName,
            maxConcurrency: member.maxConcurrency,
            admissionTimeoutMs: member.admissionTimeoutMs,
            ...(member.outputKind === 'choice' ? { capabilities: { contextWindow: member.capabilities.contextWindow } } : {}),
          },
        ),
      );
      return;
    }
    const recordKey = probeRecordKeyOf(member.canon, member);
    if (recordKey?.kind === 'endpoint') endpointProbes.push(recordKey.key);
    if (!('baseUrl' in member) && !('socketPath' in member)) return;
    const address = 'socketPath' in member && member.socketPath !== undefined ? { socketPath: member.socketPath } : { baseUrl: member.baseUrl };
    const apiVersion = 'apiVersion' in member ? { apiVersion: member.apiVersion } : {};
    operations.push(addOperation({ adapter: member.adapter, ...address, ...keyOf(member), ...apiVersion, ...sharedOf(member) }, entryOf(member, declaredCapabilitiesOf(member))));
  };
  for (const model of models) for (const member of chainMembersOf(resolved, model)) copyMember(member);
  const roles = roleModelsOf(resolved);
  for (const { canon } of roles) for (const member of chainMembersOf(resolved, canon)) copyMember(member);
  const [start] = models;
  if (start !== undefined) operations.push({ kind: 'setStart', model: start });
  const fallback = resolved.fallback.filter((canon) => copied.has(canon));
  if (fallback.length > 0) operations.push({ kind: 'setFallback', models: fallback });
  for (const { job, canon } of roles) operations.push({ kind: 'setRole', job, model: canon });
  for (const change of resolved.billingChanges) {
    if (change.model === undefined || copied.has(change.model)) operations.push({ kind: 'allowBillingChange', ...change });
  }
  const [first, ...rest] = operations;
  if (first === undefined) throw new ContextHostError('a case home needs at least one model');
  const plan = planModelsEdit({}, [first, ...rest], { kinds: SERVER_KINDS, planProfiles: user.planProfiles });
  if ('refused' in plan) throw new ContextHostError(`the settings of a case home could not be built: ${plan.refused.message}`);
  const written = plan.document['models'];
  if (!isRecord(written)) throw new TypeError('the planned settings of a case home hold no models');
  return {
    operations: [first, ...rest],
    models: written,
    ...(user.sandbox === undefined ? {} : { sandbox: user.sandbox }),
    credentials,
    managedTargets,
    endpointProbes,
    guardModels,
  };
};

const storeItWith = (secretName: string, failure: unknown): string =>
  failure instanceof SecretUnavailableError || failure instanceof SecretEmptyError
    ? `. The benchmark reads it with the same store the gateway uses; store it with momonga secret set ${secretName}`
    : '';

const unreadCredential = (secretName: string, failure: unknown): ContextHostError =>
  new ContextHostError(
    `the key of a model server is the secret ${secretName} in the platform secret store, and it could not be read: ${failure instanceof Error ? failure.message : String(failure)}${storeItWith(secretName, failure)}`,
    { cause: failure },
  );

export const readCredentials = (
  effects: Pick<ContextHostEffects, 'readSecret'>,
  credentials: readonly SecretCredential[],
  signal: AbortSignal,
): Promise<Record<string, string>> =>
  withinCommandLimit(signal, async (limited) => {
    const values: Record<string, string> = {};
    for (const credential of credentials) {
      try {
        values[credential.envName] = await effects.readSecret(credential.secretName, limited);
      } catch (error) {
        if (signal.aborted && error === signal.reason) throw error;
        throw unreadCredential(credential.secretName, commandStoreFailureOf(error));
      }
    }
    return values;
  });

export const OWNER_FILE = '.momonga-eval-owner';

export type EvalOwner = { pid: number; home: string };

export const ownerRecord = (owner: EvalOwner): string => JSON.stringify({ pid: owner.pid, home: owner.home });

export const isLegacyOwnerMarker = (text: string): boolean => /^\d+\s*$/.test(text);

export const parseEvalOwner = (text: string): EvalOwner | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const { pid, home } = parsed as Record<string, unknown>;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || typeof home !== 'string') return undefined;
  return { pid, home };
};

export const ROOT_PREFIX = 'momonga-eval-';

export const unreadableHomesNotice = (count: number): string =>
  `${count} temporary ${count === 1 ? 'entry' : 'entries'} of an earlier run could not be read and ${count === 1 ? 'was' : 'were'} skipped\n`;

export const unownedHomesNotice = (roots: readonly string[]): string =>
  `${escapeTerminalLine(`${roots.length} temporary ${roots.length === 1 ? 'entry' : 'entries'} of an earlier run ${roots.length === 1 ? 'carries' : 'carry'} an old owner marker that names no owner and ${roots.length === 1 ? 'was' : 'were'} left in place: ${roots.join(', ')}`)}\n`;

export type SweepResult = { removed: string[]; unreadable: number; unowned: string[] };

export const sweepStaleHomes = async (effects: ContextHostEffects): Promise<SweepResult> => {
  const removed: string[] = [];
  const unowned: string[] = [];
  let unreadable = 0;
  for (const root of await effects.listRoots()) {
    const owner = await effects.readOwner(root);
    if (owner === 'unreadable') {
      unreadable += 1;
      continue;
    }
    if (owner === 'legacy') {
      unowned.push(root);
      continue;
    }
    if (owner === undefined || owner.home !== effects.ownerHome) continue;
    const claim = await effects.lock.claim(claimPathOf(effects.lock, root, 'sidecar'));
    if (claim.kind === 'held') continue;
    try {
      await effects.terminate(momongaLayout(root, effects.platform, caseEnvironment(effects.env, root, effects.platform)));
      await effects.remove(root);
    } catch (error) {
      claim.lock.release();
      throw error;
    }
    claim.lock.dispose();
    removed.push(root);
  }
  return { removed, unreadable, unowned };
};

export type HomeEffects<Runtime extends ContextRuntime> = Omit<ContextHostEffects, 'connect'> & { connect(paths: MomongaPaths): Runtime };

type CaseRecord = { root: string; paths: MomongaPaths | undefined; runtime: ContextRuntime | undefined; released: boolean };

export type ContextHosts = {
  openCase(entry: ExpandedCase): Promise<ContextCaseHost>;
  dispose(): Promise<void>;
};

const refuseSettingsNotice = (message: string): void => {
  throw new Error(`the settings this case wrote could not be read back: ${message}`);
};

const BENCHMARK_GUIDELINE_REPORT = { source: 'context improve benchmark' } as const;

export type ReflectionBounds = Pick<ReflectionSettle, 'pendingBoundMs' | 'attemptBoundMs' | 'pollMs'>;

export type HomeSpec = { label: string; settings: Record<string, unknown>; files?: Readonly<Record<string, string>>; repository?: boolean };

export type OpenedHome<Runtime extends ContextRuntime = ContextRuntime> = { cwd: string; env: Record<string, string>; runtime: Runtime; api: ContextCaseHost['api']; follow: EventFollow; close(): Promise<void> };

export type Homes<Runtime extends ContextRuntime = ContextRuntime> = {
  open(spec: HomeSpec): Promise<OpenedHome<Runtime>>;
  dispose(): Promise<void>;
};

export type HomesOptions = {
  credentialValues: Readonly<Record<string, string>>;
  reflection: ReflectionBounds;
  managedTargets: readonly ManagedRecordSource[];
  endpointProbes: readonly EndpointProbe[];
  guardModels?: readonly string[];
  guideline?: string;
  interrupt: AbortSignal;
};

export const createHomes = <Runtime extends ContextRuntime = ContextRuntime>(effects: HomeEffects<Runtime>, options: HomesOptions): Homes<Runtime> => {
  const records: CaseRecord[] = [];

  const release = async (record: CaseRecord): Promise<void> => {
    if (record.released) return;
    record.released = true;
    const failures: unknown[] = [];
    const attempt = async (step: () => Promise<void>): Promise<void> => {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    };
    if (record.runtime !== undefined) {
      const { runtime } = record;
      await attempt(() => runtime.close());
    }
    const { paths } = record;
    if (paths !== undefined) await attempt(() => effects.terminate(paths));
    await attempt(() => effects.remove(record.root));
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, `releasing the temporary home ${record.root} failed ${failures.length} times`);
  };

  const prepared = async (spec: HomeSpec, record: CaseRecord): Promise<OpenedHome<Runtime>> => {
    const { root } = record;
    await effects.writeFile(path.join(root, OWNER_FILE), ownerRecord({ pid: effects.ownerPid, home: effects.ownerHome }));
    const paths = momongaLayout(root, effects.platform, caseEnvironment(effects.env, root, effects.platform));
    record.paths = paths;
    await effects.prepare(paths);
    await assertSocketsFit(momongaLayout(await effects.canonical(root), effects.platform, caseEnvironment(effects.env, root, effects.platform)), effects.refuseUnfitSockets);
    await effects.writeFile(paths.settingsFile, `${JSON.stringify(spec.settings, null, 2)}\n`);
    for (const source of options.managedTargets) await effects.copyProbeRecord(source, paths, options.interrupt);
    for (const probe of options.endpointProbes) await effects.copyEndpointProbeRecord(probe, paths);
    for (const modelId of options.guardModels ?? []) await effects.copyGuardCache?.(modelId, paths);
    const workspace = path.join(root, WORKSPACE_DIRECTORY);
    await effects.makeDirectory(workspace);
    for (const [name, content] of Object.entries(spec.files ?? {})) await effects.writeFile(path.join(workspace, name), content);
    if (spec.repository === true) await initRepository(effects, workspace);
    const cwd = await effects.canonical(workspace);
    if (record.released) throw new ContextInterrupted();
    const daemonEnv = { ...caseEnvironment(effects.env, root, effects.platform), ...options.credentialValues };
    await effects.startDaemon(root, paths, daemonEnv);
    if (record.released) {
      await effects.terminate(paths);
      throw new ContextInterrupted();
    }
    const runtime = effects.connect(paths);
    record.runtime = runtime;
    await runtime.setTrust(cwd, 'trusted');
    if (options.guideline !== undefined) await runtime.adoptGuideline({ text: options.guideline, parent: null, report: { ...BENCHMARK_GUIDELINE_REPORT } });
    const env = await effects.sessionEnv(root);
    const follow: EventFollow = {
      clock: { now: () => effects.now(), sleep: (milliseconds, signal) => effects.after(milliseconds, signal ?? options.interrupt) },
      random: () => effects.random(),
      reconnectBoundMs: await daemonReadyBoundMs({ home: root, env: daemonEnv, planProfiles: effects.planProfiles }, refuseSettingsNotice),
      restoreConnection: () => effects.startDaemon(root, paths, daemonEnv),
    };
    return {
      cwd,
      env,
      runtime,
      follow,
      api: goldenRunApi(
        runtime,
        env,
        {
          ...options.reflection,
          now: () => effects.now(),
          wait: (milliseconds) => effects.after(milliseconds, options.interrupt),
          signal: options.interrupt,
        },
        follow,
      ),
      close: () => release(record),
    };
  };

  let disposed = false;

  const open = async (spec: HomeSpec): Promise<OpenedHome<Runtime>> => {
    if (disposed) throw new ContextInterrupted();
    const root = await effects.makeRoot();
    if (disposed) {
      await effects.remove(root);
      throw new ContextInterrupted();
    }
    const record: CaseRecord = { root, paths: undefined, runtime: undefined, released: false };
    records.push(record);
    try {
      return await prepared(spec, record);
    } catch (error) {
      try {
        await release(record);
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], `${spec.label} failed to start and its temporary home was not fully released`);
      }
      throw error;
    }
  };

  const dispose = async (): Promise<void> => {
    disposed = true;
    const failures: unknown[] = [];
    for (const record of records) {
      try {
        await release(record);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, `releasing the temporary homes failed ${failures.length} times`);
  };

  return { open, dispose };
};

export const createContextHosts = (
  effects: ContextHostEffects,
  options: { settings: LiveSettings; credentialValues: Readonly<Record<string, string>>; reflection: ReflectionBounds; policy?: PolicyOverlay; guideline?: string; interrupt: AbortSignal },
): ContextHosts => {
  const { models, sandbox, managedTargets, endpointProbes, guardModels } = options.settings;
  const base = { models, ...(sandbox === undefined ? {} : { sandbox }) };
  const homes = createHomes(effects, {
    credentialValues: options.credentialValues,
    reflection: options.reflection,
    managedTargets,
    endpointProbes,
    guardModels,
    ...(options.guideline === undefined ? {} : { guideline: options.guideline }),
    interrupt: options.interrupt,
  });

  const openCase = async (entry: ExpandedCase): Promise<ContextCaseHost> => {
    const home = await homes.open({
      label: `case ${entry.id}`,
      repository: true,
      settings: caseSettingsFor(base, { compaction: entry.compaction, ...(options.policy === undefined ? {} : { policy: options.policy }) }),
      ...(entry.files === undefined ? {} : { files: entry.files }),
    });
    const { cwd, runtime } = home;
    return {
      cwd,
      api: home.api,
      rules: {
        add: (request) => runtime.addRule(request),
        retire: async (id) => void (await runtime.retireRule(id)),
      },
      seedMemory: async (memory) => void (await runtime.addMemory({ text: memory.text, scope: 'project', project: cwd, paths: memory.paths })),
      applyStep: (step) => effects.applyStep(cwd, step),
      close: home.close,
    };
  };

  return { openCase, dispose: homes.dispose };
};

export class ContextInterrupted extends Error {
  constructor() {
    super('interrupted: the running case was abandoned, its daemon stopped and its temporary home removed');
    this.name = 'ContextInterrupted';
  }
}

export type ContextLiveInput = {
  dataset: ContextDataset;
  seed: number;
  model: string;
  models: UserModels;
  limits: { maxTotalTokens: number; defaultTimeoutMs: number };
  reflection: ReflectionBounds;
  codeDigest: string;
  policy?: PolicyOverlay;
  guideline?: string;
  interrupt: AbortSignal;
  onTranscript?(transcript: Transcript): Promise<void>;
  onUnreadableHomes?(count: number): void;
  onUnownedHomes?(roots: readonly string[]): void;
  planRelaySocket?(): Promise<string>;
};

export const runContextLive = async (effects: ContextHostEffects, input: ContextLiveInput): Promise<Transcript[]> => {
  const { interrupt } = input;
  interrupt.throwIfAborted();
  const relay = needsPlanRelay(input.models, [input.model]) && input.planRelaySocket !== undefined ? await readPlanRelay(await input.planRelaySocket(), interrupt) : undefined;
  const settings = liveSettingsFor(input.models, [input.model], relay);
  const credentialValues = await readCredentials(effects, settings.credentials, interrupt);
  const swept = await sweepStaleHomes(effects);
  if (swept.unreadable > 0) input.onUnreadableHomes?.(swept.unreadable);
  if (swept.unowned.length > 0) input.onUnownedHomes?.(swept.unowned);
  const hosts = createContextHosts(effects, {
    settings,
    credentialValues,
    reflection: input.reflection,
    ...(input.policy === undefined ? {} : { policy: input.policy }),
    ...(input.guideline === undefined ? {} : { guideline: input.guideline }),
    interrupt,
  });
  const bounds = liveBoundsFor(input.dataset, input.limits);
  const interrupted = new Promise<never>((_resolve, reject) => {
    interrupt.addEventListener('abort', () => reject(new ContextInterrupted()), { once: true });
  });
  const running = runContextDataset(expandContextDataset(input.dataset, input.seed), {
    policy: input.policy ?? {},
    codeDigest: input.codeDigest,
    openCase: hosts.openCase,
    model: input.model,
    bounds,
    deadline: (caseId, signal) => {
      const milliseconds = bounds.caseDeadlineMs[caseId];
      if (milliseconds === undefined) throw new ContextHostError(`case ${caseId} has no deadline`);
      return effects.after(milliseconds, signal);
    },
    ...(input.onTranscript === undefined ? {} : { onTranscript: input.onTranscript }),
  });
  let outcome: Awaited<typeof running>;
  try {
    outcome = await Promise.race([running, interrupted]);
  } catch (error) {
    await settle(hosts, error);
    void running.catch(() => undefined);
    throw error;
  }
  await hosts.dispose();
  return outcome.transcripts;
};

const settle = async (hosts: ContextHosts, error: unknown): Promise<void> => {
  try {
    await hosts.dispose();
  } catch (cleanup) {
    throw failedWithCleanup(error, cleanup, 'the benchmark failed and its temporary homes were not fully released');
  }
};
