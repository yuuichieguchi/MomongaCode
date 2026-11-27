import { someAsync } from '@momonga/foundation';
import type { SecretLocation } from '@momonga/foundation';
import { comparesByAdjacency, matchPathlessRule, supersededFormOf } from '@momonga/policy';
import type { PermissionRule, SupersededForm } from '@momonga/policy';
import type { RuleNote, RuleNoteRule } from '@momonga/protocol';
import type { Bool } from 'z3-solver';
import { ASKING_MODES, SUBJECT_TOOLS, ruleEffectCases, tseitinOutcome } from './decision-model.ts';
import type { RuleEffectCase, RuleTerms, SubjectModel, SubjectTool } from './decision-model.ts';
import { probe, probeWitness, solveWithinBudget, termsOf } from './queries.ts';
import type { Probe, ProbeMatch, QueryContext } from './queries.ts';
import { describeWitness } from './report.ts';
import { commandDecisionWithout } from './replay.ts';
import type { Counterexample, Finding, PropertyResult, Verdict } from './report.ts';

const LOCATION_ACCESSES = ['read', 'write'] as const;

const READ_SUBJECTS: readonly SubjectTool[] = ['Read', 'Glob', 'Grep'];
const WRITE_SUBJECTS: readonly SubjectTool[] = ['Write'];

const READ_ONLY_CALL = 'a command approved as read-only runs with no writable path except the per-spawn scratch directory and a fixed git environment';

const READ_ONLY_LIMITS = {
  denyPrecedence: `a read-only approval: deny rules are decided before the mode default, so the proof does not depend on the analysis that approves a command as read-only; it also does not model that ${READ_ONLY_CALL}`,
  secretReach: 'a read-only approval: the kernel sandbox of such a call does not stop reads, so a command the analysis approves as read-only can still read a location outside the rules; this proof gets nothing from that sandbox',
  ruleConsistency: `a read-only approval: the proof does not model that ${READ_ONLY_CALL}; the sandbox never makes a rule redundant, because a rule is judged by its effect on the decision only`,
  bashAdmission: `a read-only approval: the model leaves the mode default of a Bash command an open yes or no, so the proof holds whatever the analysis approves as read-only and does not rely on the fact that ${READ_ONLY_CALL}`,
} as const;

const ruleLabel = (rule: PermissionRule): string => `${rule.text} (${rule.origin}: ${rule.source})`;

type Tally = { findings: Finding[]; notes: string[]; unknowns: string[] };

const newTally = (): Tally => ({ findings: [], notes: [], unknowns: [] });

const absorb = (tally: Tally, result: Probe, onFound: (counterexample: Counterexample) => Finding): void => {
  if (result.status === 'found') tally.findings.push(onFound(result.counterexample));
  else if (result.status === 'unknown') tally.unknowns.push(result.reason);
};

const verdictOf = (tally: Tally): Verdict => {
  if (tally.findings.length > 0) return { status: 'refuted', findings: tally.findings, notes: [...tally.notes, ...tally.unknowns.map((reason) => `a query was undecided: ${reason}`)] };
  if (tally.unknowns.length > 0) return { status: 'unknown', reason: [...new Set(tally.unknowns)].join('; '), notes: tally.notes };
  return { status: 'proved', notes: tally.notes };
};

const anyOf = (context: QueryContext, terms: readonly Bool[]): Bool => {
  const ctx = context.models.smt.ctx;
  if (terms.some((term) => ctx.isTrue(term))) return ctx.Bool.val(true);
  const filtered = terms.filter((term) => !ctx.isFalse(term));
  return filtered.length === 0 ? ctx.Bool.val(false) : filtered.length === 1 ? (filtered[0] as Bool) : ctx.Or(...filtered);
};

const toolsOf = (context: QueryContext, rule: PermissionRule, index: number): SubjectTool[] =>
  SUBJECT_TOOLS.filter((tool) => termsOf(context, tool).some((term) => term.index === index && term.rule === rule));

