import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { maxOutputTokensFor } from '@momonga/protocol';
import type { MomongaModelList } from '@momonga/protocol';
import { TEST_AGENT_PROFILE_ID, startFakeGemini, testAgentProfileData } from '@momonga/testkit';
import type { FakeGeminiModel } from '@momonga/testkit';
import { listModels, modelDescriber, runModelsForm, serviceModelsReader } from '../src/commands/models.ts';
import type { FormInput } from '../src/commands/models.ts';
import { formatTokens } from '../src/format-tokens.ts';
import { OLLAMA_ADDRESS, bytesOf, documentOf, homeWith, listingOf, ollamaFound, shellOf } from './models-shell-harness.ts';

const input = (args: readonly string[], options: FormInput['options'] = {}): FormInput => ({ args: [...args], options });

const SHOW_ANSWERS: Readonly<Record<string, unknown>> = {
  'long:7b': { capabilities: ['completion', 'tools'], model_info: { 'general.architecture': 'llama', 'llama.context_length': 131072 } },
  'bare:3b': { capabilities: ['completion'] },
};

const showFetch = async (url: string, init: { method: string; body?: string }) => {
  if (init.method !== 'POST' || !url.endsWith('/api/show')) return { ok: false, body: null };
  const { model } = JSON.parse(init.body ?? '{}') as { model: string };
  const text = JSON.stringify(SHOW_ANSWERS[model]);
  return {
    ok: true,
    body: (async function* () {
      yield new TextEncoder().encode(text);
    })(),
  };
};

const FOUND = () => [ollamaFound(OLLAMA_ADDRESS, ['long:7b', 'bare:3b'])];

const connectionModels = (file: string): unknown[] => {
  const models = documentOf(file)['models'] as { connections: { models: unknown[] }[] };
  return models.connections.flatMap((connection) => connection.models);
};

