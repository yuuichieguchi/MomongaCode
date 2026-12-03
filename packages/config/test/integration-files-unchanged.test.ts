import { PLAN_PROFILES } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import { approvalDigestOf, createUserSettingsCache, hookGroupApprovalDigestOf, loadMcpServers, loadSettings, noKeptRecords } from '@momonga/config';
import type { HookMatcherGroup } from '@momonga/protocol';
import { localSettingsPath, makeTree, mcpJsonPath, projectSettingsPath, trusting, userSettingsPath, writeJson } from './helpers.ts';
import type { Tree } from './helpers.ts';

const signal = new AbortController().signal;

const group = (command: string): HookMatcherGroup => ({ hooks: [{ type: 'command', command, timeout: 5 }] });

const settingsOf = (tree: Tree, cli: Record<string, unknown> = {}) => loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal, home: tree.home, projectDir: tree.project, cli, trust: trusting(tree) });

const serversOf = (tree: Tree, referenceEnv: Record<string, string> = {}) =>
  loadMcpServers({ planProfiles: PLAN_PROFILES, signal, home: tree.home, projectDir: tree.project, trust: trusting(tree), env: referenceEnv, referenceEnv });

const commandsOf = (groups: readonly HookMatcherGroup[] | undefined): string[] => (groups ?? []).flatMap((entry) => entry.hooks.map((hook) => hook.command));

describe('with no hooks or mcp files and no new keys, the settings load as on main', () => {
  it('loads settings with hooks in every layer and gives no warning', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      hooks: { Stop: [group('user')] },
      projectApprovals: { [tree.project]: { hooks: [hookGroupApprovalDigestOf('Stop', group('project'))] } },
    });
    writeJson(projectSettingsPath(tree), { hooks: { Stop: [group('project')] } });
    writeJson(localSettingsPath(tree), { hooks: { Stop: [group('local')] } });
    const result = await settingsOf(tree, { hooks: { Stop: [group('cli')] } });
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['user', 'project', 'local', 'cli']);
    expect(result.warnings).toEqual([]);
  });

  it('keeps a command item of type, command and timeout exactly as written', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check', timeout: 7 }] }] } });
    const result = await settingsOf(tree);
    expect(result.settings.hooks).toEqual({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check', timeout: 7 }] }] });
  });

  it('refuses a command item with a key the schema does not know', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', shell: 'zsh' }] }] } });
    await expect(settingsOf(tree)).rejects.toThrow(/invalid settings/);
  });

  it('reads settings.json mcpServers as user servers in written order', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { second: { command: 'b-mcp' }, first: { type: 'http', url: 'https://first.example/mcp' } } });
    const result = await serversOf(tree);
    expect(result.enabled.map(({ name, scope, config }) => ({ name, scope, config }))).toEqual([
      { name: 'second', scope: 'user', config: { command: 'b-mcp' } },
      { name: 'first', scope: 'user', config: { type: 'http', url: 'https://first.example/mcp' } },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('expands a credential-looking name in a user server from the reference environment', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { host: { type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': '${HOST_SESSION_ID}' } } } });
    const result = await serversOf(tree, { HOST_SESSION_ID: 'from-session' });
    expect(result.failed).toEqual([]);
    expect(result.enabled.map((entry) => entry.config)).toEqual([{ type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': 'from-session' } }]);
  });

  it('refuses a credential-looking name in an approved project server', async () => {
    const tree = makeTree();
    const host = { type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': '${HOST_SESSION_ID}' } };
    writeJson(localSettingsPath(tree), { enabledMcpjsonServers: [{ name: 'host', digest: approvalDigestOf(host) }] });
    const file = writeJson(mcpJsonPath(tree), { mcpServers: { host } });
    const result = await serversOf(tree, { HOST_SESSION_ID: 'from-session' });
    expect(result.enabled).toEqual([]);
    expect(result.warnings).toEqual([`${file}: skipped MCP server "host": must not expand credential variable HOST_SESSION_ID`]);
  });

  it('skips the project servers of a .mcp.json whose name is also a user server', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { shared: { command: 'user-mcp' } }, enableAllProjectMcpServers: true });
    const file = writeJson(mcpJsonPath(tree), { mcpServers: { shared: { command: 'project-mcp' }, other: { command: 'other-mcp' } } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.name)).toEqual(['shared']);
    expect(result.warnings).toEqual([`${file}: MCP server "shared" is also defined in user settings; skipped the project MCP servers in ${file}`]);
  });

  it('skips a project server carrying a call bound with the user-only warning', async () => {
    const tree = makeTree();
    writeJson(localSettingsPath(tree), { enableAllProjectMcpServers: true });
    const file = writeJson(mcpJsonPath(tree), { mcpServers: { slow: { command: 'slow-mcp', timeoutMs: 600_000 } } });
    const result = await serversOf(tree);
    expect(result.enabled).toEqual([]);
    expect(result.warnings).toEqual([`${file}: skipped MCP server "slow": timeoutMs is only honored in user settings`]);
  });

  it('gives the user snapshot hooks of settings.json and no warning', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('user')] } });
    const warnings: string[] = [];
    const cache = createUserSettingsCache({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, onWarning: (message) => warnings.push(message), keptRecords: noKeptRecords });
    await cache.load(signal);
    expect(commandsOf(cache.read().settings.hooks.Stop)).toEqual(['user']);
    expect(warnings).toEqual([]);
  });
});