const termOf = (context: QueryContext, tool: SubjectTool, index: number): RuleTerms => termsOf(context, tool).find((term) => term.index === index) as RuleTerms;

const subjectOf = (context: QueryContext, tool: SubjectTool): SubjectModel => context.subjects.get(tool) as SubjectModel;

export const checkDenyPrecedence = async (context: QueryContext): Promise<PropertyResult> => {
  const { models } = context;
  const tally = newTally();
  for (const tool of SUBJECT_TOOLS) {
    const rawTerms = termsOf(context, tool);
    if (!rawTerms.some((term) => term.rule.effect === 'allow') || !rawTerms.some((term) => term.rule.effect === 'deny')) continue;
    const { defs, terms, outcome } = tseitinOutcome(models, subjectOf(context, tool));
    const allows = terms.filter((term) => term.rule.effect === 'allow');
    const denies = terms.filter((term) => term.rule.effect === 'deny');
    const denyHit = anyOf(context, denies.flatMap((term) => [term.position, term.incidental]));
    const allowMatch = anyOf(context, allows.map((term) => term.strict));
    const skeleton = await solveWithinBudget(context, [allowMatch, denyHit, outcome.allow]);
    if (skeleton.status === 'unsat') continue;
    if (skeleton.status === 'unknown') {
      tally.unknowns.push(skeleton.reason);
      continue;
    }
    const anyEscape = await probe(context, 'deny-precedence', `allow rules against the deny rules (${tool})`, tool, [...defs, allowMatch, denyHit, outcome.allow]);
    if (anyEscape.status === 'none') continue;
    if (anyEscape.status === 'unknown') {
      tally.unknowns.push(anyEscape.reason);
      continue;
    }
    if (allows.length === 1) {
      const rule = (allows[0] as RuleTerms).rule;
      absorb(tally, anyEscape, (counterexample) => ({
        subject: ruleLabel(rule),
        message: `${describeWitness(counterexample.witness)} is allowed although a deny rule matches it`,
        counterexample,
      }));
      continue;
    }
    for (const allowTerm of allows) {
      const escape = await probe(context, 'deny-precedence', `${allowTerm.rule.text} against the deny rules (${tool})`, tool, [...defs, allowTerm.strict, denyHit, outcome.allow]);
      absorb(tally, escape, (counterexample) => ({
        subject: ruleLabel(allowTerm.rule),
        message: `${describeWitness(counterexample.witness)} is allowed although a deny rule matches it`,
        counterexample,
      }));
    }
  }
  return {
    id: 'deny-precedence',
    title: 'an allow rule does not get around a deny rule',
    subject: `${models.rules.filter((rule) => rule.effect === 'allow').length} allow rule(s) against ${models.rules.filter((rule) => rule.effect === 'deny').length} deny rule(s)`,
    proves: 'for every allow rule and every tool it covers, no modelled input is allowed while a deny rule covering that tool matches it',
    doesNotProve: ['inputs outside the modelled input domain', 'that a deny rule describes everything its author meant to forbid', READ_ONLY_LIMITS.denyPrecedence],
    verdict: verdictOf(tally),
  };
};

const locationAccessSubjects = (access: 'read' | 'write'): readonly SubjectTool[] => (access === 'read' ? READ_SUBJECTS : WRITE_SUBJECTS);

