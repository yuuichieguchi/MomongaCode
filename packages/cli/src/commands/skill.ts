import path from 'node:path';
import { systemWaitTiming } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import type { SkillPolicySpec, SkillsInspectResponse } from '@momonga/protocol';
import { distillVerifiedSkill } from '@momonga/skills';
import { openZ3, resolveInstalledZ3, verifyVigilAndSkillGuard } from '@momonga/verify';
import type { PropertyResult } from '@momonga/verify';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';
import { latestRunIdOf } from './targets.ts';

export type SkillInspectOptions = {
  name?: string;
  json: boolean;
};

export type SkillEvolveOptions = {
  name: string;
  runId?: string;
  description?: string;
  user: boolean;
  dryRun: boolean;
  json: boolean;
};

const formatSkillInspect = (response: SkillsInspectResponse): string => {
  const lines: string[] = [
    `folder: ${response.project}`,
    `security: vigil=${response.security.vigil ? 'on' : 'off'}, skillGuard=${response.security.skillGuard}`,
  ];
  if (response.tracePolicies.length > 0) {
    lines.push(`tracePolicies (${response.tracePolicies.length}):`);
    for (const cond of response.tracePolicies) {
      lines.push(`  - ${JSON.stringify(cond)}`);
    }
  }
  if (response.skills.length === 0) {
    lines.push('skills: none found in this folder or user home');
    return `${lines.join('\n')}\n`;
  }
  lines.push(`skills (${response.skills.length}):`);
  for (const skill of response.skills) {
    lines.push(`- ${skill.name} (${skill.scope}) [${skill.hasPolicy ? 'contracted' : 'plain'}]`);
    lines.push(`  description: ${skill.description}`);
    lines.push(`  location: ${skill.location}`);
    if (skill.policyError !== undefined) {
      lines.push(`  policyError: ${skill.policyError}`);
    }
    if (skill.policy !== undefined) {
      lines.push(`  policy: ${JSON.stringify(skill.policy)}`);
    }
    if (skill.settingsPolicy !== undefined) {
      lines.push(`  settingsPolicy: ${JSON.stringify(skill.settingsPolicy)}`);
    }
    for (const note of skill.narrowingNotes) {
      lines.push(`  note: ${note}`);
    }
    for (const warning of skill.warnings) {
      lines.push(`  warning: ${warning}`);
    }
  }
  return `${lines.join('\n')}\n`;
};

/** Inspect skills, declarative policy contracts, and active security mode for the current folder. */
export const skillInspect = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: SkillInspectOptions,
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const runtime = connectRuntime(ports, paths);
  try {
    const inspected = await runtime.skillsInspect(ports.cwd, options.name);
    ports.stdout.write(options.json ? `${JSON.stringify(inspected)}\n` : formatSkillInspect(inspected));
    return inspected.skills.some((s) => s.policyError !== undefined) ? 1 : 0;
  } finally {
    await runtime.close();
  }
};

export const verifySkillDraftWithZ3 = async (
  name: string,
  policy: SkillPolicySpec,
  security: SkillsInspectResponse['security'],
  tracePolicies: SkillsInspectResponse['tracePolicies'],
  signal: AbortSignal,
): Promise<{ ok: boolean; results: PropertyResult[]; findings: string[] }> => {
  const z3 = await openZ3({ entry: resolveInstalledZ3(import.meta.url) }, systemWaitTiming);
  try {
    const results = await verifyVigilAndSkillGuard(z3.api, {
      rules: [],
      skills: [{ name, policy }],
      tracePolicies,
      security,
      budgetMs: 10_000,
      signal,
    });
    const findings: string[] = [];
    for (const prop of results) {
      if (prop.verdict.status === 'refuted') {
        for (const f of prop.verdict.findings) findings.push(`${prop.id}: ${f.message}`);
      } else if (prop.verdict.status === 'unknown') {
        findings.push(`${prop.id}: solver returned unknown (${prop.verdict.reason})`);
      }
    }
    return { ok: findings.length === 0, results, findings };
  } finally {
    await z3.close();
  }
};

