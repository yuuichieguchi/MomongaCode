import { PLAN_PROFILES } from '@momonga/config';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadUserSettings, readSettingsSnapshot } from '@momonga/config';
import type { SettingsSnapshot } from '@momonga/config';
import { testKernelLock } from '@momonga/testkit';
import { makeTree, userSettingsPath, writeJson, writeText } from './helpers.ts';
import type { Tree } from './helpers.ts';

const signal = new AbortController().signal;
const UNABORTED = { lock: testKernelLock(), signal };

const hooksFile = (tree: Tree, name: string): string => path.join(tree.home, '.momonga', 'hooks', name);

const item = (command: string, extra: Record<string, unknown> = {}) => ({ type: 'command', command, timeout: 5, ...extra });

type Place = 'home' | 'repository';

const snapshotOf = (tree: Tree, place: Place): Promise<SettingsSnapshot> =>
  readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home: tree.home, projectDir: place === 'home' ? tree.home : tree.project, trusted: true, ...UNABORTED });

const hookFilesOf = async (tree: Tree, place: Place): Promise<SettingsSnapshot['hookFiles']> => (await snapshotOf(tree, place)).hookFiles;

const honouredAlone = async (document: Record<string, unknown>) => {
  const alone = makeTree();
  writeJson(hooksFile(alone, 'only.json'), document);
  const loaded = await loadUserSettings({ planProfiles: PLAN_PROFILES, home: alone.home, env: process.env, signal });
  return loaded.settings.hooks;
};

const PLACES: readonly Place[] = ['home', 'repository'];

describe('SettingsSnapshot.hookFiles: the hooks of each ~/.momonga/hooks file with its file (design 2.4)', () => {
  for (const place of PLACES) {
    describe(`in a ${place} place`, () => {
      it('is empty when there is no hooks directory', async () => {
        const tree = makeTree();
        expect(await hookFilesOf(tree, place)).toEqual([]);
      });

      it('lists every valid file by its absolute path in byte order of the name, with what the loader honours from it', async () => {
        const tree = makeTree();
        const dashed = { hooks: { Stop: [{ hooks: [item('dashed')] }] } };
        const plain = { hooks: { SessionStart: [{ matcher: 'startup', hooks: [item('plain', { keepEnv: ['HOST_SESSION_ID'] })] }] } };
        const dashedFile = writeJson(hooksFile(tree, 'a-b.json'), dashed);
        const plainFile = writeJson(hooksFile(tree, 'a.json'), plain);
        expect(await hookFilesOf(tree, place)).toEqual([
          { file: plainFile, hooks: await honouredAlone(plain) },
          { file: dashedFile, hooks: await honouredAlone(dashed) },
        ]);
      });

      it('leaves out a file that is not JSON and a file that fails the schema, and keeps the valid one', async () => {
        const tree = makeTree();
        const valid = { hooks: { Stop: [{ hooks: [item('valid')] }] } };
        writeText(hooksFile(tree, 'broken.json'), '{ not json');
        writeJson(hooksFile(tree, 'wrong.json'), { hooks: {}, extra: true });
        const validFile = writeJson(hooksFile(tree, 'valid.json'), valid);
        expect(await hookFilesOf(tree, place)).toEqual([{ file: validFile, hooks: await honouredAlone(valid) }]);
      });

      it('ignores a hidden file and a file not named .json', async () => {
        const tree = makeTree();
        const kept = { hooks: { Stop: [{ hooks: [item('kept')] }] } };
        writeJson(hooksFile(tree, '.hidden.json'), { hooks: { Stop: [{ hooks: [item('hidden')] }] } });
        writeJson(hooksFile(tree, 'notes.txt'), { hooks: { Stop: [{ hooks: [item('notes')] }] } });
        const keptFile = writeJson(hooksFile(tree, 'kept.json'), kept);
        expect(await hookFilesOf(tree, place)).toEqual([{ file: keptFile, hooks: await honouredAlone(kept) }]);
      });

      it('leaves out of its entry an item the loader skips for having both async and asyncRewake', async () => {
        const tree = makeTree();
        const document = { hooks: { Stop: [{ hooks: [item('both ways', { async: true, asyncRewake: true }), item('ok')] }] } };
        const file = writeJson(hooksFile(tree, 'host.json'), document);
        const honoured = await honouredAlone(document);
        expect(honoured).toEqual({ Stop: [{ hooks: [item('ok')] }] });
        expect(await hookFilesOf(tree, place)).toEqual([{ file, hooks: honoured }]);
      });

      it('is the same whether or not settings.json is invalid', async () => {
        const tree = makeTree();
        const document = { hooks: { Stop: [{ hooks: [item('watch', { asyncRewake: true })] }] } };
        const file = writeJson(hooksFile(tree, 'host.json'), document);
        writeJson(userSettingsPath(tree), { hooks: { Stop: 'not a list' } });
        expect(await hookFilesOf(tree, place)).toEqual([{ file, hooks: await honouredAlone(document) }]);
      });
    });
  }
});
