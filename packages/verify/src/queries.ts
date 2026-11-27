import type { DecisionKind } from '@momonga/policy';
import type { SolveBudget } from './budget.ts';
import type { Bool } from 'z3-solver';
import { SUBJECT_TOOLS, createSubject, evaluateOutcome, outcomeOf } from './decision-model.ts';
import type { DecisionModels, EvaluatedOutcome, Outcome, RuleTerms, SubjectModel, SubjectTool, Witness } from './decision-model.ts';
import type { SolveResult } from './smt.ts';
import { isMismatch } from './report.ts';
import type { Counterexample, ModelMismatch, PropertyId } from './report.ts';
import { replayWitness } from './replay.ts';
import type { Prediction, ReplayEnvironment } from './replay.ts';

export type QueryContext = {
  models: DecisionModels;
  env: ReplayEnvironment;
  budget: SolveBudget;
  subjects: ReadonlyMap<SubjectTool, SubjectModel>;
  mismatches: ModelMismatch[];
};

export type Probe =
  | { status: 'found'; counterexample: Counterexample }
  | { status: 'none' }
  | { status: 'unknown'; reason: string };

export const buildSubjects = (models: DecisionModels): Map<SubjectTool, SubjectModel> =>
  new Map(SUBJECT_TOOLS.map((tool) => [tool, createSubject(models, tool, tool)] as const));

const describeRule = (term: RuleTerms): string => `${term.rule.text} (${term.rule.origin}: ${term.rule.source})`;

const kindOf = (outcome: EvaluatedOutcome): DecisionKind => (outcome.deny ? 'deny' : outcome.allow ? 'allow' : 'ask');

const causeOf = (subject: SubjectModel, outcome: EvaluatedOutcome, kind: DecisionKind, evalAtom: (term: Bool) => boolean, mode: string): string => {
  const matching = (effect: string, pick: (term: RuleTerms) => Bool): RuleTerms | undefined =>
    subject.terms.find((term) => term.rule.effect === effect && evalAtom(pick(term)));
  if (kind === 'deny') {
    const hit = matching('deny', (term) => term.position) ?? matching('deny', (term) => term.incidental);
    if (hit !== undefined) return `denied by ${describeRule(hit)}`;
    return outcome.secretDenied ? 'a secret location is denied in every permission mode' : `${mode} mode refuses this tool`;
  }
  if (kind === 'allow') {
    if (outcome.allowedByRule) {
      const hit = matching('allow', (term) => term.strict);
      if (hit !== undefined) return `allowed by ${describeRule(hit)}`;
    }
    if (outcome.allowedByDefault) return `allowed by the ${mode} mode default, no rule is involved`;
    const asked = matching('ask', (term) => term.position);
    return asked === undefined ? `allowed in ${mode} mode` : `allowed because ${mode} mode overrides ${describeRule(asked)}`;
  }
  if (outcome.guarded) return 'a protected path always asks';
  const asked = matching('ask', (term) => term.position) ?? matching('ask', (term) => term.incidental);
  if (outcome.asked && asked !== undefined) return `asks by ${describeRule(asked)}`;
  if (outcome.incidentalAsk) return 'a deny rule appears only as an argument, which asks';
  return `no rule decides; the ${mode} mode default asks`;
};

export const solveWithinBudget = (context: QueryContext, constraints: readonly Bool[]): Promise<SolveResult> => {
  const remainingMs = context.budget.remainingMs();
  if (remainingMs <= 0) return Promise.resolve({ status: 'unknown', reason: `the verification budget of ${context.budget.totalMs} ms was spent` });
  return context.models.smt.solve(constraints, Math.ceil(remainingMs));
};

const solveForWitness = async (
  context: QueryContext,
  subject: SubjectModel,
  constraints: readonly Bool[],
  lazyNegatives: readonly Bool[] = [],
): Promise<{ result: SolveResult; witness: Witness | undefined; knownFalse: ReadonlySet<Bool> }> => {
  const ctx = context.models.smt.ctx;
  const combined = [...subject.domainNegatives, ...lazyNegatives];
  const constraintSet = new Set(constraints);
  const alwaysTrue = combined.some((neg) => ctx.isTrue(neg) || constraintSet.has(neg));
  const knownFalse = new Set<Bool>(combined.filter((neg) => ctx.isFalse(neg)));
  if (alwaysTrue || constraints.some((constraint) => ctx.isFalse(constraint))) {
    const result = await solveWithinBudget(context, [ctx.Bool.val(false)]);
    return { result, witness: undefined, knownFalse };
  }
  const seenCandidates = new Set<Bool>();
  const candidates: Bool[] = [];
  for (const neg of combined) {
    if (!ctx.isFalse(neg) && !ctx.isTrue(neg) && !seenCandidates.has(neg)) {
      seenCandidates.add(neg);
      candidates.push(neg);
    }
  }
  const added = new Set<number>();
  const extra: Bool[] = [];
  for (;;) {
    const result = await solveWithinBudget(context, [...constraints, ...extra]);
    if (result.status !== 'sat') return { result, witness: undefined, knownFalse };
    let refined = false;
    const roundFalse = new Set<Bool>();
    const pendingIndices = candidates.map((_neg, index) => index).filter((index) => !added.has(index));
    if (result.isFalse !== undefined) {
      const checkRefuted = (indices: readonly number[]): void => {
        if (indices.length === 0) return;
        if (indices.length === 1) {
          const index = indices[0] as number;
          const neg = candidates[index] as Bool;
          if (result.isFalse!(neg)) {
            roundFalse.add(neg);
          } else {
            added.add(index);
            knownFalse.add(neg);
            extra.push(ctx.Not(neg));
            refined = true;
          }
          return;
        }
        if (result.isFalse!(ctx.Or(...indices.map((index) => candidates[index] as Bool)))) {
          for (const index of indices) roundFalse.add(candidates[index] as Bool);
          return;
        }
        const mid = indices.length >> 1;
        checkRefuted(indices.slice(0, mid));
        checkRefuted(indices.slice(mid));
      };
      checkRefuted(pendingIndices);
    } else {
      for (const index of pendingIndices) {
        const neg = candidates[index] as Bool;
        // Only skip Not(neg) when the model strictly proved neg === false; unevaluated regexes must still be refuted.
        if (!result.readBool(neg)) {
          roundFalse.add(neg);
        } else {
          added.add(index);
          knownFalse.add(neg);
          extra.push(ctx.Not(neg));
          refined = true;
        }
      }
    }
    if (refined) continue;
    const witness = subject.witness(result.read, result.readBool);
    const exclusion = subject.exclusion?.(witness);
    if (exclusion === undefined) {
      for (const term of roundFalse) knownFalse.add(term);
      return { result, witness, knownFalse };
    }
    extra.push(exclusion);
  }
};

