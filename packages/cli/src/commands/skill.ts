import type { MomongaPaths } from '@momonga/foundation';
import type { SkillsInspectResponse } from '@momonga/protocol';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { connectRuntime } from '../run/open-session.ts';

export type SkillInspectOptions = {
  name?: string;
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