/** Distill a completed run into a least-privilege skill, prove its VIGIL/SkillGuard contracts with Z3, and save it. */
export const skillEvolve = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: SkillEvolveOptions,
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const runtime = connectRuntime(ports, paths);
  try {
    const runId = options.runId ?? (await latestRunIdOf(runtime, ports.cwd));
    const [source, inspected] = await Promise.all([
      runtime.runSkillSource(runId),
      runtime.skillsInspect(ports.cwd),
    ]);

    const distilled = distillVerifiedSkill(
      {
        ...source,
        deniedTools: [],
      },
      {
        name: options.name,
        ...(options.description === undefined ? {} : { description: options.description }),
      },
    );

    if (!distilled.ok) {
      const report = { ok: false, stage: 'distill', runId, name: options.name, reasons: distilled.reasons };
      ports.stdout.write(
        options.json
          ? `${JSON.stringify(report)}\n`
          : `Skill evolution refused for "${options.name}" (run ${runId}):\n${distilled.reasons.map((r) => `  - ${r}`).join('\n')}\n`,
      );
      return 1;
    }

    const z3Check = await verifySkillDraftWithZ3(
      distilled.draft.name,
      distilled.draft.policy,
      inspected.security,
      inspected.tracePolicies,
      ports.interrupt,
    );

    if (!z3Check.ok) {
      const report = {
        ok: false,
        stage: 'z3',
        runId,
        name: distilled.draft.name,
        findings: z3Check.findings,
        properties: z3Check.results.map((r) => ({ id: r.id, status: r.verdict.status })),
      };
      ports.stdout.write(
        options.json
          ? `${JSON.stringify(report)}\n`
          : `Z3 contract verification failed for evolved skill "${distilled.draft.name}":\n${z3Check.findings.map((f) => `  - ${f}`).join('\n')}\n`,
      );
      return 1;
    }

    const baseRoot = options.user ? path.join(ports.home, 'skills') : path.join(ports.cwd, '.momonga', 'skills');
    const skillFile = path.join(baseRoot, distilled.draft.name, 'SKILL.md');

    if (!options.dryRun) {
      if (await ports.files.exists(skillFile)) {
        const msg = `${skillFile} already exists, so it is not overwritten`;
        ports.stdout.write(options.json ? `${JSON.stringify({ ok: false, stage: 'write', reason: msg })}\n` : `${msg}\n`);
        return 1;
      }
      await ports.files.mkdir(path.dirname(skillFile));
      await ports.files.writeTextAtomically(skillFile, distilled.draft.markdown, 0o644);
    }

    const report = {
      ok: true,
      dryRun: options.dryRun,
      runId,
      name: distilled.draft.name,
      path: skillFile,
      policySha256: distilled.draft.policySha256,
      policy: distilled.draft.policy,
      z3: z3Check.results.map((r) => ({ id: r.id, status: r.verdict.status })),
      warnings: distilled.warnings,
    };

    if (options.json) {
      ports.stdout.write(`${JSON.stringify(report)}\n`);
    } else {
      const lines = [
        `${options.dryRun ? 'Verified skill preview (dry-run)' : 'Evolved and verified skill'}: ${distilled.draft.name}`,
        `  run: ${runId} (ledger: ${source.ledgerStatus}, checks: ${source.verifiedChecks.length})`,
        `  z3: ${z3Check.results.map((r) => `${r.id}=${r.verdict.status}`).join(', ')}`,
        `  policy sha256: ${distilled.draft.policySha256}`,
        `  path: ${skillFile}`,
      ];
      if (options.dryRun) lines.push('', distilled.draft.markdown);
      ports.stdout.write(`${lines.join('\n')}\n`);
    }
    return 0;
  } finally {
    await runtime.close();
  }
};
