import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, assertSessionMcpServers, createUserSettingsCache, declaredEnvNamesOf, integrationFileNames, loadMcpServers, loadSettings, loadUserSettings, userSettingsChangeKey } from '@momonga/config';
import type { KeptRecords } from '@momonga/config';
import type { HookMatcherGroup } from '@momonga/protocol';
import { localSettingsPath, makeTree, trusting, userSettingsPath, writeJson, writeText } from './helpers.ts';
import type { Tree } from './helpers.ts';

const signal = new AbortController().signal;

const hooksDir = (tree: Tree): string => path.join(tree.home, '.momonga', 'hooks');
const mcpDir = (tree: Tree): string => path.join(tree.home, '.momonga', 'mcp');
const hooksFile = (tree: Tree, name: string): string => path.join(hooksDir(tree), name);
const mcpFile = (tree: Tree, name: string): string => path.join(mcpDir(tree), name);

const group = (command: string): HookMatcherGroup => ({ hooks: [{ type: 'command', command, timeout: 5 }] });
const remote = (url: string) => ({ type: 'http', url });

const settingsOf = (tree: Tree, cli: Record<string, unknown> = {}) => loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal, home: tree.home, projectDir: tree.project, cli, trust: trusting(tree) });

const serversOf = (tree: Tree) => loadMcpServers({ planProfiles: PLAN_PROFILES, signal, home: tree.home, projectDir: tree.project, trust: trusting(tree), env: {}, referenceEnv: {} });

const commandsOf = (groups: readonly HookMatcherGroup[] | undefined): string[] => (groups ?? []).flatMap((entry) => entry.hooks.map((hook) => hook.command));

const memoryRecords = (): KeptRecords => {
  const saved = new Map<string, Parameters<KeptRecords['save']>[1]>();
  return { load: async (file) => saved.get(file), save: async (file, read) => void saved.set(file, read) };
};

const keepingCache = (tree: Tree) => {
  const warnings: string[] = [];
  const cache = createUserSettingsCache({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, onWarning: (message) => warnings.push(message), keptRecords: memoryRecords() });
  return { cache, warnings };
};

const ignoredOf = (warnings: readonly string[], file: string): string[] => warnings.filter((warning) => warning.startsWith(`Ignored ${file}: `));

