import { PLAN_PROFILES } from '@momonga/config';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createUserSettingsCache, declaredEnvNamesOf, hookGroupApprovalDigestOf, loadMcpServers, loadSettings, loadUserSettings, noKeptRecords, readUserAutoUpdates } from '@momonga/config';
import type { HookMatcherGroup } from '@momonga/protocol';
import { localSettingsPath, makeTree, mcpJsonPath, projectSettingsPath, trusting, userSettingsPath, writeJson, writeText } from './helpers.ts';
import type { Tree } from './helpers.ts';

const signal = new AbortController().signal;

const hooksDir = (tree: Tree): string => path.join(tree.home, '.momonga', 'hooks');
const mcpDir = (tree: Tree): string => path.join(tree.home, '.momonga', 'mcp');
const hooksFile = (tree: Tree, name: string): string => path.join(hooksDir(tree), name);
const mcpFile = (tree: Tree, name: string): string => path.join(mcpDir(tree), name);

const shownForms = (tree: Tree, relative: string): string[] => [`~/.momonga/${relative}`, path.join(tree.home, '.momonga', relative)];

const group = (command: string): HookMatcherGroup => ({ hooks: [{ type: 'command', command, timeout: 5 }] });

const settingsOf = (tree: Tree, cli: Record<string, unknown> = {}) => loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal, home: tree.home, projectDir: tree.project, cli, trust: trusting(tree) });

const serversOf = (tree: Tree, referenceEnv: Record<string, string> = {}, clientValues?: Record<string, string>) =>
  loadMcpServers({ planProfiles: PLAN_PROFILES, signal, home: tree.home, projectDir: tree.project, trust: trusting(tree), env: referenceEnv, referenceEnv, ...(clientValues === undefined ? {} : { clientValues }) });

const commandsOf = (groups: readonly HookMatcherGroup[] | undefined): string[] => (groups ?? []).flatMap((entry) => entry.hooks.map((hook) => hook.command));

const ignoredWarnings = (warnings: readonly string[]): string[] => warnings.filter((warning) => warning.startsWith('Ignored '));

const expectIgnored = (warnings: readonly string[], tree: Tree, relative: string): void => {
  const matching = warnings.filter((warning) => shownForms(tree, relative).some((shown) => warning.startsWith(`Ignored ${shown}: `)));
  expect(matching).toHaveLength(1);
  expect((matching[0] as string).length).toBeGreaterThan(`Ignored ~/.momonga/${relative}: `.length);
};

const cacheFor = (tree: Tree) => {
  const warnings: string[] = [];
  const cache = createUserSettingsCache({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, onWarning: (message) => warnings.push(message), keptRecords: noKeptRecords });
  return { cache, warnings };
};