export const checkSecretReach = async (context: QueryContext, locations: readonly SecretLocation[]): Promise<PropertyResult> => {
  const { models } = context;
  const ctx = models.smt.ctx;
  const tally = newTally();
  const regions: Array<{ label: string; access: 'read' | 'write'; region: (resolved: NonNullable<ReturnType<typeof subjectOf>['resolvedTerm']>) => Bool | Promise<Bool> }> = [];
  for (const location of locations) {
    const canonical = await models.paths.canonicalDirectory(location.directory);
    if (!canonical.ok) {
      tally.unknowns.push(`${location.label} cannot be resolved to its real location (${canonical.reason.kind === 'errno' ? canonical.reason.code : canonical.reason.kind})`);
      continue;
    }
    for (const access of LOCATION_ACCESSES) regions.push({ label: `${location.label} (${access})`, access, region: (resolved) => models.paths.under(resolved, canonical.path) });
  }
  regions.push({ label: 'the protected set of the workspace (write)', access: 'write', region: (resolved) => models.paths.protectedWrite(resolved) });
  const toolPlans = new Map<
    SubjectTool,
    {
      resolved: NonNullable<SubjectModel['resolvedTerm']>;
      allowMatch: Bool;
      lazyNegatives: Bool[];
      readSig: string;
    }
  >();
  for (const tool of [...READ_SUBJECTS, ...WRITE_SUBJECTS]) {
    const subject = subjectOf(context, tool);
    const resolved = subject.resolvedTerm;
    if (resolved === undefined) continue;
    const terms = subject.terms;
    const allowTerms = terms.filter((term) => term.rule.effect === 'allow');
    const allowMatch = anyOf(context, allowTerms.map((term) => term.strict));
    const denyAskTerms = terms.filter((term) => term.rule.effect === 'deny' || term.rule.effect === 'ask');
    const lazyNegatives = [
      subject.planDeny,
      subject.guard,
      subject.dynamicAsk,
      ...denyAskTerms.flatMap((term) => [term.position, term.incidental]),
    ];
    const allowSig = ctx.isTrue(allowMatch) ? 'ALL' : allowTerms.map((term) => term.index).join(',');
    const denyAskSig = denyAskTerms.map((term) => term.index).join(',');
    toolPlans.set(tool, { resolved, allowMatch, lazyNegatives, readSig: `${allowSig}|${denyAskSig}` });
  }
  const unsatReadSigs = new Set<string>();
  for (const { label, access, region } of regions) {
    for (const tool of locationAccessSubjects(access)) {
      const plan = toolPlans.get(tool);
      if (plan === undefined) continue;
      const sigKey = access === 'read' ? `${label}\0${plan.readSig}` : undefined;
      if (sigKey !== undefined && unsatReadSigs.has(sigKey)) {
        if (context.budget.remainingMs() <= 0) {
          tally.unknowns.push(`the verification budget of ${context.budget.totalMs} ms was spent`);
        }
        continue;
      }
      const opened = await probe(context, 'secret-reach', `${label} through ${tool}`, tool, [await region(plan.resolved), plan.allowMatch], plan.lazyNegatives);
      if (sigKey !== undefined && opened.status === 'none') unsatReadSigs.add(sigKey);
      absorb(tally, opened, (counterexample) => ({
        subject: label,
        message: `${describeWitness(counterexample.witness)} is reachable without approval: ${counterexample.cause}`,
        counterexample,
      }));
    }
  }
  return {
    id: 'secret-reach',
    title: 'the rules leave no route to secrets',
    subject: `${regions.length} secret location(s) and access kind(s)`,
    proves: 'for each listed location and access, no modelled path inside it is allowed without approval by an allow rule',
    doesNotProve: [
      'access through programs that read or write a secret location on their own, such as a shell command that expands a variable',
      'secret locations that are not in the list above',
      READ_ONLY_LIMITS.secretReach,
    ],
    verdict: verdictOf(tally),
  };
};

const RULES_ALONE_MODE = 'manual';

const noteRuleOf = (rule: PermissionRule): RuleNoteRule => ({ text: rule.text, origin: rule.origin, source: rule.source });

const noteOf = (kind: RuleNote['kind'], rules: readonly PermissionRule[], message: string, modes: readonly string[] = []): RuleNote => ({ kind, rules: rules.map(noteRuleOf), modes: [...modes], message });

const undecidedNote = (rule: PermissionRule, reason: string): RuleNote => noteOf('undecided', [rule], `whether ${ruleLabel(rule)} can take effect was not decided: ${reason}`);

