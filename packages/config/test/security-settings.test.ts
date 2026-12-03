import { PLAN_PROFILES } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import { USER_LAYER_ONLY_SETTINGS, loadSettings, mergeSkillPolicySpec } from '@momonga/config';
import { localSettingsPath, makeTree, projectSettingsPath, trusting, userSettingsPath, writeJson } from './helpers.ts';

describe('security, skillPolicies, and tracePolicies settings', () => {
  it('defaults security.vigil to true and security.skillGuard to fractional', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { permissions: { allow: [] } });
    const loaded = await loadSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: {}, projectDir: tree.project, cli: {}, trust: trusting(tree), signal: AbortSignal.timeout(5000) });
    expect(loaded.settings.security).toEqual({ vigil: true, skillGuard: 'fractional' });
    expect(loaded.settings.skillPolicies).toEqual({});
    expect(loaded.settings.tracePolicies).toEqual([]);
  });

  it('keeps security as user-layer-only and discards project overrides with a warning', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      security: { vigil: true, skillGuard: 'fractional' },
    });
    const projectFile = projectSettingsPath(tree);
    writeJson(projectFile, {
      security: { vigil: false, skillGuard: 'off' },
    });
    expect(USER_LAYER_ONLY_SETTINGS).toContain('security');
    const loaded = await loadSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: {}, projectDir: tree.project, cli: {}, trust: trusting(tree), signal: AbortSignal.timeout(5000) });
    expect(loaded.settings.security).toEqual({ vigil: true, skillGuard: 'fractional' });
    expect(loaded.warnings).toContain(`${projectFile}: security is only honored in user settings; discarded`);
  });

  it('merges skillPolicies monotonically and combines tracePolicies across layers', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      skillPolicies: {
        deploy: {
          tools: ['Read', 'Bash', 'Write'],
          deny: ['Bash(rm *)'],
          paths: { read: ['src/**', '.env'], write: ['dist/**'] },
          network: 'ask',
          trace: [{ kind: 'forbid_flow', from: 'secret', to: 'network' }],
        },
      },
      tracePolicies: [{ kind: 'forbid_flow', from: 'secret', to: 'external_sink' }],
    });
    writeJson(localSettingsPath(tree), {
      skillPolicies: {
        deploy: {
          tools: ['Read', 'Bash', 'WebFetch'],
          deny: ['Write(.env)'],
          paths: { read: ['src/**'], write: ['dist/**', 'secrets/**'] },
          network: 'allow',
          trace: [{ kind: 'require_before', action: 'Bash(deploy*)', required: 'Bash(npm test)' }],
        },
      },
      tracePolicies: [{ kind: 'never_after', trigger: 'mcp', forbid: 'secret' }],
    });
    const loaded = await loadSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: {}, projectDir: tree.project, cli: {}, trust: trusting(tree), signal: AbortSignal.timeout(5000) });
    expect(loaded.settings.skillPolicies['deploy']).toEqual({
      tools: ['Read', 'Bash'],
      deny: ['Bash(rm *)', 'Write(.env)'],
      paths: { read: ['src/**'], write: ['dist/**'] },
      network: 'ask',
      trace: [
        { kind: 'forbid_flow', from: 'secret', to: 'network' },
        { kind: 'require_before', action: 'Bash(deploy*)', required: 'Bash(npm test)' },
      ],
    });
    expect(loaded.settings.tracePolicies).toEqual([
      { kind: 'forbid_flow', from: 'secret', to: 'external_sink' },
      { kind: 'never_after', trigger: 'mcp', forbid: 'secret' },
    ]);
  });

  it('never loosens network deny when merging skill policies', () => {
    const merged = mergeSkillPolicySpec({ network: 'deny' }, { network: 'allow' });
    expect(merged?.network).toBe('deny');
  });
});