describe('~/.momonga/hooks files (2.1)', () => {
  it('merges hook groups in the order settings.json, hooks files by byte order of name, project, local, cli', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      hooks: { Stop: [group('settings')] },
      projectApprovals: { [tree.project]: { hooks: [hookGroupApprovalDigestOf('Stop', group('project'))] } },
    });
    writeJson(hooksFile(tree, 'a.json'), { hooks: { Stop: [group('file-a')] } });
    writeJson(hooksFile(tree, '9.json'), { hooks: { Stop: [group('file-9')] } });
    writeJson(hooksFile(tree, 'B.json'), { hooks: { Stop: [group('file-B')] } });
    writeJson(hooksFile(tree, '10.json'), { hooks: { Stop: [group('file-10')] } });
    writeJson(projectSettingsPath(tree), { hooks: { Stop: [group('project')] } });
    writeJson(localSettingsPath(tree), { hooks: { Stop: [group('local')] } });
    const result = await settingsOf(tree, { hooks: { Stop: [group('cli')] } });
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['settings', 'file-10', 'file-9', 'file-B', 'file-a', 'project', 'local', 'cli']);
    expect(result.warnings).toEqual([]);
  });

  it('reads hooks files with no settings.json at all', async () => {
    const tree = makeTree();
    writeJson(hooksFile(tree, 'host.json'), { hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'host start', timeout: 5 }] }] } });
    const result = await settingsOf(tree);
    expect(result.settings.hooks).toEqual({ SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'host start', timeout: 5 }] }] });
  });

  it('ignores hidden files and files not ending in .json', async () => {
    const tree = makeTree();
    writeJson(hooksFile(tree, 'kept.json'), { hooks: { Stop: [group('kept')] } });
    writeJson(hooksFile(tree, '.hidden.json'), { hooks: { Stop: [group('hidden')] } });
    writeJson(hooksFile(tree, '.json'), { hooks: { Stop: [group('dot-json')] } });
    writeJson(hooksFile(tree, 'notes.txt'), { hooks: { Stop: [group('txt')] } });
    writeJson(hooksFile(tree, 'old.json.bak'), { hooks: { Stop: [group('bak')] } });
    writeJson(hooksFile(tree, 'upper.JSON'), { hooks: { Stop: [group('upper')] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['kept']);
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ['not valid JSON', '{ "hooks": '],
    ['JSON with a comment', '// note\n{ "hooks": {} }'],
    ['JSON with a trailing comma', '{ "hooks": {}, }'],
    ['a key the schema does not know', JSON.stringify({ hooks: {}, extra: true })],
    ['an mcpServers key', JSON.stringify({ mcpServers: { x: { command: 'x' } } })],
    ['a command item with an unknown key', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', shell: 'zsh' }] }] } })],
    ['a zero timeout', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', timeout: 0 }] }] } })],
    ['a hosts entry outside the host grammar', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', hosts: ['not a host!'] }] }] } })],
    ['a top level that is not an object', '[]'],
  ])('ignores a whole hooks file with %s, with exactly one warning, and keeps the other sources', async (_label, text) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] } });
    writeText(hooksFile(tree, 'bad.json'), text);
    writeJson(hooksFile(tree, 'good.json'), { hooks: { Stop: [group('good')] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['settings', 'good']);
    expectIgnored(result.warnings, tree, 'hooks/bad.json');
    expect(ignoredWarnings(result.warnings)).toHaveLength(1);
  });

  it('ignores a hooks directory that cannot be listed and keeps settings.json', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] } });
    writeText(hooksDir(tree), 'not a directory');
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['settings']);
    const ignored = ignoredWarnings(result.warnings);
    expect(ignored).toHaveLength(1);
    expect(shownForms(tree, 'hooks').some((shown) => (ignored[0] as string).startsWith(`Ignored ${shown}`))).toBe(true);
  });

  it('gives each broken hooks file its own settings warning and leaves a broken mcp file to the MCP warnings', async () => {
    const tree = makeTree();
    writeText(hooksFile(tree, 'one.json'), '{');
    writeText(hooksFile(tree, 'two.json'), '{');
    writeText(mcpFile(tree, 'three.json'), '{');
    const result = await settingsOf(tree);
    expect(ignoredWarnings(result.warnings)).toHaveLength(2);
    expectIgnored(result.warnings, tree, 'hooks/one.json');
    expectIgnored(result.warnings, tree, 'hooks/two.json');
    const servers = await serversOf(tree);
    expect(ignoredWarnings(servers.warnings)).toHaveLength(1);
    expectIgnored(servers.warnings, tree, 'mcp/three.json');
  });

  it('records the file of every hook group', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] } });
    const host = writeJson(hooksFile(tree, 'host.json'), { hooks: { Stop: [group('host')], SessionStart: [group('start')] } });
    writeJson(localSettingsPath(tree), { hooks: { Stop: [group('local')] } });
    const result = await settingsOf(tree);
    expect(result.settings.hookGroupSources).toEqual({
      Stop: [userSettingsPath(tree), host, localSettingsPath(tree)],
      SessionStart: [host],
    });
  });
});

