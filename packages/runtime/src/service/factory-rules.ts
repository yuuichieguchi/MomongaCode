import { checkGoverningFact, normalizeTarget, overlappingEnforced } from '@momonga/memory';
import type { GoverningFactView } from '@momonga/protocol';
import type { GoverningFactStore } from '@momonga/store';
import { ruleParses } from '../governance/rules.ts';
import { invalidRequest } from './errors.ts';
import type { FactoryRuleInput } from './factory-service.ts';
import { canonicalProject } from './project-query.ts';

const overlapWarning = (existing: GoverningFactView): string =>
  `${existing.id} enforces ${existing.enforcement?.behavior ?? ''} ${existing.enforcement?.rule ?? ''} for the same target; a rule never allows, so this text cannot carve an exception out of it`;

const buildCandidate = (
  input: FactoryRuleInput,
  scope: GoverningFactView['scope'],
): {
  factInput: {
    kind: 'constraint';
    target: string;
    text: string;
    scope: GoverningFactView['scope'];
    validUntil: null;
    supersedes: [];
    enforcement: null;
    source: { kind: 'command' };
  };
  candidate: GoverningFactView;
} => {
  const factInput = {
    kind: 'constraint' as const,
    target: normalizeTarget(input.target),
    text: input.text,
    scope,
    validUntil: null,
    supersedes: [] as [],
    enforcement: null,
    source: { kind: 'command' as const },
  };
  const candidate: GoverningFactView = {
    ...factInput,
    id: '',
    validFrom: 0,
    retiredAt: null,
    source: { kind: 'command', at: 0 },
  };
  return { factInput, candidate };
};

export const createFactoryRuleHandlers = (
  governing: Pick<GoverningFactStore, 'addAdmitted' | 'list'>,
): {
  checkRuleDraft: (input: FactoryRuleInput) => { readonly ok: boolean; readonly error?: string; readonly conflict?: string };
  applyRule: (input: FactoryRuleInput, signal: AbortSignal) => Promise<{ readonly ruleId: string; readonly warnings: readonly string[] }>;
} => ({
  checkRuleDraft(input) {
    const scope: GoverningFactView['scope'] =
      input.scope === 'user' ? { level: 'user' } : { level: 'project', project: input.cwd, paths: [] };
    const { candidate } = buildCandidate(input, scope);
    const existing = governing.list(input.scope === 'user' ? undefined : { project: input.cwd });
    const checked = checkGoverningFact(candidate, { existing, parses: ruleParses });
    if (!checked.ok) {
      return { ok: false, error: checked.message };
    }
    const applicable = existing.filter(
      (other) =>
        other.scope.level === 'user' ||
        (scope.level === 'project' && other.scope.level === 'project' && other.scope.project === scope.project),
    );
    const overlap = overlappingEnforced(candidate, applicable)[0];
    if (overlap !== undefined) {
      return { ok: true, conflict: overlapWarning(overlap) };
    }
    return { ok: true };
  },

  async applyRule(input, signal) {
    const scope: GoverningFactView['scope'] =
      input.scope === 'user'
        ? { level: 'user' }
        : { level: 'project', project: await canonicalProject(input.cwd, 'cwd', signal), paths: [] };
    const { factInput, candidate } = buildCandidate(input, scope);
    let existing: readonly GoverningFactView[] = [];
    const added = governing.addAdmitted(factInput, (facts) => {
      existing = facts;
      return checkGoverningFact(candidate, { existing: facts, parses: ruleParses });
    });
    if (added.kind === 'refused') throw invalidRequest(added.message);
    const { fact } = added;
    const applicable = existing.filter(
      (other) =>
        other.scope.level === 'user' ||
        (scope.level === 'project' && other.scope.level === 'project' && other.scope.project === scope.project),
    );
    const warnings = overlappingEnforced(fact, applicable).map(overlapWarning);
    return { ruleId: fact.id, warnings };
  },
});
