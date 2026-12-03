import { DEFAULT_FORGET_AFTER_DAYS, DEFAULT_VERIFICATION_MANIFESTS, defaultContextSettings, defaultToolsSettings, parseRule } from '@momonga/config';
import type { PermissionRule, ResolvedContextSettings, ResolvedMemorySettings, ResolvedToolsSettings, ResolvedVerificationSettings } from '@momonga/config';
import { DEFAULT_SANDBOX_NETWORK } from '@momonga/foundation';
import type { HooksSettings } from '@momonga/protocol';
import type { AgentTarget, SettingsPort } from '@momonga/runtime';
import type { Session } from '@momonga/store';

const CHECK_COMMANDS = ['npm test'];

export const TOKEN_SETTINGS_OFF: ResolvedContextSettings = {
  adaptiveBudget: false,
  autoCompact: true,
  compactAt: defaultContextSettings().compactAt,
  cachePrefix: false,
  outputFormatters: [],
  loopGuidance: false,
  observedCapacity: false,
  unboundedOutputReserve: false,
};

export type FakeSettings = SettingsPort & {
  stored: { effect: 'allow' | 'deny'; rule: string }[];
  appended: { sessionId: string; effect: 'allow' | 'deny'; rule: string }[];
  extraRules: { effect: 'allow' | 'deny' | 'ask'; rule: string }[];
  ruleReads: number;
  rulesHook: ((read: number) => Promise<void>) | undefined;
  trustedValue: boolean;
  hooksValue: HooksSettings;
  verificationValue: ResolvedVerificationSettings;
  memoryValue: ResolvedMemorySettings;
  contextValue: ResolvedContextSettings;
  context: (session: Session) => Promise<ResolvedContextSettings>;
  toolsValue: ResolvedToolsSettings;
  classifierModel: string | undefined;
  reasoningNoticesValue: ReadonlyMap<string, string>;
  agentTargets: Map<string, AgentTarget>;
  reasoningNoticesHook: ((read: number) => Promise<void>) | undefined;
  reasoningNoticeReads: number;
};

export const createFakeSettings = (layout: { home: string; project: string }): FakeSettings => {
  const parse = (effect: 'allow' | 'deny' | 'ask', text: string, session: Pick<Session, 'cwd'>): PermissionRule =>
    parseRule(text, { effect, origin: 'local', source: 'settings.local.json', settingsRoot: layout.project, home: layout.home, cwd: session.cwd });
  const settings: FakeSettings = {
    stored: [],
    appended: [],
    extraRules: [],
    ruleReads: 0,
    rulesHook: undefined,
    trustedValue: true,
    hooksValue: {},
    verificationValue: { commands: [...CHECK_COMMANDS], manifests: [...DEFAULT_VERIFICATION_MANIFESTS], conditions: [], required: false },
    memoryValue: { reflection: { enabled: false }, forgetAfterDays: DEFAULT_FORGET_AFTER_DAYS, repositoryFacts: false, autoReview: false },
    contextValue: defaultContextSettings(),
    toolsValue: defaultToolsSettings(),
    classifierModel: undefined,
    reasoningNoticesValue: new Map(),
    agentTargets: new Map(),
    reasoningNoticesHook: undefined,
    reasoningNoticeReads: 0,
    hooks: async () => settings.hooksValue,
    verification: async () => settings.verificationValue,
    memory: async () => settings.memoryValue,
    context: async () => settings.contextValue,
    tools: async () => settings.toolsValue,
    sandboxNetwork: async (session) => session.sandboxNetwork ?? DEFAULT_SANDBOX_NETWORK,
    autoModeClassifier: () => settings.classifierModel,
    agentTarget: async (model) => settings.agentTargets.get(model),
    modelReasoningNotices: async () => {
      settings.reasoningNoticeReads += 1;
      await settings.reasoningNoticesHook?.(settings.reasoningNoticeReads);
      return settings.reasoningNoticesValue;
    },
    rules: async (session) => {
      settings.ruleReads += 1;
      await settings.rulesHook?.(settings.ruleReads);
      return [...settings.extraRules, ...settings.stored].map((entry) => parse(entry.effect, entry.rule, session));
    },
    appendRule: async (session, entry) => {
      settings.appended.push({ sessionId: session.id, effect: entry.effect, rule: entry.rule });
      if (!settings.stored.some((existing) => existing.effect === entry.effect && existing.rule === entry.rule)) {
        settings.stored.push({ effect: entry.effect, rule: entry.rule });
      }
    },
    trusted: async () => settings.trustedValue,
    approvedProjectAgents: async () => ({ has: () => true }),
  };
  return settings;
};
