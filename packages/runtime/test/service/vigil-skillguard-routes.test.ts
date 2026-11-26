import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRule } from '@momonga/config';
import { expectSchema, startService } from './helpers.ts';

describe('VIGIL and SkillGuard service routes', () => {
  it('inspects folder skills, policy frontmatter, policyError, security settings, and narrowing notes via GET /v1/skills/inspect', async () => {
    const validSkillDir = '.momonga/skills/deploy-check';
    const invalidSkillDir = '.momonga/skills/broken-policy';
    const env = await startService({
      fakeTimers: true,
      permissionRules: async (session) => [
        parseRule('Bash(curl:*)', {
          effect: 'deny',
          origin: 'user',
          source: 'user settings',
          settingsRoot: session.cwd,
          home: session.cwd,
          cwd: session.cwd,
        }),
      ],
      securitySettings: async () => ({
        security: { vigil: true, skillGuard: 'fractional' },
        skillPolicies: { 'deploy-check': { deny: ['Write(.env)'] } },
        tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'network', id: 'global-no-exfil' }],
      }),
    });

    const projectRoot = env.layout.project;
    fs.mkdirSync(path.join(projectRoot, validSkillDir), { recursive: true });
    fs.writeFileSync(
      path.join(projectRoot, validSkillDir, 'SKILL.md'),
      [
        '---',
        'name: deploy-check',
        'description: Guarded deployment workflow',
        'policy:',
        '  tools: [Read, Bash]',
        '  network: allow',
        '  trace:',
        '    - kind: require_before',
        '      action: Bash(deploy*)',
        '      required: Bash(npm test)',
        '---',
        'Instructions',
      ].join('\n'),
    );

    fs.mkdirSync(path.join(projectRoot, invalidSkillDir), { recursive: true });
    fs.writeFileSync(
      path.join(projectRoot, invalidSkillDir, 'SKILL.md'),
      ['---', 'name: broken-policy', 'description: Invalid contract', 'policy:', '  allow: [Bash]', '---', 'Bad'].join('\n'),
    );

    const res = await env.http('GET', `/v1/skills/inspect?project=${encodeURIComponent(projectRoot)}`);
    expect(res.status).toBe(200);
    expectSchema('SkillsInspectResponse', res.json);
    expect(res.json.security).toEqual({ vigil: true, skillGuard: 'fractional' });
    expect(res.json.tracePolicies).toEqual([{ kind: 'forbid_flow', from: 'secret', to: 'network', id: 'global-no-exfil' }]);
    expect(res.json.skills).toHaveLength(2);

    const validEntry = res.json.skills.find((s: { name: string }) => s.name === 'deploy-check');
    expect(validEntry).toMatchObject({
      name: 'deploy-check',
      hasPolicy: true,
      policy: { tools: ['Read', 'Bash'], network: 'allow' },
      settingsPolicy: { deny: ['Write(.env)'] },
    });
    expect(validEntry.narrowingNotes.length).toBeGreaterThan(0);

    const brokenEntry = res.json.skills.find((s: { name: string }) => s.name === 'broken-policy');
    expect(brokenEntry.policyError).toContain('cannot declare allow');

    const single = await env.http('GET', `/v1/skills/inspect?project=${encodeURIComponent(projectRoot)}&name=deploy-check`);
    expect(single.status).toBe(200);
    expect(single.json.skills).toHaveLength(1);
    expect(single.json.skills[0].name).toBe('deploy-check');

    const missing = await env.http('GET', `/v1/skills/inspect?project=${encodeURIComponent(projectRoot)}&name=does-not-exist`);
    expect(missing.status).toBe(404);
  });
});