describe('A.1 integration files are read in byte order of the name without .json (2.1)', () => {
  it('integrationFileNames orders a.json before a-b.json and keeps only visible .json names', () => {
    expect(integrationFileNames(['a-b.json', 'a.json', 'b.json', '.a.json', 'a.txt'])).toEqual(['a.json', 'a-b.json', 'b.json']);
  });

  it('integrationFileNames orders by the bytes of the name, so B before a and a before a0', () => {
    expect(integrationFileNames(['a0.json', 'a.json', 'B.json'])).toEqual(['B.json', 'a.json', 'a0.json']);
  });

  it('merges the hook groups of a.json before those of a-b.json, and records them in that order', async () => {
    const tree = makeTree();
    const dashed = writeJson(hooksFile(tree, 'a-b.json'), { hooks: { Stop: [group('dashed')] } });
    const plain = writeJson(hooksFile(tree, 'a.json'), { hooks: { Stop: [group('plain')] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['plain', 'dashed']);
    expect(result.settings.hookGroupSources).toEqual({ Stop: [plain, dashed] });
  });

  it('keeps the server of a.json over the same name in a-b.json and names a.json as the first definition', async () => {
    const tree = makeTree();
    const dashed = writeJson(mcpFile(tree, 'a-b.json'), { mcpServers: { shared: remote('https://dashed.example/mcp') } });
    const plain = writeJson(mcpFile(tree, 'a.json'), { mcpServers: { shared: remote('https://plain.example/mcp') } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => [entry.name, 'url' in entry.config ? entry.config.url : ''])).toEqual([['shared', 'https://plain.example/mcp']]);
    expect(result.warnings).toEqual([`MCP server "shared" in ${dashed} was skipped: the name is already defined in ${plain}.`]);
  });
});

describe('A.2 each integration file is a source of its own beside a kept settings.json (2.1)', () => {
  const breakSettings = (tree: Tree): void => void writeText(userSettingsPath(tree), '{ "hooks": ');

  it('reads a hooks file added after the kept copy was made, and keeps the kept settings.json', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] } });
    const { cache } = keepingCache(tree);
    await cache.load(signal);
    breakSettings(tree);
    await cache.load(signal);
    writeJson(hooksFile(tree, 'added.json'), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'added', timeout: 5, keepEnv: ['ADDED_NAME'] }] }] } });
    await cache.load(signal);
    expect(commandsOf(cache.read().settings.hooks.Stop)).toEqual(['settings', 'added']);
    expect([...declaredEnvNamesOf(cache.read().user)]).toEqual(['ADDED_NAME']);
  });

  it('reads an mcp file added after the kept copy was made', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { mcpServers: { first: remote('https://first.example/mcp') } });
    const { cache } = keepingCache(tree);
    await cache.load(signal);
    breakSettings(tree);
    await cache.load(signal);
    writeJson(mcpFile(tree, 'added.json'), { mcpServers: { added: { type: 'http', url: 'https://added.example/mcp', keepEnv: ['ADDED_NAME'] } } });
    await cache.load(signal);
    expect(Object.keys(cache.read().settings.mcpServers)).toEqual(['first', 'added']);
    expect([...declaredEnvNamesOf(cache.read().user)]).toEqual(['ADDED_NAME']);
  });

  it('reads a hooks file changed after the kept copy was made', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] } });
    writeJson(hooksFile(tree, 'h.json'), { hooks: { Stop: [group('before')] } });
    const { cache } = keepingCache(tree);
    await cache.load(signal);
    breakSettings(tree);
    await cache.load(signal);
    writeJson(hooksFile(tree, 'h.json'), { hooks: { Stop: [group('after')] } });
    await cache.load(signal);
    expect(commandsOf(cache.read().settings.hooks.Stop)).toEqual(['settings', 'after']);
  });

  it('drops a hooks file and an mcp file removed after the kept copy was made', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] }, mcpServers: { first: remote('https://first.example/mcp') } });
    const hooks = writeJson(hooksFile(tree, 'h.json'), { hooks: { Stop: [group('gone')] } });
    const mcp = writeJson(mcpFile(tree, 'm.json'), { mcpServers: { gone: { type: 'http', url: 'https://gone.example/mcp', keepEnv: ['GONE_NAME'] } } });
    const { cache } = keepingCache(tree);
    await cache.load(signal);
    breakSettings(tree);
    await cache.load(signal);
    fs.rmSync(hooks);
    fs.rmSync(mcp);
    await cache.load(signal);
    expect(commandsOf(cache.read().settings.hooks.Stop)).toEqual(['settings']);
    expect(Object.keys(cache.read().settings.mcpServers)).toEqual(['first']);
    expect([...declaredEnvNamesOf(cache.read().user)]).toEqual([]);
  });

  it('an invalid integration file changes nothing of settings.json or of the other files', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { hooks: { Stop: [group('settings')] }, mcpServers: { first: remote('https://first.example/mcp') }, autoUpdates: false });
    writeJson(hooksFile(tree, 'good.json'), { hooks: { Stop: [group('good')] } });
    writeJson(mcpFile(tree, 'good.json'), { mcpServers: { good: remote('https://good.example/mcp') } });
    writeText(hooksFile(tree, 'bad.json'), '{');
    writeText(mcpFile(tree, 'bad.json'), '{');
    const { cache } = keepingCache(tree);
    await cache.load(signal);
    const read = cache.read();
    expect(commandsOf(read.settings.hooks.Stop)).toEqual(['settings', 'good']);
    expect(Object.keys(read.settings.mcpServers)).toEqual(['first', 'good']);
    expect(read.settings.autoUpdates).toBe(false);
  });
});

describe('A.3 files names only source files that exist (2.1)', () => {
  it('names no settings.json that does not exist when only a hooks file is present', async () => {
    const tree = makeTree();
    writeJson(hooksFile(tree, 'h.json'), { hooks: { Stop: [group('h')] } });
    const settings = await settingsOf(tree);
    const user = await loadUserSettings({ planProfiles: PLAN_PROFILES, home: tree.home, env: process.env, signal });
    expect(settings.settings.hooks.Stop).toBeDefined();
    expect(settings.files.filter((file) => !fs.existsSync(file))).toEqual([]);
    expect(user.files.filter((file) => !fs.existsSync(file))).toEqual([]);
  });
});

