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

  it('distills a verified skill via POST /v1/runs/:id/evolve-skill, enforces folder deny rules, and reports real sandbox in attestation evidence', async () => {
    let denyBash = false;
    let z3Refute = false;
    const env = await startService({
      fakeTimers: true,
      permissionRules: async (session) =>
        denyBash
          ? [
              parseRule('Bash', {
                effect: 'deny',
                origin: 'user',
                source: 'user settings',
                settingsRoot: session.cwd,
                home: session.cwd,
                cwd: session.cwd,
              }),
            ]
          : [],
      policyVerification: async () => ({
        fingerprint: 'fp-test',
        stored: false,
        exitCode: z3Refute ? 1 : 0,
        text: z3Refute ? 'refuted' : 'proved',
        findings: {
          results: [
            {
              id: 'vigil-contracts',
              verdict: z3Refute
                ? { status: 'refuted', findings: [{ subject: 'auto-skill', message: 'secret flow to network reachable' }], notes: [] }
                : { status: 'proved', notes: [] },
            },
            {
              id: 'skill-guard-reach',
              verdict: { status: 'proved', notes: [] },
            },
          ],
        },
      }),
    });

    const projectRoot = env.layout.project;
    expect((await env.http('PUT', '/v1/trust', { body: { path: projectRoot, decision: 'trusted' } })).status).toBe(200);
    const session = await env.createSession();
    const run = await env.createRun(session.id, { input: 'Run tests and update docs/guide.md' });
    const runId: string = run.id;
    const claim = env.claimRun(runId);

    env.append(claim, [
      { type: 'tool.call', callId: 'c1', providerCallId: 'fc_1', name: 'Read', title: 'Read docs/guide.md', kind: 'read', rawInput: {} },
      {
        type: 'tool.completed',
        callId: 'c1',
        status: 'completed',
        output: 'guide',
        files: [{ path: 'docs/guide.md', access: 'read' }],
      },
      { type: 'tool.call', callId: 'c2', providerCallId: 'fc_2', name: 'Bash', title: 'npm test', kind: 'execute', rawInput: {} },
      {
        type: 'tool.completed',
        callId: 'c2',
        status: 'completed',
        output: 'ok',
        mutated: true,
        files: [{ path: 'docs/guide.md', access: 'write' }],
      },
    ]);
    const mutSeq = env.ofType(runId, 'tool.completed').at(-1)!.seq;
    env.append(claim, [
      {
        type: 'verification.completed',
        round: 1,
        conditionId: 'gui-check',
        command: 'gui-e2e:.momonga/gui-e2e.json',
        outcome: 'passed',
        exitCode: 0,
        durationMs: 40,
        output: 'PASSED',
        screenshotSha256: 'd'.repeat(64),
        mutationSeq: mutSeq,
      },
    ]);

    const evidenceRes = await env.http('GET', `/v1/runs/${runId}/ledger/attestation-evidence`);
    expect(evidenceRes.status).toBe(200);
    expectSchema('TraceAttestationEvidence', evidenceRes.json);
    expect(evidenceRes.json.boundary.sandbox).toBe('seatbelt');
    expect(evidenceRes.json.verifiedChecks).toHaveLength(1);
    expect(evidenceRes.json.verifiedChecks[0].screenshotSha256).toBe('d'.repeat(64));

    const okRes = await env.http('POST', `/v1/runs/${runId}/evolve-skill`, {
      body: {
        project: projectRoot,
        name: 'docs-updater',
      },
    });
    expect(okRes.status).toBe(200);
    expectSchema('SkillEvolveResponse', okRes.json);
    expect(okRes.json).toMatchObject({
      ok: true,
      runId,
      name: 'docs-updater',
      verifiedChecksCount: 1,
      z3: [
        { id: 'vigil-contracts', status: 'proved' },
        { id: 'skill-guard-reach', status: 'proved' },
      ],
    });
    expect(okRes.json.markdown).toContain('name: docs-updater');

    // Folder deny rule on Bash must refuse skill evolution (monotonic narrowing)
    denyBash = true;
    const deniedRes = await env.http('POST', `/v1/runs/${runId}/evolve-skill`, {
      body: {
        project: projectRoot,
        name: 'docs-updater',
      },
    });
    expect(deniedRes.status).toBe(200);
    expectSchema('SkillEvolveResponse', deniedRes.json);
    expect(deniedRes.json.ok).toBe(false);
    expect(deniedRes.json.stage).toBe('distill');
    expect(deniedRes.json.reasons[0]).toContain('Bash');

    // Z3 refutation must refuse skill evolution
    denyBash = false;
    z3Refute = true;
    const refutedRes = await env.http('POST', `/v1/runs/${runId}/evolve-skill`, {
      body: {
        project: projectRoot,
        name: 'docs-updater',
      },
    });
    expect(refutedRes.status).toBe(200);
    expectSchema('SkillEvolveResponse', refutedRes.json);
    expect(refutedRes.json).toMatchObject({
      ok: false,
      stage: 'z3',
      name: 'docs-updater',
    });
    expect(refutedRes.json.findings[0]).toContain('vigil-contracts');
  });
});