const DECIDED_BEFORE: Readonly<Record<PermissionRule['effect'], readonly PermissionRule['effect'][]>> = { deny: ['deny'], ask: ['deny', 'ask'], allow: ['deny', 'ask', 'allow'] };

const matchOf = (context: QueryContext, term: RuleTerms): Bool => {
  if (term.rule.effect === 'allow') return term.strict;
  return context.models.smt.ctx.isFalse(term.incidental) ? term.position : context.models.smt.ctx.Or(term.position, term.incidental);
};

const sameWriting = (left: PermissionRule, right: PermissionRule): boolean =>
  left.effect === right.effect && left.text === right.text && left.settingsRoot === right.settingsRoot && left.home === right.home && left.cwd === right.cwd;

type Decided<T> = { decided: true; value: T } | { decided: false; reason: string };

type ReachWitness = { readonly tool: SubjectTool; readonly provedFalse: (term: Bool) => boolean };

const coverOf = async (
  context: QueryContext,
  rule: PermissionRule,
  index: number,
  tools: readonly SubjectTool[],
  reachWitness?: ReachWitness,
): Promise<Decided<PermissionRule | undefined>> => {
  const witnesses: ReachWitness[] = reachWitness === undefined ? [] : [reachWitness];
  for (const [otherIndex, other] of context.models.rules.entries()) {
    if (otherIndex === index || !DECIDED_BEFORE[rule.effect].includes(other.effect)) continue;
    if (!tools.every((tool) => termsOf(context, tool).some((term) => term.index === otherIndex))) continue;
    if (witnesses.some((witness) => witness.provedFalse(matchOf(context, termOf(context, witness.tool, otherIndex))))) continue;
    let covers = true;
    for (const tool of tools) {
      const otherTerm = termOf(context, tool, otherIndex);
      const otherNegatives = other.effect === 'allow' ? [otherTerm.strict] : [otherTerm.position, otherTerm.incidental];
      const outside = await probeWitness(
        context,
        'rule-consistency',
        `${rule.text} outside ${other.text} (${tool})`,
        tool,
        [matchOf(context, termOf(context, tool, index))],
        otherNegatives,
      );
      if (outside.probe.status === 'unknown') return { decided: false, reason: outside.probe.reason };
      if (outside.probe.status === 'found') {
        if (outside.provedFalse !== undefined) witnesses.push({ tool, provedFalse: outside.provedFalse });
        covers = false;
        break;
      }
      if (subjectOf(context, tool).kind === 'path') break;
    }
    if (covers) return { decided: true, value: other };
  }
  return { decided: true, value: undefined };
};

const probeCasesWitness = async (
  context: QueryContext,
  subjectName: string,
  tool: SubjectTool,
  cases: readonly RuleEffectCase[],
  extra: { readonly base?: readonly Bool[]; readonly negatives?: readonly Bool[] } = {},
): Promise<ProbeMatch> => {
  for (const effectCase of cases) {
    const match = await probeWitness(
      context,
      'rule-consistency',
      subjectName,
      tool,
      [effectCase.base, ...(extra.base ?? [])],
      [...effectCase.negatives, ...(extra.negatives ?? [])],
    );
    if (match.probe.status !== 'none') return match;
  }
  return { probe: { status: 'none' } };
};

const probeCases = async (
  context: QueryContext,
  subjectName: string,
  tool: SubjectTool,
  cases: readonly RuleEffectCase[],
  extra: { readonly base?: readonly Bool[]; readonly negatives?: readonly Bool[] } = {},
): Promise<Probe> => (await probeCasesWitness(context, subjectName, tool, cases, extra)).probe;

