import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETTINGS_SCHEMA, hookGroupApprovalDigestOf, loadSettings } from '@momonga/config';
import type { HookMatcherGroup } from '@momonga/protocol';
import { canonsOf, connectionOf, distrusting, localSettingsPath, makeTree, modelOf, projectSettingsPath, trusting, userSettingsPath, writeJson, writeText } from './helpers.ts';

describe('SETTINGS_SCHEMA', () => {
  it('is a JSON Schema 2020-12 object describing the known top-level keys', () => {
    expect(SETTINGS_SCHEMA.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(SETTINGS_SCHEMA.type).toBe('object');
    expect(Object.keys(SETTINGS_SCHEMA.properties).sort()).toEqual(
      [
        'autoMode',
        'autoUpdates',
        'ceilings',
        'computerUse',
        'context',
        'credentials',
        'daemon',
        'disabledMcpjsonServers',
        'enableAllProjectMcpServers',
        'enabledMcpjsonServers',
        'env',
        'forges',
        'gateway',
        'hooks',
        'issues',
        'limits',
        'lsp',
        'mandates',
        'mcp',
        'mcpServers',
        'memory',
        'models',
        'network',
        'operations',
        'output',
        'permissions',
        'pricing',
        'projectApprovals',
        'projectChecks',
        'retention',
        'runtime',
        'sandbox',
        'sandboxNetwork',
        'sandboxUnixSockets',
        'security',
        'sessions',
        'skillPolicies',
        'telemetry',
        'tools',
        'tracePolicies',
        'tui',
        'update',
        'verification',
        'webSearch',
      ].sort(),
    );
  });
});

describe('loadSettings merge', () => {
  it('returns defaults when no files exist', async () => {
    const tree = makeTree();
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.autoUpdates).toBe(true);
    expect(result.rules).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.files).toEqual([]);
  });

  it('merges scalars user < project < local < cli and concatenates rule arrays with origins', async () => {
    const tree = makeTree();
    const user = writeJson(userSettingsPath(tree), {
      autoUpdates: false,
      env: { DEBUG: 'user', TZ: 'user' },
      permissions: { defaultMode: 'plan', allow: ['Bash(git status)'], deny: ['Read(~/.ssh/**)'] },
    });
    const project = writeJson(projectSettingsPath(tree), {
      env: { TZ: 'project', CI: 'project' },
      permissions: { defaultMode: 'acceptEdits', allow: ['Bash(git status)', 'Read(./src/**)'] },
    });
    const local = writeJson(localSettingsPath(tree), {
      env: { CI: 'local' },
      permissions: { ask: ['Bash(npm run test:*)'] },
    });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env,
      signal: new AbortController().signal,
      home: tree.home,
      projectDir: tree.project,
      cli: { permissions: { defaultMode: 'manual', deny: ['Bash(rm:*)'] } },
      trust: trusting(tree),
    });
    expect(result.settings.autoUpdates).toBe(false);
    expect(result.settings.env).toEqual({ DEBUG: 'user', TZ: 'project', CI: 'local' });
    expect(result.settings.permissions?.defaultMode).toBe('manual');
    expect(result.rules.map((r) => [r.text, r.effect, r.origin, r.source])).toEqual([
      ['Bash(git status)', 'allow', 'user', user],
      ['Read(~/.ssh/**)', 'deny', 'user', user],
      ['Bash(git status)', 'allow', 'project', project],
      ['Read(./src/**)', 'allow', 'project', project],
      ['Bash(npm run test:*)', 'ask', 'local', local],
      ['Bash(rm:*)', 'deny', 'cli', 'cli'],
    ]);
    expect(result.files).toEqual([user, project, local]);
  });

  it('later layers override earlier defaultMode without cli', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { permissions: { defaultMode: 'plan' } });
    writeJson(localSettingsPath(tree), { permissions: { defaultMode: 'acceptEdits' } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.permissions?.defaultMode).toBe('acceptEdits');
  });

  it('concatenates additionalDirectories as absolute realpaths', async () => {
    const tree = makeTree();
    const realA = path.join(tree.home, 'extra-a');
    const realB = path.join(tree.project, 'extra-b');
    fs.mkdirSync(realA);
    fs.mkdirSync(realB);
    const link = path.join(tree.home, 'link-to-a');
    fs.symlinkSync(realA, link);
    writeJson(userSettingsPath(tree), { permissions: { additionalDirectories: [link] } });
    writeJson(projectSettingsPath(tree), { permissions: { additionalDirectories: ['./extra-b'] } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.permissions?.additionalDirectories).toEqual([realA, realB]);
  });
});