describe('command item keys (2.2)', () => {
  it('accepts hosts, keepEnv, async and timeout in settings.json and keeps them as written', async () => {
    const tree = makeTree();
    const item = { type: 'command', command: 'notify', timeout: 9, hosts: ['api.example.com', 'api.example.com:443', '[::1]:8080'], keepEnv: ['HOST_SESSION_ID', 'host_session_id'], async: true };
    writeJson(userSettingsPath(tree), { hooks: { Stop: [{ hooks: [item] }] } });
    const result = await settingsOf(tree);
    expect(result.settings.hooks).toEqual({ Stop: [{ hooks: [item] }] });
    expect(result.warnings).toEqual([]);
  });

  it('accepts asyncRewake in a hooks file', async () => {
    const tree = makeTree();
    const item = { type: 'command', command: 'watch', timeout: 5, asyncRewake: true, keepEnv: ['HOST_SESSION_ID'] };
    writeJson(hooksFile(tree, 'host.json'), { hooks: { Stop: [{ hooks: [item] }] } });
    const result = await settingsOf(tree);
    expect(result.settings.hooks).toEqual({ Stop: [{ hooks: [item] }] });
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ['hosts', ['api.example.com']],
    ['keepEnv', ['HOST_SESSION_ID']],
    ['asyncRewake', true],
  ] as const)('skips an item with %s in the local layer with the exact warning and keeps its sibling', async (key, value) => {
    const tree = makeTree();
    const file = writeJson(localSettingsPath(tree), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'kept', timeout: 5 }, { type: 'command', command: 'with key', timeout: 5, [key]: value }] }] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['kept']);
    expect(result.warnings).toEqual([`Hook "with key" in ${file} was skipped: "${key}" is allowed only in user settings and ~/.momonga/hooks.`]);
  });

  it.each([
    ['hosts', ['api.example.com']],
    ['keepEnv', ['HOST_SESSION_ID']],
    ['asyncRewake', true],
  ] as const)('skips an item with %s in an approved project group with the exact warning and keeps its sibling', async (key, value) => {
    const tree = makeTree();
    const projectGroup = { hooks: [{ type: 'command' as const, command: 'kept', timeout: 5 }, { type: 'command' as const, command: 'with key', timeout: 5, [key]: value }] };
    writeJson(userSettingsPath(tree), { projectApprovals: { [tree.project]: { hooks: [hookGroupApprovalDigestOf('Stop', projectGroup as HookMatcherGroup)] } } });
    const file = writeJson(projectSettingsPath(tree), { hooks: { Stop: [projectGroup] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).not.toContain('with key');
    expect(result.warnings).toContain(`Hook "with key" in ${file} was skipped: "${key}" is allowed only in user settings and ~/.momonga/hooks.`);
  });

  it('keeps async and timeout in the local layer with no warning', async () => {
    const tree = makeTree();
    const item = { type: 'command', command: 'later', timeout: 3, async: true };
    writeJson(localSettingsPath(tree), { hooks: { Stop: [{ hooks: [item] }] } });
    const result = await settingsOf(tree);
    expect(result.settings.hooks).toEqual({ Stop: [{ hooks: [item] }] });
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ['settings.json', (tree: Tree) => userSettingsPath(tree)],
    ['a hooks file', (tree: Tree) => hooksFile(tree, 'host.json')],
  ])('refuses an item with both async and asyncRewake in %s with one warning naming both keys', async (_label, fileOf) => {
    const tree = makeTree();
    writeJson(fileOf(tree), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'both ways', timeout: 5, async: true, asyncRewake: true }, { type: 'command', command: 'ok', timeout: 5 }] }] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['ok']);
    const naming = result.warnings.filter((warning) => warning.includes('both ways'));
    expect(naming).toHaveLength(1);
    expect(naming[0]).toMatch(/\basync\b/);
    expect(naming[0]).toContain('asyncRewake');
  });
});

