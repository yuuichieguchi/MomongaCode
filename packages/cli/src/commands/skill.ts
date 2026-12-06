import path from 'node:path';
import type { MomongaPaths } from '@momonga/foundation';
import type { SkillsInspectResponse } from '@momonga/protocol';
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

/** Distill a completed run into a least-privilege skill, prove its VIGIL/SkillGuard contracts with Z3 via runtime, and save it. */
export const skillEvolve = async (
  ports: CliPorts,
  paths: MomongaPaths,
  options: SkillEvolveOptions,
): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const runtime = connectRuntime(ports, paths);
  try {
    const runId = options.runId ?? (await latestRunIdOf(runtime, ports.cwd));
    const evolved = await runtime.evolveSkill(
      runId,
      {
        project: ports.cwd,
        name: options.name,
        ...(options.description === undefined ? {} : { description: options.description }),
      },
      ports.interrupt,
    );

    if (!evolved.ok) {
      if (evolved.stage === 'distill') {
        const reasons = evolved.reasons ?? [];
        const report = { ok: false, stage: 'distill', runId, name: options.name, reasons };
        ports.stdout.write(
          options.json
            ? `${JSON.stringify(report)}\n`
            : `Skill evolution refused for "${options.name}" (run ${runId}):\n${reasons.map((r) => `  - ${r}`).join('\n')}\n`,
        );
        return 1;
      }
      const findings = evolved.findings ?? [];
      const report = {
        ok: false,
        stage: 'z3',
        runId,
        name: evolved.name,
        findings,
        properties: evolved.z3 ?? [],
      };
      ports.stdout.write(
        options.json
          ? `${JSON.stringify(report)}\n`
          : `Z3 contract verification failed for evolved skill "${evolved.name}":\n${findings.map((f) => `  - ${f}`).join('\n')}\n`,
      );
      return 1;
    }

    const baseRoot = options.user ? paths.skills : path.join(ports.cwd, '.momonga', 'skills');
    const skillFile = path.join(baseRoot, evolved.name, 'SKILL.md');

    if (!options.dryRun) {
      if (await ports.files.exists(skillFile)) {
        const msg = `${skillFile} already exists, so it is not overwritten`;
        ports.stdout.write(options.json ? `${JSON.stringify({ ok: false, stage: 'write', reason: msg })}\n` : `${msg}\n`);
        return 1;
      }
      await ports.files.mkdir(path.dirname(skillFile));
      await ports.files.writeTextAtomically(skillFile, evolved.markdown, 0o644);
    }

    const report = {
      ok: true,
      dryRun: options.dryRun,
      runId,
      name: evolved.name,
      path: skillFile,
      policySha256: evolved.policySha256,
      policy: evolved.policy,
      z3: evolved.z3,
      warnings: evolved.warnings,
    };

    if (options.json) {
      ports.stdout.write(`${JSON.stringify(report)}\n`);
    } else {
      const z3Summary = evolved.z3.length > 0 ? evolved.z3.map((r) => `${r.id}=${r.status}`).join(', ') : 'proved';
      const lines = [
        `${options.dryRun ? 'Verified skill preview (dry-run)' : 'Evolved and verified skill'}: ${evolved.name}`,
        `  run: ${runId} (ledger: ${evolved.ledgerStatus}, checks: ${evolved.verifiedChecksCount})`,
        `  z3: ${z3Summary}`,
        `  policy sha256: ${evolved.policySha256}`,
        `  path: ${skillFile}`,
      ];
      if (options.dryRun) lines.push('', evolved.markdown);
      ports.stdout.write(`${lines.join('\n')}\n`);
    }
    return 0;
  } finally {
    await runtime.close();
  }
};