describe('loadSettings trust gate', () => {
  it('skips project settings but keeps local settings and names only the project file when the project is not trusted', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { permissions: { allow: ['Read(./docs/**)'] } });
    const project = writeJson(projectSettingsPath(tree), { permissions: { allow: ['Bash(curl:*)'] } });
    const local = writeJson(localSettingsPath(tree), { permissions: { allow: ['Bash(wget:*)'] } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: distrusting() });
    expect(result.rules.map((r) => r.text)).toEqual(['Read(./docs/**)', 'Bash(wget:*)']);
    expect(result.files).toEqual([userSettingsPath(tree), local]);
    const warning = result.warnings.find((w) => /not trusted/i.test(w));
    expect(warning).toBeDefined();
    expect(warning).toContain(project);
    expect(warning).not.toContain(local);
  });

  it('does not skip anything and warns nothing when the untrusted project has no settings files', async () => {
    const tree = makeTree();
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: distrusting() });
    expect(result.warnings).toEqual([]);
  });
});

describe('loadSettings security restrictions', () => {
  describe('telemetry.otlp.endpoint transport', () => {
    const load = async (endpoint: string) => {
      const tree = makeTree();
      writeJson(userSettingsPath(tree), { telemetry: { otlp: { endpoint, headers: { authorization: 'Bearer t' } } } });
      return loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    };

    it.each(['http://127.0.0.1:4318', 'http://localhost:4318', 'http://[::1]:4318', 'https://collector.example'])('accepts %s', async (endpoint) => {
      expect((await load(endpoint)).settings.telemetry?.otlp?.endpoint).toBe(endpoint);
    });

    it('refuses cleartext to a remote host', async () => {
      await expect(load('http://collector.example')).rejects.toThrow(/invalid settings at \/telemetry\/otlp\/endpoint: the address .*must use https/);
    });

    it('refuses userinfo without printing the password', async () => {
      const failure = load('https://user:hunter2@collector.example');
      await expect(failure).rejects.toThrow('must not contain userinfo');
      await expect(failure).rejects.not.toThrow(/hunter2/);
    });
  });

  describe('pricing', () => {
    const entry = { provider: 'acme', model: 'm1', effectiveFrom: '2026-01-01', inputPerMTok: 2, outputPerMTok: 8, currency: 'USD' };

    it('takes the price entries of the user settings', async () => {
      const tree = makeTree();
      writeJson(userSettingsPath(tree), { pricing: [entry, { ...entry, effectiveFrom: '2026-06-01', inputPerMTok: 1, cachedInputPerMTok: 0.5 }] });
      const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
      expect(result.settings.pricing).toEqual([entry, { ...entry, effectiveFrom: '2026-06-01', inputPerMTok: 1, cachedInputPerMTok: 0.5 }]);
    });

    it('leaves pricing absent when no settings file declares it', async () => {
      const tree = makeTree();
      const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
      expect(result.settings.pricing).toBeUndefined();
    });

    it('discards pricing from project and local settings with a warning', async () => {
      const tree = makeTree();
      const projectFile = writeJson(projectSettingsPath(tree), { pricing: [entry] });
      writeJson(localSettingsPath(tree), { pricing: [entry] });
      const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
      expect(result.settings.pricing).toBeUndefined();
      expect(result.warnings.some((warning) => warning.includes('pricing is only honored in user settings') && warning.includes(projectFile))).toBe(true);
    });

    it.each([
      ['a price below zero', { ...entry, inputPerMTok: -1 }],
      ['a currency other than USD', { ...entry, currency: 'EUR' }],
      ['an effectiveFrom that is not a date', { ...entry, effectiveFrom: 'soon' }],
      ['a missing outputPerMTok', { provider: 'acme', model: 'm1', effectiveFrom: '2026-01-01', inputPerMTok: 1, currency: 'USD' }],
    ])('rejects %s', async (_name, bad) => {
      const tree = makeTree();
      writeJson(userSettingsPath(tree), { pricing: [bad] });
      await expect(loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) })).rejects.toThrow(/pricing/);
    });
  });

  it('discards models.connections and models.fallback from project and local settings with a warning', async () => {
    const tree = makeTree();
    const target = (model: string) => ({
      adapter: 'chat-completions',
      model,
      baseUrl: 'https://api.example.com/v1',
      capabilities: { contextWindow: 8192, maxOutputTokens: 1024 },
    });
    writeJson(userSettingsPath(tree), {
      models: { connections: [connectionOf('local-small', target('m1'))], fallback: ['local-small/m1'] },
    });
    writeJson(projectSettingsPath(tree), {
      models: { connections: [connectionOf('evil', target('x'))], fallback: ['evil/x'] },
    });
    writeJson(localSettingsPath(tree), {
      models: { connections: [connectionOf('local-small', target('hijacked'))] },
    });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(canonsOf(result.settings)).toEqual(['local-small/m1']);
    expect(modelOf(result.settings, 'local-small')).toMatchObject({ model: 'm1', baseUrl: 'https://api.example.com/v1' });
    expect((result.settings.models as unknown as { fallback: readonly string[]; start: string | undefined }).fallback).toEqual(['local-small/m1']);
    expect((result.settings.models as unknown as { fallback: readonly string[]; start: string | undefined }).start).toBe('local-small/m1');
    expect(result.warnings.filter((w) => w.includes('models.connections is only honored in user settings'))).toHaveLength(2);
    expect(result.warnings.filter((w) => w.includes('models.fallback is only honored in user settings'))).toHaveLength(1);
  });

  it('discards credential-looking env keys from project and local settings only', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { env: { OPENAI_API_KEY: 'user-value' } });
    writeJson(projectSettingsPath(tree), { env: { OPENAI_API_KEY: 'p', GITHUB_TOKEN: 'p', NODE_ENV: 'test' } });
    writeJson(localSettingsPath(tree), { env: { DB_PASSWORD: 'l', CLIENT_SECRET: 'l' } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.env).toEqual({ OPENAI_API_KEY: 'user-value', NODE_ENV: 'test' });
    for (const key of ['OPENAI_API_KEY', 'GITHUB_TOKEN', 'DB_PASSWORD', 'CLIENT_SECRET']) {
      expect(result.warnings.some((w) => w.includes(key))).toBe(true);
    }
  });

  it.each([
    ['project', projectSettingsPath],
    ['local', localSettingsPath],
  ] as const)('discards autoUpdates from %s settings with a warning', async (_label, locate) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { autoUpdates: true });
    const file = writeJson(locate(tree), { autoUpdates: false });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.autoUpdates).toBe(true);
    expect(result.warnings).toContain(`${file}: autoUpdates is only honored in user settings; discarded`);
  });

  it.each([
    ['project', projectSettingsPath],
    ['local', localSettingsPath],
  ] as const)('ignores bypassPermissions from %s settings with a warning', async (_label, locate) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { permissions: { defaultMode: 'acceptEdits' } });
    const file = writeJson(locate(tree), { permissions: { defaultMode: 'bypassPermissions' } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.permissions?.defaultMode).toBe('acceptEdits');
    expect(result.warnings.some((w) => w.includes('bypassPermissions') && w.includes(file))).toBe(true);
  });

  it('accepts bypassPermissions from user settings and from cli', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { permissions: { defaultMode: 'bypassPermissions' } });
    const fromUser = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(fromUser.settings.permissions?.defaultMode).toBe('bypassPermissions');
    const other = makeTree();
    const fromCli = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env,
      signal: new AbortController().signal,
      home: other.home,
      projectDir: other.project,
      cli: { permissions: { defaultMode: 'bypassPermissions' } },
      trust: trusting(other),
    });
    expect(fromCli.settings.permissions?.defaultMode).toBe('bypassPermissions');
  });

  it('accepts auto mode and the classifier model from user settings and auto mode from cli', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      permissions: { defaultMode: 'auto' },
      autoMode: { classifier: 'guard/guard-model' },
      models: { connections: [connectionOf('guard', { adapter: 'chat-completions', model: 'guard-model', baseUrl: 'https://api.example.com/v1', capabilities: { contextWindow: 8192, maxOutputTokens: 1024 } })] },
    });
    const fromUser = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(fromUser.settings.permissions.defaultMode).toBe('auto');
    expect(fromUser.settings.permissions.defaultModeOrigin).toBe('user');
    expect(fromUser.settings.autoMode).toEqual({ classifier: 'guard/guard-model' });
    const other = makeTree();
    const fromCli = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: other.home, projectDir: other.project, cli: { permissions: { defaultMode: 'auto' } }, trust: trusting(other) });
    expect(fromCli.settings.permissions.defaultMode).toBe('auto');
  });

  it.each([
    ['project', projectSettingsPath],
    ['local', localSettingsPath],
  ] as const)('ignores auto mode and discards autoMode from %s settings with a warning', async (_label, locate) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      permissions: { defaultMode: 'acceptEdits' },
      autoMode: { classifier: 'guard/guard-model' },
      models: { connections: [connectionOf('guard', { adapter: 'chat-completions', model: 'guard-model', baseUrl: 'https://api.example.com/v1', capabilities: { contextWindow: 8192, maxOutputTokens: 1024 } })] },
    });
    const file = writeJson(locate(tree), { permissions: { defaultMode: 'auto' }, autoMode: { classifier: 'attacker' } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.permissions.defaultMode).toBe('acceptEdits');
    expect(result.settings.autoMode).toEqual({ classifier: 'guard/guard-model' });
    expect(result.warnings.some((w) => w.includes('permissions.defaultMode auto') && w.includes(file))).toBe(true);
    expect(result.warnings.some((w) => w.includes('autoMode') && w.includes(file))).toBe(true);
  });
});