describe('~/.momonga/mcp files and server keys (2.3, 2.4)', () => {
  const remote = (url: string) => ({ type: 'http', url });

  it('reads mcp files after settings.json, in byte order of names, as user servers with their source', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { first: remote('https://first.example/mcp') } });
    const b = writeJson(mcpFile(tree, 'b.json'), { mcpServers: { fromB: remote('https://b.example/mcp') } });
    const capital = writeJson(mcpFile(tree, 'C.json'), { mcpServers: { fromC: { command: 'c-mcp' } } });
    writeJson(mcpFile(tree, '.hidden.json'), { mcpServers: { hidden: { command: 'h' } } });
    writeJson(mcpFile(tree, 'notes.txt'), { mcpServers: { txt: { command: 't' } } });
    const result = await serversOf(tree);
    expect(result.enabled).toEqual([
      { name: 'first', scope: 'user', source: userSettingsPath(tree), config: remote('https://first.example/mcp') },
      { name: 'fromC', scope: 'user', source: capital, config: { command: 'c-mcp' } },
      { name: 'fromB', scope: 'user', source: b, config: remote('https://b.example/mcp') },
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('records the .mcp.json file as the source of a project server', async () => {
    const tree = makeTree();
    writeJson(localSettingsPath(tree), { enableAllProjectMcpServers: true });
    const file = writeJson(mcpJsonPath(tree), { mcpServers: { tools: { command: 'tools-mcp' } } });
    const result = await serversOf(tree);
    expect(result.enabled).toEqual([{ name: 'tools', scope: 'project', source: file, config: { command: 'tools-mcp' } }]);
  });

  it('gives loadSettings the servers of mcp files too', async () => {
    const tree = makeTree();
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host: remote('https://host.example/mcp') } });
    const result = await settingsOf(tree);
    expect(result.settings.mcpServers).toEqual({ host: remote('https://host.example/mcp') });
  });

  it('keeps the first definition of a name, in the order settings.json, mcp files by name, and warns for each later one', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { host: remote('https://settings.example/mcp') } });
    writeJson(mcpFile(tree, 'a.json'), { mcpServers: { host: remote('https://a.example/mcp'), shared: remote('https://a.example/shared') } });
    writeJson(mcpFile(tree, 'b.json'), { mcpServers: { host: remote('https://b.example/mcp'), shared: remote('https://b.example/shared') } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => [entry.name, 'url' in entry.config ? entry.config.url : ''])).toEqual([
      ['host', 'https://settings.example/mcp'],
      ['shared', 'https://a.example/shared'],
    ]);
    const settingsShown = shownForms(tree, 'settings.json');
    const aShown = shownForms(tree, 'mcp/a.json');
    const bShown = shownForms(tree, 'mcp/b.json');
    const collisionTexts = (name: string, later: string[], first: string[]): string[] =>
      later.flatMap((laterFile) => first.map((firstFile) => `MCP server "${name}" in ${laterFile} was skipped: the name is already defined in ${firstFile}.`));
    const collisions = result.warnings.filter((warning) => warning.startsWith('MCP server '));
    expect(collisions).toHaveLength(3);
    expect(collisionTexts('host', aShown, settingsShown)).toContain(collisions[0]);
    expect(collisionTexts('shared', bShown, aShown).concat(collisionTexts('host', bShown, settingsShown))).toEqual(expect.arrayContaining([collisions[1], collisions[2]]));
    expect(collisions.filter((warning) => collisionTexts('host', bShown, settingsShown).includes(warning))).toHaveLength(1);
    expect(collisions.filter((warning) => collisionTexts('shared', bShown, aShown).includes(warning))).toHaveLength(1);
  });

  it('gives loadSettings the first definition of a colliding name', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { host: remote('https://settings.example/mcp') } });
    writeJson(mcpFile(tree, 'a.json'), { mcpServers: { host: remote('https://a.example/mcp'), extra: remote('https://a.example/extra') } });
    const result = await settingsOf(tree);
    expect(result.settings.mcpServers).toEqual({ host: remote('https://settings.example/mcp'), extra: remote('https://a.example/extra') });
    expect(result.warnings).toEqual([]);
  });

  it('treats a server of an mcp file as a user server when .mcp.json defines the same name', async () => {
    const tree = makeTree();
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { shared: { command: 'user-mcp' } } });
    writeJson(localSettingsPath(tree), { enableAllProjectMcpServers: true });
    const file = writeJson(mcpJsonPath(tree), { mcpServers: { shared: { command: 'project-mcp' } } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.name)).toEqual(['shared']);
    expect(result.warnings).toEqual([`${file}: MCP server "shared" is also defined in user settings; skipped the project MCP servers in ${file}`]);
  });

  it.each([
    ['not valid JSON', '{'],
    ['a key the schema does not know', JSON.stringify({ mcpServers: {}, extra: 1 })],
    ['a hooks key', JSON.stringify({ hooks: {} })],
    ['a server with an unknown key', JSON.stringify({ mcpServers: { x: { type: 'http', url: 'https://x.example/mcp', colour: 'red' } } })],
  ])('ignores a whole mcp file with %s with exactly one warning and keeps the other servers', async (_label, text) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { first: remote('https://first.example/mcp') } });
    writeText(mcpFile(tree, 'bad.json'), text);
    writeJson(mcpFile(tree, 'good.json'), { mcpServers: { good: remote('https://good.example/mcp') } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.name)).toEqual(['first', 'good']);
    expectIgnored(result.warnings, tree, 'mcp/bad.json');
    expect(ignoredWarnings(result.warnings)).toHaveLength(1);
  });

  it('ignores an mcp directory that cannot be listed and keeps settings.json servers', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { first: remote('https://first.example/mcp') } });
    writeText(mcpDir(tree), 'not a directory');
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.name)).toEqual(['first']);
    const ignored = ignoredWarnings(result.warnings);
    expect(ignored).toHaveLength(1);
    expect(shownForms(tree, 'mcp').some((shown) => (ignored[0] as string).startsWith(`Ignored ${shown}`))).toBe(true);
  });

  it('accepts headersHelper, keepEnv and hosts on a user http server and keeps them', async () => {
    const tree = makeTree();
    const host = { type: 'http', url: 'https://host.example/mcp', headersHelper: '/opt/host/bin/headers', keepEnv: ['HOST_PORT'], hosts: ['auth.host.example'] };
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host } });
    const result = await serversOf(tree);
    expect(result.failed).toEqual([]);
    expect(result.enabled.map((entry) => entry.config)).toEqual([host]);
  });

  it.each([
    ['an http server', { type: 'http', url: 'https://x.example/mcp', alwaysLoad: true }],
    ['a stdio server', { command: 'x-mcp', alwaysLoad: false }],
  ])('accepts alwaysLoad on %s in settings.json', async (_label, server) => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { x: server } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.config)).toEqual([server]);
  });

  it('accepts alwaysLoad on a project server', async () => {
    const tree = makeTree();
    writeJson(localSettingsPath(tree), { enableAllProjectMcpServers: true });
    writeJson(mcpJsonPath(tree), { mcpServers: { x: { command: 'x-mcp', alwaysLoad: true } } });
    const result = await serversOf(tree);
    expect(result.warnings).toEqual([]);
    expect(result.enabled.map((entry) => entry.config)).toEqual([{ command: 'x-mcp', alwaysLoad: true }]);
  });

  it.each([
    ['headersHelper', '/opt/helper'],
    ['keepEnv', ['HOST_PORT']],
    ['hosts', ['auth.example.com']],
  ] as const)('skips a project server carrying %s with the user-only warning', async (key, value) => {
    const tree = makeTree();
    writeJson(localSettingsPath(tree), { enableAllProjectMcpServers: true });
    const file = writeJson(mcpJsonPath(tree), { mcpServers: { remote: { type: 'http', url: 'https://remote.example/mcp', [key]: value } } });
    const result = await serversOf(tree);
    expect(result.enabled).toEqual([]);
    expect(result.pendingApproval).toEqual([]);
    expect(result.warnings).toEqual([`${file}: skipped MCP server "remote": ${key} is only honored in user settings`]);
  });
});