const impliedModes = async (
  context: QueryContext,
  rule: PermissionRule,
  index: number,
  tools: readonly SubjectTool[],
  sat?: ReachWitness,
): Promise<Decided<readonly string[]>> => {
  const ctx = context.models.smt.ctx;
  let modes: readonly string[] = ASKING_MODES;
  for (const tool of tools) {
    const subject = subjectOf(context, tool);
    const { cases } = ruleEffectCases(context.models, subject, termOf(context, tool, index));
    const impliedHere: string[] = [];
    for (const modeDefault of subject.askingModeDefaults) {
      const provenNotImplied =
        sat !== undefined &&
        sat.tool === tool &&
        (ctx.isFalse(modeDefault.allow) || tool === 'Bash' || sat.provedFalse(modeDefault.allow));
      if (provenNotImplied) continue;
      const extra = subject.kind === 'path' ? { negatives: [modeDefault.allow] } : { base: [ctx.Not(modeDefault.allow)] };
      const needed = await probeCases(context, `${rule.text} beyond the default of ${modeDefault.modes.join(', ')} (${tool})`, tool, cases, extra);
      if (needed.status === 'unknown') return { decided: false, reason: needed.reason };
      if (needed.status === 'none') impliedHere.push(...modeDefault.modes);
    }
    modes = modes.filter((mode) => impliedHere.includes(mode));
    if (modes.length === 0) break;
  }
  return { decided: true, value: modes };
};

const noteForUnmodelled = async (context: QueryContext, rule: PermissionRule): Promise<RuleNote | undefined> => {
  const { commands } = context.models;
  if (!commands.wrapperDeny(rule)) {
    const why =
      rule.effect === 'deny'
        ? 'it uses a word outside the modelled command alphabet'
        : rule.effect === 'ask'
          ? 'it is an ask rule that the model cannot follow (a deny rule can reach the command through the wrapper or the word is outside the modelled alphabet)'
          : 'it is an allow rule that the model cannot follow (a word outside the modelled alphabet, or a wrapper, shell or eval program)';
    return undecidedNote(rule, why);
  }
  const rulesAlone = { ...context.env, mode: RULES_ALONE_MODE } as const;
  const candidates = commands.candidates(rule);
  const effective = await someAsync(candidates, async (candidate) => (await commandDecisionWithout(rulesAlone, candidate, undefined)) !== (await commandDecisionWithout(rulesAlone, candidate, rule)));
  return effective
    ? undefined
    : undecidedNote(rule, `it is a deny rule for a wrapper, shell or eval program; none of the commands tried (${candidates.join(' | ')}) shows it changing a decision, and other commands through the wrapper are not modelled`);
};

const noteForRule = async (context: QueryContext, rule: PermissionRule, index: number): Promise<RuleNote | undefined> => {
  const { models } = context;
  const tools = toolsOf(context, rule, index);
  if (tools.length === 0) return undefined;
  if (rule.tool === 'Bash' && models.commands.unmodelled(rule)) return noteForUnmodelled(context, rule);
  const twins = [...models.rules.entries()].filter(([otherIndex, other]) => otherIndex !== index && sameWriting(rule, other));
  if (twins.length === 0) {
    for (const tool of tools) {
      const effect = ruleEffectCases(models, subjectOf(context, tool), termOf(context, tool, index));
      const change = await probeCasesWitness(context, `${rule.text} (${tool})`, tool, effect.cases);
      if (change.probe.status === 'unknown') return undecidedNote(rule, change.probe.reason);
      if (change.probe.status === 'none') continue;
      if (!effect.unlessDefaultAllows) return undefined;
      const satWitness = change.provedFalse === undefined ? undefined : { tool, provedFalse: change.provedFalse };
      const implied = await impliedModes(context, rule, index, tools, satWitness);
      if (!implied.decided) return undecidedNote(rule, implied.reason);
      return implied.value.length === 0
        ? undefined
        : noteOf('implied-by-mode', [rule], `${ruleLabel(rule)} changes no decision in ${implied.value.join(', ')} mode: the mode already allows everything the rule allows`, implied.value);
    }
  }
  for (const tool of tools) {
    const reach = await probeWitness(context, 'rule-consistency', `${rule.text} reach (${tool})`, tool, [matchOf(context, termOf(context, tool, index))]);
    if (reach.probe.status === 'unknown') return undecidedNote(rule, reach.probe.reason);
    if (reach.probe.status === 'none') {
      if (subjectOf(context, tool).kind === 'path') break;
      continue;
    }
    if (twins.length > 0) {
      if (twins.some(([otherIndex]) => otherIndex < index)) return undefined;
      const group = [rule, ...twins.map(([, other]) => other)];
      return noteOf('duplicate', group, `${group.map(ruleLabel).join(' and ')} are one rule written ${group.length} times; one is enough`);
    }
    const reachWitness = reach.provedFalse === undefined ? undefined : { tool, provedFalse: reach.provedFalse };
    const cover = await coverOf(context, rule, index, tools, reachWitness);
    if (!cover.decided) return undecidedNote(rule, cover.reason);
    if (cover.value === undefined) return noteOf('no-effect', [rule], `${ruleLabel(rule)} changes no decision: for every input it matches the other rules decide the same without it`);
    const order = cover.value.effect === rule.effect ? '' : `, and ${cover.value.effect} is decided before ${rule.effect}`;
    return noteOf('no-effect', [rule, cover.value], `${ruleLabel(rule)} changes no decision: ${ruleLabel(cover.value)} matches every input it matches${order}`);
  }
  return noteOf('never-matches', [rule], `${ruleLabel(rule)} matches no input, so it can never take effect`);
};

