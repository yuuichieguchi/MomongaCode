import type { RuleEnforcement } from '@momonga/foundation';
import type { Session } from '@momonga/store';
import { permissionRulesFor } from '../governance/rules.ts';
import type { PermissionRuleSources } from '../governance/rules.ts';
import type { ToolEnv, ToolPolicy, ToolRuntimePort } from '../ports.ts';

export type HookCommandPolicySources = PermissionRuleSources & { tools: Pick<ToolRuntimePort, 'policyFor'> };

export type HookCommandPolicyInput = { env: ToolEnv; readableDirectories: readonly string[]; ruleEnforcement: RuleEnforcement; signal: AbortSignal };

export const hookCommandPolicyFor = async (sources: HookCommandPolicySources, session: Session, input: HookCommandPolicyInput): Promise<ToolPolicy> =>
  sources.tools.policyFor(session, { ...input, rules: await permissionRulesFor(sources, session, input.signal), discoverGitConfig: true });

