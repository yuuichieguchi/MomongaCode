import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { readManifest } from './formal/manifest.ts';

const repoRoot = path.resolve(import.meta.dirname, '..');
const specDir = path.join(repoRoot, 'specs', 'tla');
const spec = fs.readFileSync(path.join(specDir, 'AcpAgentTurn.tla'), 'utf8');

type CodePlace = { readonly file: string; readonly export: string };

type Actor = {
  readonly actor: string;
  readonly model: readonly string[];
  readonly code?: readonly CodePlace[];
  readonly arguedAway?: string;
};

const actors = JSON.parse(fs.readFileSync(path.join(repoRoot, 'specs', 'actors', 'AcpAgentTurn.actors.json'), 'utf8')) as readonly Actor[];

const defined = (name: string): boolean => new RegExp(`^${name}(\\([^)]*\\))? ==`, 'm').test(spec);

const nextActions = (): string[] => {
  const start = spec.indexOf('Next ==');
  const end = spec.indexOf('\n\n', start);
  return [...spec.slice(start, end).matchAll(/\\\/ (\w+)/g)].map((match) => match[1] as string).sort();
};

const configs = fs.readdirSync(specDir).filter((file) => file.startsWith('AcpAgentTurn') && file.endsWith('.cfg'));

describe('the AcpAgentTurn model and the code it describes do not drift', () => {
  it('gives every actor exactly one origin: code, or an argument why it is not product behaviour', () => {
    for (const actor of actors) expect([actor.code, actor.arguedAway].filter((origin) => origin !== undefined), actor.actor).toHaveLength(1);
  });

  it('ties every built actor to a value its module exports, loaded from the module itself', async () => {
    const places = actors.flatMap((actor) => (actor.code ?? []).map((place) => ({ actor: actor.actor, place })));
    expect(places.length).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const { actor, place } of places) {
      const loaded = (await import(path.join(repoRoot, place.file))) as Record<string, unknown>;
      if (loaded[place.export] === undefined) missing.push(`${actor}: ${place.file} exports no ${place.export}`);
    }
    expect(missing).toEqual([]);
  }, SOURCE_SCAN_TEST_TIMEOUT_MS);

  it('names in every actor only parts the model defines, and every action of Next is claimed by an actor', () => {
    for (const actor of actors) for (const name of actor.model) expect(defined(name), `${actor.actor} names ${name}`).toBe(true);
    const claimed = new Set(actors.flatMap((actor) => actor.model));
    expect(nextActions().filter((action) => !claimed.has(action))).toEqual([]);
    expect(nextActions().length).toBeGreaterThan(0);
  });

  it('every action of Next is defined, and no action is claimed by two actors', () => {
    expect(nextActions().filter((name) => !defined(name))).toEqual([]);
    const claims = actors.flatMap((actor) => actor.model);
    expect(claims.filter((name, index) => claims.indexOf(name) !== index)).toEqual([]);
  });

  it('the manifest rows for the AcpAgentTurn configurations match the files on disk', () => {
    const manifest = readManifest(path.join(specDir, 'manifest.json'));
    const listed = manifest.entries.map((entry) => entry.config).filter((name) => name === 'AcpAgentTurn' || name.startsWith('AcpAgentTurn.')).sort();
    expect(listed).toEqual(configs.map((file) => file.slice(0, -'.cfg'.length)).sort());
  });
});
