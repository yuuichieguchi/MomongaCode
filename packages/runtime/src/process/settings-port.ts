import { agentPlanProfilesOf, planProfileOf } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import path from 'node:path';
import { INHERITED_CLASSIFIER, appendPermissionRule, approveProjectItems, autoFitKeyOf, readClassifierProbeKeys, ConfigError, settingsWriterPorts, systemFileLockPorts, credentialNamesOf, loadSettings, stripCredentialEnv } from '@momonga/config';
import type { AutoFitKey, CredentialRules, FlagApproval, KeptLayers, LoadSettingsResult, ResolvedSettings, SettingsUse, TrustOracle, UserLayer, UserSettingsCache } from '@momonga/config';
import { TOOL_ENVIRONMENT_MARKER_ENV, createBinaryHashCache, createHeldHostReadings, createHostExec, hostPaths, settledOrAborted } from '@momonga/foundation';
import type { RuntimeStore, Session } from '@momonga/store';
import type { SettingsPort, ToolEnv } from '../ports.ts';
import type { SessionCreateSettings } from '../service/app.ts';
import { AUTO_CLASSIFIER_CODE, CLASSIFIER_CHOICE_QUESTIONS } from '../worker/auto-classifier.ts';
import type { KernelLockMechanism, SandboxNetworkSetting } from '@momonga/foundation';

const credentialRulesOf = ({ env, keep, valuePatterns }: ResolvedSettings['credentials']): CredentialRules => ({ env, keep, valuePatterns });

const hasCredentialRules = (rules: CredentialRules): boolean => Object.values(rules).some((list: readonly string[]) => list.length > 0);

export type UserSnapshot = { settings: ResolvedSettings; user: UserLayer };

export type SettingsCompositionOptions = {
  planProfiles: PlanProfiles;
  home: string;
  platform: NodeJS.Platform;
  cache: UserSettingsCache;
  store: Pick<RuntimeStore, 'trust'>;
  lock: KernelLockMechanism;
};

export type SettingsComposition = {
  planProfiles: PlanProfiles;
  settings: SettingsPort;
  sessionCreateSettings(cwd: string, signal: AbortSignal): Promise<SessionCreateSettings>;
  sessionReadSettings(cwd: string, signal: AbortSignal): Promise<SessionCreateSettings>;
  autoModeKey(model: string, signal: AbortSignal): Promise<AutoFitKey | undefined>;
  keptLayers(use: SettingsUse): KeptLayers;
  recordFlagApprovals(projectDir: string, approved: readonly FlagApproval[], signal: AbortSignal): Promise<void>;
  envFor(session: Pick<Session, 'env' | 'cwd'>, signal: AbortSignal): Promise<ToolEnv>;
  referenceEnvFor(session: Pick<Session, 'env' | 'cwd'>, snapshot: UserSnapshot, signal: AbortSignal): Promise<ToolEnv>;
  sandboxNetwork(session: Pick<Session, 'cwd' | 'sandboxNetwork'>, signal: AbortSignal): Promise<SandboxNetworkSetting>;
  takeUserSnapshot(): UserSnapshot;
  userSnapshot(signal: AbortSignal): Promise<UserSnapshot>;
  admitUserSnapshot(signal: AbortSignal): Promise<UserSnapshot>;
  loadSessionSettings(cwd: string, snapshot: UserSnapshot, signal: AbortSignal): Promise<LoadSettingsResult>;
  trustOracle: TrustOracle;
  admitted<T>(admit: () => Promise<T> | T): Promise<T>;
};