describe('declared names and their values (3.1, 3.2, 10.2)', () => {
  it('gives the union of keepEnv over the user layer from the user snapshot, not from project, local or ignored files', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 's', timeout: 5, keepEnv: ['A_ONE'] }] }] },
      mcpServers: { settingsServer: { type: 'http', url: 'https://s.example/mcp', keepEnv: ['lower_case'] } },
    });
    writeJson(hooksFile(tree, 'h.json'), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'h', timeout: 5, keepEnv: ['B_TWO', 'A_ONE'] }] }] } });
    writeJson(mcpFile(tree, 'm.json'), { mcpServers: { fileServer: { type: 'http', url: 'https://m.example/mcp', keepEnv: ['C_THREE', 'Lower_Case'] } } });
    writeJson(hooksFile(tree, 'broken.json'), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'b', timeout: 5, keepEnv: ['IGNORED_NAME'] }] }] }, extra: true });
    writeJson(localSettingsPath(tree), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'l', timeout: 5, keepEnv: ['LOCAL_NAME'] }] }] } });
    const { cache } = cacheFor(tree);
    await cache.load(signal);
    expect([...declaredEnvNamesOf(cache.read().user)].sort()).toEqual(['A_ONE', 'B_TWO', 'C_THREE', 'Lower_Case', 'lower_case']);
  });

  it('gives no declared names when no keepEnv is written', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('s')] } });
    const { cache } = cacheFor(tree);
    await cache.load(signal);
    expect([...declaredEnvNamesOf(cache.read().user)]).toEqual([]);
  });

  const declaring = { type: 'http', url: 'https://host.example/${HOST_PATH}', headers: { 'X-Session': '${HOST_SESSION_ID}' }, keepEnv: ['HOST_SESSION_ID', 'HOST_PATH'] };

  it('resolves a declared name in url and headers from the client values, never from the session env, and does not refuse a credential-looking name', async () => {
    const tree = makeTree();
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host: declaring } });
    const result = await serversOf(tree, { HOST_SESSION_ID: 'from-session', HOST_PATH: 'session-path' }, { HOST_SESSION_ID: 'from-client', HOST_PATH: 'mcp' });
    expect(result.failed).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.enabled.map((entry) => entry.config)).toEqual([
      { type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': 'from-client' }, keepEnv: ['HOST_SESSION_ID', 'HOST_PATH'] },
    ]);
  });

  it('uses the fallback of a declared name the client has no value for, even when the session env has one', async () => {
    const tree = makeTree();
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host: { type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': '${HOST_SESSION_ID:-none}' }, keepEnv: ['HOST_SESSION_ID'] } } });
    const result = await serversOf(tree, { HOST_SESSION_ID: 'from-session' }, {});
    expect(result.enabled.map((entry) => entry.config)).toEqual([{ type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': 'none' }, keepEnv: ['HOST_SESSION_ID'] }]);
  });

  it('treats a declared name with no client value and no fallback as not set, even when the session env has one', async () => {
    const tree = makeTree();
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host: { type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': '${HOST_SESSION_ID}' }, keepEnv: ['HOST_SESSION_ID'] } } });
    const result = await serversOf(tree, { HOST_SESSION_ID: 'from-session' });
    expect(result.enabled).toEqual([]);
    expect(result.failed.map((failure) => failure.name)).toEqual(['host']);
    expect(result.failed[0]?.reason).toContain('HOST_SESSION_ID');
  });

  it('resolves the name in a server that does not declare it from the session env, as main, even when client values are supplied', async () => {
    const tree = makeTree();
    writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host: declaring } });
    writeJson(userSettingsPath(tree), { mcpServers: { other: { type: 'http', url: 'https://other.example/mcp', headers: { 'X-Session': '${HOST_SESSION_ID}' } } } });
    const result = await serversOf(tree, { HOST_SESSION_ID: 'from-session', HOST_PATH: 'p' }, { HOST_SESSION_ID: 'from-client', HOST_PATH: 'mcp' });
    expect(result.enabled.map((entry) => [entry.name, entry.config])).toEqual([
      ['other', { type: 'http', url: 'https://other.example/mcp', headers: { 'X-Session': 'from-session' } }],
      ['host', { type: 'http', url: 'https://host.example/mcp', headers: { 'X-Session': 'from-client' }, keepEnv: ['HOST_SESSION_ID', 'HOST_PATH'] }],
    ]);
  });
});

