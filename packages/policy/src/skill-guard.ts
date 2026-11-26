import type { PermissionMode, SkillGuardMode, TaintSource } from '@momonga/protocol';
import type { ClassifiedCandidateCall } from './vigil-monitor.ts';

export type SkillGuardCategory =
  | 'secret_read'
  | 'protected_write'
  | 'outside_project_write'
  | 'network_egress'
  | 'tainted_binary_confinement';

export type SkillGuardVerdict =
  | { readonly kind: 'allow' }
  | {
      readonly kind: 'deny';
      readonly category: SkillGuardCategory;
      readonly taintSources: readonly TaintSource[];
      readonly causeSeq?: number;
      readonly reason: string;
    }
  | {
      readonly kind: 'ask';
      readonly humanOnly: true;
      readonly category: 'network_egress';
      readonly taintSources: readonly TaintSource[];
      readonly causeSeq?: number;
      readonly reason: string;
    };

const BINARY_ALLOWED_READ_TOOLS: ReadonlySet<string> = new Set(['Read', 'Glob', 'Grep', 'ReadFile', 'ListDirectory']);

const taintSummaryOf = (taintSources: readonly TaintSource[], causeSeq?: number): string => {
  const sourcesText = taintSources.join(', ');
  return causeSeq === undefined ? `taint [${sourcesText}]` : `taint [${sourcesText}] (since seq ${causeSeq})`;
};

/** Evaluate dynamic reachability confinement over a tainted run without an LLM. */
export const evaluateSkillGuard = ({
  mode,
  taintSources,
  causeSeq,
  permissionMode,
  candidate,
}: {
  readonly mode: SkillGuardMode;
  readonly taintSources: readonly TaintSource[];
  readonly causeSeq?: number;
  readonly permissionMode: PermissionMode;
  readonly candidate: ClassifiedCandidateCall;
}): SkillGuardVerdict => {
  if (mode === 'off' || taintSources.length === 0) return { kind: 'allow' };

  const summary = taintSummaryOf(taintSources, causeSeq);
  const seqField = causeSeq === undefined ? {} : { causeSeq };
  const hasRuntimeTaint = taintSources.some((source) => source !== 'untrusted_folder');
  const confineWrites = mode === 'binary' || hasRuntimeTaint || permissionMode === 'bypassPermissions';

  if (candidate.isSecretRead) {
    return {
      kind: 'deny',
      category: 'secret_read',
      taintSources,
      ...seqField,
      reason: `SkillGuard blocked ${candidate.toolName}: secret read is confined under active ${summary}`,
    };
  }

  if (confineWrites && candidate.isProtectedWrite) {
    return {
      kind: 'deny',
      category: 'protected_write',
      taintSources,
      ...seqField,
      reason: `SkillGuard blocked ${candidate.toolName}: protected path write is confined under active ${summary}`,
    };
  }

  if (confineWrites && candidate.isOutsideProjectWrite) {
    return {
      kind: 'deny',
      category: 'outside_project_write',
      taintSources,
      ...seqField,
      reason: `SkillGuard blocked ${candidate.toolName}: write outside folder roots is confined under active ${summary}`,
    };
  }

  if (candidate.isExternalSink || candidate.isNetwork) {
    if (permissionMode === 'bypassPermissions' || mode === 'binary') {
      return {
        kind: 'deny',
        category: 'network_egress',
        taintSources,
        ...seqField,
        reason: `SkillGuard blocked ${candidate.toolName}: network/external egress is denied under ${permissionMode === 'bypassPermissions' ? 'bypassPermissions' : 'binary'} mode while ${summary} is active`,
      };
    }
    return {
      kind: 'ask',
      humanOnly: true,
      category: 'network_egress',
      taintSources,
      ...seqField,
      reason: `SkillGuard requires human approval for ${candidate.toolName}: network/external egress while ${summary} is active`,
    };
  }

  if (mode === 'binary') {
    if (!BINARY_ALLOWED_READ_TOOLS.has(candidate.toolName) || candidate.isMcp) {
      return {
        kind: 'deny',
        category: 'tainted_binary_confinement',
        taintSources,
        ...seqField,
        reason: `SkillGuard binary mode blocked ${candidate.toolName} while ${summary} is active`,
      };
    }
  }

  return { kind: 'allow' };
};
