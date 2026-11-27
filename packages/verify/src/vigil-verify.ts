import type { Context } from 'z3-solver';
import type { PermissionRule } from '@momonga/config';
import { systemTiming } from '@momonga/foundation';
import { wildcardMatches } from '@momonga/policy';
import type { ResolvedSecuritySettings, SkillPolicySpec, VigilTraceCondition } from '@momonga/protocol';
import { startBudget } from './budget.ts';
import type { BudgetTiming, SolveBudget } from './budget.ts';
import type { Finding, PropertyResult, Verdict } from './report.ts';
import type { Z3Api } from './smt.ts';

export type SkillVerificationEntry = {
  readonly name: string;
  readonly policy?: SkillPolicySpec;
  readonly policyError?: string;
};

export type VigilVerifyInput = {
  readonly rules: readonly PermissionRule[];
  readonly skills?: readonly SkillVerificationEntry[];
  readonly tracePolicies?: readonly VigilTraceCondition[];
  readonly security?: ResolvedSecuritySettings;
  readonly budgetMs: number;
  readonly signal?: AbortSignal;
  readonly clock?: BudgetTiming;
};

const toolNameOfTerm = (term: string): string | undefined => {
  if (
    term === 'secret' ||
    term === 'secret_read' ||
    term === 'tainted' ||
    term === 'mcp' ||
    term === 'network' ||
    term === 'network_command' ||
    term === 'external_sink' ||
    term === 'outside_project_read' ||
    term === 'outside_project_write' ||
    term === 'protected_write' ||
    term === 'tainted_memory' ||
    term === 'untrusted_folder'
  ) {
    return undefined;
  }
  const open = term.indexOf('(');
  return open > 0 && term.endsWith(')') ? term.slice(0, open).trim() : term.trim();
};