describe('momonga models add writes a complete entry from what the server reports (cli-commands-C07)', () => {
  it('writes no window for the picked Ollama model when none is given, though the server reports its maximum', async (context) => {
    const home = homeWith(context, undefined);
    const harness = shellOf(home, { found: FOUND, describe: modelDescriber(showFetch) });

    expect(await runModelsForm(harness.shell, 'add', input([], { model: 'long:7b', yes: true }))).toBe(0);

    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'long:7b' }]);
  });

  it('adds the picked Ollama model beside a target of an agent-kind profile of the set the shell was given, and keeps that target', async (context) => {
    const planProfiles: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile(testAgentProfileData(), 'test profile') };
    const agentConnection = { adapter: 'acp-agent', plan: { profile: TEST_AGENT_PROFILE_ID }, models: [{ id: 'agent-model' }] };
    const home = homeWith(context, { models: { connections: [agentConnection] } });
    const harness = shellOf(home, { found: FOUND, describe: modelDescriber(showFetch), planProfiles });

    expect(await runModelsForm(harness.shell, 'add', input([], { model: 'long:7b', yes: true }))).toBe(0);

    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'agent-model' }, { id: 'long:7b' }]);
  });

  it('writes the window given with --window for the picked Ollama model', async (context) => {
    const home = homeWith(context, undefined);
    const harness = shellOf(home, { found: FOUND, describe: modelDescriber(showFetch) });

    expect(await runModelsForm(harness.shell, 'add', input([], { model: 'long:7b', window: '8192', yes: true }))).toBe(0);

    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'long:7b', capabilities: { contextWindow: 8192, maxOutputTokens: maxOutputTokensFor(8192) } }]);
  });

  it('writes an Ollama model whose window no one reports without a window, so the server chooses', async (context) => {
    const home = homeWith(context, undefined);
    const harness = shellOf(home, { found: FOUND, describe: modelDescriber(showFetch) });

    expect(await runModelsForm(harness.shell, 'add', input([], { model: 'bare:3b', yes: true }))).toBe(0);

    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'bare:3b' }]);
  });

  it('lists the models of each found server with their names when no model is named', async (context) => {
    const harness = shellOf(homeWith(context, undefined), { found: FOUND, describe: modelDescriber(showFetch) });

    expect(await runModelsForm(harness.shell, 'add', input([]))).toBe(2);

    expect(harness.out()).toContain('long:7b');
    expect(harness.out()).toContain('bare:3b');
  });

  it('refuses by name a flag that a plan model cannot use', async (context) => {
    const harness = shellOf(homeWith(context, undefined));

    expect(await runModelsForm(harness.shell, 'add', input([], { plan: 'chatgpt', model: 'gpt-5.5', address: 'http://127.0.0.1:9', service: 'x' }))).toBe(2);

    expect(harness.err()).toContain('--address');
    expect(harness.err()).toContain('--service');
  });

  it('states the command that adds a model at an address where no server answered', async (context) => {
    const harness = shellOf(homeWith(context, undefined));

    expect(await runModelsForm(harness.shell, 'add', input([], { address: 'http://127.0.0.1:9' }))).toBe(1);

    expect(harness.err()).toContain('momonga models add --address http://127.0.0.1:9 --api <api> --model <id>');
    expect(harness.err()).not.toContain('?');
  });

  it.for([true, false])('refuses a model at an address where no server answered when no window is given (--yes %s), naming --window, and writes nothing', async (yes, context) => {
    const home = homeWith(context, undefined);
    const harness = shellOf(home);

    expect(await runModelsForm(harness.shell, 'add', input([], { address: 'http://127.0.0.1:9', api: 'openai', model: 'deadmodel', ...(yes ? { yes: true } : {}) }))).toBe(1);

    expect(harness.err()).toContain(
      `The context window of deadmodel is needed, and no model server answered at http://127.0.0.1:9. Give it with --window <tokens>: momonga models add --address http://127.0.0.1:9 --api openai --model deadmodel${yes ? ' --yes' : ''} --window <tokens>`,
    );
    expect(harness.err()).not.toContain('invalid settings');
    expect(harness.out()).toBe('');
    expect(bytesOf(home.settingsFile)).toBeUndefined();
  });

  it('writes an Ollama model at an address where no server answered without a window when none is given, so the server chooses', async (context) => {
    const home = homeWith(context, undefined);
    const harness = shellOf(home);

    expect(await runModelsForm(harness.shell, 'add', input([], { address: 'http://127.0.0.1:9', api: 'ollama', model: 'deadmodel', yes: true }))).toBe(0);

    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'deadmodel:latest' }]);
  });

  it('writes a model at an address where no server answered when its window is given', async (context) => {
    const home = homeWith(context, undefined);
    const harness = shellOf(home);

    expect(await runModelsForm(harness.shell, 'add', input([], { address: 'http://127.0.0.1:9', api: 'ollama', model: 'deadmodel', window: '8192', yes: true }))).toBe(0);

    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'deadmodel:latest', capabilities: { contextWindow: 8192, maxOutputTokens: maxOutputTokensFor(8192) } }]);
  });

  it('shows the window a model is configured with while the gateway measures it', async (context) => {
    const home = homeWith(context, { models: { connections: [{ adapter: 'ollama', baseUrl: OLLAMA_ADDRESS, models: [{ id: 'qwen3.8:27b', capabilities: { contextWindow: 32768, maxOutputTokens: 8192 } }] }] } });
    const measuring = { toolCalling: { state: 'probing', message: 'measuring', retryAfterSeconds: 120, measuring: { fields: ['toolCalling'], step: null, elapsedSeconds: 0, declaration: 'declare toolCalling for the model in its settings' } }, source: 'unprobed' } as const;
    const listed = listingOf(home.home, PLAN_PROFILES);
    const listing: MomongaModelList = { ...listed, data: listed.data.map((entry) => ({ ...entry, capabilities: measuring })) };
    const harness = shellOf(home, { listing: () => listing });

    await listModels(harness.shell, { json: false });

    expect(harness.out()).toMatch(new RegExp(`^ollama/qwen3\\.8:27b +${formatTokens(32768)} +- `, 'm'));
    expect(harness.out()).not.toContain('window not known');
  });
});

