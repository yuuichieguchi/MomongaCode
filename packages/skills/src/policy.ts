import { isRecord } from '@momonga/foundation';
import {
  SKILL_POLICY_NETWORK_MODES,
  type SkillPolicyNetwork,
  type SkillPolicyPaths,
  type SkillPolicySpec,
  type VigilTraceCondition,
} from '@momonga/protocol';

export type SkillPolicyParseResult =
  | { kind: 'absent' }
  | { kind: 'valid'; policy: SkillPolicySpec; warnings: string[] }
  | { kind: 'invalid'; reason: string };

const ALLOWED_TOP_KEYS = new Set(['tools', 'deny', 'paths', 'network', 'trace']);
const ALLOWED_PATH_KEYS = new Set(['read', 'write']);
const ALLOWED_FORBID_FLOW_KEYS = new Set(['kind', 'from', 'to', 'id', 'reason']);
const ALLOWED_NEVER_AFTER_KEYS = new Set(['kind', 'trigger', 'forbid', 'id', 'reason']);
const ALLOWED_REQUIRE_BEFORE_KEYS = new Set(['kind', 'action', 'required', 'id', 'reason']);

const isNetworkMode = (value: unknown): value is SkillPolicyNetwork =>
  typeof value === 'string' && (SKILL_POLICY_NETWORK_MODES as readonly string[]).includes(value);

const parseNonEmptyStringArray = (value: unknown, field: string): { ok: true; items: string[] } | { ok: false; reason: string } => {
  if (!Array.isArray(value)) return { ok: false, reason: `${field} must be a list of strings` };
  const items: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== 'string' || item.trim() === '') {
      return { ok: false, reason: `${field}[${index}] must be a non-empty string` };
    }
    items.push(item.trim());
  }
  return { ok: true, items };
};

const checkNoUnknownKeys = (record: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): string | undefined => {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) return `unknown key ${JSON.stringify(key)} in ${label}`;
  }
  return undefined;
};

const optionalStringField = (record: Record<string, unknown>, key: string, label: string): { ok: true; value?: string } | { ok: false; reason: string } => {
  const raw = record[key];
  if (raw === undefined) return { ok: true };
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, reason: `${label}.${key} must be a non-empty string` };
  }
  return { ok: true, value: raw.trim() };
};

const requiredStringField = (record: Record<string, unknown>, key: string, label: string): { ok: true; value: string } | { ok: false; reason: string } => {
  const raw = record[key];
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, reason: `${label}.${key} must be a non-empty string` };
  }
  return { ok: true, value: raw.trim() };
};

const parseTraceCondition = (raw: unknown, index: number): { ok: true; condition: VigilTraceCondition } | { ok: false; reason: string } => {
  const label = `policy.trace[${index}]`;
  if (!isRecord(raw)) return { ok: false, reason: `${label} must be an object` };
  const kind = raw['kind'];
  const idField = optionalStringField(raw, 'id', label);
  if (!idField.ok) return idField;
  const reasonField = optionalStringField(raw, 'reason', label);
  if (!reasonField.ok) return reasonField;
  const meta = {
    ...(idField.value === undefined ? {} : { id: idField.value }),
    ...(reasonField.value === undefined ? {} : { reason: reasonField.value }),
  };

  if (kind === 'forbid_flow') {
    const unknown = checkNoUnknownKeys(raw, ALLOWED_FORBID_FLOW_KEYS, label);
    if (unknown !== undefined) return { ok: false, reason: unknown };
    const from = requiredStringField(raw, 'from', label);
    if (!from.ok) return from;
    const to = requiredStringField(raw, 'to', label);
    if (!to.ok) return to;
    return { ok: true, condition: { kind: 'forbid_flow', from: from.value, to: to.value, ...meta } };
  }

  if (kind === 'never_after') {
    const unknown = checkNoUnknownKeys(raw, ALLOWED_NEVER_AFTER_KEYS, label);
    if (unknown !== undefined) return { ok: false, reason: unknown };
    const trigger = requiredStringField(raw, 'trigger', label);
    if (!trigger.ok) return trigger;
    const forbid = requiredStringField(raw, 'forbid', label);
    if (!forbid.ok) return forbid;
    return { ok: true, condition: { kind: 'never_after', trigger: trigger.value, forbid: forbid.value, ...meta } };
  }

  if (kind === 'require_before') {
    const unknown = checkNoUnknownKeys(raw, ALLOWED_REQUIRE_BEFORE_KEYS, label);
    if (unknown !== undefined) return { ok: false, reason: unknown };
    const action = requiredStringField(raw, 'action', label);
    if (!action.ok) return action;
    const required = requiredStringField(raw, 'required', label);
    if (!required.ok) return required;
    return { ok: true, condition: { kind: 'require_before', action: action.value, required: required.value, ...meta } };
  }

  return { ok: false, reason: `${label}.kind must be one of forbid_flow, never_after, require_before` };
};

