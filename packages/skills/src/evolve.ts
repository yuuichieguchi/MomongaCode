import { canonicalJson, sha256Hex } from '@momonga/foundation';
import type { LedgerVerificationStatus, SkillPolicySpec, VigilTraceCondition } from '@momonga/protocol';
import { parseSkillFile } from './frontmatter.ts';
import { parseSkillPolicy } from './policy.ts';
import { isValidSkillName } from './scan.ts';

export type SkillSourceToolStep = {
  readonly seq: number;
  readonly tool: string;
  readonly summary: string;
  readonly status: 'completed' | 'failed';
  readonly readPaths: readonly string[];
  readonly writePaths: readonly string[];
  readonly usesNetwork: boolean;
};

export type SkillSourceCheck = {
  readonly command: string;
  readonly exitCode?: number;
  readonly outcome: string;
};

export type SkillDistillSource = {
  readonly runId: string;
  readonly userPrompt: string;
  readonly ledgerStatus: LedgerVerificationStatus;
  readonly ledgerFindingsCount: number;
  readonly tainted: boolean;
  readonly taintReasons: readonly string[];
  readonly steps: readonly SkillSourceToolStep[];
  readonly verifiedChecks: readonly SkillSourceCheck[];
  readonly deniedTools: readonly string[];
};

export type SkillDistillOptions = {
  readonly name: string;
  readonly description?: string;
  readonly allowTainted?: boolean;
};

export type VerifiedSkillDraft = {
  readonly name: string;
  readonly description: string;
  readonly policy: SkillPolicySpec;
  readonly policySha256: string;
  readonly markdown: string;
  readonly provenance: {
    readonly runId: string;
    readonly ledgerStatus: LedgerVerificationStatus;
    readonly verifiedChecksCount: number;
    readonly stepsCount: number;
    readonly tainted: boolean;
  };
};

export type SkillDistillResult =
  | { readonly ok: true; readonly draft: VerifiedSkillDraft; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly reasons: readonly string[] };

const SECRET_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\.|$)/i,
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /(?:^|\/)\.aws(?:\/|$)/i,
  /(?:^|\/)\.gnupg(?:\/|$)/i,
  /(?:^|\/)\.git(?:\/|$)/i,
  /(?:^|\/)id_(?:rsa|ed25519|ecdsa)(?:\.pub)?$/i,
  /(?:^|\/)(?:credentials|secrets?)\.(?:json|ya?ml|toml|txt|pem|key)$/i,
  /\.pem$/i,
  /\.key$/i,
];

const NETWORK_TOOLS = new Set(['WebFetch', 'WebSearch']);

const isSensitivePath = (filePath: string): boolean => {
  const normalized = filePath.replaceAll('\\', '/').trim();
  if (normalized === '' || normalized.startsWith('/') || normalized.includes('..')) return true;
  return SECRET_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
};

