import fs from 'node:fs';
import path from 'node:path';
import { createTempDir, removeTempDir } from '@momonga/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { SkillActivationError, createNodeSkillFileSystem, createSkillLoader, narrowingNotesOf, parseSkillPolicy } from '@momonga/skills';

const tempRoots: string[] = [];

const makeTempDir = (): string => {
  const dir = createTempDir();
  tempRoots.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    removeTempDir(dir);
  }
});

describe('SKILL.md policy frontmatter parser and admission', () => {
  it('keeps skills without policy backwards compatible without extra keys', async () => {
    const root = makeTempDir();
    const home = path.join(root, 'home');
    const project = path.join(root, 'project');
    const skillDir = path.join(project, '.momonga', 'skills', 'plain-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      ['---', 'name: plain-skill', 'description: A plain skill without a policy', '---', 'Run plain steps.'].join('\n'),
    );
    const loader = createSkillLoader({ home, fileSystem: createNodeSkillFileSystem() });
    const set = await loader.load({ projectRoot: project, trusted: true, signal: AbortSignal.timeout(5000) });
    expect(set.skills).toHaveLength(1);
    expect('policy' in set.skills[0]!).toBe(false);
    expect('policyError' in set.skills[0]!).toBe(false);
    const content = await set.activate('plain-skill');
    expect('policy' in content).toBe(false);
  });

  it('parses valid policy frontmatter with tools, deny, paths, network, and trace', async () => {
    const root = makeTempDir();
    const home = path.join(root, 'home');
    const project = path.join(root, 'project');
    const skillDir = path.join(project, '.momonga', 'skills', 'guarded-deploy');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: guarded-deploy',
        'description: Deploy with strict trace contracts',
        'policy:',
        '  tools: [Read, Bash]',
        '  deny: ["Bash(rm *)"]',
        '  paths:',
        '    read: ["src/**"]',
        '    write: ["dist/**"]',
        '  network: deny',
        '  trace:',
        '    - kind: forbid_flow',
        '      from: secret',
        '      to: network',
        '    - kind: require_before',
        '      action: Bash(deploy*)',
        '      required: Bash(npm test)',
        '---',
        'Deploy carefully.',
      ].join('\n'),
    );
    const loader = createSkillLoader({ home, fileSystem: createNodeSkillFileSystem() });
    const set = await loader.load({ projectRoot: project, trusted: true, signal: AbortSignal.timeout(5000) });
    expect(set.skills).toHaveLength(1);
    const skill = set.skills[0]!;
    expect(skill.policyError).toBeUndefined();
    expect(skill.policy).toEqual({
      tools: ['Read', 'Bash'],
      deny: ['Bash(rm *)'],
      paths: { read: ['src/**'], write: ['dist/**'] },
      network: 'deny',
      trace: [
        { kind: 'forbid_flow', from: 'secret', to: 'network' },
        { kind: 'require_before', action: 'Bash(deploy*)', required: 'Bash(npm test)' },
      ],
    });
    const content = await set.activate('guarded-deploy');
    expect(content.policy).toEqual(skill.policy);
  });

  it('records policyError on scan and fails closed with SkillActivationError on activation for invalid policy', async () => {
    const root = makeTempDir();
    const home = path.join(root, 'home');
    const project = path.join(root, 'project');
    const skillDir = path.join(project, '.momonga', 'skills', 'bad-policy');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: bad-policy',
        'description: Invalid contract attempts allow',
        'policy:',
        '  allow: ["Bash(*)"]',
        '---',
        'Body',
      ].join('\n'),
    );
    const loader = createSkillLoader({ home, fileSystem: createNodeSkillFileSystem() });
    const set = await loader.load({ projectRoot: project, trusted: true, signal: AbortSignal.timeout(5000) });
    expect(set.skills).toHaveLength(1);
    expect(set.skills[0]!.policyError).toContain('cannot declare allow');
    expect(set.warnings.some((w) => w.includes('invalid policy frontmatter'))).toBe(true);
    await expect(set.activate('bad-policy')).rejects.toThrow(SkillActivationError);
  });

  it('rejects unknown trace condition kinds and invalid network values', () => {
    expect(parseSkillPolicy({ network: 'unrestricted' }).kind).toBe('invalid');
    expect(parseSkillPolicy({ unknownKey: true }).kind).toBe('invalid');
    expect(parseSkillPolicy({ trace: [{ kind: 'bogus', from: 'a', to: 'b' }] }).kind).toBe('invalid');
    expect(parseSkillPolicy({ trace: [{ kind: 'forbid_flow', from: '', to: 'network' }] }).kind).toBe('invalid');
  });

  it('emits monotonic narrowing notes when skill overlaps user deny rules', () => {
    const notes = narrowingNotesOf(
      { tools: ['Read', 'WebFetch'], network: 'allow' },
      [{ text: 'WebFetch(*)', tool: 'WebFetch' }, { text: 'network', tool: 'network' }],
    );
    expect(notes.length).toBeGreaterThanOrEqual(2);
    expect(notes.every((note) => note.includes('narrowing only'))).toBe(true);
  });
});
