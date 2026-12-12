import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { testKernelLock } from '@momonga/testkit';
import { ConfigError, PLAN_PROFILES, applySettingsChange, classifySettingKey, isUserOnlySettingKey, previewSettingsChange, readSettingsSnapshot, redactSettingsDocument, settingAppliesText, settingsViewOf } from '@momonga/config';
import type { SettingsChangeRequest } from '@momonga/config';
import { localSettingsPath, makeTree, projectSettingsPath, userSettingsPath, writeJson } from './helpers.ts';
import type { Tree } from './helpers.ts';

const SIGNAL = new AbortController().signal;

const placeOf = (tree: Tree) => ({ home: tree.home, projectDir: tree.project });

const termsOf = (trusted = true) => ({ planProfiles: PLAN_PROFILES, env: process.env, trusted, signal: SIGNAL });

const applyTermsOf = (trusted = true) => ({ ...termsOf(trusted), lock: testKernelLock() });

const stored = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));

const change = (request: Partial<SettingsChangeRequest> & Pick<SettingsChangeRequest, 'key'>): SettingsChangeRequest => ({ action: 'set', aiMode: true, ...request });

describe('classifySettingKey', () => {
  it.each(['tui.theme', 'output.style', 'tools.bash.defaultTimeoutMs', 'memory.forgetAfterDays', 'models.start', 'models.roles.compaction', 'pricing', 'autoUpdates'])('lets an AI tool change %s', (key) => {
    expect(classifySettingKey(key)).toBe('editable');
  });

  it.each([
    'permissions',
    'permissions.defaultMode',
    'sandbox',
    'sandboxNetwork',
    'security.vigil',
    'skillPolicies',
    'hooks',
    'mcpServers',
    'enabledMcpjsonServers',
    'env',
    'credentials.plaintextTokenFiles',
    'network.httpProxy',
    'tools.ripgrep',
    'lsp.servers',
    'verification.commands',
    'computerUse.enabled',
    'webSearch.searxngUrl',
    'models.connections',
    'telemetry.captureMessageContent',
    'mandates',
  ])('keeps %s for a person', (key) => {
    expect(classifySettingKey(key)).toBe('human_only');
  });

  it.each(['nope', 'tui.nope', 'tui..theme', '', '__proto__', 'constructor.name', 'tui.__proto__'])('does not know %j', (key) => {
    expect(classifySettingKey(key)).toBe('unknown');
  });
});

describe('isUserOnlySettingKey and settingAppliesText', () => {
  it('knows the keys only the user settings honour', () => {
    expect(isUserOnlySettingKey('models.start')).toBe(true);
    expect(isUserOnlySettingKey('tui.sidebar')).toBe(true);
    expect(isUserOnlySettingKey('tools.ripgrep')).toBe(true);
    expect(isUserOnlySettingKey('tui.theme')).toBe(false);
    expect(isUserOnlySettingKey('context.autoCompact')).toBe(false);
  });

  it('says when a setting applies', () => {
    expect(settingAppliesText('tui.theme')).toBe('applies now');
    expect(settingAppliesText('tui.mouse')).toBe('applies from the next session');
    expect(settingAppliesText('daemon.startupStallMs')).toBe('applies when the daemon next starts');
  });
});