describe('momonga models add --api gemini reads the window and output ceiling from the model list of the service (gemini-api 4.3)', () => {
  const GEMINI_KEY = 'gemini-key-0123456789';
  const MODELS: FakeGeminiModel[] = [
    { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1000, outputTokenLimit: 100 },
    { name: 'models/embedding-b', supportedGenerationMethods: ['embedContent'], inputTokenLimit: 2048, outputTokenLimit: 1 },
  ];
  const geminiAt = async (context: TestContext, models: readonly FakeGeminiModel[] = MODELS) => {
    const fake = await startFakeGemini({ apiKey: GEMINI_KEY, models });
    context.onTestFinished(() => fake.close());
    return fake;
  };
  const readerWith = (env: Readonly<Record<string, string>>, secrets: Readonly<Record<string, string>> = {}) =>
    serviceModelsReader({
      fetch: globalThis.fetch,
      clock: { now: () => Date.now() },
      env,
      readSecret: async (name) => {
        const value = secrets[name];
        if (value === undefined) throw new Error(`this case stores no secret ${name}`);
        return value;
      },
    });

  it('writes the listed window and output ceiling when no --window is given, reading with the value of --api-key-env', async (context) => {
    const fake = await geminiAt(context);
    const home = homeWith(context, undefined);
    const harness = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: GEMINI_KEY }) });

    expect(await runModelsForm(harness.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'gemini-a', apiKeyEnv: 'GEMINI_API_KEY', yes: true }))).toBe(0);

    expect(fake.requests.map((request) => request.headers['x-goog-api-key'])).toEqual([GEMINI_KEY]);
    expect((documentOf(home.settingsFile)['models'] as { connections: unknown[] }).connections).toEqual([
      { adapter: 'gemini', baseUrl: fake.baseUrl, apiKeyEnv: 'GEMINI_API_KEY', models: [{ id: 'gemini-a', capabilities: { contextWindow: 1000, maxOutputTokens: 100 } }] },
    ]);
  });

  it('reads with the stored value of --api-key-secret', async (context) => {
    const fake = await geminiAt(context);
    const home = homeWith(context, undefined);
    const harness = shellOf(home, { serviceModels: readerWith({}, { 'google-api-key': GEMINI_KEY }) });

    expect(await runModelsForm(harness.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'gemini-a', apiKeySecret: 'google-api-key', yes: true }))).toBe(0);

    expect(fake.requests.map((request) => request.headers['x-goog-api-key'])).toEqual([GEMINI_KEY]);
    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'gemini-a', capabilities: { contextWindow: 1000, maxOutputTokens: 100 } }]);
  });

  it('writes the window given with --window without reading the list', async (context) => {
    const fake = await geminiAt(context);
    const home = homeWith(context, undefined);
    const harness = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: GEMINI_KEY }) });

    expect(await runModelsForm(harness.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'gemini-a', apiKeyEnv: 'GEMINI_API_KEY', window: '8192', yes: true }))).toBe(0);

    expect(fake.requests).toEqual([]);
    expect(connectionModels(home.settingsFile)).toEqual([{ id: 'gemini-a', capabilities: { contextWindow: 8192, maxOutputTokens: maxOutputTokensFor(8192) } }]);
  });

  it('refuses a model the service does not list, a refused key and a list with no answering model, and writes nothing', async (context) => {
    const fake = await geminiAt(context);
    const home = homeWith(context, undefined);

    const unlisted = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: GEMINI_KEY }) });
    expect(await runModelsForm(unlisted.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'embedding-b', apiKeyEnv: 'GEMINI_API_KEY', yes: true }))).toBe(1);
    expect(unlisted.err()).toBe(`The server at ${fake.baseUrl} does not list "embedding-b".\n`);

    const refused = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: 'wrong-key' }) });
    expect(await runModelsForm(refused.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'gemini-a', apiKeyEnv: 'GEMINI_API_KEY', yes: true }))).toBe(1);
    expect(refused.err()).toBe('the upstream responded with HTTP 400: The Gemini API refused the key. Create a key in Google AI Studio (https://aistudio.google.com/apikey) and add it again.\n');

    const embeddingOnly = await geminiAt(context, [MODELS[1] as FakeGeminiModel]);
    const empty = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: GEMINI_KEY }) });
    expect(await runModelsForm(empty.shell, 'add', input([], { address: embeddingOnly.baseUrl, api: 'gemini', model: 'gemini-a', apiKeyEnv: 'GEMINI_API_KEY', yes: true }))).toBe(1);
    expect(empty.err()).toBe('The server lists no model that can answer.\n');

    const unreachable = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: GEMINI_KEY }) });
    expect(await runModelsForm(unreachable.shell, 'add', input([], { address: 'http://127.0.0.1:9/v1beta', api: 'gemini', model: 'gemini-a', apiKeyEnv: 'GEMINI_API_KEY', yes: true }))).toBe(1);
    expect(unreachable.err()).toMatch(/^Could not read the models at http:\/\/127\.0\.0\.1:9\/v1beta: fetch failed/);

    expect(bytesOf(home.settingsFile)).toBeUndefined();
  });

  it('sends no request without a key, and an unset --api-key-env is named', async (context) => {
    const fake = await geminiAt(context);
    const home = homeWith(context, undefined);

    const keyless = shellOf(home, { serviceModels: readerWith({ GEMINI_API_KEY: GEMINI_KEY }) });
    expect(await runModelsForm(keyless.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'gemini-a', yes: true }))).toBe(1);
    expect(keyless.err()).toContain('The context window of gemini-a is needed');

    const unset = shellOf(home, { serviceModels: readerWith({}) });
    expect(await runModelsForm(unset.shell, 'add', input([], { address: fake.baseUrl, api: 'gemini', model: 'gemini-a', apiKeyEnv: 'GEMINI_API_KEY', yes: true }))).toBe(1);
    expect(unset.err()).toBe('The environment variable GEMINI_API_KEY is not set.\n');

    expect(fake.requests).toEqual([]);
    expect(bytesOf(home.settingsFile)).toBeUndefined();
  });
});
