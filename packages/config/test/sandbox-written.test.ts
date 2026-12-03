import { PLAN_PROFILES } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import { defaultSandboxSetting, loadSettings, loadUserSettings } from '@momonga/config';
import { askerOf } from '../src/asker.ts';
import { defaultUserSettings } from '../src/user-settings.ts';
import { localSettingsPath, makeTree, projectSettingsPath, trusting, userSettingsPath, writeJson } from './helpers.ts';

type Tree = ReturnType<typeof makeTree>;

const signal = (): AbortSignal => new AbortController().signal;

const userLoad = (tree: Tree) => loadUserSettings({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, signal: signal() });

const fullLoad = (tree: Tree, cli: Record<string, unknown> = {}) =>
  loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, signal: signal(), home: tree.home, projectDir: tree.project, cli, trust: trusting(tree) });

const ROWS: ReadonlyArray<readonly [string, Record<string, unknown> | undefined, string, boolean]> = [
  ['no file', undefined, defaultSandboxSetting(), false],
  ['an empty object', {}, defaultSandboxSetting(), false],
  ['other keys only', { autoUpdates: false }, defaultSandboxSetting(), false],
  ['sandbox none', { sandbox: 'none' }, 'none', true],
  ['sandbox mxc', { sandbox: 'mxc' }, 'mxc', true],
  ['sandbox seatbelt', { sandbox: 'seatbelt' }, 'seatbelt', true],
  ['sandbox bubblewrap', { sandbox: 'bubblewrap' }, 'bubblewrap', true],
  ['sandbox equal to the host default', { sandbox: defaultSandboxSetting() }, defaultSandboxSetting(), true],
];

const treeWithUser = (user: Record<string, unknown> | undefined): Tree => {
  const tree = makeTree();
  if (user !== undefined) writeJson(userSettingsPath(tree), user);
  return tree;
};

describe('sandboxWritten', () => {
  it.each(ROWS)('(㉑A・㉒A・⑰A) loadUserSettings with %s gives sandbox and sandboxWritten', async (_name, user, sandbox, written) => {
    const result = await userLoad(treeWithUser(user));
    expect(result.settings.sandbox).toBe(sandbox);
    expect(result.settings.sandboxWritten).toBe(written);
  });

  it.each(ROWS)('(㉑A・㉒A・⑰A) loadSettings with %s and an empty trusted project gives sandbox and sandboxWritten', async (_name, user, sandbox, written) => {
    const result = await fullLoad(treeWithUser(user));
    expect(result.settings.sandbox).toBe(sandbox);
    expect(result.settings.sandboxWritten).toBe(written);
  });

  it('(㉒A) defaultUserSettings gives the host default sandbox, not written', async () => {
    const tree = makeTree();
    const settings = await defaultUserSettings(tree.home, process.env, askerOf(signal()), PLAN_PROFILES);
    expect(settings.sandbox).toBe(defaultSandboxSetting());
    expect(settings.sandboxWritten).toBe(false);
  });

  it('(㉑A・㉒A・⑰A) sandboxWritten in a settings file is an unknown key warned about, and does not count as written', async () => {
    const tree = makeTree();
    const file = writeJson(userSettingsPath(tree), { sandboxWritten: true, autoUpdates: false });
    const result = await fullLoad(tree);
    expect(result.warnings.some((w) => w.includes('sandboxWritten') && w.includes(file))).toBe(true);
    expect(result.settings.sandbox).toBe(defaultSandboxSetting());
    expect(result.settings.sandboxWritten).toBe(false);
  });

  it.each([
    ['project', projectSettingsPath],
    ['local', localSettingsPath],
  ] as const)('(㉑A・㉒A・⑰A) a sandbox in %s settings is discarded and does not count as written', async (_name, pathOf) => {
    const tree = makeTree();
    const file = writeJson(pathOf(tree), { sandbox: 'none' });
    const result = await fullLoad(tree);
    expect(result.warnings).toContain(`${file}: sandbox is only honored in user settings; discarded`);
    expect(result.settings.sandbox).toBe(defaultSandboxSetting());
    expect(result.settings.sandboxWritten).toBe(false);
  });

  it('(㉑A・㉒A・⑰A) a user-written sandbox stays written when the project settings also carry a discarded sandbox', async () => {
    const tree = treeWithUser({ sandbox: 'none' });
    const file = writeJson(projectSettingsPath(tree), { sandbox: 'mxc' });
    const result = await fullLoad(tree);
    expect(result.warnings).toContain(`${file}: sandbox is only honored in user settings; discarded`);
    expect(result.settings.sandbox).toBe('none');
    expect(result.settings.sandboxWritten).toBe(true);
  });

  it('(㉑A・㉒A・⑰A) a sandbox on the command line wins over a user-written sandbox and stays written', async () => {
    const result = await fullLoad(treeWithUser({ sandbox: 'none' }), { sandbox: 'mxc' });
    expect(result.settings.sandbox).toBe('mxc');
    expect(result.settings.sandboxWritten).toBe(true);
  });

  it('(㉑A・㉒A・⑰A) a sandbox on the command line counts as written', async () => {
    const result = await fullLoad(makeTree(), { sandbox: 'mxc' });
    expect(result.settings.sandbox).toBe('mxc');
    expect(result.settings.sandboxWritten).toBe(true);
  });

  it('(㉑A・㉒A・⑰A) the command line without a sandbox keeps a user-written sandbox written', async () => {
    const result = await fullLoad(treeWithUser({ sandbox: 'none' }), { autoUpdates: false });
    expect(result.settings.sandbox).toBe('none');
    expect(result.settings.sandboxWritten).toBe(true);
  });
});
