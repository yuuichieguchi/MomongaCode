import { describe, expect, it } from 'vitest';
import { distillVerifiedSkill, parseSkillFile, parseSkillPolicy } from '@momonga/skills';
import type { SkillDistillSource } from '@momonga/skills';

const cleanSource = (overrides: Partial<SkillDistillSource> = {}): SkillDistillSource => ({
  runId: 'run-evolve-1',
  userPrompt: 'Run lint and fix formatting issues in src/index.ts',
  ledgerStatus: 'valid',
  ledgerFindingsCount: 0,
  tainted: false,
  taintReasons: [],
  steps: [
    { seq: 1, tool: 'Read', summary: 'Read src/index.ts', status: 'completed', readPaths: ['src/index.ts'], writePaths: [], usesNetwork: false },
    { seq: 2, tool: 'Edit', summary: 'Format src/index.ts', status: 'completed', readPaths: [], writePaths: ['src/index.ts'], usesNetwork: false },
    { seq: 3, tool: 'Bash', summary: 'Run npm run lint', status: 'completed', readPaths: [], writePaths: [], usesNetwork: false },
  ],
  verifiedChecks: [{ command: 'npm run lint', exitCode: 0, outcome: 'passed' }],
  deniedTools: [],
  ...overrides,
});

describe('distillVerifiedSkill', () => {
  it('synthesizes a least-privilege policy contract and valid SKILL.md from a clean verified run', () => {
    const result = distillVerifiedSkill(cleanSource(), { name: 'fix-lint' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.draft.name).toBe('fix-lint');
    expect(result.draft.policy.tools).toEqual(['Bash', 'Edit', 'Read']);
    expect(result.draft.policy.paths?.read).toEqual(['src/index.ts']);
    expect(result.draft.policy.paths?.write).toEqual(['src/index.ts']);
    expect(result.draft.policy.network).toBe('deny');
    expect(result.draft.policy.trace).toHaveLength(1);

    const reparsed = parseSkillFile(result.draft.markdown);
    expect(reparsed.kind).toBe('parsed');
    if (reparsed.kind === 'parsed') {
      expect(reparsed.fields['name']).toBe('fix-lint');
      const pol = parseSkillPolicy(reparsed.fields['policy']);
      expect(pol.kind).toBe('valid');
      if (pol.kind === 'valid') {
        expect(pol.policy.network).toBe('deny');
        expect(pol.policy.tools).toEqual(['Bash', 'Edit', 'Read']);
      }
    }
  });

  it('refuses to evolve a skill from a tainted execution unless explicitly allowed', () => {
    const result = distillVerifiedSkill(
      cleanSource({ tainted: true, taintReasons: ['mcp', 'network_command'] }),
      { name: 'tainted-skill' },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.some((r) => r.includes('tainted'))).toBe(true);
    }
  });

  it('refuses to evolve a skill when the execution ledger is tampered or has findings', () => {
    const result = distillVerifiedSkill(
      cleanSource({ ledgerStatus: 'tampered', ledgerFindingsCount: 1 }),
      { name: 'tampered-skill' },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.some((r) => r.includes('ledger'))).toBe(true);
    }
  });

  it('refuses to evolve a skill that read or wrote sensitive paths like .env or outside paths', () => {
    const envRead = distillVerifiedSkill(
      cleanSource({
        steps: [{ seq: 1, tool: 'Read', summary: 'Read .env', status: 'completed', readPaths: ['.env'], writePaths: [], usesNetwork: false }],
      }),
      { name: 'leak-env' },
    );
    expect(envRead.ok).toBe(false);

    const traversal = distillVerifiedSkill(
      cleanSource({
        steps: [{ seq: 1, tool: 'Edit', summary: 'Edit outside', status: 'completed', readPaths: [], writePaths: ['../outside.txt'], usesNetwork: false }],
      }),
      { name: 'escape-folder' },
    );
    expect(traversal.ok).toBe(false);
  });

  it('refuses to evolve a skill that uses a tool forbidden by user deny rules', () => {
    const result = distillVerifiedSkill(cleanSource({ deniedTools: ['Bash'] }), { name: 'denied-tool' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons.some((r) => r.includes('denied tool'))).toBe(true);
    }
  });
});