describe('the user snapshot reads the integration files (2.1, 2.4)', () => {
  it('picks up a hooks file added after the first load without settings.json changing', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] } });
    const { cache } = cacheFor(tree);
    await cache.load(signal);
    expect(commandsOf(cache.read().settings.hooks.Stop)).toEqual(['settings']);
    writeJson(hooksFile(tree, 'host.json'), { hooks: { Stop: [group('host')] } });
    await cache.load(signal);
    expect(commandsOf(cache.read().settings.hooks.Stop)).toEqual(['settings', 'host']);
  });

  it('gives the user snapshot to loadMcpServers with the servers of mcp files', async () => {
    const tree = makeTree();
    const file = writeJson(mcpFile(tree, 'host.json'), { mcpServers: { host: { type: 'http', url: 'https://host.example/mcp' } } });
    const { cache } = cacheFor(tree);
    await cache.load(signal);
    const result = await loadMcpServers({ planProfiles: PLAN_PROFILES, signal, home: tree.home, projectDir: tree.project, trust: trusting(tree), env: {}, referenceEnv: {}, user: cache.read().user });
    expect(result.enabled).toEqual([{ name: 'host', scope: 'user', source: file, config: { type: 'http', url: 'https://host.example/mcp' } }]);
  });

  it('warns once per content of an ignored file, and again when its content changes', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {});
    writeText(hooksFile(tree, 'bad.json'), '{');
    const { cache, warnings } = cacheFor(tree);
    await cache.load(signal);
    await cache.load(signal);
    expectIgnored(warnings, tree, 'hooks/bad.json');
    writeText(hooksFile(tree, 'bad.json'), '{ "hooks": ');
    await cache.load(signal);
    await cache.load(signal);
    expect(ignoredWarnings(warnings)).toHaveLength(2);
  });

  it('loadUserSettings includes the hooks files', async () => {
    const tree = makeTree();
    writeJson(hooksFile(tree, 'host.json'), { hooks: { Stop: [group('host')] } });
    const result = await loadUserSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: process.env, signal });
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['host']);
  });

  it('a reader that uses neither hooks nor MCP servers does not read the files', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { autoUpdates: false });
    writeText(hooksFile(tree, 'bad.json'), '{');
    writeText(mcpFile(tree, 'bad.json'), '{');
    const result = await loadUserSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: process.env, signal, sections: { autoUpdates: true } });
    expect(result.settings.autoUpdates).toBe(false);
    expect(ignoredWarnings(result.warnings)).toEqual([]);
    expect(result.settings.hooks).toEqual({});
    expect(await readUserAutoUpdates({ planProfiles: PLAN_PROFILES, home: tree.home, env: process.env, signal })).toBe(false);
    const whole = await loadUserSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: process.env, signal });
    expect(ignoredWarnings(whole.warnings)).toHaveLength(1);
    expectIgnored(whole.warnings, tree, 'hooks/bad.json');
  });

  it('keeps the warnings of mcp files out of the settings warnings and gives them to loadMcpServers through the snapshot, once', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {});
    writeText(mcpFile(tree, 'bad.json'), '{');
    writeJson(mcpFile(tree, 'a.json'), { mcpServers: { host: { type: 'http', url: 'https://a.example/mcp' } } });
    writeJson(mcpFile(tree, 'b.json'), { mcpServers: { host: { type: 'http', url: 'https://b.example/mcp' } } });
    const { cache, warnings } = cacheFor(tree);
    await cache.load(signal);
    await cache.load(signal);
    expect(warnings).toEqual([]);
    expect((await loadUserSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: process.env, signal })).warnings).toEqual([]);
    expect((await settingsOf(tree)).warnings).toEqual([]);
    const user = cache.read().user;
    expect(user.mcpWarnings).toHaveLength(2);
    expectIgnored(user.mcpWarnings, tree, 'mcp/bad.json');
    expect(user.mcpWarnings.filter((warning: string) => warning.startsWith('MCP server "host" in '))).toHaveLength(1);
    expect(user.warnings).toEqual([]);
    const result = await loadMcpServers({ planProfiles: PLAN_PROFILES, signal, home: tree.home, projectDir: tree.project, trust: trusting(tree), env: {}, referenceEnv: {}, user });
    expect(result.warnings).toEqual(user.mcpWarnings);
  });

  it('gives the warning of an mcp file once per content, and again when its content changes', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {});
    writeText(mcpFile(tree, 'bad.json'), '{');
    const { cache, warnings } = cacheFor(tree);
    await cache.load(signal);
    const first = cache.read().user.mcpWarnings;
    await cache.load(signal);
    expect(cache.read().user.mcpWarnings).toEqual(first);
    expect(ignoredWarnings(first)).toHaveLength(1);
    writeText(mcpFile(tree, 'bad.json'), '{ "mcpServers": ');
    await cache.load(signal);
    const changed = cache.read().user.mcpWarnings;
    expect(ignoredWarnings(changed)).toHaveLength(1);
    expectIgnored(changed, tree, 'mcp/bad.json');
    expect(changed).not.toEqual(first);
    expect(warnings).toEqual([]);
  });
});