export const checkRuleConsistency = async (context: QueryContext): Promise<PropertyResult> => {
  const { models } = context;
  const ruleNotes: RuleNote[] = [];
  for (const [index, rule] of models.rules.entries()) {
    const note = await noteForRule(context, rule, index);
    if (note !== undefined) ruleNotes.push(note);
  }
  return {
    id: 'rule-consistency',
    title: 'notes on rules that change no decision',
    subject: `${models.rules.length} rule(s)`,
    proves:
      'nothing is refused by this check: a rule gets a note when removing it changes the decision for no modelled input (it matches nothing, another rule covers it, it is written twice, or a mode already allows what it allows); the notes are computed from the rules alone and are the same in every mode; a Bash deny rule for a wrapper, shell or eval program is tried on concrete commands only, and any other Bash rule outside the modelled command alphabet gets a note that it was not decided',
    doesNotProve: ['that the rules that remain express the intent of their author', 'effects on inputs outside the modelled input domain', READ_ONLY_LIMITS.ruleConsistency],
    verdict: ruleNotes.length === 0 ? { status: 'proved', notes: [] } : { status: 'noted', ruleNotes, notes: ruleNotes.map((note) => note.message) },
  };
};

export const checkBashAdmission = (context: QueryContext): PropertyResult => {
  const { models } = context;
  const tally = newTally();
  const bash = termsOf(context, 'Bash');
  const allows = bash.filter((term) => term.rule.effect === 'allow');
  const denies = bash.filter((term) => term.rule.effect === 'deny' && term.rule.specifier !== undefined);
  const bashRules = models.rules.filter((rule) => rule.tool === 'Bash' && rule.specifier !== undefined);
  const hasDeny = bashRules.some((rule) => rule.effect === 'deny');
  for (const rule of bashRules) {
    if (!models.commands.unmodelled(rule)) continue;
    const singleWordWrapperDeny = models.commands.wrapperDeny(rule) && models.commands.wordCount(rule) === 1;
    const matters = rule.effect === 'allow' ? hasDeny : allows.length > 0 && !singleWordWrapperDeny;
    if (matters) tally.unknowns.push(`${ruleLabel(rule)} is outside what the model can follow, so whether ${rule.effect === 'allow' ? 'it admits a denied command' : 'an allow rule gets around it'} was not decided`);
  }
  for (const rule of bashRules) {
    if (comparesByAdjacency(rule)) tally.notes.push(`${ruleLabel(rule)} is compared by adjacent words only, because its program has no option table: a command with an option between the words of the rule is not matched by it`);
  }
  return {
    id: 'bash-admission',
    title: 'a Bash allow rule does not admit a denied program or subcommand',
    subject: `${allows.length} Bash allow rule(s) against ${denies.length} Bash deny rule(s)`,
    proves:
      'a Bash deny or ask rule is compared with a command after the options that the option table of its program declares are removed, so an allow rule on the program does not admit the denied words with options between them; a deny or ask rule whose program has no option table is compared by adjacent words and is noted; a Bash allow rule outside the modelled command alphabet, a deny or ask rule outside it, and a deny rule of several words for a wrapper, shell or eval program make the result unknown instead',
    doesNotProve: [
      'commands with option words between the words of a deny or ask rule: the product decides them by the option table of the program, which the model does not follow, so they are left out of every modelled query',
      'commands that reach a denied program through a wrapper, a shell payload or a script',
      READ_ONLY_LIMITS.bashAdmission,
    ],
    verdict: verdictOf(tally),
  };
};

