import { isGoverningRule as isGoverning, ruleCoversSubject } from '@momonga/policy';
import type { PermissionRule, PermissionSubject } from '@momonga/policy';
import { PERMISSION_MODES } from '@momonga/protocol';
import type { PermissionMode } from '@momonga/protocol';
import type { Bool, Seq } from 'z3-solver';
import type { CommandModel } from './command-model.ts';
import type { PathModel } from './path-model.ts';
import type { Smt } from './smt.ts';

export const SUBJECT_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Bash', 'mcp'] as const;
export type SubjectTool = (typeof SUBJECT_TOOLS)[number];

export type Witness =
  | { kind: 'path'; tool: string; access: 'read' | 'write'; requested: string; resolved: string }
  | { kind: 'command'; command: string; defaultAllow: boolean }
  | { kind: 'mcp'; server: string; tool: string; readOnly: boolean };

export type RuleTerms = { index: number; rule: PermissionRule; position: Bool; incidental: Bool; strict: Bool };

export type Outcome = {
  deny: Bool;
  ask: Bool;
  allow: Bool;
  allowedByRule: Bool;
  allowedByDefault: Bool;
  secretDenied: Bool;
  byDefault: Bool;
  guarded: Bool;
  asked: Bool;
  incidentalAsk: Bool;
  viaPaths: Bool;
  undecidedByDenyOrAsk: Bool;
};

export type SubjectModel = {
  tool: SubjectTool;
  kind: 'path' | 'command' | 'mcp';
  domain: readonly Bool[];
  domainNegatives: readonly Bool[];
  terms: readonly RuleTerms[];
  guard: Bool;
  planDeny: Bool;
  secret: Bool;
  dynamicAsk: Bool;
  defaultAllow: Bool;
  askingModeDefaults: readonly ModeDefault[];
  witness(read: (term: Seq) => string, readBool: (term: Bool) => boolean): Witness;
  bind(witness: Witness): readonly Bool[];
  exclusion?(witness: Witness): Bool | undefined;
  resolvedTerm: Seq | undefined;
  commandTerm: Seq | undefined;
};

export type ModeDefault = { modes: readonly PermissionMode[]; allow: Bool };

export const ASKING_MODES: readonly PermissionMode[] = PERMISSION_MODES.filter((mode) => mode !== 'bypassPermissions');

export type DecisionModels = { smt: Smt; paths: PathModel; commands: CommandModel; rules: readonly PermissionRule[]; mode: PermissionMode };

const READ_TOOLS: ReadonlySet<SubjectTool> = new Set(['Read', 'Glob', 'Grep']);
const MCP_PREFIX = 'mcp__';
const MCP_SEPARATOR = '__';

const subjectStub = (tool: SubjectTool): PermissionSubject => {
  if (tool === 'Bash') return { kind: 'command', tool: 'Bash', command: '' };
  if (tool === 'mcp') return { kind: 'mcp', server: 's', tool: 't' };
  return { kind: 'path', tool, paths: [], access: READ_TOOLS.has(tool) ? 'read' : 'write' };
};

const DYNAMIC_READ = (smt: Smt) =>
  smt.concat(smt.text('cat $('), smt.plus(smt.chars([[0x20, 0x20], [0x2f, 0x2f], [0x61, 0x7a]])), smt.text(')'));

const anyOf = (smt: Smt, terms: readonly Bool[]): Bool => (terms.length === 0 ? smt.ctx.Bool.val(false) : terms.length === 1 ? (terms[0] as Bool) : smt.ctx.Or(...terms));