describe('redactSettingsDocument', () => {
  it('hides every secret place and keeps the rest', () => {
    const redacted = redactSettingsDocument({
      tui: { theme: 'dark' },
      env: { TOKEN: 'abc' },
      credentials: { env: ['SECRET_A'], plaintextTokenFiles: false },
      telemetry: { otlp: { endpoint: 'http://127.0.0.1:4318', headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' } } },
      mcpServers: { demo: { command: 'x', env: { KEY: 'v' }, headers: { h: 'v' } } },
      lsp: { servers: { ts: { command: 'x', env: { KEY: 'v' } } } },
    });
    expect(redacted).toEqual({
      tui: { theme: 'dark' },
      env: { TOKEN: '[redacted]' },
      credentials: { env: ['[redacted]'], plaintextTokenFiles: '[redacted]' },
      telemetry: { otlp: { endpoint: 'http://127.0.0.1:4318', headers: { authorization: '[redacted]' } } },
      mcpServers: { demo: { command: 'x', env: { KEY: '[redacted]' }, headers: { h: '[redacted]' } } },
      lsp: { servers: { ts: { command: 'x', env: { KEY: '[redacted]' } } } },
    });
  });

  it('redacts a credential that sits in an ordinary string', () => {
    const redacted = redactSettingsDocument({ webSearch: { searxngUrl: 'sk-abcdefghijklmnop12345678' } });
    expect(JSON.stringify(redacted)).not.toContain('sk-abcdefghijklmnop12345678');
  });
});

describe('settingsViewOf', () => {
  const snapshotOf = async (tree: Tree, trusted = true) => readSettingsSnapshot({ ...placeOf(tree), ...termsOf(trusted) });

  it('shows the effective value, the layer it comes from and what every layer holds', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { tui: { theme: 'dark' } });
    writeJson(localSettingsPath(tree), { tui: { theme: 'light' } });
    const view = settingsViewOf(await snapshotOf(tree), 'tui.theme');
    expect(view.ok).toBe(true);
    expect(view.output).toContain('tui.theme: "light" (from local settings)');
    expect(view.output).toContain('default: "auto"');
    expect(view.output).toContain(`user (${userSettingsPath(tree)}): "dark"`);
    expect(view.output).toContain('applies now');
    expect(view.output).toContain('the assistant may change this setting');
  });

  it('says a setting is not set and names its default', async () => {
    const tree = makeTree();
    const view = settingsViewOf(await snapshotOf(tree), 'context.compactAt');
    expect(view.output).toContain('not set (default');
  });

  it('marks a human-only setting and one that only user settings honour', async () => {
    const tree = makeTree();
    expect(settingsViewOf(await snapshotOf(tree), 'sandbox').output).toContain('only a person can change this setting');
    expect(settingsViewOf(await snapshotOf(tree), 'models.start').output).toContain('only user settings count');
  });

  it('hides secrets and refuses an unknown key', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { env: { API_TOKEN: 'super-secret-value' } });
    const all = settingsViewOf(await snapshotOf(tree));
    expect(all.output).not.toContain('super-secret-value');
    expect(all.output).toContain('[redacted]');
    expect(all.output).toContain('RulePropose');
    const one = settingsViewOf(await snapshotOf(tree), 'env.API_TOKEN');
    expect(one.output).not.toContain('super-secret-value');
    expect(settingsViewOf(await snapshotOf(tree), 'nope')).toEqual({ ok: false, output: 'Unknown setting "nope".' });
  });
});