const atomEvaluator = (context: QueryContext, result: Extract<SolveResult, { status: 'sat' }>, knownFalse: ReadonlySet<Bool>): ((term: Bool) => boolean) => {
  const ctx = context.models.smt.ctx;
  const cache = new Map<Bool, boolean>();
  return (term: Bool): boolean => {
    if (ctx.isTrue(term)) return true;
    if (ctx.isFalse(term) || knownFalse.has(term)) return false;
    const cached = cache.get(term);
    if (cached !== undefined) return cached;
    const value = result.readBool(term);
    cache.set(term, value);
    return value;
  };
};

export type ProbeMatch = { readonly probe: Probe; readonly provedFalse?: (term: Bool) => boolean };

const runProbe = async (
  context: QueryContext,
  property: PropertyId,
  subjectName: string,
  tool: SubjectTool,
  constraints: readonly Bool[],
  lazyNegatives: readonly Bool[] = [],
  excluded: ReadonlySet<number> = new Set(),
): Promise<ProbeMatch> => {
  const { models, env, subjects, mismatches } = context;
  const ctx = models.smt.ctx;
  const subject = subjects.get(tool) as SubjectModel;
  const { result, witness, knownFalse } = await solveForWitness(context, subject, [...subject.domain, ...constraints], lazyNegatives);
  if (result.status === 'unsat') return { probe: { status: 'none' } };
  if (result.status === 'unknown') return { probe: { status: 'unknown', reason: result.reason } };
  if (witness === undefined) throw new Error('the solver found a model without a witness');
  const evalAtom = atomEvaluator(context, result, knownFalse);
  const outcome = evaluateOutcome(models, subject, evalAtom, excluded);
  const predicted = kindOf(outcome);
  const replay = await replayWitness(env, tool, witness, { kind: predicted, dependsOnDefault: outcome.byDefault, viaPaths: outcome.viaPaths });
  const counterexample: Counterexample = { witness, predicted, cause: causeOf(subject, outcome, predicted, evalAtom, env.mode), replay };
  if (isMismatch(replay)) mismatches.push({ property, subject: subjectName, counterexample });
  const provedFalse = (term: Bool): boolean => ctx.isFalse(term) || knownFalse.has(term) || (result.isFalse !== undefined && result.isFalse(term));
  return { probe: { status: 'found', counterexample }, provedFalse };
};

export const probe = async (
  context: QueryContext,
  property: PropertyId,
  subjectName: string,
  tool: SubjectTool,
  constraints: readonly Bool[],
  lazyNegatives: readonly Bool[] = [],
  excluded: ReadonlySet<number> = new Set(),
): Promise<Probe> => (await runProbe(context, property, subjectName, tool, constraints, lazyNegatives, excluded)).probe;

export const probeWitness = (
  context: QueryContext,
  property: PropertyId,
  subjectName: string,
  tool: SubjectTool,
  constraints: readonly Bool[],
  lazyNegatives: readonly Bool[] = [],
  excluded: ReadonlySet<number> = new Set(),
): Promise<ProbeMatch> => runProbe(context, property, subjectName, tool, constraints, lazyNegatives, excluded);

export const predictDecision = async (context: QueryContext, tool: SubjectTool, witness: Witness): Promise<Prediction | undefined> => {
  const subject = context.subjects.get(tool) as SubjectModel;
  if (subject.exclusion?.(witness) !== undefined) return undefined;
  const { result, knownFalse } = await solveForWitness(context, subject, [...subject.domain, ...subject.bind(witness)]);
  if (result.status === 'unsat') return undefined;
  if (result.status === 'unknown') throw new Error(`the solver could not evaluate the model: ${result.reason}`);
  const outcome = evaluateOutcome(context.models, subject, atomEvaluator(context, result, knownFalse));
  return { kind: kindOf(outcome), dependsOnDefault: outcome.byDefault, viaPaths: outcome.viaPaths };
};

export const termsOf = (context: QueryContext, tool: SubjectTool): readonly RuleTerms[] => (context.subjects.get(tool) as SubjectModel).terms;

export const outcomeFor = (context: QueryContext, tool: SubjectTool, excluded?: ReadonlySet<number>): Outcome =>
  outcomeOf(context.models, context.subjects.get(tool) as SubjectModel, excluded);