export const createSettingsComposition = ({ home, platform, cache, store, lock, planProfiles }: SettingsCompositionOptions): SettingsComposition => {
  if (!path.isAbsolute(home)) throw new TypeError(`home must be an absolute path, got ${home}`);

  const agentPlanProfilesById = Object.fromEntries(agentPlanProfilesOf(planProfiles).map((profile) => [profile.id, profile]));

  const trustOracle: TrustOracle = { isTrusted: async (dir, signal) => (await store.trust.decisionAsked(dir, signal)).decision === 'trusted' };

  const classifierKeyPorts = { exec: createHostExec(), hashes: createBinaryHashCache(), host: createHeldHostReadings(), platform };

  const autoFitKeyFor = async (resolved: ResolvedSettings, classifier: string, signal: AbortSignal): Promise<AutoFitKey | undefined> => {
    if (!resolved.models.chains.has(classifier)) return undefined;
    const probeKeys = await readClassifierProbeKeys(resolved.models, classifier, { ...classifierKeyPorts, signal });
    const result = autoFitKeyOf(resolved.models, classifier, { ...AUTO_CLASSIFIER_CODE, choiceQuestions: CLASSIFIER_CHOICE_QUESTIONS }, probeKeys);
    return result.kind === 'known' ? result.key : undefined;
  };

  const refusalOf = (error: ConfigError): ConfigError =>
    new ConfigError(`${error.message}; new runs are refused until the file is fixed, running runs continue`, { cause: error });

  const admitted = async <T>(admit: () => Promise<T> | T): Promise<T> => {
    try {
      return await admit();
    } catch (error) {
      if (error instanceof ConfigError) throw refusalOf(error);
      throw error;
    }
  };

  const takeUserSnapshot = (): UserSnapshot => cache.read();

  const userSnapshot = (signal: AbortSignal): Promise<UserSnapshot> => cache.loadOrKeep(signal);

  const admitUserSnapshot = async (signal: AbortSignal): Promise<UserSnapshot> => {
    const snapshot = await cache.load(signal);
    if ('error' in snapshot) throw refusalOf(snapshot.error);
    return { settings: snapshot.settings, user: snapshot.user };
  };

  const keptLayers = (use: SettingsUse): KeptLayers => ({ store: cache.kept, use });

  const settingsFor = (cwd: string, snapshot: UserSnapshot, use: SettingsUse, signal: AbortSignal, sandboxNetwork: SandboxNetworkSetting | null = null): Promise<LoadSettingsResult> =>
    loadSettings({ planProfiles, env: process.env, home, projectDir: cwd, cli: sandboxNetwork === null ? {} : { sandboxNetwork }, trust: trustOracle, signal, user: snapshot.user, kept: keptLayers(use) });

  const loadSessionSettings = (cwd: string, snapshot: UserSnapshot, signal: AbortSignal): Promise<LoadSettingsResult> => settledOrAborted(settingsFor(cwd, snapshot, 'read', signal), signal);

  const currentSessionSettings = async (cwd: string, signal: AbortSignal): Promise<LoadSettingsResult> => loadSessionSettings(cwd, await settledOrAborted(userSnapshot(signal), signal), signal);

  const sessionSandboxNetwork = async (session: Pick<Session, 'cwd' | 'sandboxNetwork'>, signal: AbortSignal): Promise<SandboxNetworkSetting> => {
    const loaded = await settledOrAborted(settingsFor(session.cwd, takeUserSnapshot(), 'read', signal, session.sandboxNetwork), signal);
    return loaded.settings.sandboxNetwork;
  };

  const sessionSettingsFrom = (snapshot: UserSnapshot, loaded: LoadSettingsResult): SessionCreateSettings => {
    const { permissions } = loaded.settings;
    const origin = permissions.defaultModeOrigin;
    const { classifier } = snapshot.settings.models;
    return {
      ...(permissions.defaultMode === undefined ? {} : { defaultMode: permissions.defaultMode }),
      ...(origin === undefined || origin === 'cli' ? {} : { defaultModeOrigin: origin }),
      additionalDirectories: permissions.additionalDirectories,
      credentialEnvNames: credentialNamesOf(snapshot.settings),
      ...(hasCredentialRules(credentialRulesOf(snapshot.settings.credentials)) ? { credentials: credentialRulesOf(snapshot.settings.credentials) } : {}),
      ...(classifier === undefined ? {} : { autoModeClassifier: classifier }),
    };
  };

  const sessionCreateSettings = async (cwd: string, signal: AbortSignal): Promise<SessionCreateSettings> => {
    const snapshot = await admitUserSnapshot(signal);
    return sessionSettingsFrom(snapshot, await admitted(() => settingsFor(cwd, snapshot, 'admit', signal)));
  };

  const sessionReadSettings = async (cwd: string, signal: AbortSignal): Promise<SessionCreateSettings> => {
    const snapshot = await userSnapshot(signal);
    return sessionSettingsFrom(snapshot, await settingsFor(cwd, snapshot, 'read', signal));
  };

  const autoModeKey = async (model: string, signal: AbortSignal): Promise<AutoFitKey | undefined> => autoFitKeyFor((await userSnapshot(signal)).settings, model, signal);

  const sessionEnvOf = async (session: Pick<Session, 'env' | 'cwd'>, snapshot: UserSnapshot, signal: AbortSignal): Promise<Record<string, string>> => {
    const { settings: sessionSettings } = await loadSessionSettings(session.cwd, snapshot, signal);
    return { ...session.env, ...sessionSettings.env };
  };

  const referenceEnvFor = async (session: Pick<Session, 'env' | 'cwd'>, snapshot: UserSnapshot, signal: AbortSignal): Promise<ToolEnv> => Object.freeze(await sessionEnvOf(session, snapshot, signal));

  const envFor = async (session: Pick<Session, 'env' | 'cwd'>, signal: AbortSignal): Promise<ToolEnv> => {
    const snapshot = await settledOrAborted(userSnapshot(signal), signal);
    const { settings: userSettings } = snapshot;
    const stripped = stripCredentialEnv(await sessionEnvOf(session, snapshot, signal), credentialNamesOf(userSettings), userSettings.credentials).env;
    return Object.freeze({ ...stripped, [TOOL_ENVIRONMENT_MARKER_ENV]: '1' });
  };

  const settings: SettingsPort = {
    rules: async (session, signal) => (await currentSessionSettings(session.cwd, signal)).rules,
    sandboxNetwork: sessionSandboxNetwork,
    hooks: async (session, signal) => (await currentSessionSettings(session.cwd, signal)).settings.hooks,
    verification: async (session, signal) => (await currentSessionSettings(session.cwd, signal)).settings.verification,
    memory: async (target, signal) => (await currentSessionSettings(target.cwd, signal)).settings.memory,
    context: async (session, signal) => (await currentSessionSettings(session.cwd, signal)).settings.context,
    tools: async (session, signal) => (await currentSessionSettings(session.cwd, signal)).settings.tools,
    output: async (session, signal) => (await currentSessionSettings(session.cwd, signal)).settings.output,
    security: async (session, signal) => {
      const { settings: resolved } = await currentSessionSettings(session.cwd, signal);
      return {
        security: resolved.security,
        skillPolicies: resolved.skillPolicies,
        tracePolicies: resolved.tracePolicies,
      };
    },
    autoModeClassifier: () => {
      const written = takeUserSnapshot().settings.autoMode?.classifier;
      return written === INHERITED_CLASSIFIER ? undefined : written;
    },
    agentTarget: async (canon, signal) => {
      const { models } = (await userSnapshot(signal)).settings;
      const target = models.models.get(canon);
      if (target === undefined || target.adapter !== 'acp-agent') return undefined;
      const effort = models.efforts.get(canon);
      const mode = models.modes.get(canon);
      return {
        profile: target.plan.profile,
        model: target.model,
        program: planProfileOf(agentPlanProfilesById, target.plan.profile).acpAgent,
        ...(effort === undefined ? {} : { effort }),
        ...(mode === undefined ? {} : { mode }),
      };
    },
    modelReasoningNotices: async (signal) =>
      new Map([...(await userSnapshot(signal)).settings.models.models].flatMap(([canon, model]) => (model.reasoningNotice === undefined ? [] : [[canon, model.reasoningNotice] as const]))),
    appendRule: (session, { effect, rule }, signal) => appendPermissionRule({ lock, ports: systemFileLockPorts, home, projectDir: session.cwd, rule, effect, signal }),
    trusted: async (session, signal) => (await settledOrAborted(store.trust.decisionAsked(session.cwd, signal), signal)).decision === 'trusted',
    approvedProjectAgents: async (session, signal) => {
      const { settings: userSettings } = await userSnapshot(signal);
      const folder = await hostPaths(signal).canonicalPath(session.cwd);
      return new Set((userSettings.projectApprovals?.[folder]?.agents ?? []).map((approval) => approval.digest));
    },
  };

  const recordFlagApprovals = (projectDir: string, approved: readonly FlagApproval[], signal: AbortSignal): Promise<void> =>
    approveProjectItems(home, projectDir, approved.map((item) => ({ kind: 'mcp', name: item.name, config: item.config, digest: item.digest })), settingsWriterPorts(home, { lock, ports: systemFileLockPorts, signal }));

  return { planProfiles, settings, sessionCreateSettings, sessionReadSettings, autoModeKey, keptLayers, recordFlagApprovals, envFor, referenceEnvFor, takeUserSnapshot, userSnapshot, admitUserSnapshot, loadSessionSettings, sandboxNetwork: sessionSandboxNetwork, trustOracle, admitted };
};