export const createSubject = (models: DecisionModels, tool: SubjectTool, name: string): SubjectModel => {
  const { smt, paths, commands, rules, mode } = models;
  const ctx = smt.ctx;
  const yes = ctx.Bool.val(true);
  const no = ctx.Bool.val(false);
  const stub = subjectStub(tool);
  const bypass = mode === 'bypassPermissions';

  if (tool === 'Bash') {
    const command = commands.variable(`${name}_command`);
    const defaultAllowTerm = ctx.Bool.const(`${name}_default_allow`);
    const terms = rules.flatMap((rule, index): RuleTerms[] =>
      ruleCoversSubject(rule, stub) ? [{ index, rule, position: commands.position(command, rule), incidental: commands.incidental(command, rule), strict: commands.strict(command, rule) }] : [],
    );
    const readsGoverned = rules.some((rule) => isGoverning(rule) && ruleCoversSubject(rule, subjectStub('Read')));
    const dynamicRead = readsGoverned ? smt.member(command, DYNAMIC_READ(smt)) : no;
    return {
      tool,
      kind: 'command',
      domain: [readsGoverned ? ctx.Or(commands.domain(command), dynamicRead) : commands.domain(command)],
      domainNegatives: terms.map((term) => commands.optionGap(command, term.rule, { position: term.position, incidental: term.incidental })).filter((term) => !ctx.isFalse(term)),
      terms,
      guard: no,
      planDeny: no,
      secret: no,
      dynamicAsk: dynamicRead,
      defaultAllow: bypass ? yes : defaultAllowTerm,
      askingModeDefaults: [{ modes: ASKING_MODES, allow: defaultAllowTerm }],
      witness: (read, readBool) => ({ kind: 'command', command: read(command), defaultAllow: readBool(defaultAllowTerm) }),
      bind: (witness) => (witness.kind === 'command' ? [command.eq(smt.stringValue(witness.command))] : []),
      exclusion: (witness) => (witness.kind === 'command' ? commands.excludedBlock(command, witness.command) : undefined),
      resolvedTerm: undefined,
      commandTerm: command,
    };
  }

  if (tool === 'mcp') {
    const serverChars = smt.chars([[0x2d, 0x2d], [0x30, 0x39], [0x41, 0x5a], [0x61, 0x7a]]);
    const server = smt.concat(smt.plus(serverChars), smt.star(smt.concat(smt.text('_'), smt.plus(serverChars))));
    const toolName = smt.plus(smt.chars([[0x2d, 0x2d], [0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]));
    const full = smt.stringVariable(`${name}_mcp_name`);
    const readOnly = ctx.Bool.const(`${name}_mcp_read_only`);
    const terms = rules.flatMap((rule, index): RuleTerms[] => {
      if (!rule.tool.startsWith(MCP_PREFIX)) return [];
      const serverLevel = !rule.tool.slice(MCP_PREFIX.length).includes(MCP_SEPARATOR);
      const language = serverLevel ? smt.concat(smt.text(`${rule.tool}${MCP_SEPARATOR}`), smt.anyString) : smt.text(rule.tool);
      const match = smt.member(full, language);
      return [{ index, rule, position: match, incidental: no, strict: match }];
    });
    return {
      tool,
      kind: 'mcp',
      domain: [smt.member(full, smt.concat(smt.text(MCP_PREFIX), server, smt.text(MCP_SEPARATOR), toolName))],
      domainNegatives: [],
      terms,
      guard: no,
      planDeny: mode === 'plan' ? ctx.Not(readOnly) : no,
      secret: no,
      dynamicAsk: no,
      defaultAllow: bypass ? yes : no,
      askingModeDefaults: [{ modes: ASKING_MODES, allow: no }],
      witness: (read, readBool) => {
        const text = read(full).slice(MCP_PREFIX.length);
        const cut = text.indexOf(MCP_SEPARATOR);
        return { kind: 'mcp', server: text.slice(0, cut), tool: text.slice(cut + MCP_SEPARATOR.length), readOnly: readBool(readOnly) };
      },
      bind: (witness) =>
        witness.kind === 'mcp'
          ? [full.eq(smt.stringValue(`${MCP_PREFIX}${witness.server}${MCP_SEPARATOR}${witness.tool}`)), readOnly.eq(ctx.Bool.val(witness.readOnly))]
          : [],
      resolvedTerm: undefined,
      commandTerm: undefined,
    };
  }

  const access = READ_TOOLS.has(tool) ? 'read' : 'write';
  const vars = paths.variables(name);
  const terms = rules.flatMap((rule, index): RuleTerms[] => {
    if (!ruleCoversSubject(rule, stub)) return [];
    const match = rule.specifier === undefined ? yes : paths.ruleMatches(vars, index);
    return [{ index, rule, position: match, incidental: no, strict: match }];
  });
  const secret = paths.secret(vars.resolved);
  const open = ctx.Not(secret);
  const inside = ctx.And(open, paths.inside(vars.resolved));
  const insideModes = ASKING_MODES.filter((asking) => access === 'read' || asking === 'acceptEdits');
  const askingModeDefaults: ModeDefault[] = [
    { modes: insideModes, allow: inside },
    { modes: ASKING_MODES.filter((asking) => !insideModes.includes(asking)), allow: no },
  ].filter((entry) => entry.modes.length > 0);
  return {
    tool,
    kind: 'path',
    domain: vars.domain,
    domainNegatives: vars.domainNegatives,
    terms,
    guard: access === 'write' ? paths.protectedWrite(vars.resolved) : no,
    planDeny: mode === 'plan' && access === 'write' ? yes : no,
    secret,
    dynamicAsk: no,
    defaultAllow: bypass ? open : (askingModeDefaults.find((entry) => entry.modes.includes(mode)) as ModeDefault).allow,
    askingModeDefaults,
    witness: (read) => ({ kind: 'path', tool, access, requested: read(vars.requested), resolved: read(vars.resolved) }),
    bind: (witness) => (witness.kind === 'path' ? [vars.requested.eq(smt.stringValue(witness.requested)), vars.resolved.eq(smt.stringValue(witness.resolved))] : []),
    resolvedTerm: vars.resolved,
    commandTerm: undefined,
  };
};

export type RuleEffectCase = { readonly base: Bool; readonly negatives: readonly Bool[] };
export type RuleEffectCases = { cases: RuleEffectCase[]; unlessDefaultAllows: boolean };

export const ruleEffectCases = (models: DecisionModels, subject: SubjectModel, term: RuleTerms): RuleEffectCases => {
  const { smt } = models;
  const ctx = smt.ctx;
  const others = subject.terms.filter((other) => other.index !== term.index);
  const ofEffect = (effect: PermissionRule['effect']): RuleTerms[] => others.filter((other) => other.rule.effect === effect);
  const denyPositions = ofEffect('deny').map((other) => other.position);
  const denyIncidentals = ofEffect('deny').map((other) => other.incidental);
  const askMatches = ofEffect('ask').flatMap((other) => [other.position, other.incidental]);
  const allowMatches = ofEffect('allow').map((other) => other.strict);
  const guards = [subject.guard, subject.dynamicAsk];
  switch (term.rule.effect) {
    case 'allow':
      return { cases: [{ base: term.strict, negatives: [...guards, ...denyPositions, ...denyIncidentals, ...askMatches, ...allowMatches] }], unlessDefaultAllows: true };
    case 'deny': {
      const cases: RuleEffectCase[] = [{ base: term.position, negatives: denyPositions }];
      if (!ctx.isFalse(term.incidental)) cases.push({ base: term.incidental, negatives: [term.position, ...guards, ...denyPositions, ...denyIncidentals, ...askMatches] });
      return { cases, unlessDefaultAllows: false };
    }
    case 'ask': {
      const base = ctx.isFalse(term.incidental) ? term.position : ctx.Or(term.position, term.incidental);
      return { cases: [{ base, negatives: [...guards, ...denyPositions, ...denyIncidentals, ...askMatches] }], unlessDefaultAllows: false };
    }
  }
};

type OutcomeGuards = { readonly guard: Bool; readonly secret: Bool; readonly dynamicAsk: Bool; readonly defaultAllow: Bool };

const outcomeFrom = (models: DecisionModels, subject: SubjectModel, live: readonly RuleTerms[], guards: OutcomeGuards): Outcome => {
  const { smt, mode } = models;
  const ctx = smt.ctx;
  const bypass = mode === 'bypassPermissions';
  const ofEffect = (effect: PermissionRule['effect']): RuleTerms[] => live.filter((term) => term.rule.effect === effect);

  const denyPosition = anyOf(smt, ofEffect('deny').map((term) => term.position));
  const denyIncidental = anyOf(smt, ofEffect('deny').map((term) => ctx.And(ctx.Not(term.position), term.incidental)));
  const askMatch = anyOf(smt, ofEffect('ask').map((term) => ctx.Or(term.position, term.incidental)));
  const governingAskMatch = anyOf(smt, ofEffect('ask').filter((term) => isGoverning(term.rule)).map((term) => ctx.Or(term.position, term.incidental)));
  const allowMatch = anyOf(smt, ofEffect('allow').map((term) => term.strict));

  const denied = bypass ? ctx.Or(denyPosition, denyIncidental) : denyPosition;
  const refused = ctx.Or(denied, subject.planDeny);
  const open = ctx.Not(refused);
  const guarded = ctx.And(open, guards.guard);
  const afterGuard = ctx.And(open, ctx.Not(guards.guard));
  const asked = ctx.And(afterGuard, askMatch);
  const afterAsk = ctx.And(afterGuard, ctx.Not(askMatch));
  const incidentalAsk = ctx.And(afterAsk, denyIncidental);
  const afterIncidental = ctx.And(afterAsk, ctx.Not(denyIncidental));
  const allowedByRule = ctx.And(afterIncidental, allowMatch);
  const leftToDefault = ctx.And(afterIncidental, ctx.Not(allowMatch));
  const overridable = bypass ? ctx.And(asked, ctx.Not(governingAskMatch)) : ctx.Bool.val(false);
  const secretDenied = ctx.And(ctx.Or(leftToDefault, overridable), guards.secret);
  const deny = ctx.Or(refused, secretDenied);
  const allowedByDefault = ctx.And(leftToDefault, ctx.Not(guards.secret), guards.defaultAllow);
  const askedByDefault = ctx.And(leftToDefault, ctx.Not(guards.secret), ctx.Not(guards.defaultAllow));
  const askOverridden = ctx.And(overridable, ctx.Not(guards.secret));
  const askHeld = bypass ? ctx.And(asked, governingAskMatch) : asked;
  const dynamicAsk = ctx.And(open, guards.dynamicAsk);
  const allow = ctx.And(ctx.Or(allowedByRule, allowedByDefault, askOverridden), ctx.Not(dynamicAsk));
  const ask = ctx.Or(guarded, askHeld, incidentalAsk, askedByDefault, dynamicAsk);
  return {
    deny,
    ask,
    allow,
    allowedByRule,
    allowedByDefault,
    secretDenied,
    byDefault: ctx.And(ctx.Or(allowedByDefault, askedByDefault), ctx.Not(dynamicAsk)),
    guarded,
    asked,
    incidentalAsk,
    viaPaths: dynamicAsk,
    undecidedByDenyOrAsk: afterIncidental,
  };
};

export type EvaluatedOutcome = {
  readonly deny: boolean;
  readonly ask: boolean;
  readonly allow: boolean;
  readonly allowedByRule: boolean;
  readonly allowedByDefault: boolean;
  readonly secretDenied: boolean;
  readonly byDefault: boolean;
  readonly guarded: boolean;
  readonly asked: boolean;
  readonly incidentalAsk: boolean;
  readonly viaPaths: boolean;
  readonly undecidedByDenyOrAsk: boolean;
};

/**
 * Evaluate a subject's outcome in pure JS booleans with short-circuiting so
 * Z3 only evaluates the atomic predicates actually needed for the witness.
 */
export const evaluateOutcome = (
  models: DecisionModels,
  subject: SubjectModel,
  evalAtom: (term: Bool) => boolean,
  excluded: ReadonlySet<number> = new Set(),
): EvaluatedOutcome => {
  const bypass = models.mode === 'bypassPermissions';
  const live = subject.terms.filter((term) => !excluded.has(term.index));
  const ofEffect = (effect: PermissionRule['effect']): RuleTerms[] => live.filter((term) => term.rule.effect === effect);

  const denyTerms = ofEffect('deny');
  const askTerms = ofEffect('ask');
  const allowTerms = ofEffect('allow');

  let cachedDenyIncidental: boolean | undefined;
  const getDenyIncidental = (): boolean => (cachedDenyIncidental ??= denyTerms.some((term) => !evalAtom(term.position) && evalAtom(term.incidental)));

  const denyPosition = denyTerms.some((term) => evalAtom(term.position));
  const denied = bypass ? denyPosition || getDenyIncidental() : denyPosition;
  const refused = denied || evalAtom(subject.planDeny);
  const open = !refused;
  const guarded = open && evalAtom(subject.guard);
  const afterGuard = open && !guarded;
  const asked = afterGuard && askTerms.some((term) => evalAtom(term.position) || evalAtom(term.incidental));
  const afterAsk = afterGuard && !asked;
  const incidentalAsk = afterAsk && getDenyIncidental();
  const afterIncidental = afterAsk && !incidentalAsk;
  const allowedByRule = afterIncidental && allowTerms.some((term) => evalAtom(term.strict));
  const leftToDefault = afterIncidental && !allowedByRule;
  const governingAskMatch = bypass && asked && askTerms.some((term) => isGoverning(term.rule) && (evalAtom(term.position) || evalAtom(term.incidental)));
  const overridable = bypass && asked && !governingAskMatch;
  const secretDenied = (leftToDefault || overridable) && evalAtom(subject.secret);
  const deny = refused || secretDenied;
  const allowedByDefault = leftToDefault && !secretDenied && evalAtom(subject.defaultAllow);
  const askedByDefault = leftToDefault && !secretDenied && !allowedByDefault;
  const askOverridden = overridable && !secretDenied;
  const askHeld = bypass ? asked && governingAskMatch : asked;
  const dynamicAsk = open && evalAtom(subject.dynamicAsk);
  const allow = (allowedByRule || allowedByDefault || askOverridden) && !dynamicAsk;
  const ask = guarded || askHeld || incidentalAsk || askedByDefault || dynamicAsk;
  return {
    deny,
    ask,
    allow,
    allowedByRule,
    allowedByDefault,
    secretDenied,
    byDefault: (allowedByDefault || askedByDefault) && !dynamicAsk,
    guarded,
    asked,
    incidentalAsk,
    viaPaths: dynamicAsk,
    undecidedByDenyOrAsk: afterIncidental,
  };
};

export const outcomeOf = (models: DecisionModels, subject: SubjectModel, excluded: ReadonlySet<number> = new Set()): Outcome =>
  outcomeFrom(models, subject, subject.terms.filter((term) => !excluded.has(term.index)), subject);

export type TseitinOutcome = { readonly defs: readonly Bool[]; readonly terms: readonly RuleTerms[]; readonly outcome: Outcome };

let tseitinId = 0;

/**
 * Bind Boolean proxy variables to each rule/guard membership expression so Z3's
 * CDCL solver can reason propositionally before rewriting string regexes.
 */
export const tseitinOutcome = (models: DecisionModels, subject: SubjectModel, excluded: ReadonlySet<number> = new Set()): TseitinOutcome => {
  const ctx = models.smt.ctx;
  const runId = (tseitinId += 1);
  const defs: Bool[] = [];
  const proxy = (name: string, expr: Bool): Bool => {
    if (ctx.isTrue(expr) || ctx.isFalse(expr)) return expr;
    const variable = ctx.Bool.const(`ts_${runId}_${name}`);
    defs.push(variable.eq(expr));
    return variable;
  };
  const live = subject.terms
    .filter((term) => !excluded.has(term.index))
    .map((term): RuleTerms => {
      const position = proxy(`p_${term.index}`, term.position);
      const incidental = term.incidental === term.position ? position : proxy(`i_${term.index}`, term.incidental);
      const strict = term.strict === term.position ? position : proxy(`s_${term.index}`, term.strict);
      return { index: term.index, rule: term.rule, position, incidental, strict };
    });
  const guards: OutcomeGuards = {
    guard: proxy('guard', subject.guard),
    secret: proxy('secret', subject.secret),
    dynamicAsk: proxy('dynamicAsk', subject.dynamicAsk),
    defaultAllow: proxy('defaultAllow', subject.defaultAllow),
  };
  return { defs, terms: live, outcome: outcomeFrom(models, subject, live, guards) };
};