const COMMAND_PREFIX = ':*';

const candidatesFor = (rule: PermissionRule, form: SupersededForm): string[] => {
  const plain = form.argv.join(' ');
  if (rule.specifier === undefined) return [plain];
  const specifier = rule.specifier.endsWith(COMMAND_PREFIX) ? rule.specifier.slice(0, -COMMAND_PREFIX.length) : rule.specifier;
  const words = specifier.trim().split(/\s+/);
  const narrower = form.argv.every((word, index) => words[index] === word);
  return narrower ? [plain, specifier.trim()] : [plain];
};

export const checkSupersededForms = (context: QueryContext, forms: readonly SupersededForm[]): PropertyResult => {
  const tally = newTally();
  const allows = context.models.rules.filter((rule) => rule.tool === 'Bash' && rule.effect === 'allow');
  for (const rule of allows) {
    for (const form of forms) {
      const admitted = candidatesFor(rule, form).find((command) => {
        if (supersededFormOf({ command }, [form]) === undefined) return false;
        return matchPathlessRule(rule, { kind: 'command', tool: 'Bash', command });
      });
      if (admitted === undefined) continue;
      tally.findings.push({
        subject: ruleLabel(rule),
        message: `duplicate prevention not guaranteed: this allow rule admits \`${admitted}\`, which ${form.operation} replaces; a run that uses Bash for it is not reconciled against the real state`,
      });
    }
  }
  return {
    id: 'superseded-forms',
    title: 'no allow rule admits a Bash form that a dedicated operation replaces',
    subject: `${allows.length} Bash allow rule(s) against ${forms.length} superseded form(s)`,
    proves: 'for every Bash allow rule and every superseded form, the rule does not admit the bare form or the form completed with the words of the rule itself, judged by the same matcher the decision uses',
    doesNotProve: [
      'commands that reach the form through a wrapper, a shell payload or a script, or with arguments that differ from the rule words',
      'that the dedicated operation is registered and visible to the model',
      'the mode default of a command, because only rules are examined',
    ],
    verdict: verdictOf(tally),
  };
};

export const checkMandateHolds = (context: QueryContext, alwaysOperations: readonly string[]): PropertyResult => {
  const tally = newTally();
  const allows = context.models.rules.filter((rule) => rule.effect === 'allow' && alwaysOperations.includes(rule.tool));
  for (const rule of allows) {
    tally.findings.push({
      subject: ruleLabel(rule),
      message: `this allow rule names ${rule.tool}, which always needs a person: the rule does not lower it, and the call is held until a person approves`,
    });
  }
  return {
    id: 'mandate-holds',
    title: 'no allow rule names an operation that always needs a person',
    subject: `${context.models.rules.filter((rule) => rule.effect === 'allow').length} allow rule(s) against ${alwaysOperations.length} operation(s) of the class always`,
    proves: 'no allow rule is written for an operation whose approval class is always, so no rule reads as if it let such an operation run without a person',
    doesNotProve: ['an approval class the user changed under operations.approval in the user settings', 'a push that becomes always by its arguments (force, delete) or by a protected ref'],
    verdict: verdictOf(tally),
  };
};