describe('B.4 a hook item with a user-only key on the command line (2.2)', () => {
  it.each([
    ['hosts', ['api.example.com']],
    ['keepEnv', ['A_NAME']],
    ['asyncRewake', true],
  ] as const)('fails with cli: hook "%s" is only honored in user settings', async (key, value) => {
    const tree = makeTree();
    const loading = settingsOf(tree, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', timeout: 5, [key]: value }] }] } });
    await expect(loading).rejects.toBeInstanceOf(ConfigError);
    await expect(settingsOf(tree, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x', timeout: 5, [key]: value }] }] } })).rejects.toThrow(`cli: hook "${key}" is only honored in user settings`);
  });
});

describe('B.5 servers supplied for a session (2.4)', () => {
  it.each([
    ['headersHelper', '/bin/helper'],
    ['keepEnv', ['A_NAME']],
    ['hosts', ['example.com']],
  ] as const)('an http server with %s fails with the user-settings sentence', (key, value) => {
    expect(() => assertSessionMcpServers({ docs: { type: 'http', url: 'https://example.com/mcp', [key]: value } })).toThrow(`the MCP servers passed with the session: MCP server "docs": ${key} is only honored in user settings`);
  });

  it.each([
    ['headersHelper', '/bin/helper'],
    ['keepEnv', ['A_NAME']],
    ['hosts', ['example.com']],
  ] as const)('a stdio server with %s fails with the schema error first', (key, value) => {
    expect(assertSessionMcpServers({ docs: { command: 'node' } })).toEqual({ docs: { command: 'node' } });
    expect(() => assertSessionMcpServers({ docs: { command: 'node', [key]: value } })).toThrow(STDIO_SCHEMA_ERROR(key));
  });
});

const STDIO_SCHEMA_ERROR = (_key: string): string => `the MCP servers passed with the session: invalid settings at /mcpServers/docs: must have required property 'type'`;

describe('B.6 user-only server keys on a stdio server (2.4)', () => {
  it.each([
    ['headersHelper', '/bin/helper'],
    ['keepEnv', ['A_NAME']],
    ['hosts', ['example.com']],
  ] as const)('in an mcp file, %s ignores the whole file with one line among the MCP warnings', async (key, value) => {
    const tree = makeTree();
    const file = writeJson(mcpFile(tree, 'm.json'), { mcpServers: { local: { command: 'node', [key]: value } } });
    writeJson(mcpFile(tree, 'n.json'), { mcpServers: { other: remote('https://other.example/mcp') } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.name)).toEqual(['other']);
    expect(ignoredOf(result.warnings, file)).toHaveLength(1);
    expect((await settingsOf(tree)).warnings).toEqual([]);
  });

  it.each([
    ['headersHelper', '/bin/helper'],
    ['keepEnv', ['A_NAME']],
    ['hosts', ['example.com']],
  ] as const)('in settings.json, %s is a schema error of settings.json as main gives for any other', async (key, value) => {
    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { mcpServers: { local: { command: 'node', [key]: value } } });
    await expect(settingsOf(tree)).rejects.toBeInstanceOf(ConfigError);
    await expect(settingsOf(tree)).rejects.toThrow(`${file}: invalid settings at /mcpServers/local`);
  });
});

describe('B.7 entries of the folders that are not plain files (2.1)', () => {
  it('ignores a hooks entry x.json that is a folder with one line and keeps the others', async () => {
    const tree = makeTree();
    const folder = hooksFile(tree, 'x.json');
    fs.mkdirSync(folder, { recursive: true });
    writeJson(hooksFile(tree, 'y.json'), { hooks: { Stop: [group('y')] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['y']);
    expect(ignoredOf(result.warnings, folder)).toHaveLength(1);
  });

  it('ignores an mcp entry x.json that is a folder with one line among the MCP warnings', async () => {
    const tree = makeTree();
    const folder = mcpFile(tree, 'x.json');
    fs.mkdirSync(folder, { recursive: true });
    writeJson(mcpFile(tree, 'y.json'), { mcpServers: { y: remote('https://y.example/mcp') } });
    const result = await serversOf(tree);
    expect(result.enabled.map((entry) => entry.name)).toEqual(['y']);
    expect(ignoredOf(result.warnings, folder)).toHaveLength(1);
  });

  it('follows a symbolic link to a valid hooks file and to a valid mcp file', async () => {
    const tree = makeTree();
    const hooksTarget = writeJson(path.join(tree.home, 'elsewhere', 'hooks.json'), { hooks: { Stop: [group('linked')] } });
    const mcpTarget = writeJson(path.join(tree.home, 'elsewhere', 'mcp.json'), { mcpServers: { linked: remote('https://linked.example/mcp') } });
    fs.mkdirSync(hooksDir(tree), { recursive: true });
    fs.mkdirSync(mcpDir(tree), { recursive: true });
    fs.symlinkSync(hooksTarget, hooksFile(tree, 'link.json'));
    fs.symlinkSync(mcpTarget, mcpFile(tree, 'link.json'));
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['linked']);
    expect((await serversOf(tree)).enabled.map((entry) => entry.name)).toEqual(['linked']);
    expect(result.warnings).toEqual([]);
  });
});

describe('B.8 an unsupported event in a hooks file (2.1)', () => {
  it('ignores the whole file with one line and keeps the other files', async () => {
    const tree = makeTree();
    const file = writeJson(hooksFile(tree, 'a.json'), { hooks: { Stop: [group('a')], NotAnEvent: [group('b')] } });
    writeJson(hooksFile(tree, 'b.json'), { hooks: { Stop: [group('kept')] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual(['kept']);
    expect(ignoredOf(result.warnings, file)).toHaveLength(1);
    expect(result.warnings.filter((warning) => warning.includes(file))).toHaveLength(1);
  });
});

describe('B.9 userSettingsChangeKey (2.1)', () => {
  it('is the key of main when no integration file exists, and changes on each add, change and remove', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), { autoUpdates: false });
    const absent = await userSettingsChangeKey(tree.home, signal, PLAN_PROFILES);
    fs.mkdirSync(hooksDir(tree), { recursive: true });
    fs.mkdirSync(mcpDir(tree), { recursive: true });
    expect(await userSettingsChangeKey(tree.home, signal, PLAN_PROFILES)).toBe(absent);
    const seen = new Set([absent]);
    const step = async (): Promise<void> => {
      const key = await userSettingsChangeKey(tree.home, signal, PLAN_PROFILES);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    };
    const hooks = writeJson(hooksFile(tree, 'h.json'), { hooks: { Stop: [group('one')] } });
    await step();
    writeJson(hooks, { hooks: { Stop: [group('two')] } });
    await step();
    const mcp = writeJson(mcpFile(tree, 'm.json'), { mcpServers: { one: remote('https://one.example/mcp') } });
    await step();
    writeJson(mcp, { mcpServers: { two: remote('https://two.example/mcp') } });
    await step();
    fs.rmSync(hooks);
    await step();
    fs.rmSync(mcp);
    expect(await userSettingsChangeKey(tree.home, signal, PLAN_PROFILES)).toBe(absent);
  });
});

describe('B.10 a project or local item with a user-only key and async with asyncRewake (2.2)', () => {
  it('gives the user-only line only', async () => {
    const tree = makeTree();
    const file = writeJson(localSettingsPath(tree), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'both', timeout: 5, keepEnv: ['A_NAME'], async: true, asyncRewake: true }] }] } });
    const result = await settingsOf(tree);
    expect(commandsOf(result.settings.hooks.Stop)).toEqual([]);
    expect(result.warnings).toEqual([`Hook "both" in ${file} was skipped: "keepEnv" is allowed only in user settings and ~/.momonga/hooks.`]);
  });
});

describe('B.11 declaredEnvNamesOf leaves out what was not kept (3.1)', () => {
  it('leaves out the keepEnv of a refused item and of a server skipped for a duplicate name', async () => {
    const tree = makeTree();
    writeJson(userSettingsPath(tree), {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'refused', timeout: 5, keepEnv: ['REFUSED_NAME'], async: true, asyncRewake: true }, { type: 'command', command: 'kept', timeout: 5, keepEnv: ['KEPT_NAME'] }] }] },
      mcpServers: { shared: { type: 'http', url: 'https://first.example/mcp', keepEnv: ['FIRST_NAME'] } },
    });
    writeJson(mcpFile(tree, 'm.json'), { mcpServers: { shared: { type: 'http', url: 'https://second.example/mcp', keepEnv: ['SKIPPED_NAME'] } } });
    const { cache } = keepingCache(tree);
    await cache.load(signal);
    expect([...declaredEnvNamesOf(cache.read().user)].sort()).toEqual(['FIRST_NAME', 'KEPT_NAME']);
  });
});