describe('previewSettingsChange', () => {
  it('describes a change and writes nothing', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { tui: { theme: 'dark' } });
    const before = fs.readFileSync(userSettingsPath(tree), 'utf8');
    const preview = await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'light' }), termsOf());
    expect(preview).toMatchObject({ ok: true, layer: 'user', before: 'dark', after: 'light', changed: true, applies: 'applies now' });
    if (preview.ok) expect(preview.summary).toBe(`Set tui.theme in user settings (${userSettingsPath(tree)}): "dark" -> "light"; applies now.`);
    expect(fs.readFileSync(userSettingsPath(tree), 'utf8')).toBe(before);
  });

  it('describes a removal and a change that changes nothing', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { tui: { theme: 'dark' } });
    const removal = await previewSettingsChange(placeOf(tree), change({ action: 'unset', key: 'tui.theme' }), termsOf());
    expect(removal).toMatchObject({ ok: true, before: 'dark', after: undefined, changed: true });
    if (removal.ok) expect(removal.summary).toContain('Remove tui.theme');
    const same = await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'dark' }), termsOf());
    expect(same).toMatchObject({ ok: true, changed: false });
    if (same.ok) expect(same.summary).toContain('No change');
  });

  it('names the layer that shadows the change', async () => {
    const tree = makeTree();
    writeJson(localSettingsPath(tree), { tui: { theme: 'light' } });
    const preview = await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'dark' }), termsOf());
    expect(preview).toMatchObject({ ok: true, shadowedBy: { layer: 'local', file: localSettingsPath(tree) }, shadowValue: 'light' });
    if (preview.ok) expect(preview.summary).toContain('the value in effect stays "light"');
  });

  it.each(['permissions.defaultMode', 'sandbox', 'security.vigil', 'hooks', 'mcpServers', 'env', 'credentials.plaintextTokenFiles', 'tools.ripgrep', 'lsp.servers', 'verification.commands', 'computerUse.enabled'])(
    'refuses %s for an AI tool and allows it for a person',
    async (key) => {
      const tree = makeTree();
      const refused = await previewSettingsChange(placeOf(tree), change({ key, value: 'x' }), termsOf());
      expect(refused).toMatchObject({ ok: false });
      if (!refused.ok) expect(refused.reason).toContain('human-only');
      const person = await previewSettingsChange(placeOf(tree), { action: 'unset', key, aiMode: false }, termsOf());
      expect(person.ok).toBe(true);
    },
  );

  it('points a refused permissions key at RulePropose', async () => {
    const refused = await previewSettingsChange(placeOf(makeTree()), change({ key: 'permissions.deny', value: ['Bash(rm:*)'] }), termsOf());
    if (refused.ok) throw new Error('expected a refusal');
    expect(refused.reason).toContain('RulePropose');
  });

  it('refuses an unknown key, a missing value and a prototype key', async () => {
    const tree = makeTree();
    expect(await previewSettingsChange(placeOf(tree), change({ key: 'tui.nope', value: 1 }), termsOf())).toEqual({ ok: false, reason: 'Unknown setting "tui.nope".' });
    expect(await previewSettingsChange(placeOf(tree), change({ key: '__proto__.x', value: 1 }), termsOf())).toMatchObject({ ok: false });
    expect(await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme' }), termsOf())).toEqual({ ok: false, reason: 'Setting "tui.theme" needs a value.' });
  });

  it('refuses a value the schema or the loader refuses with the loader sentence', async () => {
    const tree = makeTree();
    const schema = await previewSettingsChange(placeOf(tree), change({ key: 'tools.bash.defaultTimeoutMs', value: 0 }), termsOf());
    if (schema.ok) throw new Error('expected a refusal');
    expect(schema.reason).toContain('invalid settings at /tools/bash/defaultTimeoutMs');
    const loader = await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'solarized' }), termsOf());
    expect(loader.ok).toBe(false);
  });

  it('refuses a layer the key or the folder cannot have', async () => {
    const tree = makeTree();
    const userOnly = await previewSettingsChange(placeOf(tree), change({ key: 'models.start', value: 'x', layer: 'project' }), termsOf());
    if (userOnly.ok) throw new Error('expected a refusal');
    expect(userOnly.reason).toContain('only honored in user settings');
    const untrusted = await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'dark', layer: 'project' }), termsOf(false));
    if (untrusted.ok) throw new Error('expected a refusal');
    expect(untrusted.reason).toContain('not trusted');
    const home = await previewSettingsChange({ home: tree.home, projectDir: tree.home }, change({ key: 'tui.theme', value: 'dark', layer: 'local' }), termsOf());
    if (home.ok) throw new Error('expected a refusal');
    expect(home.reason).toContain('home directory');
  });

  it('refuses when the existing settings file is not valid JSON', async () => {
    const tree = makeTree();
    fs.mkdirSync(`${tree.home}/.momonga`, { recursive: true });
    fs.writeFileSync(userSettingsPath(tree), '{ not json');
    const preview = await previewSettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'dark' }), termsOf());
    expect(preview.ok).toBe(false);
    expect(fs.readFileSync(userSettingsPath(tree), 'utf8')).toBe('{ not json');
  });
});

