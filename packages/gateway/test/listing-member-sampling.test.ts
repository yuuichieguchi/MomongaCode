import { describe, expect, it } from 'vitest';
import { SAMPLING_FIELDS } from '@momonga/protocol';
import type { AdapterSampling } from '@momonga/protocol';
import { createScriptedAdapter, textResponseEvents } from '@momonga/testkit';
import type { ScriptedAdapter } from '@momonga/testkit';
import { RENDERS_EVERY_SAMPLING_FIELD } from '../src/adapters/shared/sampling.ts';
import { getJson, startGateway } from './gateway-helpers.ts';
import type { ConfigOverrides } from './gateway-helpers.ts';

const LOCAL = 'ollama/qwen3.8:27b';
const CLI = 'claude/sonnet';
const CONFIG: ConfigOverrides = { targets: { [LOCAL]: { defaultTag: 'latest' }, [CLI]: {} }, chains: { [LOCAL]: [LOCAL, CLI], [CLI]: [CLI] } };
const CLI_DECLARATION: AdapterSampling = { renders: [], bound: { label: 'claude', accepts: [] } };

const declaring = (kind: string, sampling: AdapterSampling): ScriptedAdapter => ({
  ...createScriptedAdapter({ kind, calls: [{ events: textResponseEvents({ model: 'upstream', chunks: ['ok'] }) }] }),
  sampling,
});

describe('the chain member of the model listing carries the sampling declaration of its adapter', () => {
  it('gives an ollama member every sampling field rendered and a cli-subprocess member none, each equal to its adapter declaration', async () => {
    const adapters = { [LOCAL]: declaring('ollama', RENDERS_EVERY_SAMPLING_FIELD), [CLI]: declaring('cli-subprocess', CLI_DECLARATION) };
    const { client } = await startGateway({ adapters, config: CONFIG });
    const listing = (await getJson(client, '/v1/momonga/models')).body as { data: { id: string; chain: { model: string; sampling?: unknown }[] }[] };
    const chainOf = (id: string) => listing.data.find((entry) => entry.id === id)?.chain ?? [];
    expect(chainOf(LOCAL).map((member) => [member.model, member.sampling])).toEqual([
      [LOCAL, { renders: [...SAMPLING_FIELDS] }],
      [CLI, { renders: [], bound: { label: 'claude', accepts: [] } }],
    ]);
    expect(chainOf(CLI).map((member) => member.sampling)).toEqual([CLI_DECLARATION]);
  });
});