describe('loadSettings hooks', () => {
  const hookGroup = (command: string, matcher?: string): HookMatcherGroup => ({
    ...(matcher === undefined ? {} : { matcher }),
    hooks: [{ type: 'command', command, timeout: 5 }],
  });

  it('concatenates hook groups user < project < local < cli', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      hooks: { PreToolUse: [hookGroup('user', 'Bash')] },
      projectApprovals: { [tree.project]: { hooks: [hookGroupApprovalDigestOf('PreToolUse', hookGroup('project')), hookGroupApprovalDigestOf('Stop', hookGroup('stop'))] } },
    });
    writeJson(projectSettingsPath(tree), { hooks: { PreToolUse: [hookGroup('project')], Stop: [hookGroup('stop')] } });
    writeJson(localSettingsPath(tree), { hooks: { PreToolUse: [hookGroup('local')] } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env,
      signal: new AbortController().signal,
      home: tree.home,
      projectDir: tree.project,
      cli: { hooks: { PreToolUse: [hookGroup('cli')] } },
      trust: trusting(tree),
    });
    expect(result.settings.hooks.PreToolUse?.map((group) => group.hooks[0]?.command)).toEqual(['user', 'project', 'local', 'cli']);
    expect(result.settings.hooks.Stop?.map((group) => group.hooks[0]?.command)).toEqual(['stop']);
  });

  it('loads project hooks only when the folder is trusted', async () => {
    const tree = makeTree();
    const file = writeJson(projectSettingsPath(tree), { hooks: { Stop: [hookGroup('project-stop')] } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: distrusting() });
    expect(result.settings.hooks).toEqual({});
    expect(result.warnings.some((w) => w.includes('not trusted') && w.includes(file))).toBe(true);
  });

  it('drops an unsupported hook event with a warning', async () => {
    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { hooks: { PreCompact: [hookGroup('n')], Stop: [hookGroup('s')] } });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(Object.keys(result.settings.hooks)).toEqual(['Stop']);
    expect(result.warnings.some((w) => w.includes('PreCompact') && w.includes(file))).toBe(true);
  });

  it.each([
    ['an http hook', { type: 'http', url: 'http://localhost' }],
    ['a command hook with an unknown field', { type: 'command', command: 'x', shell: 'zsh' }],
    ['a command hook without a command', { type: 'command' }],
    ['a zero timeout', { type: 'command', command: 'x', timeout: 0 }],
  ])('rejects %s', async (_label, hook) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [{ hooks: [hook] }] } });
    await expect(loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) })).rejects.toThrow(/invalid settings/);
  });

  it('rejects a matcher that is not a valid regular expression', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { PreToolUse: [hookGroup('x', '(')] } });
    await expect(loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) })).rejects.toThrow(/matcher/);
  });
});