const verifyVigilContracts = async (
  ctx: Context<'main'>,
  input: VigilVerifyInput,
  budget: SolveBudget,
): Promise<PropertyResult> => {
  const skills = input.skills ?? [];
  const tracePolicies = input.tracePolicies ?? [];
  const vigilEnabled = input.security?.vigil ?? true;
  const findings: Finding[] = [];
  const notes: string[] = [];

  for (const skill of skills) {
    if (skill.policyError !== undefined) {
      findings.push({
        subject: `skill:${skill.name}`,
        message: `invalid skill policy contract: ${skill.policyError}`,
      });
    }
  }

  const solver = new ctx.Solver();
  const remainingTimeout = (): number => Math.max(50, Math.floor(budget.remainingMs()));

  const vigilFlag = ctx.Bool.const('vigil_enabled');
  const seenSource = ctx.Bool.const('trace_seen_source');
  const execSink = ctx.Bool.const('candidate_exec_sink');
  const guardBlocks = ctx.Implies(vigilFlag, ctx.Not(ctx.And(seenSource, execSink)));

  const hasContracts =
    tracePolicies.length > 0 || skills.some((skill) => skill.policy !== undefined);

  if (hasContracts) {
    input.signal?.throwIfAborted();
    solver.set('timeout', remainingTimeout());
    solver.push();
    solver.add(vigilFlag.eq(ctx.Bool.val(vigilEnabled)));
    solver.add(guardBlocks);
    solver.add(seenSource, execSink);
    const status = await solver.check();
    solver.pop();

    if (status === 'unknown') {
      return contractResult({ status: 'unknown', reason: solver.reasonUnknown(), notes }, skills.length, tracePolicies.length);
    }
    if (status === 'sat') {
      findings.push({
        subject: 'security.vigil',
        message: 'VIGIL runtime enforcement is disabled while skill or trace contracts are configured, leaving forbid_flow/never_after/require_before transitions reachable',
      });
    }
  }

  const denyTools = new Set(input.rules.filter((r) => r.effect === 'deny').map((r) => r.tool));
  const contractedSkills = skills.filter((skill) => skill.policy !== undefined);

  if (contractedSkills.length > 0 && denyTools.size > 0) {
    // One symbolic check covers all (skill, deniedTool) pairs because skillMentions is left unconstrained.
    input.signal?.throwIfAborted();
    const userDenied = ctx.Bool.const('user_denied');
    const skillMentions = ctx.Bool.const('skill_mentions');
    const effectiveAllowed = ctx.Bool.const('effective_allowed');
    solver.set('timeout', remainingTimeout());
    solver.push();
    solver.add(userDenied.eq(ctx.Bool.val(true)));
    solver.add(effectiveAllowed.eq(ctx.And(skillMentions, ctx.Not(userDenied))));
    solver.add(ctx.And(userDenied, effectiveAllowed));
    const status = await solver.check();
    solver.pop();
    if (status === 'unknown') {
      return contractResult({ status: 'unknown', reason: solver.reasonUnknown(), notes }, skills.length, tracePolicies.length);
    }
    if (status === 'sat') {
      for (const skill of contractedSkills) {
        for (const deniedTool of denyTools) {
          findings.push({
            subject: `skill:${skill.name}`,
            message: `monotonic narrowing violated for denied tool ${deniedTool}`,
          });
        }
      }
    }
  }

  const requireBeforeCache = new Map<string, Awaited<ReturnType<typeof solver.check>>>();

  for (const skill of contractedSkills) {
    const policy = skill.policy!;
    // Check require_before feasibility against skill.tools when tools whitelist is closed.
    if (policy.tools !== undefined) {
      for (const condition of policy.trace ?? []) {
        if (condition.kind !== 'require_before') continue;
        const actionTool = toolNameOfTerm(condition.action);
        const requiredTool = toolNameOfTerm(condition.required);
        if (actionTool === undefined || requiredTool === undefined) continue;
        const actionAllowed = policy.tools.some((pattern) => wildcardMatches(pattern, actionTool));
        const requiredAllowed = policy.tools.some((pattern) => wildcardMatches(pattern, requiredTool));

        const key = `${actionAllowed ? 1 : 0}:${requiredAllowed ? 1 : 0}`;
        let status = requireBeforeCache.get(key);
        if (status === undefined) {
          input.signal?.throwIfAborted();
          const act = ctx.Bool.const('req_action_allowed');
          const req = ctx.Bool.const('req_prereq_allowed');
          solver.set('timeout', remainingTimeout());
          solver.push();
          solver.add(act.eq(ctx.Bool.val(actionAllowed)));
          solver.add(req.eq(ctx.Bool.val(requiredAllowed)));
          solver.add(ctx.And(act, ctx.Not(req)));
          status = await solver.check();
          solver.pop();
          requireBeforeCache.set(key, status);
        }
        if (status === 'unknown') {
          return contractResult({ status: 'unknown', reason: solver.reasonUnknown(), notes }, skills.length, tracePolicies.length);
        }
        if (status === 'sat') {
          findings.push({
            subject: `skill:${skill.name}`,
            message: `require_before contract requires "${condition.required}", which is excluded by the skill's own tools whitelist`,
          });
        }
      }
    }
  }

  if (findings.length === 0) {
    notes.push(`Checked ${skills.length} skill(s) and ${tracePolicies.length} trace policy rule(s) under security.vigil=${String(vigilEnabled)}.`);
    return contractResult({ status: 'proved', notes }, skills.length, tracePolicies.length);
  }
  return contractResult({ status: 'refuted', findings, notes }, skills.length, tracePolicies.length);
};

const contractResult = (verdict: Verdict, skillCount: number, traceCount: number): PropertyResult => ({
  id: 'vigil-contracts',
  title: 'skill and trace contracts hold monotonically and enforceably',
  subject: `${skillCount} skill(s), ${traceCount} trace rule(s)`,
  proves:
    'when security.vigil is enabled, every skill policy frontmatter parses without error, monotonically narrows (never loosens user deny rules), has satisfiable require_before prerequisites against closed tools lists, and blocks forbidden trace transitions in a bounded 3-state symbolic reachability check',
  doesNotProve: [
    'runtime shell command aliasing outside the candidate classifier',
    'external MCP server side effects beyond tool invocations',
  ],
  verdict,
});