const normalizeRelPath = (raw: string): string => raw.replaceAll('\\', '/').replace(/^\.\//, '').trim();

const yamlString = (value: string): string => JSON.stringify(value);

const defaultDescriptionOf = (source: SkillDistillSource): string => {
  const clean = source.userPrompt.replace(/\s+/g, ' ').trim();
  if (clean === '') return `Verified procedure distilled from run ${source.runId}`;
  const clipped = clean.length > 140 ? `${clean.slice(0, 137)}...` : clean;
  return `Verified procedure: ${clipped}`;
};

const renderPolicyYaml = (policy: SkillPolicySpec): string[] => {
  const lines: string[] = ['policy:'];
  if (policy.tools !== undefined) {
    lines.push('  tools:');
    for (const tool of policy.tools) lines.push(`    - ${yamlString(tool)}`);
  }
  if (policy.deny !== undefined && policy.deny.length > 0) {
    lines.push('  deny:');
    for (const denied of policy.deny) lines.push(`    - ${yamlString(denied)}`);
  }
  if (policy.paths !== undefined && ((policy.paths.read?.length ?? 0) > 0 || (policy.paths.write?.length ?? 0) > 0)) {
    lines.push('  paths:');
    if (policy.paths.read !== undefined && policy.paths.read.length > 0) {
      lines.push('    read:');
      for (const p of policy.paths.read) lines.push(`      - ${yamlString(p)}`);
    }
    if (policy.paths.write !== undefined && policy.paths.write.length > 0) {
      lines.push('    write:');
      for (const p of policy.paths.write) lines.push(`      - ${yamlString(p)}`);
    }
  }
  if (policy.network !== undefined) {
    lines.push(`  network: ${policy.network}`);
  }
  if (policy.trace !== undefined && policy.trace.length > 0) {
    lines.push('  trace:');
    for (const cond of policy.trace) {
      lines.push(`    - kind: ${cond.kind}`);
      if (cond.kind === 'forbid_flow') {
        lines.push(`      from: ${yamlString(cond.from)}`);
        lines.push(`      to: ${yamlString(cond.to)}`);
      } else if (cond.kind === 'never_after') {
        lines.push(`      trigger: ${yamlString(cond.trigger)}`);
        lines.push(`      forbid: ${yamlString(cond.forbid)}`);
      } else {
        lines.push(`      action: ${yamlString(cond.action)}`);
        lines.push(`      required: ${yamlString(cond.required)}`);
      }
      if (cond.reason !== undefined) lines.push(`      reason: ${yamlString(cond.reason)}`);
    }
  }
  return lines;
};

export const renderVerifiedSkillMarkdown = (
  name: string,
  description: string,
  policy: SkillPolicySpec,
  source: SkillDistillSource,
  policySha256: string,
): string => {
  const succeeded = source.steps.filter((s) => s.status === 'completed');
  const lines: string[] = [
    '---',
    `name: ${name}`,
    `description: ${yamlString(description)}`,
    ...renderPolicyYaml(policy),
    '---',
    '',
    `# ${name}`,
    '',
    '## Purpose',
    '',
    description,
    '',
    '## Verified Procedure',
    '',
  ];

  succeeded.forEach((step, index) => {
    lines.push(`${index + 1}. **${step.tool}**: ${step.summary.replace(/\s+/g, ' ').trim()}`);
  });

  if (source.verifiedChecks.length > 0) {
    lines.push('', '## Verification Checks', '');
    for (const check of source.verifiedChecks) {
      lines.push(`- \`${check.command}\` (${check.outcome}, exit ${check.exitCode ?? 0})`);
    }
  }

  lines.push(
    '',
    '## Provenance',
    '',
    `- Source run: \`${source.runId}\``,
    `- Execution ledger: \`${source.ledgerStatus}\``,
    `- Policy SHA-256: \`${policySha256}\``,
    `- Tainted: \`${String(source.tainted)}\``,
    '',
  );
  return lines.join('\n');
};

export const distillVerifiedSkill = (
  source: SkillDistillSource,
  options: SkillDistillOptions,
): SkillDistillResult => {
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (!isValidSkillName(options.name)) {
    reasons.push(`invalid skill name ${JSON.stringify(options.name)}: must be 1 to 64 lowercase letters, digits, and single hyphens`);
  }

  if (source.ledgerStatus === 'tampered' || source.ledgerStatus === 'key_missing' || source.ledgerFindingsCount > 0) {
    reasons.push(`source run ${source.runId} has an unverified execution ledger (status=${source.ledgerStatus}, findings=${source.ledgerFindingsCount})`);
  }

  if (source.tainted && options.allowTainted !== true) {
    const detail = source.taintReasons.length > 0 ? ` (${source.taintReasons.join(', ')})` : '';
    reasons.push(`source run ${source.runId} was tainted by untrusted input${detail}; refusing to evolve a skill from tainted execution`);
  }

  const succeededSteps = source.steps.filter((step) => step.status === 'completed');
  if (succeededSteps.length === 0) {
    reasons.push(`source run ${source.runId} has no completed tool steps to distill into a reusable procedure`);
  }

  const deniedSet = new Set(source.deniedTools);
  const tools = new Set<string>();
  const readPaths = new Set<string>();
  const writePaths = new Set<string>();
  let usesNetwork = false;

  for (const step of succeededSteps) {
    if (deniedSet.has(step.tool)) {
      reasons.push(`source run step ${step.seq} used denied tool "${step.tool}", violating monotonic narrowing`);
      continue;
    }
    tools.add(step.tool);
    if (step.usesNetwork || NETWORK_TOOLS.has(step.tool)) usesNetwork = true;
    for (const raw of step.readPaths) {
      const rel = normalizeRelPath(raw);
      if (isSensitivePath(rel)) {
        reasons.push(`source run read sensitive or outside path "${raw}", which cannot be encoded into a verified skill`);
      } else {
        readPaths.add(rel);
      }
    }
    for (const raw of step.writePaths) {
      const rel = normalizeRelPath(raw);
      if (isSensitivePath(rel)) {
        reasons.push(`source run wrote sensitive or outside path "${raw}", which cannot be encoded into a verified skill`);
      } else {
        writePaths.add(rel);
      }
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }

  const sortedTools = [...tools].sort();
  const sortedRead = [...readPaths].sort();
  const sortedWrite = [...writePaths].sort();
  const trace: VigilTraceCondition[] = [
    { kind: 'forbid_flow', from: 'secret_read', to: 'network', reason: 'Prevent secret exfiltration in evolved skill' },
  ];

  const policy: SkillPolicySpec = {
    tools: sortedTools,
    ...(sortedRead.length > 0 || sortedWrite.length > 0
      ? {
          paths: {
            ...(sortedRead.length > 0 ? { read: sortedRead } : {}),
            ...(sortedWrite.length > 0 ? { write: sortedWrite } : {}),
          },
        }
      : {}),
    network: usesNetwork ? 'allow' : 'deny',
    trace,
  };

  const parsedPolicy = parseSkillPolicy(policy);
  if (parsedPolicy.kind !== 'valid') {
    return { ok: false, reasons: [`synthesized skill policy failed validation: ${parsedPolicy.kind === 'invalid' ? parsedPolicy.reason : 'absent'}`] };
  }
  warnings.push(...parsedPolicy.warnings);

  const description = (options.description?.trim() ?? '') !== '' ? options.description!.trim() : defaultDescriptionOf(source);
  const policySha256 = sha256Hex(canonicalJson(parsedPolicy.policy));
  const markdown = renderVerifiedSkillMarkdown(options.name, description, parsedPolicy.policy, source, policySha256);

  const roundTrip = parseSkillFile(markdown);
  if (roundTrip.kind !== 'parsed') {
    return { ok: false, reasons: [`generated SKILL.md failed frontmatter round-trip check: ${roundTrip.reason}`] };
  }
  const reparsedPolicy = parseSkillPolicy(roundTrip.fields['policy']);
  if (reparsedPolicy.kind !== 'valid') {
    return { ok: false, reasons: [`generated SKILL.md failed policy round-trip check: ${reparsedPolicy.kind === 'invalid' ? reparsedPolicy.reason : 'absent'}`] };
  }

  return {
    ok: true,
    draft: {
      name: options.name,
      description,
      policy: parsedPolicy.policy,
      policySha256,
      markdown,
      provenance: {
        runId: source.runId,
        ledgerStatus: source.ledgerStatus,
        verifiedChecksCount: source.verifiedChecks.length,
        stepsCount: succeededSteps.length,
        tainted: source.tainted,
      },
    },
    warnings,
  };
};
