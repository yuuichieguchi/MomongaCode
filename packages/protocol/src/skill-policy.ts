export const SKILL_GUARD_MODES = ['fractional', 'binary', 'off'] as const;

export type SkillGuardMode = (typeof SKILL_GUARD_MODES)[number];

export const VIGIL_CONDITION_KINDS = ['forbid_flow', 'never_after', 'require_before'] as const;

export type VigilConditionKind = (typeof VIGIL_CONDITION_KINDS)[number];

export const SKILL_POLICY_NETWORK_MODES = ['deny', 'allow', 'ask'] as const;

export type SkillPolicyNetwork = (typeof SKILL_POLICY_NETWORK_MODES)[number];

export type VigilForbidFlowCondition = {
  readonly kind: 'forbid_flow';
  readonly from: string;
  readonly to: string;
  readonly id?: string;
  readonly reason?: string;
};

export type VigilNeverAfterCondition = {
  readonly kind: 'never_after';
  readonly trigger: string;
  readonly forbid: string;
  readonly id?: string;
  readonly reason?: string;
};

export type VigilRequireBeforeCondition = {
  readonly kind: 'require_before';
  readonly action: string;
  readonly required: string;
  readonly id?: string;
  readonly reason?: string;
};

export type VigilTraceCondition =
  | VigilForbidFlowCondition
  | VigilNeverAfterCondition
  | VigilRequireBeforeCondition;

export type SkillPolicyPaths = {
  readonly read?: readonly string[];
  readonly write?: readonly string[];
};

export type SkillPolicySpec = {
  readonly tools?: readonly string[];
  readonly deny?: readonly string[];
  readonly paths?: SkillPolicyPaths;
  readonly network?: SkillPolicyNetwork;
  readonly trace?: readonly VigilTraceCondition[];
};

export type SecuritySettings = {
  vigil?: boolean;
  skillGuard?: SkillGuardMode;
};

export type ResolvedSecuritySettings = {
  vigil: boolean;
  skillGuard: SkillGuardMode;
};

export const VIGIL_VIOLATION_CODE = 'vigil_violation';

export const SKILL_GUARD_CONFINED_CODE = 'skill_guard_confined';

export type SkillInspectEntry = {
  name: string;
  description: string;
  scope: 'user' | 'project';
  location: string;
  hasPolicy: boolean;
  policy?: SkillPolicySpec;
  settingsPolicy?: SkillPolicySpec;
  warnings: string[];
  policyError?: string;
  narrowingNotes: string[];
};

export type SkillsInspectResponse = {
  project: string;
  security: ResolvedSecuritySettings;
  tracePolicies: VigilTraceCondition[];
  skills: SkillInspectEntry[];
};

export type RunSkillSourceStep = {
  seq: number;
  tool: string;
  summary: string;
  status: 'completed' | 'failed';
  readPaths: string[];
  writePaths: string[];
  usesNetwork: boolean;
};

export type RunSkillSourceCheck = {
  command: string;
  exitCode?: number;
  outcome: string;
};

export type RunSkillSourceResponse = {
  runId: string;
  userPrompt: string;
  ledgerStatus: 'valid' | 'unsealed' | 'legacy' | 'tampered' | 'key_missing';
  ledgerFindingsCount: number;
  tainted: boolean;
  taintReasons: string[];
  steps: RunSkillSourceStep[];
  verifiedChecks: RunSkillSourceCheck[];
};

export const SKILL_EVOLVE_PROPERTY_STATUSES = ['proved', 'noted', 'refuted', 'unknown'] as const;

export type SkillEvolvePropertyStatus = {
  id: string;
  status: (typeof SKILL_EVOLVE_PROPERTY_STATUSES)[number];
};

export type SkillEvolveRequest = {
  project: string;
  name: string;
  description?: string;
};

export type SkillEvolveResponse =
  | {
      ok: true;
      runId: string;
      name: string;
      description: string;
      policy: SkillPolicySpec;
      policySha256: string;
      markdown: string;
      ledgerStatus: 'valid' | 'unsealed' | 'legacy' | 'tampered' | 'key_missing';
      verifiedChecksCount: number;
      z3: SkillEvolvePropertyStatus[];
      warnings: string[];
    }
  | {
      ok: false;
      stage: 'distill' | 'z3';
      runId: string;
      name: string;
      reasons?: string[];
      findings?: string[];
      z3?: SkillEvolvePropertyStatus[];
    };