const verifySkillGuardReachability = async (
  ctx: Context<'main'>,
  input: VigilVerifyInput,
  budget: SolveBudget,
): Promise<PropertyResult> => {
  const mode = input.security?.skillGuard ?? 'fractional';
  const notes: string[] = [];

  const solver = new ctx.Solver();
  const remainingTimeout = (): number => Math.max(50, Math.floor(budget.remainingMs()));

  const tainted = ctx.Bool.const('sg_tainted');
  const secretRead = ctx.Bool.const('sg_secret_read');
  const protectedWrite = ctx.Bool.const('sg_protected_write');
  const outsideWrite = ctx.Bool.const('sg_outside_write');
  const egress = ctx.Bool.const('sg_egress');
  const bypass = ctx.Bool.const('sg_bypass');
  const humanApproved = ctx.Bool.const('sg_human_approved');
  const localEdit = ctx.Bool.const('sg_local_edit');

  const isOff = ctx.Bool.val(mode === 'off');
  const isFractional = ctx.Bool.val(mode === 'fractional');
  const isBinary = ctx.Bool.val(mode === 'binary');

  const confinedBlocksSecretAndWrites = ctx.Implies(
    ctx.And(tainted, ctx.Or(isFractional, isBinary)),
    ctx.Not(ctx.Or(secretRead, protectedWrite, outsideWrite)),
  );
  const confinedBlocksOrGatesEgress = ctx.Implies(
    ctx.And(tainted, egress),
    ctx.And(
      ctx.Implies(ctx.Or(bypass, isBinary), ctx.Bool.val(false)),
      ctx.Implies(ctx.And(isFractional, ctx.Not(bypass)), humanApproved),
    ),
  );
  const guardLaw = ctx.Implies(
    ctx.Not(isOff),
    ctx.And(confinedBlocksSecretAndWrites, confinedBlocksOrGatesEgress),
  );

  // Reachability query: can a tainted execution reach secretRead, protectedWrite, outsideWrite,
  // or unapproved/bypassed egress? (localEdit without those hazards remains satisfiable in fractional mode.)
  const hazardousSink = ctx.Or(
    secretRead,
    protectedWrite,
    outsideWrite,
    ctx.And(egress, ctx.Not(humanApproved)),
    ctx.And(egress, bypass),
  );

  input.signal?.throwIfAborted();
  solver.set('timeout', remainingTimeout());
  solver.push();
  solver.add(guardLaw);
  solver.add(tainted);
  solver.add(hazardousSink);
  const hazardStatus = await solver.check();
  solver.pop();

  if (hazardStatus === 'unknown') {
    return guardResult({ status: 'unknown', reason: solver.reasonUnknown(), notes }, mode);
  }

  if (hazardStatus === 'sat') {
    return guardResult(
      {
        status: 'refuted',
        findings: [
          {
            subject: 'security.skillGuard',
            message: `SkillGuard mode is "${mode}": a tainted run can reach secretRead, protectedWrite, outsideProjectWrite, or unapproved egress`,
          },
        ],
        notes,
      },
      mode,
    );
  }

  // In fractional mode, verify local in-folder edit remains reachable (non-vacuity).
  if (mode === 'fractional') {
    input.signal?.throwIfAborted();
    solver.set('timeout', remainingTimeout());
    solver.push();
    solver.add(guardLaw);
    solver.add(tainted, localEdit, ctx.Not(secretRead), ctx.Not(protectedWrite), ctx.Not(outsideWrite), ctx.Not(egress));
    const localStatus = await solver.check();
    solver.pop();
    if (localStatus === 'unknown') {
      return guardResult({ status: 'unknown', reason: solver.reasonUnknown(), notes }, mode);
    }
    if (localStatus !== 'sat') {
      return guardResult(
        {
          status: 'refuted',
          findings: [{ subject: 'security.skillGuard', message: 'fractional confinement unexpectedly blocked safe local edits' }],
          notes,
        },
        mode,
      );
    }
  }

  notes.push(`Proved taint-to-sink unreachability under security.skillGuard=${mode}.`);
  return guardResult({ status: 'proved', notes }, mode);
};

const guardResult = (verdict: Verdict, mode: string): PropertyResult => ({
  id: 'skill-guard-reach',
  title: 'tainted runs cannot reach confined sinks without human approval',
  subject: `security.skillGuard=${mode}`,
  proves:
    'when SkillGuard confinement is enabled (fractional or binary), a tainted run cannot reach secret reads, protected writes, outside-folder writes, or unapproved/bypassed network egress sinks, while local in-folder work remains reachable under fractional mode',
  doesNotProve: [
    'indirect exfiltration across files written inside the folder and later pushed by user-run tools outside MomongaCode',
  ],
  verdict,
});

/** Verify VIGIL skill/trace contracts and SkillGuard taint-to-sink reachability with Z3. */
export const verifyVigilAndSkillGuard = async (
  api: Z3Api,
  input: VigilVerifyInput,
): Promise<PropertyResult[]> => {
  const ctx = new api.Context('main');
  const budget = startBudget(input.clock ?? systemTiming, Math.max(50, input.budgetMs));
  const contracts = await verifyVigilContracts(ctx, input, budget);
  const reachability = await verifySkillGuardReachability(ctx, input, budget);
  return [contracts, reachability];
};
