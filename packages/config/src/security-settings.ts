import { canonicalJson } from '@momonga/foundation';
import type {
  ResolvedSecuritySettings,
  SecuritySettings,
  SkillPolicyNetwork,
  SkillPolicyPaths,
  SkillPolicySpec,
  VigilTraceCondition,
} from '@momonga/protocol';

export const DEFAULT_SECURITY_VIGIL = true;

export const DEFAULT_SECURITY_SKILL_GUARD = 'fractional' as const;

export const defaultSecuritySettings = (): ResolvedSecuritySettings => ({
  vigil: DEFAULT_SECURITY_VIGIL,
  skillGuard: DEFAULT_SECURITY_SKILL_GUARD,
});

export const mergeSecuritySettings = (
  base: ResolvedSecuritySettings,
  layer: SecuritySettings | undefined,
): ResolvedSecuritySettings => {
  if (layer === undefined) return base;
  return {
    vigil: layer.vigil ?? base.vigil,
    skillGuard: layer.skillGuard ?? base.skillGuard,
  };
};

const NETWORK_STRICTNESS: Readonly<Record<SkillPolicyNetwork, number>> = {
  deny: 3,
  ask: 2,
  allow: 1,
};

const strictestNetwork = (
  left: SkillPolicyNetwork | undefined,
  right: SkillPolicyNetwork | undefined,
): SkillPolicyNetwork | undefined => {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return NETWORK_STRICTNESS[left] >= NETWORK_STRICTNESS[right] ? left : right;
};

const intersectLists = (
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): string[] | undefined => {
  if (left === undefined && right === undefined) return undefined;
  if (left === undefined) return right === undefined ? undefined : [...right];
  if (right === undefined) return [...left];
  const rightSet = new Set(right);
  return left.filter((item) => rightSet.has(item));
};

const unionStrings = (
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): string[] | undefined => {
  if (left === undefined && right === undefined) return undefined;
  return Array.from(new Set([...(left ?? []), ...(right ?? [])]));
};

export const unionTraceConditions = (
  left: readonly VigilTraceCondition[] | undefined,
  right: readonly VigilTraceCondition[] | undefined,
): VigilTraceCondition[] | undefined => {
  if (left === undefined && right === undefined) return undefined;
  const seen = new Set<string>();
  const combined: VigilTraceCondition[] = [];
  for (const item of [...(left ?? []), ...(right ?? [])]) {
    const key = canonicalJson(item);
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(item);
  }
  return combined;
};

const mergePaths = (
  left: SkillPolicyPaths | undefined,
  right: SkillPolicyPaths | undefined,
): SkillPolicyPaths | undefined => {
  if (left === undefined && right === undefined) return undefined;
  const read = intersectLists(left?.read, right?.read);
  const write = intersectLists(left?.write, right?.write);
  if (read === undefined && write === undefined) return undefined;
  return {
    ...(read === undefined ? {} : { read }),
    ...(write === undefined ? {} : { write }),
  };
};

export const mergeSkillPolicySpec = (
  base: SkillPolicySpec | undefined,
  narrowing: SkillPolicySpec | undefined,
): SkillPolicySpec | undefined => {
  if (base === undefined) return narrowing;
  if (narrowing === undefined) return base;
  const tools = intersectLists(base.tools, narrowing.tools);
  const deny = unionStrings(base.deny, narrowing.deny);
  const paths = mergePaths(base.paths, narrowing.paths);
  const network = strictestNetwork(base.network, narrowing.network);
  const trace = unionTraceConditions(base.trace, narrowing.trace);
  return {
    ...(tools === undefined ? {} : { tools }),
    ...(deny === undefined ? {} : { deny }),
    ...(paths === undefined ? {} : { paths }),
    ...(network === undefined ? {} : { network }),
    ...(trace === undefined ? {} : { trace }),
  };
};

export const mergeSkillPolicies = (
  base: Record<string, SkillPolicySpec>,
  layer: Readonly<Record<string, SkillPolicySpec>> | undefined,
): Record<string, SkillPolicySpec> => {
  if (layer === undefined) return base;
  const merged: Record<string, SkillPolicySpec> = { ...base };
  for (const [name, policy] of Object.entries(layer)) {
    const next = mergeSkillPolicySpec(merged[name], policy);
    if (next !== undefined) merged[name] = next;
  }
  return merged;
};