export const parseSkillPolicy = (raw: unknown): SkillPolicyParseResult => {
  if (raw === undefined) return { kind: 'absent' };
  if (!isRecord(raw)) return { kind: 'invalid', reason: 'policy must be a YAML mapping' };
  if ('allow' in raw) {
    return { kind: 'invalid', reason: 'policy cannot declare allow; skill contracts can only narrow permissions, never grant allow' };
  }
  const unknown = checkNoUnknownKeys(raw, ALLOWED_TOP_KEYS, 'policy');
  if (unknown !== undefined) return { kind: 'invalid', reason: unknown };

  const warnings: string[] = [];
  let tools: string[] | undefined;
  if (raw['tools'] !== undefined) {
    const parsed = parseNonEmptyStringArray(raw['tools'], 'policy.tools');
    if (!parsed.ok) return { kind: 'invalid', reason: parsed.reason };
    tools = parsed.items;
    if (tools.length === 0) warnings.push('policy.tools is empty, so all tool calls are denied while this skill is active');
  }

  let deny: string[] | undefined;
  if (raw['deny'] !== undefined) {
    const parsed = parseNonEmptyStringArray(raw['deny'], 'policy.deny');
    if (!parsed.ok) return { kind: 'invalid', reason: parsed.reason };
    deny = parsed.items;
  }

  let paths: SkillPolicyPaths | undefined;
  if (raw['paths'] !== undefined) {
    if (!isRecord(raw['paths'])) return { kind: 'invalid', reason: 'policy.paths must be a YAML mapping' };
    const unknownPaths = checkNoUnknownKeys(raw['paths'], ALLOWED_PATH_KEYS, 'policy.paths');
    if (unknownPaths !== undefined) return { kind: 'invalid', reason: unknownPaths };
    let read: string[] | undefined;
    let write: string[] | undefined;
    if (raw['paths']['read'] !== undefined) {
      const parsed = parseNonEmptyStringArray(raw['paths']['read'], 'policy.paths.read');
      if (!parsed.ok) return { kind: 'invalid', reason: parsed.reason };
      read = parsed.items;
    }
    if (raw['paths']['write'] !== undefined) {
      const parsed = parseNonEmptyStringArray(raw['paths']['write'], 'policy.paths.write');
      if (!parsed.ok) return { kind: 'invalid', reason: parsed.reason };
      write = parsed.items;
    }
    paths = {
      ...(read === undefined ? {} : { read }),
      ...(write === undefined ? {} : { write }),
    };
  }

  let network: SkillPolicyNetwork | undefined;
  if (raw['network'] !== undefined) {
    if (!isNetworkMode(raw['network'])) {
      return { kind: 'invalid', reason: `policy.network must be one of ${SKILL_POLICY_NETWORK_MODES.join(', ')}` };
    }
    network = raw['network'];
    if (network === 'allow') {
      warnings.push('policy.network "allow" cannot loosen user or governance network denials (narrowing only)');
    }
  }

  let trace: VigilTraceCondition[] | undefined;
  if (raw['trace'] !== undefined) {
    if (!Array.isArray(raw['trace'])) return { kind: 'invalid', reason: 'policy.trace must be a list of trace conditions' };
    trace = [];
    for (let index = 0; index < raw['trace'].length; index += 1) {
      const parsed = parseTraceCondition(raw['trace'][index], index);
      if (!parsed.ok) return { kind: 'invalid', reason: parsed.reason };
      trace.push(parsed.condition);
    }
  }

  return {
    kind: 'valid',
    policy: {
      ...(tools === undefined ? {} : { tools }),
      ...(deny === undefined ? {} : { deny }),
      ...(paths === undefined ? {} : { paths }),
      ...(network === undefined ? {} : { network }),
      ...(trace === undefined ? {} : { trace }),
    },
    warnings,
  };
};

export const narrowingNotesOf = (
  policy: SkillPolicySpec | undefined,
  denyRules: readonly { readonly text: string; readonly tool: string }[],
): string[] => {
  if (policy === undefined) return [];
  const notes: string[] = [];
  if (policy.network === 'allow') {
    notes.push('policy.network is set to "allow", which obeys user/governance rules and cannot loosen denials (narrowing only: user/governance deny takes precedence)');
  }
  const denyByTool = new Map<string, string[]>();
  for (const rule of denyRules) {
    const existing = denyByTool.get(rule.tool) ?? [];
    existing.push(rule.text);
    denyByTool.set(rule.tool, existing);
  }
  for (const declaredTool of policy.tools ?? []) {
    const matches = denyByTool.get(declaredTool) ?? [];
    if (matches.length > 0) {
      notes.push(`policy.tools includes ${declaredTool}, while existing deny rule(s) ${matches.join(', ')} remain enforced (narrowing only: user/governance deny takes precedence)`);
    }
  }
  const networkDenyRules = denyByTool.get('network') ?? denyByTool.get('WebFetch') ?? denyByTool.get('WebSearch') ?? [];
  if (policy.network !== 'deny' && networkDenyRules.length > 0) {
    notes.push(`existing network deny rule(s) ${networkDenyRules.join(', ')} remain enforced while this skill is active (narrowing only: user/governance deny takes precedence)`);
  }
  return notes;
};