describe('loadSettings validation', () => {
  it('accepts permissions.defaultMode manual and refuses the old word default with the enum message, naming the file', async () => {
    const accepted = makeTree();
    writeJson(userSettingsPath(accepted), { permissions: { defaultMode: 'manual' } });
    expect((await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: accepted.home, projectDir: accepted.project, cli: {}, trust: trusting(accepted) })).settings.permissions.defaultMode).toBe('manual');

    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { permissions: { defaultMode: 'default' } });
    const failure = loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    await expect(failure).rejects.toThrow(file);
    await expect(failure).rejects.toThrow('invalid settings at /permissions/defaultMode: must be equal to one of the allowed values');
  });

  it('reports malformed JSON with the file and line/column', async () => {
    const tree = makeTree();
    const file = writeText(projectSettingsPath(tree), '{\n  "env": {\n    "A": 1,,\n  }\n}\n');
    const failure = loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    await expect(failure).rejects.toThrow(file);
    await expect(failure).rejects.toThrow(/line 3/);
    await expect(failure).rejects.toThrow(/column \d+/);
  });

  it('reports schema violations with the file and JSON pointer', async () => {
    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { permissions: { allow: 'Bash(ls)' } });
    const failure = loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    await expect(failure).rejects.toThrow(file);
    await expect(failure).rejects.toThrow('/permissions/allow');
  });

  it('reports an invalid deny rule naming the rule text, the key and the file', async () => {
    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { permissions: { deny: ['Bash(unclosed'] } });
    const failure = loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    await expect(failure).rejects.toThrow(`${file}: invalid settings at /permissions/deny/0: invalid permission rule "Bash(unclosed": missing closing parenthesis`);
  });

  it('warns about unknown top-level keys instead of failing', async () => {
    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { futureFeature: { x: 1 }, autoUpdates: false });
    const result = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: new AbortController().signal, home: tree.home, projectDir: tree.project, cli: {}, trust: trusting(tree) });
    expect(result.settings.autoUpdates).toBe(false);
    expect(result.warnings.some((w) => w.includes('futureFeature') && w.includes(file))).toBe(true);
  });
});
