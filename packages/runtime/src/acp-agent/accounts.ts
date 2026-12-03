import type { AcpAgentPlanProfile } from '@momonga/config';
import { profileRowPinnedBy } from '@momonga/protocol';
import type { AgentAccountView, AgentChecking, AgentProfileView, PlanAgentAccountsResponse, PlanAgentModel, PlanTargetRef } from '@momonga/protocol';
import type { AgentCheck, AgentChecks } from './check.ts';

export type AgentAccountsDeps = {
  readonly profiles: readonly AcpAgentPlanProfile[];
  readonly checks: AgentChecks;
  planTargets(signal: AbortSignal): Promise<readonly PlanTargetRef[]>;
};

const profileViewOf = (profile: AcpAgentPlanProfile, targets: readonly PlanTargetRef[]): AgentProfileView => ({ id: profile.id, kind: 'acpAgent', connected: targets.some((target) => target.profile === profile.id), loginLabel: profile.loginLabel, messages: profile.messages });

const stateOf = (profile: AcpAgentPlanProfile, checked: AgentCheck): { state: 'active'; models: readonly PlanAgentModel[]; reported: readonly unknown[] } | { state: 'needs_sign_in'; cause: string } => {
  switch (checked.state) {
    case 'signedIn':
      return { state: 'active', models: checked.models, reported: checked.reported };
    case 'missing':
      return { state: 'needs_sign_in', cause: profile.acpAgent.installText };
    case 'signedOut':
      return { state: 'needs_sign_in', cause: profile.acpAgent.signInText };
    case 'failed':
      return { state: 'needs_sign_in', cause: checked.message };
  }
};

const checkedBy = (checking: AgentChecking, profile: AcpAgentPlanProfile): boolean => checking.kind === 'all' || (checking.kind === 'profile' && checking.profile === profile.id);

export const agentAccountsOf =
  (deps: AgentAccountsDeps) =>
  async (checking: AgentChecking, signal: AbortSignal): Promise<PlanAgentAccountsResponse> => {
    const checked = deps.profiles.filter((profile) => checkedBy(checking, profile));
    const [targets, results] = await Promise.all([deps.planTargets(signal), Promise.all(checked.map(async (profile) => ({ profile, result: await deps.checks.check(profile.id, profile.acpAgent, signal) })))]);
    return {
      profiles: deps.profiles.map((profile) => profileViewOf(profile, targets)),
      accounts: results.map(({ profile, result }): AgentAccountView => ({ profile: profile.id, label: profile.id, active: true, pinnedBy: profileRowPinnedBy(targets, profile.id), ...stateOf(profile, result) })),
    };
  };