describe('applySettingsChange', () => {
  it('saves a change in the user settings and reports the before and after values', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { autoUpdates: false });
    const result = await applySettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'dark' }), applyTermsOf());
    expect(result).toMatchObject({ ok: true, mutated: true });
    if (result.ok) expect(result.output).toBe(`Saved tui.theme in user settings (${userSettingsPath(tree)}): not set -> "dark"; applies now.`);
    expect(stored(userSettingsPath(tree))).toEqual({ autoUpdates: false, tui: { theme: 'dark' } });
  });

  it('removes a value', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { autoUpdates: false, tui: { theme: 'dark' } });
    const result = await applySettingsChange(placeOf(tree), change({ action: 'unset', key: 'tui.theme' }), applyTermsOf());
    expect(result).toMatchObject({ ok: true, mutated: true });
    if (result.ok) expect(result.output).toContain('Removed tui.theme');
    expect(stored(userSettingsPath(tree))).toEqual({ autoUpdates: false });
  });

  it('writes the project and the local settings of a trusted folder', async () => {
    const tree = makeTree();
    await applySettingsChange(placeOf(tree), change({ key: 'context.cachePrefix', value: true, layer: 'project' }), applyTermsOf());
    await applySettingsChange(placeOf(tree), change({ key: 'context.autoCompact', value: false, layer: 'local' }), applyTermsOf());
    expect(stored(projectSettingsPath(tree))).toEqual({ context: { cachePrefix: true } });
    expect(stored(localSettingsPath(tree))).toEqual({ context: { autoCompact: false } });
  });

  it('writes nothing when the value is the one the file holds', async () => {
    const tree = makeTree();
    fs.mkdirSync(`${tree.home}/.momonga`, { recursive: true });
    fs.writeFileSync(userSettingsPath(tree), '{"autoUpdates":false}');
    const result = await applySettingsChange(placeOf(tree), change({ key: 'autoUpdates', value: false }), applyTermsOf());
    expect(result).toMatchObject({ ok: true, mutated: false });
    if (result.ok) expect(result.output).toContain('No change');
    expect(fs.readFileSync(userSettingsPath(tree), 'utf8')).toBe('{"autoUpdates":false}');
  });

  it('warns that a higher layer still decides the value', async () => {
    const tree = makeTree();
    writeJson(localSettingsPath(tree), { tui: { theme: 'light' } });
    const result = await applySettingsChange(placeOf(tree), change({ key: 'tui.theme', value: 'dark' }), applyTermsOf());
    expect(result).toMatchObject({ ok: true, mutated: true });
    if (result.ok) expect(result.output).toContain(`Saved to user. local sets it in ${localSettingsPath(tree)}, so the value in effect is still "light".`);
  });

  it('refuses without touching the file', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { autoUpdates: false });
    const before = fs.readFileSync(userSettingsPath(tree), 'utf8');
    expect(await applySettingsChange(placeOf(tree), change({ key: 'sandbox', value: 'none' }), applyTermsOf())).toMatchObject({ ok: false });
    expect(await applySettingsChange(placeOf(tree), change({ key: 'tools.bash.defaultTimeoutMs', value: -1 }), applyTermsOf())).toMatchObject({ ok: false });
    expect(fs.readFileSync(userSettingsPath(tree), 'utf8')).toBe(before);
  });

  it('lets a person change a human-only key', async () => {
    const tree = makeTree();
    const result = await applySettingsChange(placeOf(tree), { action: 'set', key: 'sandbox', value: 'none', aiMode: false }, applyTermsOf());
    expect(result).toMatchObject({ ok: true, mutated: true });
    expect(stored(userSettingsPath(tree))).toEqual({ sandbox: 'none' });
  });
});
