import { PLAN_PROFILES, SHIPPED_PLAN_PROFILES } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ENV_NAMES, editSettings, loadSettings, readSettingsSnapshot } from '@momonga/config';
import { createTempDir, removeTempDir, startFakeGemini, testKernelLock } from '@momonga/testkit';
import type { FakeGeminiModel } from '@momonga/testkit';
import { DEFAULT_ANTHROPIC_BASE_URL, DEFAULT_GEMINI_BASE_URL } from '@momonga/protocol';
import type { LocalServerDetection, PlanCatalogEntry } from '@momonga/protocol';
import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import type { TuiBackend } from '../src/tui/backend.ts';
import { runAddFlow } from '../src/tui/models/add.ts';
import { runModelsHub } from '../src/tui/models/hub.ts';
import { openEdit } from '../src/tui/models/context.ts';
import { runBillingFlow, runClassifierFlow, runFallbackFlow, runMemoryReviewModelFlow, runRoleFlow, runStartFlow, runTimeoutsFlow } from '../src/tui/models/order.ts';
import { ADD_TITLE, HUB_ACTIONS } from '../src/tui/models/texts.ts';
import { createPlanFlows } from '../src/tui/plan-flows.ts';
import { SETTING_ROWS, currentOf, settingLeaves, settingsFileLines, shownValue } from '../src/tui/settings-screen.tsx';
import type { SettingLeaf } from '../src/tui/settings-screen.tsx';
import { listedItems, settingsEntries } from '../src/tui/settings/entries.ts';
import { KEYS } from './ink-helpers.ts';
import { screenHead, shownLines } from './tui/keys-shown-screen.tsx';
import type { AtRealTiming } from './tui/keys-shown-screen.tsx';
import { toRow } from './tui/keys-shown-screen-cases.tsx';
import { freshPlace, localFileOf, stored, writeSettings } from './tui/settings-harness.tsx';
import type { Place } from './tui/settings-harness.tsx';
import { begin, isSelected, linesOf, openSettings, rowValueOf, searchBoxOf, settingsOpen } from './tui/settings-screen-harness.tsx';
import { CHATGPT, account, fakePlanBackend } from './fake-plan-gateway.tsx';
import { LLAMA_SERVER, OLLAMA_ADDRESS, S1, S2, S3, S4, ollamaFound, threeModels } from './models-shell-harness.ts';
import { NO, YES, flowOf, untilAborted } from './tui-models-harness.ts';
import type { FlowHarness, Step } from './tui-models-harness.ts';
import type { ServiceModelsPorts } from '../src/commands/models.ts';

type Connection = Record<string, unknown> & { models: Record<string, unknown>[] };
type Written = { models: Record<string, unknown> & { connections: Connection[] }; autoMode?: Record<string, unknown> };

const writtenOf = (harness: FlowHarness): Written => harness.written() as Written;

const SEARCHING = 'searching for model servers';
const READING = 'reading this model';
const CHECKING = 'checking the servers';
const MEASURING = 'measuring this model (once per model and OS build)';
const SEARCH = 'Search this computer for model servers';
const TYPE_ADDRESS = 'Type the address of a model server';
const SERVICE = 'Use a service with an API key';
const PROGRAM = 'Run a program as a model server';
const LMSTUDIO_ADDRESS = 'http://127.0.0.1:1234/v1';
const OLLAMA_ROW = 'ollama  ·  http://127.0.0.1:11434  ·  2 models';
const APIS = ['Ollama API', 'OpenAI-compatible API', 'Anthropic API', 'Gemini API', 'OpenAI Responses API'];
const KEY_VALUE = 'sk-the-key-value-0123456789';

const twoOnOllama = (): LocalServerDetection[] => [ollamaFound(OLLAMA_ADDRESS, ['devstral-small-2:latest', 'qwen3.8:27b'])];

const LMSTUDIO_ONLY = { models: { connections: [S2.models.connections[1]] } };

describe('the flows of the Models screen, one per row of 4.9.1', () => {
  it('row 1: a found model that is already configured is not offered, and a server with nothing left to add says so (P-376)', async (context) => {
    const partly = flowOf(context, S1, [{ pick: SEARCH }, { pick: /^ollama/ }], { found: twoOnOllama });
    await runAddFlow(partly.context);
    expect(partly.picks()[1]?.rows).toEqual(['ollama  ·  http://127.0.0.1:11434  ·  1 model']);
    expect(partly.picks()[2]?.rows).toEqual(['ollama/qwen3.8:27b']);

    const whole = flowOf(context, S1, [{ pick: SEARCH }, { pick: /^ollama/ }], { found: () => [ollamaFound(OLLAMA_ADDRESS, ['devstral-small-2:latest'])] });
    await runAddFlow(whole.context);
    expect(whole.picks()).toHaveLength(2);
    expect(whole.infos).toEqual([`Every model that ollama at ${OLLAMA_ADDRESS} lists is in your settings already.`]);
  });

  it('row 1: a model of a server the search finds is added after the confirm row, and Esc cancels the search', async (context) => {
    const steps: Step[] = [{ pick: SEARCH }, { pick: OLLAMA_ROW }, { pick: 'ollama/devstral-small-2' }];
    const declined = flowOf(context, undefined, [...steps, NO], { found: twoOnOllama });
    await runAddFlow(declined.context);
    expect(declined.phases).toEqual([SEARCHING, READING]);
    expect(declined.detections.map((request) => request.typed)).toEqual([[]]);
    expect(declined.picks().map((pick) => pick.rows)[1]).toEqual([OLLAMA_ROW]);
    expect(declined.picks()[2]?.rows).toEqual(['ollama/devstral-small-2', 'ollama/qwen3.8:27b']);
    expect(declined.prompts()).toEqual([]);
    expect(declined.picks().at(-1)?.title).toBe('Add ollama/devstral-small-2 to your settings?');
    expect(declined.bytes()).toBeUndefined();

    const accepted = flowOf(context, undefined, [...steps, YES], { found: twoOnOllama });
    await runAddFlow(accepted.context);
    expect(writtenOf(accepted).models.connections).toMatchObject([{ adapter: 'ollama', baseUrl: OLLAMA_ADDRESS }]);
    expect(writtenOf(accepted).models.connections[0]?.models).toEqual([{ id: 'devstral-small-2:latest' }]);
    expect(accepted.infos).toEqual(['Added ollama/devstral-small-2. It is used from the next request.']);

    const ceiling = flowOf(context, undefined, [{ pick: SEARCH }, { pick: /^lmstudio/ }, { pick: 'lmstudio/small' }, { type: '9000' }], {
      found: () => [{ kind: 'lmstudio', provider: 'lmstudio', address: LMSTUDIO_ADDRESS, models: [{ id: 'small', tools: 'unknown', ceiling: 8192 }] }],
    });
    await runAddFlow(ceiling.context);
    expect(ceiling.prompts()).toEqual([{ kind: 'text', title: 'Context window for lmstudio/small (at most 8192):', hidden: false, problems: ['Enter a whole number from 1 to 8192.'] }]);

    const described = flowOf(context, undefined, [{ pick: SEARCH }, { pick: /^lmstudio/ }, { pick: 'lmstudio/small' }, YES], {
      found: () => [{ kind: 'lmstudio', provider: 'lmstudio', address: LMSTUDIO_ADDRESS, models: [{ id: 'small', tools: 'unknown', ceiling: 8192 }] }],
      describe: async (_server, model) => ({ ...model, contextWindow: 4096 }),
    });
    await runAddFlow(described.context);
    expect(described.prompts()).toEqual([]);
    expect(writtenOf(described).models.connections).toMatchObject([{ models: [{ id: 'small', capabilities: { contextWindow: 4096 } }] }]);

    const maximum = flowOf(context, undefined, [{ pick: SEARCH }, { pick: /^ollama/ }, { pick: 'ollama/small' }, YES], {
      found: () => [{ kind: 'ollama', provider: 'ollama', address: OLLAMA_ADDRESS, models: [{ id: 'small:latest', tools: 'unknown', ceiling: 8192 }] }],
      describe: async (_server, model) => ({ ...model, contextWindow: 4096 }),
    });
    await runAddFlow(maximum.context);
    expect(maximum.prompts()).toEqual([]);
    expect(writtenOf(maximum).models.connections[0]?.models).toEqual([{ id: 'small:latest' }]);

    const nothing = flowOf(context, undefined, [{ pick: SEARCH }, { pick: 'Back' }]);
    await runAddFlow(nothing.context);
    expect(nothing.picks()[1]).toEqual({ kind: 'pick', title: 'No model server answered on this computer.', lines: [], rows: [TYPE_ADDRESS, 'Back'] });

    const cancelled = flowOf(context, undefined, [{ pick: SEARCH }], { found: (request) => untilAborted(request.signal), cancelPhase: SEARCHING });
    await runAddFlow(cancelled.context);
    expect(cancelled.detections[0]?.signal.aborted).toBe(true);
    expect(cancelled.picks().map((pick) => pick.title)).toEqual([ADD_TITLE, ADD_TITLE]);
    expect(cancelled.bytes()).toBeUndefined();
  });

  it('row 2: a server typed by its address is asked at once, and one that does not answer is added by its API and model name', async (context) => {
    const address = 'http://127.0.0.1:8080';
    const harness = flowOf(context, undefined, [{ pick: TYPE_ADDRESS }, { type: 'the server' }, { type: address }, { pick: 'OpenAI-compatible API' }, { type: 'my-model' }, { type: '4096' }, YES]);
    await runAddFlow(harness.context);
    expect(harness.prompts()[0]).toEqual({ kind: 'text', title: 'Address (for example http://127.0.0.1:11434):', hidden: false, problems: ['Not an address. Write it like http://127.0.0.1:11434.'] });
    expect(harness.detections.map((request) => ({ candidates: request.candidates, typed: request.typed }))).toEqual([{ candidates: [], typed: [address] }]);
    expect(harness.picks()[1]).toMatchObject({ title: `No model server answered at ${address}. Add it anyway?`, rows: APIS });
    expect(harness.prompts().slice(1).map((prompt) => prompt.title)).toEqual(['Model name as the server calls it:', 'Context window for srv-127.0.0.1-8080/my-model:']);
    expect(harness.picks().at(-1)?.title).toBe('Add srv-127.0.0.1-8080/my-model to your settings?');
    expect(writtenOf(harness).models.connections).toMatchObject([{ adapter: 'chat-completions', baseUrl: address, models: [{ id: 'my-model', capabilities: { contextWindow: 4096 } }] }]);

    const answering = flowOf(context, undefined, [{ pick: TYPE_ADDRESS }, { type: OLLAMA_ADDRESS }, { pick: 'ollama/qwen3.8:27b' }, YES], { found: twoOnOllama });
    await runAddFlow(answering.context);
    expect(answering.prompts().map((prompt) => prompt.title)).toEqual(['Address (for example http://127.0.0.1:11434):']);
    expect(writtenOf(answering).models.connections[0]?.models).toEqual([{ id: 'qwen3.8:27b' }]);

    const unansweredOllama = flowOf(context, undefined, [{ pick: TYPE_ADDRESS }, { type: address }, { pick: 'Ollama API' }, { type: 'my-model' }, YES]);
    await runAddFlow(unansweredOllama.context);
    expect(unansweredOllama.prompts().map((prompt) => prompt.title)).toEqual(['Address (for example http://127.0.0.1:11434):', 'Model name as the server calls it:']);
    expect(writtenOf(unansweredOllama).models.connections).toMatchObject([{ adapter: 'ollama', baseUrl: address }]);
    expect(writtenOf(unansweredOllama).models.connections[0]?.models).toEqual([{ id: 'my-model:latest' }]);
  });

  it('row 3: a service with a key is added with a reference to the key, never its value', async (context) => {
    const lead: Step[] = [{ pick: SERVICE }, { pick: 'OpenAI Responses API' }, { type: 'https://api.openai.com/v1' }];
    const tail: Step[] = [{ type: 'Open AI' }, { type: 'openai' }, { type: 'gpt-5.5' }, { type: '400000' }];
    const stored = flowOf(context, undefined, [...lead, { pick: 'Save the key in the system secret store' }, { type: KEY_VALUE }, ...tail, YES]);
    await runAddFlow(stored.context);
    expect(stored.picks()[1]?.rows).toEqual(APIS.slice(1));
    expect(stored.picks()[2]?.rows).toEqual(['Read the key from an environment variable', 'Save the key in the system secret store']);
    expect(stored.prompts().map((prompt) => [prompt.title, prompt.hidden, prompt.problems])).toEqual([
      ['Address:', false, []],
      ['Key:', true, []],
      ['Name of the service, used for prices (for example openai; Enter to skip):', false, ['Use lower-case letters, digits, . _ - and start with a lower-case letter.']],
      ['Model name as the server calls it:', false, []],
      ['Context window for gpt-5.5:', false, []],
    ]);
    expect([...stored.secrets]).toEqual([['openai-api-key', KEY_VALUE]]);
    expect(stored.bytes()).not.toContain(KEY_VALUE);
    expect(writtenOf(stored).models.connections).toMatchObject([{ adapter: 'open-responses', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeySecret: 'openai-api-key', models: [{ id: 'gpt-5.5' }] }]);

    const declined = flowOf(context, undefined, [...lead, { pick: 'Save the key in the system secret store' }, { type: KEY_VALUE }, ...tail, NO]);
    await runAddFlow(declined.context);
    expect(declined.secrets.size).toBe(0);
    expect(declined.bytes()).toBeUndefined();

    const named = flowOf(context, undefined, [...lead, { pick: 'Read the key from an environment variable' }, { type: '1KEY' }, { type: 'OPENAI_API_KEY' }, { type: '' }, { type: 'gpt-5.5' }, { type: '400000' }, YES]);
    await runAddFlow(named.context);
    expect(named.prompts()[1]).toEqual({ kind: 'text', title: 'Name of the environment variable (for example OPENAI_API_KEY):', hidden: false, problems: ['A variable name uses letters, digits and _ and does not start with a digit.'] });
    expect(writtenOf(named).models.connections).toMatchObject([{ apiKeyEnv: 'OPENAI_API_KEY', models: [{ id: 'gpt-5.5' }] }]);
    expect(named.secrets.size).toBe(0);
  });

  it('row 3: the address prompt of an API with a known address names it, Enter takes it and a typed address wins; other APIs keep Address:', async (context) => {
    const anthropicLead: Step[] = [{ pick: SERVICE }, { pick: 'Anthropic API' }];
    const anthropicTail: Step[] = [{ pick: 'Read the key from an environment variable' }, { type: 'ANTHROPIC_API_KEY' }, { type: '' }, { type: 'claude-x' }, { type: '200000' }, YES];
    const defaulted = flowOf(context, undefined, [...anthropicLead, { type: '' }, ...anthropicTail]);
    await runAddFlow(defaulted.context);
    expect(defaulted.prompts()[0]).toEqual({ kind: 'text', title: `Address (Enter: ${DEFAULT_ANTHROPIC_BASE_URL}):`, hidden: false, problems: [] });
    expect(writtenOf(defaulted).models.connections).toMatchObject([{ adapter: 'anthropic', baseUrl: DEFAULT_ANTHROPIC_BASE_URL, apiKeyEnv: 'ANTHROPIC_API_KEY' }]);

    const typed = flowOf(context, undefined, [...anthropicLead, { type: 'not an address' }, { type: 'https://anthropic.example.com' }, ...anthropicTail]);
    await runAddFlow(typed.context);
    expect(typed.prompts()[0]?.problems).toEqual(['Not an address. Write it like http://127.0.0.1:11434.']);
    expect(writtenOf(typed).models.connections).toMatchObject([{ adapter: 'anthropic', baseUrl: 'https://anthropic.example.com' }]);

    const gemini = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: '' }, { leave: true }]);
    await runAddFlow(gemini.context);
    expect(gemini.prompts()[0]).toEqual({ kind: 'text', title: `Address (Enter: ${DEFAULT_GEMINI_BASE_URL}):`, hidden: false, problems: [] });
    expect(gemini.picks().at(-1)?.title).toBe('Key');

    const compatible = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'OpenAI-compatible API' }, { type: '' }, { leave: true }]);
    await runAddFlow(compatible.context);
    expect(compatible.prompts()[0]).toEqual({ kind: 'text', title: 'Address:', hidden: false, problems: ['Not an address. Write it like http://127.0.0.1:11434.'] });
  });

  describe('row 3: the Gemini API reads the models of the service with the key being added (gemini-api 4.1)', () => {
    const GEMINI_KEY = 'gemini-key-0123456789';
    const listedModel = (id: string, methods: string[], limits: [number, number]): FakeGeminiModel => ({ name: `models/${id}`, supportedGenerationMethods: methods, inputTokenLimit: limits[0], outputTokenLimit: limits[1] });
    const MODELS = [listedModel('gemini-a', ['generateContent'], [1000, 100]), listedModel('embedding-b', ['embedContent'], [2048, 1]), listedModel('gemini-c', ['generateContent', 'countTokens'], [2000, 200])];
    const geminiAt = async (context: TestContext, models: readonly FakeGeminiModel[] = MODELS) => {
      const fake = await startFakeGemini({ apiKey: GEMINI_KEY, models });
      context.onTestFinished(() => fake.close());
      return fake;
    };
    const SECRET_ROW = 'Save the key in the system secret store';
    const ENV_ROW = 'Read the key from an environment variable';

    it('lists the answering models of the service with Back, and writes the chosen one with its listed window and output ceiling, storing the key only then', async (context) => {
      const fake = await geminiAt(context);
      const stored = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: fake.baseUrl }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { type: 'google' }, { pick: 'gemini-c' }, YES]);
      await runAddFlow(stored.context);
      expect(stored.picks()[1]?.rows).toEqual(APIS.slice(1));
      expect(stored.phases).toContain('reading the models');
      expect(stored.picks()[3]?.rows).toEqual(['gemini-a', 'gemini-c', 'Back']);
      expect(stored.picks()[3]?.title).toBe('Models');
      expect(stored.prompts().map((prompt) => prompt.title)).toEqual([`Address (Enter: ${DEFAULT_GEMINI_BASE_URL}):`, 'Key:', 'Name of the service, used for prices (for example openai; Enter to skip):']);
      expect(fake.requests.map((request) => request.headers['x-goog-api-key'])).toEqual([GEMINI_KEY]);
      expect([...stored.secrets]).toEqual([['google-api-key', GEMINI_KEY]]);
      expect(stored.bytes()).not.toContain(GEMINI_KEY);
      expect(writtenOf(stored).models.connections).toEqual([{ adapter: 'gemini', provider: 'google', baseUrl: fake.baseUrl, apiKeySecret: 'google-api-key', models: [{ id: 'gemini-c', capabilities: { contextWindow: 2000, maxOutputTokens: 200 } }] }]);

      const back = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: fake.baseUrl }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { type: 'google' }, { pick: 'Back' }, { leave: true }]);
      await runAddFlow(back.context);
      expect(back.secrets.size).toBe(0);
      expect(back.bytes()).toBeUndefined();

      const declined = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: fake.baseUrl }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { type: 'google' }, { pick: 'gemini-a' }, NO]);
      await runAddFlow(declined.context);
      expect(declined.secrets.size).toBe(0);
      expect(declined.bytes()).toBeUndefined();
    });

    it('reads the list with the value of the named environment variable and writes only its name', async (context) => {
      const fake = await geminiAt(context);
      const named = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: fake.baseUrl }, { pick: ENV_ROW }, { type: 'GEMINI_API_KEY' }, { type: '' }, { pick: 'gemini-a' }, YES], { env: { GEMINI_API_KEY: GEMINI_KEY } });
      await runAddFlow(named.context);
      expect(fake.requests.map((request) => request.headers['x-goog-api-key'])).toEqual([GEMINI_KEY]);
      expect(named.secrets.size).toBe(0);
      expect(named.bytes()).not.toContain(GEMINI_KEY);
      expect(writtenOf(named).models.connections).toMatchObject([{ adapter: 'gemini', baseUrl: fake.baseUrl, apiKeyEnv: 'GEMINI_API_KEY', models: [{ id: 'gemini-a', capabilities: { contextWindow: 1000, maxOutputTokens: 100 } }] }]);
    });

    it('a refused key shows the message of the refusal, and a list with no answering model says so; neither adds anything or stores the key', async (context) => {
      const fake = await geminiAt(context);
      const refused = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: fake.baseUrl }, { pick: SECRET_ROW }, { type: 'wrong-key' }, { type: 'google' }, { leave: true }]);
      await runAddFlow(refused.context);
      expect(refused.infos).toEqual(['the upstream responded with HTTP 400: The Gemini API refused the key. Create a key in Google AI Studio (https://aistudio.google.com/apikey) and add it again.']);
      expect(refused.secrets.size).toBe(0);
      expect(refused.bytes()).toBeUndefined();

      const embeddingOnly = await geminiAt(context, [listedModel('embedding-b', ['embedContent'], [2048, 1])]);
      const empty = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: embeddingOnly.baseUrl }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { type: 'google' }, { leave: true }]);
      await runAddFlow(empty.context);
      expect(empty.infos).toEqual(['The server lists no model that can answer.']);
      expect(empty.secrets.size).toBe(0);
      expect(empty.bytes()).toBeUndefined();
    });

    it('an environment variable that is not set is named, and no request is sent', async (context) => {
      const fake = await geminiAt(context);
      const unset = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: fake.baseUrl }, { pick: ENV_ROW }, { type: 'GEMINI_API_KEY' }, { type: '' }, { leave: true }]);
      await runAddFlow(unset.context);
      expect(unset.infos).toEqual(['The environment variable GEMINI_API_KEY is not set.']);
      expect(fake.requests).toEqual([]);
      expect(unset.bytes()).toBeUndefined();
    });

    const readingFails = async (context: TestContext, address: string, fetch: ServiceModelsPorts['fetch'] | undefined): Promise<FlowHarness> => {
      const harness = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: address }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { type: 'google' }, { leave: true }], fetch === undefined ? {} : { fetch });
      await runAddFlow(harness.context);
      expect(harness.secrets.size).toBe(0);
      expect(harness.bytes()).toBeUndefined();
      return harness;
    };

    it('a list that cannot be read, a network error and a read that runs out of time show why, and add nothing', async (context) => {
      const address = 'http://127.0.0.1:9/v1beta';
      const malformed = await readingFails(context, address, async () => new Response('not json', { status: 200 }));
      expect(malformed.infos).toHaveLength(1);
      expect(malformed.infos[0]).toMatch(/^Could not read the models at http:\/\/127\.0\.0\.1:9\/v1beta: the Gemini model list is malformed/);

      const unreachable = await readingFails(context, address, undefined);
      expect(unreachable.infos).toHaveLength(1);
      expect(unreachable.infos[0]).toMatch(/^Could not read the models at http:\/\/127\.0\.0\.1:9\/v1beta: fetch failed/);

      const headersTimeout = Object.assign(new Error('Headers Timeout Error'), { name: 'HeadersTimeoutError' });
      const late = await readingFails(context, address, async () => {
        throw new TypeError('fetch failed', { cause: headersTimeout });
      });
      expect(late.infos).toEqual(['Could not read the models at http://127.0.0.1:9/v1beta: fetch failed: Headers Timeout Error']);
    });

    it('Esc while the models are read leaves without a sentence and adds nothing', async (context) => {
      const held: ServiceModelsPorts['fetch'] = (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init.signal.aborted) reject(init.signal.reason);
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      const harness = flowOf(context, undefined, [{ pick: SERVICE }, { pick: 'Gemini API' }, { type: 'http://127.0.0.1:9/v1beta' }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { type: 'google' }, { leave: true }], { fetch: held, cancelPhase: 'reading the models' });
      await runAddFlow(harness.context);
      expect(harness.phases).toContain('reading the models');
      expect(harness.infos).toEqual([]);
      expect(harness.secrets.size).toBe(0);
      expect(harness.bytes()).toBeUndefined();
    });

    it('an address where no server answered asks the key for an API that needs one, then adds the model and stores the key', async (context) => {
      const fake = await geminiAt(context);
      const gemini = flowOf(context, undefined, [{ pick: TYPE_ADDRESS }, { type: fake.baseUrl }, { pick: 'Gemini API' }, { pick: SECRET_ROW }, { type: GEMINI_KEY }, { pick: 'gemini-a' }, YES]);
      await runAddFlow(gemini.context);
      expect(gemini.picks()[2]?.title).toBe('Key');
      expect(gemini.picks()[3]).toMatchObject({ title: 'Models', rows: ['gemini-a', 'gemini-c', 'Back'] });
      expect([...gemini.secrets.values()]).toEqual([GEMINI_KEY]);
      expect(writtenOf(gemini).models.connections).toMatchObject([{ adapter: 'gemini', baseUrl: fake.baseUrl, apiKeySecret: [...gemini.secrets.keys()][0], models: [{ id: 'gemini-a', capabilities: { contextWindow: 1000, maxOutputTokens: 100 } }] }]);

      const address = 'http://127.0.0.1:8080';
      const anthropic = flowOf(context, undefined, [{ pick: TYPE_ADDRESS }, { type: address }, { pick: 'Anthropic API' }, { pick: SECRET_ROW }, { type: KEY_VALUE }, { type: 'claude-x' }, { type: '200000' }, YES]);
      await runAddFlow(anthropic.context);
      expect([...anthropic.secrets]).toEqual([['anthropic-api-key', KEY_VALUE]]);
      expect(anthropic.bytes()).not.toContain(KEY_VALUE);
      expect(writtenOf(anthropic).models.connections).toMatchObject([{ adapter: 'anthropic', baseUrl: address, apiKeySecret: 'anthropic-api-key', models: [{ id: 'claude-x', capabilities: { contextWindow: 200000 } }] }]);
    });
  });

  it('row 4: a plan model is added by the gateway through its own route, and a sign-out writes no model setting', async (context) => {
    const usable: PlanCatalogEntry = { slug: 'gpt-5.5', displayName: 'GPT-5.5', usable: true, contextWindow: 400000, maxOutputTokens: 128000 };
    const harness = flowOf(context, S3, [{ pick: /^gpt-5\.5/ }, { pick: /chatgpt/ }]);
    const backend = fakePlanBackend({ models: [], accounts: [account()], catalogs: { chatgpt: { readAt: '2026-11-10T00:00:00.000Z', models: [usable] } } });
    const connected: string[] = [];
    const choose = harness.context.overlays.choose;
    const flows = createPlanFlows({
      backend: backend as TuiBackend,
      pick: async (request) => (await choose(request))?.index,
      choose,
      promptText: harness.context.overlays.promptText,
      captureKey: async () => undefined,
      waiting: () => undefined,
      closeWaiting: () => undefined,
      read: async (read) => ({ kind: 'read', value: await read() }),
      closeScreen: () => undefined,
      delivered: () => undefined,
      loading: async (_title, read) => ({ kind: 'read', value: await read() }),
    invitationAnswered: () => undefined,
    untilNextKey: () => new AbortController().signal,
      info: harness.context.info,
      failed: harness.context.info,
      toast: harness.context.info,
      connected: async (model) => void connected.push(model),
      warn: harness.context.info,
      switchedThen: async (model, _effort, then) => {
        connected.push(model);
        await then();
      },
      effort: () => undefined,
      setEffort: async () => undefined,
      shownModel: (model) => model,
      timers: { setTimeout: (run) => setTimeout(run, 0), clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout) },
      refreshConnection: async () => undefined,
      signedIn: async () => undefined,
      found: harness.context.found,
      model: () => undefined,
      wait: harness.context.wait,
    });
    const before = harness.bytes();
    await flows.catalogPicker(CHATGPT, 'chatgpt');
    expect(backend.planCalls.at(-1)).toEqual({ route: 'accounts/chatgpt/targets', body: { profile: 'chatgpt', slug: 'gpt-5.5' } });
    expect(connected).toEqual(['chatgpt/gpt-5.5']);
    await flows.logout();
    expect(backend.planCalls.map((call) => call.route)).toContain('sign-out');
    expect(harness.bytes()).toBe(before);
  });

  it('row 5: removing a model names what it is also the model for, and the list is read once after the write', async (context) => {
    const harness = flowOf(context, threeModels({ start: 'qwen3.8:27b' }), [{ pick: /^ollama\/qwen3\.8:27b/ }, { pick: 'Remove' }, YES]);
    await runModelsHub(harness.context);
    expect(harness.picks()[2]?.title).toBe('Remove ollama/qwen3.8:27b? It is also the model for: new sessions. Sessions that used it keep their history.');
    expect(harness.infos).toEqual(['Removed ollama/qwen3.8:27b.']);
    expect(writtenOf(harness).models.connections[0]?.models.map((model) => model['id'])).toEqual(['gemma-3-4b:latest']);
    expect(writtenOf(harness).models['start']).toBeUndefined();
    expect(harness.listings).toHaveLength(2);
    expect(harness.picks().at(-1)?.rows.some((row) => row.includes('ollama/qwen3.8:27b'))).toBe(false);

    const plain = flowOf(context, threeModels(), [{ pick: /^ollama\/qwen3\.8:27b/ }, { pick: 'Remove' }, NO]);
    const before = plain.bytes();
    await runModelsHub(plain.context);
    expect(plain.picks()[2]?.title).toBe('Remove ollama/qwen3.8:27b? Sessions that used it keep their history.');
    expect(plain.bytes()).toBe(before);
  });

  it('row 6: removing a server names its models, and a declared program can be forgotten with it', async (context) => {
    const one = flowOf(context, S2, [{ pick: `ollama  ·  ${OLLAMA_ADDRESS}  ·  not_running` }, { pick: 'Remove server' }, YES]);
    await runModelsHub(one.context);
    expect(one.picks()[1]?.rows).toEqual(['Edit server', 'Name this server', 'Remove server']);
    expect(one.picks()[2]?.title).toBe('Remove ollama and its model? Sessions that used it keep their history.');
    expect(writtenOf(one).models.connections.map((connection) => connection['provider'])).toEqual(['lmstudio']);

    const two = flowOf(context, threeModels({ start: 'qwen3.8:27b' }), [{ pick: `ollama  ·  ${OLLAMA_ADDRESS}  ·  not_running` }, { pick: 'Remove server' }, NO]);
    await runModelsHub(two.context);
    expect(two.picks()[2]?.title).toBe('Remove ollama and its 2 models? It is also the model for: new sessions. Sessions that used them keep their history.');

    const program = flowOf(context, S4, [{ pick: 'llama-server' }, { pick: 'Remove server' }, { pick: 'Also forget the server program' }, YES]);
    await runModelsHub(program.context);
    expect(program.picks()[2]?.rows).toEqual(['Remove the server', 'Also forget the server program']);
    expect(writtenOf(program).models?.['servers']).toBeUndefined();
  });

  it('row 7: the model a new session starts with is chosen from the configured models, or left to the first one', async (context) => {
    const cleared = flowOf(context, threeModels({ start: 'qwen3.8:27b' }), [{ pick: 'Use the first model in my settings' }, YES]);
    await runStartFlow(cleared.context);
    expect(cleared.picks()[0]?.rows).toEqual(['ollama/gemma-3-4b', 'ollama/qwen3.8:27b  ·  starts new sessions', 'lmstudio/gemma-3-4b', 'Use the first model in my settings']);
    expect(writtenOf(cleared).models['start']).toBeUndefined();

    const chosen = flowOf(context, threeModels(), [{ pick: 'lmstudio/gemma-3-4b' }, YES]);
    await runStartFlow(chosen.context);
    expect(writtenOf(chosen).models['start']).toBe('lmstudio/gemma-3-4b');

    const declined = flowOf(context, threeModels(), [{ pick: 'lmstudio/gemma-3-4b' }, NO]);
    const before = declined.bytes();
    await runStartFlow(declined.context);
    expect(declined.bytes()).toBe(before);
  });

  it('row 8: fallback models are added, moved and removed, each after its confirm row', async (context) => {
    const title = 'If the model cannot answer, MomongaCode tries these in order';
    const harness = flowOf(
      context,
      threeModels(),
      [{ pick: 'Add a model' }, { pick: 'ollama/qwen3.8:27b' }, YES, { pick: 'Add a model' }, { pick: 'lmstudio/gemma-3-4b' }, YES, { pick: '1  ollama/qwen3.8:27b' }, { pick: 'Move down' }, YES, { pick: '2  ollama/qwen3.8:27b' }, { pick: 'Remove' }, YES],
      { model: 'ollama/gemma-3-4b:latest' },
    );
    await runFallbackFlow(harness.context);
    const lists = harness.picks().filter((pick) => pick.title === title);
    expect(lists[0]).toMatchObject({ lines: ['No fallback models. If the model cannot answer, the request fails.', 'ollama/gemma-3-4b'], rows: ['Add a model'] });
    expect(lists[1]).toMatchObject({ lines: ['ollama/gemma-3-4b → ollama/qwen3.8:27b'], rows: ['1  ollama/qwen3.8:27b', 'Add a model'] });
    expect(lists[2]?.rows).toEqual(['1  ollama/qwen3.8:27b', '2  lmstudio/gemma-3-4b', 'Add a model']);
    expect(lists[3]?.rows).toEqual(['1  lmstudio/gemma-3-4b', '2  ollama/qwen3.8:27b', 'Add a model']);
    expect(harness.picks().find((pick) => pick.title === 'ollama/qwen3.8:27b')?.rows).toEqual(['Remove', 'Move up', 'Move down']);
    const confirms = harness.picks().filter((pick) => pick.rows.join() === 'No,Yes').map((pick) => pick.title);
    expect(confirms).toEqual(['Add ollama/qwen3.8:27b as fallback 1?', 'Add lmstudio/gemma-3-4b as fallback 2?', 'Move ollama/qwen3.8:27b to position 2?', 'Remove ollama/qwen3.8:27b from the fallback models?']);
    expect(writtenOf(harness).models['fallback']).toEqual(['lmstudio/gemma-3-4b']);
  });

  it('row 9: a billing change is asked inside the fallback flow and listed by the Billing changes row', async (context) => {
    const { billingChanges: _allowed, fallback: _fallback, ...rest } = S3.models;
    const asked = flowOf(context, { models: rest }, [{ pick: 'Add a model' }, { pick: 'openai/gpt-5.5' }, YES, { pick: 'Only for openai/gpt-5.5' }, YES]);
    await runFallbackFlow(asked.context);
    expect(asked.picks()[2]).toMatchObject({ title: 'Requests that fall from plan to metered would be charged by openai. Allow this change?', rows: ['No', 'Yes'] });
    for (const pick of asked.picks().filter((shown) => shown.rows.join() === 'No,Yes')) expect(pick.title).toMatch(/\?$/);
    expect(asked.picks()[3]).toMatchObject({ title: 'Allow it for every model, or only for openai/gpt-5.5?', rows: ['For every model', 'Only for openai/gpt-5.5'] });
    expect(asked.picks()[4]?.title).toBe('Add openai/gpt-5.5 as fallback 1?');
    expect(writtenOf(asked).models).toMatchObject({ fallback: ['openai/gpt-5.5'], billingChanges: [{ from: 'plan', to: 'metered', model: 'openai/gpt-5.5' }] });

    const listed = flowOf(context, S3, [{ pick: 'plan → metered  ·  every model' }, { pick: 'Forbid' }, YES]);
    await runBillingFlow(listed.context);
    expect(listed.picks()[0]?.rows).toEqual(['plan → metered  ·  every model']);
    expect(listed.picks()[1]?.rows).toEqual(['Forbid']);
    expect(writtenOf(listed).models['billingChanges']).toBeUndefined();
    expect(listed.infos.at(-1)).toBe('No billing change is allowed.');
  });

  it('row 10: the model of each other job is chosen from the configured models or left to the session', async (context) => {
    const session = "the session's model";
    const harness = flowOf(context, threeModels(), [
      { pick: /^Summaries/ },
      { pick: 'ollama/qwen3.8:27b' },
      YES,
      { pick: /^Subagents/ },
      { pick: 'lmstudio/gemma-3-4b' },
      YES,
      { pick: /^Auto-mode classifier/ },
      { pick: 'ollama/qwen3.8:27b' },
      YES,
      { pick: /^Summaries/ },
      { pick: "Use the session's model" },
      YES,
    ]);
    await runRoleFlow(harness.context);
    expect(harness.picks()[0]?.rows).toEqual([`Summaries (compaction)  ·  ${session}`, `Reflection  ·  ${session}`, `Analysis  ·  ${session}`, `Subagents  ·  ${session}`, `Auto-mode classifier  ·  ${session}`, 'Memory auto review  ·  not set']);
    expect(harness.picks()[1]?.rows).toEqual(['ollama/gemma-3-4b', 'ollama/qwen3.8:27b', 'lmstudio/gemma-3-4b', "Use the session's model"]);
    const confirms = harness.picks().filter((pick) => pick.rows.join() === 'No,Yes').map((pick) => pick.title);
    expect(confirms).toEqual(['Use ollama/qwen3.8:27b for summaries?', 'Use lmstudio/gemma-3-4b for subagents?', 'Use ollama/qwen3.8:27b for the auto-mode classifier?', "Use the session's model for summaries?"]);
    expect(writtenOf(harness).models['roles']).toEqual({ subagent: 'lmstudio/gemma-3-4b' });
    expect(writtenOf(harness).autoMode).toEqual({ classifier: 'ollama/qwen3.8:27b' });
  });

  it('row 10: the model of memory auto review is shown after the classifier and chosen from the configured models only, starting on the current one', async (context) => {
    const harness = flowOf(context, { ...threeModels(), memory: { autoReviewModel: 'ollama/qwen3.8:27b' } }, [{ pick: /^Memory auto review/ }, { pick: 'lmstudio/gemma-3-4b' }], { model: 'ollama/gemma-3-4b:latest' });
    const initials: (number | undefined)[] = [];
    const { overlays } = harness.context;
    await runRoleFlow({ ...harness.context, overlays: { ...overlays, choose: (request) => (initials.push(request.initial), overlays.choose(request)) } });
    const session = "the session's model";
    expect(harness.picks()[0]?.rows).toEqual([`Summaries (compaction)  ·  ${session}`, `Reflection  ·  ${session}`, `Analysis  ·  ${session}`, `Subagents  ·  ${session}`, `Auto-mode classifier  ·  ${session}`, 'Memory auto review  ·  ollama/qwen3.8:27b']);
    expect(harness.picks()[1]).toEqual({
      kind: 'pick',
      title: 'Model for memory auto review',
      lines: [],
      rows: ['ollama/gemma-3-4b', 'ollama/qwen3.8:27b', 'lmstudio/gemma-3-4b', 'momonga-memory-guard-small  ↓ 178 MB', 'momonga-memory-guard-base  ↓ 346 MB'],
    });
    expect(initials[1]).toBe(1);
    expect(harness.picks()[2]?.rows.at(-1)).toBe('Memory auto review  ·  lmstudio/gemma-3-4b');
    expect(harness.written()['memory']).toEqual({ autoReviewModel: 'lmstudio/gemma-3-4b' });
    expect(writtenOf(harness).autoMode).toBeUndefined();
    expect(writtenOf(harness).models['roles']).toBeUndefined();
    expect(harness.infos).toEqual(['The memory auto review model is now lmstudio/gemma-3-4b.']);
  });

  it('row 10: the selection of memory auto review starts on the current model when it is stored by its bare name', async (context) => {
    const harness = flowOf(context, { ...threeModels(), memory: { autoReviewModel: 'qwen3.8:27b' } }, [{ pick: /^Memory auto review/ }, { leave: true }]);
    const initials: (number | undefined)[] = [];
    const { overlays } = harness.context;
    await runRoleFlow({ ...harness.context, overlays: { ...overlays, choose: (request) => (initials.push(request.initial), overlays.choose(request)) } });
    expect(harness.picks()[1]?.title).toBe('Model for memory auto review');
    expect(initials[1]).toBe(1);
  });

  it('row 10: the row of memory auto review shows a stored model that is not configured as it is stored, and Escape on its selection writes nothing', async (context) => {
    const harness = flowOf(context, { ...threeModels(), memory: { autoReview: true, autoReviewModel: 'openai/gpt-9' } }, [{ pick: /^Memory auto review/ }, { leave: true }]);
    const before = harness.bytes();
    await runRoleFlow(harness.context);
    expect(harness.picks()[0]?.rows.at(-1)).toBe('Memory auto review  ·  openai/gpt-9');
    expect(harness.picks()[1]?.title).toBe('Model for memory auto review');
    expect(harness.bytes()).toBe(before);
  });

  it('row 11: a number of a model is edited from its row', async (context) => {
    const harness = flowOf(context, threeModels(), [{ pick: /^ollama\/qwen3\.8:27b/ }, { pick: 'Edit' }, { pick: /^Context window/ }, { type: '65536' }, YES]);
    await runModelsHub(harness.context);
    expect(harness.picks()[1]?.rows).toEqual(['Edit', 'Remove']);
    expect(harness.prompts()[0]?.title).toBe('Context window for ollama/qwen3.8:27b:');
    expect(harness.picks().find((pick) => pick.rows.join() === 'No,Yes')?.title).toBe('Set Context window of ollama/qwen3.8:27b to 65536?');
    expect(harness.infos).toEqual(['Set Context window of ollama/qwen3.8:27b to 65536.']);
    expect(writtenOf(harness).models.connections[0]?.models[1]).toMatchObject({ capabilities: { contextWindow: 65536 } });
  });

  it('row 12: a server is given a name, and a taken or reserved name is refused with its sentence', async (context) => {
    const harness = flowOf(context, threeModels({ start: 'lmstudio/gemma-3-4b' }), [{ pick: /^lmstudio/ }, { pick: 'Name this server' }, { type: 'ollama' }, { type: 'Studio' }, { type: 'studio' }, YES]);
    await runModelsHub(harness.context);
    expect(harness.prompts()[0]).toEqual({
      kind: 'text',
      title: 'Name (lower-case letters, digits, . _ - ; Enter to remove it):',
      hidden: false,
      problems: ['ollama is already used by another server.', 'Use lower-case letters, digits, . _ - and start with a lower-case letter.'],
    });
    expect(harness.picks().find((pick) => pick.rows.join() === 'No,Yes')?.title).toBe(
      'Rename server lmstudio to studio? This changes: new sessions. Conversations that used a model of this server will ask you to choose a model again.',
    );
    expect(writtenOf(harness).models).toMatchObject({ start: 'studio/gemma-3-4b', connections: [{}, { provider: 'studio' }] });

    const reserved = flowOf(context, LMSTUDIO_ONLY, [{ pick: /^lmstudio/ }, { pick: 'Name this server' }, { type: 'ollama' }]);
    const before = reserved.bytes();
    await runModelsHub(reserved.context);
    expect(reserved.infos).toEqual(['"ollama" is the name of Ollama servers, which use the Ollama API; this server uses the OpenAI-compatible API. Choose another name.']);
    expect(reserved.bytes()).toBe(before);
  });

  it('row 13: a program is declared and its model read by starting it once, after one confirm row', async (context) => {
    const steps: Step[] = [{ pick: PROGRAM }, { type: 'llama-server' }, { type: LLAMA_SERVER.command }, { type: '--socket {socket}' }, { type: 'health' }, { type: '/health' }, { type: '' }];
    const harness = flowOf(context, undefined, [...steps, YES], { programModel: 'qwen3-coder-30b' });
    await runAddFlow(harness.context);
    expect(harness.picks()[0]?.rows).toEqual([SEARCH, TYPE_ADDRESS, SERVICE, PROGRAM, 'Use the Apple on-device model']);
    expect(harness.prompts().map((prompt) => [prompt.title, prompt.problems])).toEqual([
      ['Write the full path of the program.', ['That is not a full path.']],
      ['Arguments (write {socket} where the program takes the path of its socket):', []],
      ['Path that answers when it is ready (for example /health):', ['Write a path starting with /.']],
      ['Name for this server (Enter: llama-server):', []],
    ]);
    expect(harness.phases).toContain(MEASURING);
    expect(harness.picks().at(-1)?.title).toBe(`Add llama-server (${LLAMA_SERVER.command}) as a model server with the model llama-server/qwen3-coder-30b?`);
    expect(writtenOf(harness).models).toMatchObject({ servers: { 'llama-server': LLAMA_SERVER }, connections: [{ adapter: 'managed', server: 'llama-server', models: [{ id: 'qwen3-coder-30b' }] }] });

    const failing = flowOf(context, undefined, steps);
    await runAddFlow(failing.context);
    expect(failing.infos).toEqual(['the program was started, but this case gives no model for it']);
    expect(failing.bytes()).toBeUndefined();
  });

  it('row 14: the wait limits are shown as they are in force and set in whole minutes, 1 or more', async (context) => {
    const harness = flowOf(context, threeModels(), [{ pick: /^Wait for the first reply/ }, { type: 'soon' }, { type: '0' }, { type: '2' }, YES, { pick: /^Wait without any data/ }, { type: '10' }, YES]);
    await runTimeoutsFlow(harness.context);
    const lists = harness.picks().filter((pick) => pick.title === 'Wait limits');
    expect(lists[0]?.rows).toEqual(['Wait for the first reply: 5 min', 'Wait without any data: 5 min']);
    expect(lists[1]?.rows).toEqual(['Wait for the first reply: 2 min', 'Wait without any data: 5 min']);
    expect(lists[2]?.rows).toEqual(['Wait for the first reply: 2 min', 'Wait without any data: 10 min']);
    expect(harness.prompts()[0]).toEqual({ kind: 'text', title: 'Minutes (a whole number, 1 or more):', hidden: false, problems: ['Write a whole number of minutes, 1 or more.', 'Write a whole number of minutes, 1 or more.'] });
    expect(writtenOf(harness).models).toMatchObject({ headersTimeoutMs: 120000, idleTimeoutMs: 600000 });
  });

  it('row 15: the schema dialects of the settings screen are written by the one writer, which refuses an invalid object', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, threeModels());
    const before = fs.readFileSync(place.userFile, 'utf8');
    const driver = await begin(place);
    await openSettings(driver);
    await driver.step('Schema dialects', (frame) => searchBoxOf(frame).startsWith('Schema dialects'));
    await driver.untilShown(isSelected('Schema dialects'));
    await driver.step(KEYS.enter, (frame) => screenHead(frame).startsWith('Schema dialects'));
    const typed = await driver.step(`${KEYS.ctrlA}${KEYS.ctrlK}{"mine": 5}`, '{"mine": 5}');
    const linesBefore = shownLines(typed).length;
    const refused = await driver.step(`${KEYS.ctrlX}${KEYS.enter}`, (frame) => screenHead(frame).startsWith('Schema dialects') && frame.includes('{"mine": 5}') && shownLines(frame).length > linesBefore);
    expect(settingsOpen(refused)).toBe(true);
    expect(fs.readFileSync(place.userFile, 'utf8')).toBe(before);
    driver.app.unmount();
  });

  it('row 16: the Models screen shows its servers, then its models with the start model and what needs a sign-in, then what can be changed, under three headings', async (context) => {
    const harness = flowOf(context, threeModels({ start: 'qwen3.8:27b' }), [], { found: (request) => (request.typed[0] === OLLAMA_ADDRESS ? [ollamaFound(OLLAMA_ADDRESS, ['gemma-3-4b:latest'])] : []) });
    await runModelsHub(harness.context);
    expect(harness.picks()[0]).toEqual({
      kind: 'pick',
      title: 'Models',
      lines: [],
      rows: [
        'Servers',
        `ollama  ·  ${OLLAMA_ADDRESS}  ·  ready`,
        'lmstudio  ·  http://127.0.0.1:1234/v1  ·  not_running',
        'Models',
        'ollama/gemma-3-4b  ·  32.8k tokens  ·  local',
        'ollama/qwen3.8:27b  ·  32.8k tokens  ·  local  ·  starts new sessions',
        'lmstudio/gemma-3-4b  ·  4.1k tokens  ·  local',
        'Change',
        ...HUB_ACTIONS,
      ],
    });
    expect(HUB_ACTIONS).toContain('Programs');
    expect(HUB_ACTIONS).toContain('Check the servers');

    const plan = flowOf(context, S3, [], { health: { 'chatgpt/gpt-5.5': { ok: false, breaker: 'closed', reason: 'sign_in_required' } } });
    await runModelsHub(plan.context);
    expect(plan.picks()[0]?.rows.slice(0, 5)).toEqual(['Servers', 'chatgpt  ·  sign_in_required', 'Models', 'chatgpt/gpt-5.5  ·  plan  ·  available  ·  starts new sessions  ·  sign in required', 'openai/gpt-5.5  ·  400k tokens  ·  metered']);

    const plain = flowOf(context, { models: { connections: [{ adapter: 'chat-completions', provider: 'gpu-box', baseUrl: 'http://192.168.1.20:8080/v1', models: [{ id: 'm', capabilities: { contextWindow: 8192, maxOutputTokens: 1024 } }] }] } }, []);
    await runModelsHub(plain.context);
    expect(plain.picks()[0]?.rows.slice(0, 5)).toEqual([
      'Servers',
      'gpu-box  ·  http://192.168.1.20:8080/v1  ·  not_running',
      'The address of gpu-box is plain http to another computer: what you send to it is not encrypted.',
      'Models',
      'gpu-box/m  ·  8.2k tokens  ·  metered  ·  starts new sessions',
    ]);

    const empty = flowOf(context, undefined, []);
    await runModelsHub(empty.context);
    expect(empty.picks()[0]).toMatchObject({ lines: ['No model is connected. Use /login to sign in or add an API key, or /model to use a local server.'], rows: ['Change', ...HUB_ACTIONS] });

    const withAcpAgent = flowOf(context, { models: { connections: [{ adapter: 'acp-agent', plan: { profile: 'antigravity' }, models: [{ id: 'gemini-4-neon' }] }] } }, [], { planProfiles: SHIPPED_PLAN_PROFILES });
    await runModelsHub(withAcpAgent.context);
    expect(withAcpAgent.picks()[0]?.rows).not.toContain('Servers');
    expect(withAcpAgent.picks()[0]?.rows.filter((row) => row.startsWith('antigravity  ·'))).toEqual([]);
  });

  it('row 17: the settings file is named by its path', async (context) => {
    const harness = flowOf(context, threeModels(), []);
    const project = path.join(harness.place.home, 'project');
    fs.mkdirSync(project);
    const snapshot = await readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home: harness.place.home, projectDir: project, trusted: true, signal: new AbortController().signal });
    expect(settingsFileLines(snapshot)[0]).toBe(`Settings file: ${harness.place.settingsFile}`);
  });

  it('row 18: a field of a server is edited from its row', async (context) => {
    const harness = flowOf(context, threeModels(), [{ pick: /^lmstudio/ }, { pick: 'Edit server' }, { pick: /^Billing/ }, { pick: 'metered' }, YES]);
    await runModelsHub(harness.context);
    expect(harness.picks()[3]?.rows).toEqual(['local', 'metered', 'plan', 'Remove the value']);
    expect(harness.picks().find((pick) => pick.rows.join() === 'No,Yes')?.title).toBe('Set Billing of lmstudio to metered?');
    expect(harness.infos).toEqual(['Set Billing of lmstudio to metered.']);
    expect(writtenOf(harness).models.connections[1]).toMatchObject({ billing: 'metered' });
  });

  it('row 19: a declared program is edited field by field, and is not forgotten while a server uses it', async (context) => {
    const harness = flowOf(context, S4, [{ pick: 'Programs' }, { pick: 'llama-server' }, { pick: /^Ready path/ }, { type: 'ready' }, { type: '/ready' }, YES, { pick: 'Forget this program' }]);
    await runModelsHub(harness.context);
    expect(harness.picks()[2]?.rows).toEqual([`Command  ${LLAMA_SERVER.command}`, 'Arguments  --socket {socket}', 'Ready path  /health', 'Model file  not set', 'Forget this program']);
    expect(harness.prompts()[0]).toEqual({ kind: 'text', title: 'Path that answers when it is ready (for example /health):', hidden: false, problems: ['Write a path starting with /.'] });
    const confirms = harness.picks().filter((pick) => pick.rows.join() === 'No,Yes').map((pick) => pick.title);
    expect(confirms).toEqual(['Set readyPath of llama-server?']);
    expect(harness.infos).toEqual(['Set readyPath of llama-server.', 'llama-server is used by llama-server; remove that server first.']);
    expect(writtenOf(harness).models).toMatchObject({ servers: { 'llama-server': { ...LLAMA_SERVER, readyPath: '/ready' } } });
  });

  it('row 20: checking the servers marks a configured model its server no longer lists, and Esc cancels the check', async (context) => {
    const found = (): LocalServerDetection[] => [ollamaFound(OLLAMA_ADDRESS, ['gemma-3-4b:latest'])];
    const harness = flowOf(context, threeModels(), [{ pick: 'Check the servers' }], { found: (request) => (request.typed[0] === OLLAMA_ADDRESS ? found() : []) });
    await runModelsHub(harness.context);
    expect(harness.phases).toEqual([CHECKING, CHECKING, CHECKING]);
    expect(harness.picks()[1]?.rows).toContain('ollama/qwen3.8:27b  ·  32.8k tokens  ·  local  ·  not listed by the server');
    expect(harness.picks()[1]?.rows).toContain('ollama/gemma-3-4b  ·  32.8k tokens  ·  local  ·  starts new sessions');

    let asked = 0;
    const cancelled = flowOf(context, threeModels(), [{ pick: 'Check the servers' }], {
      found: (request) => {
        asked += 1;
        return asked === 3 || asked === 4 ? untilAborted(request.signal) : [];
      },
      cancelPhase: CHECKING,
      cancelOccurrence: 2,
    });
    await runModelsHub(cancelled.context);
    expect(cancelled.picks()[1]?.rows.some((row) => row.includes('not listed by the server'))).toBe(false);
  });

  it('the Servers rows end with a state asked of the server itself: a managed program by its health answer, a plan connection by its health answer, an address by a probe, a row with no answer shows none', async (context) => {
    const managed = flowOf(context, S4, [], { health: { 'llama-server/qwen3-coder-30b': { ok: true, breaker: 'closed' } } });
    await runModelsHub(managed.context);
    expect(managed.picks()[0]?.rows.slice(0, 2)).toEqual(['Servers', 'llama-server  ·  ready']);

    const unhealthy = flowOf(context, S4, [], { health: { 'llama-server/qwen3-coder-30b': { ok: false, breaker: 'closed', reason: 'unhealthy' } } });
    await runModelsHub(unhealthy.context);
    expect(unhealthy.picks()[0]?.rows.slice(0, 2)).toEqual(['Servers', 'llama-server  ·  unhealthy']);

    const unanswered = flowOf(context, S4, []);
    await runModelsHub(unanswered.context);
    expect(unanswered.picks()[0]?.rows.slice(0, 2)).toEqual(['Servers', 'llama-server']);
    expect(unanswered.detections).toEqual([]);

    const listsNothing = flowOf(context, threeModels(), [], { found: (request) => (request.typed[0] === OLLAMA_ADDRESS ? [ollamaFound(OLLAMA_ADDRESS, [])] : []) });
    await runModelsHub(listsNothing.context);
    expect(listsNothing.picks()[0]?.rows.slice(0, 2)).toEqual(['Servers', `ollama  ·  ${OLLAMA_ADDRESS}  ·  ready`]);
    expect(listsNothing.detections[0]).toMatchObject({ typed: [OLLAMA_ADDRESS], includeWithoutModels: true });

    const plan = flowOf(context, S3, [], { health: { 'chatgpt/gpt-5.5': { ok: true, breaker: 'closed' } } });
    await runModelsHub(plan.context);
    expect(plan.picks()[0]?.rows.slice(0, 2)).toEqual(['Servers', 'chatgpt  ·  ready']);
  });

  it('the screen does not open when Esc cancels the wait that reads the servers, and Esc does not wait for a read that never answers', async (context) => {
    const cancelled = flowOf(context, threeModels(), [], { found: (request) => untilAborted(request.signal), cancelPhase: CHECKING, holdHealth: true });
    await runModelsHub(cancelled.context);
    expect(cancelled.picks()).toEqual([]);
  });
});

describe("the session's model row of the role lists (chooseRoleModel, shared by /auto-mode and Models for other roles)", () => {
  const SESSION_ROW = "Use the session's model";
  const CLASSIFIER_CONFIRM = "Use the session's model for the auto-mode classifier?";
  const CLASSIFIER_SUMMARY = "The auto-mode classifier is now the session's model.";
  const GUARD_ROWS = ['momonga-guard-small  ↓ 177 MB', 'momonga-guard-base  ↓ 345 MB'];
  const ROWS = ['ollama/gemma-3-4b', 'ollama/qwen3.8:27b', 'lmstudio/gemma-3-4b', ...GUARD_ROWS, SESSION_ROW];
  const withClassifier = () => ({ ...threeModels(), autoMode: { classifier: 'ollama/qwen3.8:27b' } });

  it('on /auto-mode, writes inherit as the classifier when no classifier is configured', async (context) => {
    const harness = flowOf(context, threeModels(), [{ pick: SESSION_ROW }, YES]);
    expect(await runClassifierFlow(harness.context)).toBe(true);
    expect(harness.picks()[0]?.rows).toEqual(ROWS);
    expect(harness.picks().filter((pick) => pick.rows.join() === 'No,Yes').map((pick) => pick.title)).toEqual([CLASSIFIER_CONFIRM]);
    expect(writtenOf(harness).autoMode).toEqual({ classifier: 'inherit' });
    expect(harness.infos).toEqual([CLASSIFIER_SUMMARY]);
  });

  it('on /auto-mode, replaces a configured classifier with inherit', async (context) => {
    const harness = flowOf(context, withClassifier(), [{ pick: SESSION_ROW }, YES]);
    expect(await runClassifierFlow(harness.context)).toBe(true);
    expect(writtenOf(harness).autoMode).toEqual({ classifier: 'inherit' });
    expect(harness.infos).toEqual([CLASSIFIER_SUMMARY]);
  });

  it('on /auto-mode, returns false when the person declines or closes the list with Esc', async (context) => {
    const declined = flowOf(context, threeModels(), [{ pick: 'ollama/qwen3.8:27b' }, NO]);
    expect(await runClassifierFlow(declined.context)).toBe(false);
    expect(declined.infos).toEqual([]);

    const escaped = flowOf(context, threeModels(), [{ leave: true }]);
    expect(await runClassifierFlow(escaped.context)).toBe(false);
    expect(escaped.infos).toEqual([]);
  });

  it('on the Auto-mode classifier row of Models for other roles, writes inherit as the classifier', async (context) => {
    const harness = flowOf(context, withClassifier(), [{ pick: /^Auto-mode classifier/ }, { pick: SESSION_ROW }, YES]);
    await runRoleFlow(harness.context);
    expect(harness.picks()[1]?.rows).toEqual(ROWS);
    expect(harness.picks().filter((pick) => pick.rows.join() === 'No,Yes').map((pick) => pick.title)).toEqual([CLASSIFIER_CONFIRM]);
    expect(writtenOf(harness).autoMode).toEqual({ classifier: 'inherit' });
    expect(harness.infos).toEqual([CLASSIFIER_SUMMARY]);
  });

  it.for([
    ['Summaries', 'compaction', 'summaries', 'Summaries'],
    ['Reflection', 'reflection', 'reflection', 'Reflection'],
    ['Analysis', 'analysis', 'analysis', 'Analysis'],
    ['Subagents', 'subagent', 'subagents', 'Subagents'],
  ] as const)('on the %s row of Models for other roles, still clears the role', async ([row, job, words, summaryHead], context) => {
    const roles = { compaction: 'ollama/qwen3.8:27b', reflection: 'ollama/qwen3.8:27b', analysis: 'ollama/qwen3.8:27b', subagent: 'ollama/qwen3.8:27b' };
    const harness = flowOf(context, threeModels({ roles }), [{ pick: new RegExp(`^${row}`) }, { pick: SESSION_ROW }, YES]);
    await runRoleFlow(harness.context);
    expect(harness.picks().filter((pick) => pick.rows.join() === 'No,Yes').map((pick) => pick.title)).toEqual([`Use the session's model for ${words}?`]);
    const { [job]: _cleared, ...kept } = roles as Record<string, string>;
    expect(writtenOf(harness).models['roles']).toEqual(kept);
    expect(harness.infos).toEqual([`${summaryHead} now uses the session's model.`]);
  });

  it('built-in MomongaGuard entries appear in /auto-mode and Models for other roles -> Auto-mode classifier, download with progress, and register cleanly', async (context) => {
    const ensured: string[] = [];
    const harness = flowOf(context, threeModels(), [{ pick: /^momonga-guard-small/ }], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: async (id, { onProgress }) => {
          ensured.push(id);
          onProgress?.({ phase: 'runtime', item: 'onnxruntime-node', downloadedBytes: 50_000_000, totalBytes: 115_391_311 });
          onProgress?.({ phase: 'model', item: 'onnx/model_int8.onnx', downloadedBytes: 100_000_000, totalBytes: 176_657_060 });
        },
        remove: async () => undefined,
      },
    });
    expect(await runClassifierFlow(harness.context)).toBe(true);
    expect(harness.picks()[0]?.rows).toEqual(ROWS);
    expect(ensured).toEqual(['momonga-guard-small']);
    expect(harness.phases).toContain('Downloading momonga-guard-small');
    expect(harness.phases).toContain('Downloading momonga-guard-small (runtime): 50 / 115 MB');
    expect(harness.phases).toContain('Downloading momonga-guard-small: 100 / 177 MB');
    expect(writtenOf(harness).autoMode).toEqual({ classifier: 'momonga-guard/momonga-guard-small' });
    expect(writtenOf(harness).models.connections.at(-1)).toEqual({ adapter: 'local-guard', models: [{ id: 'momonga-guard-small' }] });

    const roleHarness = flowOf(context, threeModels(), [{ pick: /^Auto-mode classifier/ }, { pick: /^momonga-guard-base/ }], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: async (id) => {
          ensured.push(id);
        },
        remove: async () => undefined,
      },
    });
    await runRoleFlow(roleHarness.context);
    expect(roleHarness.picks()[1]?.rows).toEqual(ROWS);
    expect(ensured).toEqual(['momonga-guard-small', 'momonga-guard-base']);
    expect(writtenOf(roleHarness).autoMode).toEqual({ classifier: 'momonga-guard/momonga-guard-base' });
  });

  it('built-in MomongaMemoryGuard appears in Models for other roles -> Memory auto review and stays separated from classifier', async (context) => {
    const ensured: string[] = [];
    const roleHarness = flowOf(context, threeModels(), [{ pick: /^Memory auto review/ }, { pick: /^momonga-memory-guard-base/ }], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: async (id) => {
          ensured.push(id);
        },
        remove: async () => undefined,
      },
    });
    await runRoleFlow(roleHarness.context);
    expect(roleHarness.picks()[1]?.rows).toEqual([
      'ollama/gemma-3-4b',
      'ollama/qwen3.8:27b',
      'lmstudio/gemma-3-4b',
      'momonga-memory-guard-small  ↓ 178 MB',
      'momonga-memory-guard-base  ↓ 346 MB',
    ]);
    expect(ensured).toEqual(['momonga-memory-guard-base']);
    expect(roleHarness.written()['memory']).toEqual({ autoReviewModel: 'momonga-guard/momonga-memory-guard-base' });
    expect(roleHarness.picks()[2]?.rows.at(-1)).toBe('Memory auto review  ·  momonga-memory-guard-base');

    const withMemoryGuard = {
      ...threeModels(),
      models: {
        connections: [...threeModels().models.connections, { adapter: 'local-guard', models: [{ id: 'momonga-memory-guard-small' }] }],
      },
    };
    const classifierCheck = flowOf(context, withMemoryGuard, [{ leave: true }]);
    await runClassifierFlow(classifierCheck.context);
    expect(classifierCheck.picks()[0]?.rows).not.toContain('momonga-memory-guard-small');

    const withPermissionGuard = {
      ...threeModels(),
      models: {
        connections: [...threeModels().models.connections, { adapter: 'local-guard', models: [{ id: 'momonga-guard-small' }] }],
      },
    };
    const memoryCheck = flowOf(context, withPermissionGuard, [{ pick: /^Memory auto review/ }, { leave: true }]);
    await runRoleFlow(memoryCheck.context);
    expect(memoryCheck.picks()[1]?.rows).not.toContain('momonga-guard-small');
  });

  it('Esc during built-in MomongaGuard download cancels without editing settings, and download failure reports without editing settings', async (context) => {
    const cancelled = flowOf(context, threeModels(), [{ pick: /^momonga-guard-small/ }], {
      cancelPhase: 'Downloading momonga-guard-small',
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: (_id, { signal }) => untilAborted(signal),
        remove: async () => undefined,
      },
    });
    const beforeCancel = cancelled.bytes();
    expect(await runClassifierFlow(cancelled.context)).toBe(false);
    expect(cancelled.bytes()).toBe(beforeCancel);

    const failed = flowOf(context, threeModels(), [{ pick: /^momonga-guard-small/ }], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: async () => {
          throw new Error('network error');
        },
        remove: async () => undefined,
      },
    });
    const beforeFail = failed.bytes();
    expect(await runClassifierFlow(failed.context)).toBe(false);
    expect(failed.bytes()).toBe(beforeFail);
    expect(failed.infos).toEqual(['network error']);
  });

  it('omits duplicate built-in rows when configured, hides ↓ when already cached ready, and omits built-ins on unsupported platforms', async (context) => {
    const withSmallConfigured = {
      ...threeModels(),
      models: {
        connections: [
          ...threeModels().models.connections,
          { adapter: 'local-guard', models: [{ id: 'momonga-guard-small' }] },
        ],
      },
    };
    const configured = flowOf(context, withSmallConfigured, [{ leave: true }], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'ready',
        ensure: async () => undefined,
        remove: async () => undefined,
      },
    });
    expect(await runClassifierFlow(configured.context)).toBe(false);
    expect(configured.picks()[0]?.rows).toEqual([
      'ollama/gemma-3-4b',
      'ollama/qwen3.8:27b',
      'lmstudio/gemma-3-4b',
      'momonga-guard-small',
      'momonga-guard-base',
      SESSION_ROW,
    ]);

    const unsupported = flowOf(context, threeModels(), [{ leave: true }], {
      localGuard: {
        arch: 'ia32',
        inspect: async () => 'missing',
        ensure: async () => undefined,
        remove: async () => undefined,
      },
    });
    expect(await runClassifierFlow(unsupported.context)).toBe(false);
    expect(unsupported.picks()[0]?.rows).toEqual(['ollama/gemma-3-4b', 'ollama/qwen3.8:27b', 'lmstudio/gemma-3-4b', SESSION_ROW]);
  });

  it('Model settings Remove and Remove server clean up cached local-guard model files', async (context) => {
    const removed: string[] = [];
    const withGuard = {
      ...threeModels(),
      models: {
        connections: [
          ...threeModels().models.connections,
          { adapter: 'local-guard', models: [{ id: 'momonga-guard-small' }, { id: 'momonga-guard-base' }] },
        ],
      },
      autoMode: { classifier: 'momonga-guard/momonga-guard-small' },
    };

    const singleRemove = flowOf(context, withGuard, [{ pick: /^momonga-guard-small/ }, { pick: 'Remove' }, YES], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'ready',
        ensure: async () => undefined,
        remove: async (id) => {
          removed.push(id);
        },
      },
    });
    await runModelsHub(singleRemove.context);
    expect(removed).toEqual(['momonga-guard-small']);
    expect(writtenOf(singleRemove).autoMode).toBeUndefined();

    const serverRemoved: string[] = [];
    const serverRemove = flowOf(context, withGuard, [{ pick: /^momonga-guard$/ }, { pick: 'Remove server' }, YES], {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'ready',
        ensure: async () => undefined,
        remove: async (id) => {
          serverRemoved.push(id);
        },
      },
    });
    await runModelsHub(serverRemove.context);
    expect(serverRemoved).toEqual(['momonga-guard-small', 'momonga-guard-base']);
    expect(writtenOf(serverRemove).autoMode).toBeUndefined();
  });

  it('excludes local-guard permission models from Memory auto review and handles a renamed local-guard server without duplication', async (context) => {
    const renamed = {
      ...threeModels(),
      models: {
        connections: [
          ...threeModels().models.connections,
          { adapter: 'local-guard', provider: 'my-guard', models: [{ id: 'momonga-guard-small' }] },
        ],
      },
    };
    const guardOpts = {
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'ready' as const,
        ensure: async () => undefined,
        remove: async () => undefined,
      },
    };

    const memoryFlow = flowOf(context, renamed, [{ pick: /^Memory auto review/ }, { leave: true }], guardOpts);
    await runRoleFlow(memoryFlow.context);
    expect(memoryFlow.picks()[1]?.rows).toEqual([
      'ollama/gemma-3-4b',
      'ollama/qwen3.8:27b',
      'lmstudio/gemma-3-4b',
      'momonga-memory-guard-small',
      'momonga-memory-guard-base',
    ]);

    const renamedMemory = {
      ...threeModels(),
      models: {
        connections: [
          ...threeModels().models.connections,
          { adapter: 'local-guard', provider: 'my-guard', models: [{ id: 'momonga-memory-guard-small' }] },
        ],
      },
    };
    const pickBase = flowOf(context, renamedMemory, [{ pick: /^Memory auto review/ }, { pick: /^momonga-memory-guard-base/ }], guardOpts);
    await runRoleFlow(pickBase.context);
    expect(pickBase.picks()[1]?.rows).toEqual([
      'ollama/gemma-3-4b',
      'ollama/qwen3.8:27b',
      'lmstudio/gemma-3-4b',
      'momonga-memory-guard-small',
      'momonga-memory-guard-base',
    ]);
    expect(pickBase.written()['memory']).toEqual({ autoReviewModel: 'my-guard/momonga-memory-guard-base' });

    const classifierFlow = flowOf(context, renamed, [{ pick: /^momonga-guard-base/ }], guardOpts);
    expect(await runClassifierFlow(classifierFlow.context)).toBe(true);
    expect(classifierFlow.picks()[0]?.rows).toEqual([
      'ollama/gemma-3-4b',
      'ollama/qwen3.8:27b',
      'lmstudio/gemma-3-4b',
      'momonga-guard-small',
      'momonga-guard-base',
      SESSION_ROW,
    ]);
    expect(writtenOf(classifierFlow).autoMode).toEqual({ classifier: 'my-guard/momonga-guard-base' });
  });
});

describe('the row Auto review of the settings screen, section Memory', () => {
  const TITLE = 'Model for memory auto review';
  const ROWS = ['ollama/gemma-3-4b', 'ollama/qwen3.8:27b', 'lmstudio/gemma-3-4b'];
  const SESSION = 'ollama/gemma-3-4b:latest';

  type Seeds = {
    readonly project?: unknown;
    readonly local?: unknown;
    readonly model?: string;
    readonly planProfiles?: PlanProfiles;
    readonly localGuard?: NonNullable<Parameters<typeof begin>[1]>['options'] extends infer O
      ? O extends { localGuard?: infer G }
        ? G
        : never
      : never;
  };

  const onScreen = async (user: unknown, { project, local, model = SESSION, planProfiles, localGuard }: Seeds = {}): Promise<{ place: Place; driver: AtRealTiming }> => {
    const place = freshPlace();
    writeSettings(place.userFile, user);
    if (project !== undefined) writeSettings(place.projectFile, project);
    if (local !== undefined) writeSettings(localFileOf(place), local);
    const driver = await begin(place, { options: { ...(planProfiles === undefined ? {} : { planProfiles }), session: { model }, ...(localGuard === undefined ? {} : { localGuard }) } });
    await openSettings(driver);
    return { place, driver };
  };

  const selectRow = async (driver: AtRealTiming, label: string): Promise<string> => {
    await driver.step(label, (frame) => searchBoxOf(frame).startsWith(label));
    for (let step = 0; step < 12 && !isSelected(label)(driver.frameNow()); step += 1) await driver.step(KEYS.down, () => true);
    return driver.untilShown(isSelected(label));
  };

  const userMemory = (place: Place): unknown => (stored(place.userFile) as Record<string, unknown>)['memory'];

  const showedAny = (frames: readonly string[], text: string): boolean => frames.some((frame) => frame.includes(text));

  const noticeOf = (frame: string): string => {
    const lines = linesOf(frame);
    const box = lines.findIndex((line) => line.trimStart().startsWith('╭'));
    return lines.slice(1, box < 0 ? 2 : box).map((line) => line.trim()).filter((line) => line !== '').join(' ');
  };

  it.for([
    ['only the switch is written', { memory: { autoReviewModel: 'ollama/qwen3.8:27b' } }],
    ['the model of the session is written too', {}],
  ] as const)('saves Auto review the way an ordinary toggle row saves when %s: no question, no Save to:, the row turns over and the notice line says the same', async ([, memory]) => {
    const saved = async (user: unknown, label: string): Promise<{ notice: string; frames: readonly string[] }> => {
      const { driver } = await onScreen(user);
      await selectRow(driver, label);
      const since = driver.mark();
      const turned = await driver.step(KEYS.enter, (frame) => rowValueOf(frame, label) === 'on');
      const notice = noticeOf(turned);
      driver.app.unmount();
      return { notice, frames: since() };
    };
    const ordinary = await saved({ ...threeModels(), memory: { repositoryFacts: false } }, 'Repository facts');
    const auto = await saved({ ...threeModels(), ...memory }, 'Auto review');
    expect(auto.notice).toBe(ordinary.notice);
    for (const frames of [ordinary.frames, auto.frames]) {
      expect(showedAny(frames, 'Save to:')).toBe(false);
      expect(showedAny(frames, TITLE)).toBe(false);
    }
  });

  it('lists the row Auto review under the heading Memory', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, threeModels());
    const snapshot = await readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home: place.home, projectDir: place.project, trusted: true, signal: new AbortController().signal });
    const items = listedItems(settingsEntries(snapshot, [], undefined), 'advanced', '');
    const memory = items.findIndex((item) => item.kind === 'heading' && item.label === 'Memory');
    const row = items.findIndex((item) => item.kind === 'row' && item.entry.label === 'Auto review');
    const nextHeading = items.findIndex((item, index) => index > memory && item.kind === 'heading');
    expect(memory).toBeGreaterThanOrEqual(0);
    expect(row).toBeGreaterThan(memory);
    expect(row).toBeLessThan(nextHeading);
  });

  it('turning it on with no model set writes the model of the session with the switch to the user settings, without a selection', async () => {
    const { place, driver } = await onScreen(threeModels());
    await selectRow(driver, 'Auto review');
    const since = driver.mark();
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'Auto review') === 'on');
    expect(userMemory(place)).toEqual({ autoReview: true, autoReviewModel: SESSION });
    expect(showedAny(since(), TITLE)).toBe(false);
    expect(showedAny(since(), 'Save to:')).toBe(false);
    driver.app.unmount();
  });

  it('turning it on with a model set keeps that model', async () => {
    const { place, driver } = await onScreen({ ...threeModels(), memory: { autoReview: false, autoReviewModel: 'ollama/qwen3.8:27b' } });
    await selectRow(driver, 'Auto review');
    const since = driver.mark();
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'Auto review') === 'on');
    expect(userMemory(place)).toEqual({ autoReview: true, autoReviewModel: 'ollama/qwen3.8:27b' });
    expect(showedAny(since(), TITLE)).toBe(false);
    driver.app.unmount();
  });

  it('turning it off keeps the model', async () => {
    const { place, driver } = await onScreen({ ...threeModels(), memory: { autoReview: true, autoReviewModel: 'ollama/qwen3.8:27b' } });
    await selectRow(driver, 'Auto review');
    const since = driver.mark();
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'Auto review') === 'off');
    expect(userMemory(place)).toEqual({ autoReview: false, autoReviewModel: 'ollama/qwen3.8:27b' });
    expect(showedAny(since(), TITLE)).toBe(false);
    driver.app.unmount();
  });

  it('turning it on with no model set while the session has no model opens the selection including MomongaMemoryGuard, and choosing a row writes the model and the switch', async () => {
    const ensured: string[] = [];
    const { place, driver } = await onScreen(threeModels(), {
      model: '',
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: async (id) => {
          ensured.push(id);
        },
        remove: async () => undefined,
      },
    });
    await selectRow(driver, 'Auto review');
    const selection = await driver.step(KEYS.enter, TITLE);
    expect(selection).toContain('momonga-memory-guard-small');
    expect(selection).toContain('↓ 178 MB');
    expect(selection).toContain('momonga-memory-guard-base');
    expect(selection).toContain('↓ 346 MB');
    const at = ROWS.map((row) => selection.split('\n').findIndex((line) => new RegExp(`\\d+\\. ${row.replaceAll('/', '\\/').replaceAll('.', '\\.')}\\b`).test(line)));
    expect(at.every((index) => index >= 0)).toBe(true);
    expect(at).toEqual([...at].toSorted((left, right) => left - right));
    await toRow(driver, 'lmstudio/gemma-3-4b');
    await driver.step(KEYS.enter, (frame) => !frame.includes(TITLE) && rowValueOf(frame, 'Auto review') === 'on');
    expect(userMemory(place)).toEqual({ autoReview: true, autoReviewModel: 'lmstudio/gemma-3-4b' });
    expect(ensured).toEqual([]);
    driver.app.unmount();

    const { place: guardPlace, driver: guardDriver } = await onScreen(threeModels(), {
      model: '',
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: async (id) => {
          ensured.push(id);
        },
        remove: async () => undefined,
      },
    });
    await selectRow(guardDriver, 'Auto review');
    await guardDriver.step(KEYS.enter, TITLE);
    await toRow(guardDriver, 'momonga-memory-guard-small');
    await guardDriver.step(KEYS.enter, (frame) => !frame.includes(TITLE) && rowValueOf(frame, 'Auto review') === 'on');
    expect(ensured).toEqual(['momonga-memory-guard-small']);
    expect(userMemory(guardPlace)).toEqual({ autoReview: true, autoReviewModel: 'momonga-guard/momonga-memory-guard-small' });
    guardDriver.app.unmount();
  });

  it('Escape on that selection changes nothing', async () => {
    const { place, driver } = await onScreen(threeModels(), { model: '' });
    const before = fs.readFileSync(place.userFile, 'utf8');
    await selectRow(driver, 'Auto review');
    await driver.step(KEYS.enter, TITLE);
    await driver.step(KEYS.escape, (frame) => !frame.includes(TITLE) && isSelected('Auto review')(frame));
    expect(rowValueOf(driver.frameNow(), 'Auto review')).toBe('off');
    expect(fs.readFileSync(place.userFile, 'utf8')).toBe(before);
    driver.app.unmount();
  });

  it('excludes conversation models from the Auto review model picker and does not pick a conversation session model (M3)', async (context) => {
    const mixed = {
      models: {
        connections: [
          ...threeModels().models.connections,
          { adapter: 'acp-agent', plan: { profile: 'antigravity' }, models: [{ id: 'gemini-4-neon' }] },
        ],
      },
    };
    const picker = flowOf(context, mixed, [{ pick: 'ollama/qwen3.8:27b' }], { planProfiles: SHIPPED_PLAN_PROFILES });
    const opened = await openEdit(picker.context);
    await runMemoryReviewModelFlow(picker.context, opened);
    expect(picker.picks()[0]?.rows.slice(0, 3)).toEqual(['ollama/gemma-3-4b', 'ollama/qwen3.8:27b', 'lmstudio/gemma-3-4b']);
    expect(picker.picks()[0]?.rows.some((row) => row.startsWith('momonga-memory-guard-small'))).toBe(true);
    expect(picker.picks()[0]?.rows.every((row) => !row.includes('antigravity') && !row.includes('gemini-4-neon'))).toBe(true);

    const { place, driver } = await onScreen(mixed, { model: 'antigravity/gemini-4-neon', planProfiles: SHIPPED_PLAN_PROFILES });
    await selectRow(driver, 'Auto review');
    const selection = await driver.step(KEYS.enter, TITLE);
    expect(selection).not.toContain('antigravity/gemini-4-neon');
    await toRow(driver, 'ollama/qwen3.8:27b');
    await driver.step(KEYS.enter, (frame) => !frame.includes(TITLE) && rowValueOf(frame, 'Auto review') === 'on');
    expect(userMemory(place)).toEqual({ autoReview: true, autoReviewModel: 'ollama/qwen3.8:27b' });
    driver.app.unmount();
  });

  const entryOf = async (place: Place, label: string): Promise<{ value: string; source: string }> => {
    const snapshot = await readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home: place.home, projectDir: place.project, trusted: true, signal: new AbortController().signal });
    const entry = settingsEntries(snapshot, [], undefined).find((candidate) => candidate.label === label);
    if (entry === undefined || entry.target.kind !== 'setting') throw new Error(`no setting row ${label}`);
    return { value: entry.value, source: currentOf(snapshot, entry.target.leaf.path).source };
  };

  const seeded = (user: unknown, files: { project?: unknown; local?: unknown }): Place => {
    const place = freshPlace();
    writeSettings(place.userFile, user);
    if (files.project !== undefined) writeSettings(place.projectFile, files.project);
    if (files.local !== undefined) writeSettings(localFileOf(place), files.local);
    return place;
  };

  const SETS_IT_IN = /sets it in/;

  it('shows the state in force, off from the default, when only the project settings turn it on', async () => {
    expect(await entryOf(seeded(threeModels(), { project: { memory: { autoReview: true } } }), 'Auto review')).toEqual({ value: 'off', source: 'default' });
  });

  it('Enter turns on the state in force in the user settings when only the project settings turn it on, leaving the project file alone', async () => {
    const { place, driver } = await onScreen(threeModels(), { project: { memory: { autoReview: true } } });
    const projectBefore = fs.readFileSync(place.projectFile, 'utf8');
    expect(rowValueOf(await selectRow(driver, 'Auto review'), 'Auto review')).toBe('off');
    const since = driver.mark();
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'Auto review') === 'on');
    expect(userMemory(place)).toEqual({ autoReview: true, autoReviewModel: SESSION });
    expect(fs.readFileSync(place.projectFile, 'utf8')).toBe(projectBefore);
    expect(showedAny(since(), 'Save to:')).toBe(false);
    expect(await entryOf(place, 'Auto review')).toEqual({ value: 'on', source: 'user' });
    driver.app.unmount();
  });

  it('shows on from the user settings over a project false, and Enter writes off to the user settings', async () => {
    const user = { ...threeModels(), memory: { autoReview: true, autoReviewModel: 'ollama/qwen3.8:27b' } };
    const project = { memory: { autoReview: false } };
    expect(await entryOf(seeded(user, { project }), 'Auto review')).toEqual({ value: 'on', source: 'user' });
    const { place, driver } = await onScreen(user, { project });
    expect(rowValueOf(await selectRow(driver, 'Auto review'), 'Auto review')).toBe('on');
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'Auto review') === 'off');
    expect(userMemory(place)).toEqual({ autoReview: false, autoReviewModel: 'ollama/qwen3.8:27b' });
    driver.app.unmount();
  });

  it('shows the state in force, off from the default, when only the local settings turn it on', async () => {
    expect(await entryOf(seeded(threeModels(), { local: { memory: { autoReview: true } } }), 'Auto review')).toEqual({ value: 'off', source: 'default' });
  });

  it('the row ripgrep program shows the value in force, the default, when only the project settings set it', async () => {
    expect(await entryOf(seeded(threeModels(), { project: { tools: { ripgrep: '/opt/fake/project-rg' } } }), 'ripgrep program')).toEqual({ value: 'bundled', source: 'default' });
  });

  it('a path typed on the row ripgrep program goes to the user settings without Save to: when only the project settings set it, no sentence says the project sets it, and the row shows the typed path from the user settings', async () => {
    const { place, driver } = await onScreen(threeModels(), { project: { tools: { ripgrep: '/opt/fake/project-rg' } } });
    const projectBefore = fs.readFileSync(place.projectFile, 'utf8');
    await selectRow(driver, 'ripgrep program');
    const since = driver.mark();
    await driver.step(KEYS.enter, '> bundled');
    await driver.step(`${KEYS.ctrlA}${KEYS.ctrlK}/opt/fake/user-rg`, '> /opt/fake/user-rg');
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'ripgrep program') === '/opt/fake/user-rg ›');
    expect(showedAny(since(), 'Save to:')).toBe(false);
    expect(since().some((frame) => SETS_IT_IN.test(frame))).toBe(false);
    expect((stored(place.userFile) as Record<string, unknown>)['tools']).toEqual({ ripgrep: '/opt/fake/user-rg' });
    expect(fs.readFileSync(place.projectFile, 'utf8')).toBe(projectBefore);
    expect(await entryOf(place, 'ripgrep program')).toEqual({ value: '/opt/fake/user-rg', source: 'user' });
    driver.app.unmount();
  });

  it('the row Mouse shows the default when only the project settings turn it off', async () => {
    expect(await entryOf(seeded(threeModels(), { project: { tui: { mouse: false } } }), 'Mouse')).toEqual({ value: 'on', source: 'default' });
  });

  it('the row Repository facts, honoured in the project settings, still shows the project value with the note of the project file', async () => {
    expect(await entryOf(seeded(threeModels(), { project: { memory: { repositoryFacts: false } } }), 'Repository facts')).toEqual({ value: 'off (project file)', source: 'project' });
  });

  const userTurn = async (label: string, project: unknown, act: (driver: AtRealTiming) => Promise<void>, from: string, to: string): Promise<{ place: Place; frames: readonly string[]; projectBefore: string; projectAfter: string }> => {
    const { place, driver } = await onScreen(threeModels(), { project });
    const projectBefore = fs.readFileSync(place.projectFile, 'utf8');
    expect(rowValueOf(await selectRow(driver, label), label)).toBe(from);
    const since = driver.mark();
    await act(driver);
    await driver.untilShown((frame) => rowValueOf(frame, label) === to);
    const frames = since();
    driver.app.unmount();
    return { place, frames, projectBefore, projectAfter: fs.readFileSync(place.projectFile, 'utf8') };
  };

  const pressEnter = async (driver: AtRealTiming): Promise<void> => {
    driver.app.stdin.write(KEYS.enter);
  };

  it.for([
    ['Mouse', { mouse: false }, { mouse: false }],
    ['Copy on select', { copyOnSelect: false }, { copyOnSelect: false }],
  ] as const)('Enter on the row %s turns over the value in force into the user settings when only the project settings set it', async ([row, project, written]) => {
    const turned = await userTurn(row, { tui: project }, pressEnter, 'on', 'off');
    expect(showedAny(turned.frames, 'Save to:')).toBe(false);
    expect((stored(turned.place.userFile) as Record<string, unknown>)['tui']).toEqual(written);
    expect(turned.frames.some((frame) => SETS_IT_IN.test(frame))).toBe(false);
    expect(turned.projectAfter).toBe(turned.projectBefore);
  });

  it('the row Screen mode at start shows the default and the next mode goes to the user settings when only the project settings set it', async () => {
    const turned = await userTurn('Screen mode at start', { tui: { screen: 'scrollback' } }, pressEnter, 'fullscreen', 'scrollback');
    expect(showedAny(turned.frames, 'Save to:')).toBe(false);
    expect((stored(turned.place.userFile) as Record<string, unknown>)['tui']).toEqual({ screen: 'scrollback' });
    expect(turned.frames.some((frame) => SETS_IT_IN.test(frame))).toBe(false);
    expect(turned.projectAfter).toBe(turned.projectBefore);
  });

  it.for([
    ['Sandbox', { sandbox: 'bubblewrap' }, 'seatbelt', 'none', async (driver: AtRealTiming) => {
      await driver.step(KEYS.enter, 'Run commands without a sandbox?');
      await driver.step(KEYS.down, (frame) => /› (2\. )?Yes/.test(frame));
      driver.app.stdin.write(KEYS.enter);
    }, (written: Record<string, unknown>) => written['sandbox'], 'none'],
    ['Automatic updates', { autoUpdates: false }, 'on', 'off', pressEnter, (written: Record<string, unknown>) => written['autoUpdates'], false],
    ['Retention of every store (days)', { retention: { days: 30 } }, 'not set ›', '45 ›', async (driver: AtRealTiming) => {
      await driver.step(KEYS.enter, 'enter to confirm');
      await driver.step(`${KEYS.ctrlA}${KEYS.ctrlK}45`, '> 45');
      driver.app.stdin.write(KEYS.enter);
    }, (written: Record<string, unknown>) => (written['retention'] as Record<string, unknown> | undefined)?.['days'], 45],
  ] as const)('a change on the user-only row %s while only the project settings set it goes to the user settings without Save to:', async ([row, project, from, to, act, writtenOf, written]) => {
    const turned = await userTurn(row, project, act, from, to);
    expect(showedAny(turned.frames, 'Save to:')).toBe(false);
    expect(writtenOf(stored(turned.place.userFile) as Record<string, unknown>)).toBe(written);
    expect(turned.projectAfter).toBe(turned.projectBefore);
    expect(turned.frames.some((frame) => SETS_IT_IN.test(frame))).toBe(false);
    expect((await entryOf(turned.place, row)).source).toBe('user');
  });

  it('Enter on Auto review while only the local settings turn it on turns it on in the user settings and leaves the local file alone', async () => {
    const { place, driver } = await onScreen(threeModels(), { local: { memory: { autoReview: true } } });
    const localBefore = fs.readFileSync(localFileOf(place), 'utf8');
    await selectRow(driver, 'Auto review');
    await driver.step(KEYS.enter, (frame) => rowValueOf(frame, 'Auto review') === 'on');
    expect(userMemory(place)).toEqual({ autoReview: true, autoReviewModel: SESSION });
    expect(fs.readFileSync(localFileOf(place), 'utf8')).toBe(localBefore);
    driver.app.unmount();
  });
});

describe('every row of the settings screen shows the value the loader has in force when a trusted project file sets it', () => {
  const SKIPPED: Readonly<Record<string, string>> = {
    'models.dialects': 'no candidate',
    'issues.watch': 'no candidate',
    'telemetry.otlp.headers': "<home>/.momonga/settings.json: invalid settings at /telemetry/otlp: must have required property 'endpoint'",
  };
  const TEXTS = ['http://127.0.0.1:9', '/opt/fake/value', 'value'];
  const FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
    env: [{ [PROJECT_ENV_NAMES[0] ?? '']: 'value' }],
    pricing: [[{ provider: 'ollama', model: 'value', effectiveFrom: '2026-01-01', currency: 'USD', inputPerMTok: 1, outputPerMTok: 2 }]],
    forges: [[{ id: 'hub', descriptor: 'github', hosts: ['github.com'], apiBaseUrl: 'https://api.github.com', credential: { env: 'GITHUB_TOKEN' } }]],
    mandates: [{ triage: { ask: ['Bash'], steps: 20 } }],
    projectChecks: [{ '/opt/fake/project': { commands: ['npm test'] } }],
    projectApprovals: [{ '/opt/fake/project': { hooks: [] } }],
    skillPolicies: [{ deploy: { network: 'deny' } }],
    tracePolicies: [[{ kind: 'forbid_flow', from: 'secret', to: 'network' }]],
    'operations.approval': [{ PullRequestMerge: 'always' }],
  };

  const valueAt = (document: unknown, keys: readonly string[]): unknown => keys.reduce<unknown>((current, key) => (current !== null && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined), document);

  const nested = (keys: readonly string[], value: unknown): unknown => keys.toReversed().reduce<unknown>((inner, key) => ({ [key]: inner }), value);

  const numbersOf = (schema: Readonly<Record<string, unknown>>, standing: unknown): number[] => {
    const minimum = typeof schema['minimum'] === 'number' ? schema['minimum'] : undefined;
    const maximum = typeof schema['maximum'] === 'number' ? schema['maximum'] : undefined;
    const base = typeof standing === 'number' ? standing : 0;
    return [base + 1, base - 1, minimum, maximum, 1, 2, 1000].filter((value): value is number => value !== undefined && (minimum === undefined || value >= minimum) && (maximum === undefined || value <= maximum) && (schema['type'] !== 'integer' || Number.isInteger(value)));
  };

  const candidatesOf = (leaf: SettingLeaf, standing: unknown): unknown[] => {
    const items = (leaf.schema['items'] ?? {}) as Record<string, unknown>;
    const all: Record<SettingLeaf['kind'], () => unknown[]> = {
      toggle: () => [standing !== true],
      choice: () => [...(leaf.schema['enum'] as unknown[])],
      number: () => numbersOf(leaf.schema, standing),
      text: () => TEXTS,
      list: () => TEXTS.map((text) => [text]),
      choices: () => ((items['enum'] ?? []) as unknown[]).map((member) => [member]),
      map: () => [{ VALUE: 'value' }, { 'X-Value': 'value' }, { 'x-value': 'value' }],
      structured: () => [],
    };
    return [...(FIXTURES[leaf.key] ?? all[leaf.kind]())].filter((candidate) => JSON.stringify(candidate) !== JSON.stringify(standing));
  };

  const signal = (): AbortSignal => new AbortController().signal;

  const refusalOf = async (leaf: SettingLeaf, value: unknown): Promise<string | undefined> => {
    const home = createTempDir();
    try {
      const place = { home, projectDir: home };
      await editSettings(place, 'user', { kind: 'set', path: leaf.path, value }, { planProfiles: PLAN_PROFILES, env: process.env, trusted: true, lock: testKernelLock(), signal: signal() });
      return undefined;
    } catch (error) {
      return (error instanceof Error ? error.message : String(error)).replaceAll(home, '<home>');
    } finally {
      removeTempDir(home);
    }
  };

  type Checked = { key: string; label: string; expected: string; received: string };

  const rowOf = async (home: string, project: string, label: string): Promise<string | undefined> => {
    const snapshot = await readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, trusted: true, signal: signal() });
    return settingsEntries(snapshot, [], undefined).find((entry) => entry.label === label)?.value;
  };

  const checked = async (leaf: SettingLeaf, label: string): Promise<Checked | { skipped: string }> => {
    const root = createTempDir();
    try {
      const home = path.join(root, 'home');
      const project = path.join(root, 'project');
      fs.mkdirSync(home);
      fs.mkdirSync(project);
      const before = await readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, trusted: true, signal: signal() });
      const untouched = await rowOf(home, project, label);
      let chosen: { value: unknown } | undefined;
      const inForce = valueAt((await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, cli: {}, trust: { isTrusted: () => true }, signal: signal() })).settings, leaf.path);
      let refusal = 'no candidate';
      for (const candidate of candidatesOf(leaf, valueAt(before.defaults, leaf.path)).filter((value) => JSON.stringify(value) !== JSON.stringify(inForce))) {
        const refused = await refusalOf(leaf, candidate);
        if (refused === undefined) {
          chosen = { value: candidate };
          break;
        }
        refusal = refused;
      }
      if (chosen === undefined) return { skipped: refusal };
      fs.mkdirSync(path.join(project, '.momonga'));
      fs.writeFileSync(path.join(project, '.momonga', 'settings.json'), `${JSON.stringify(nested(leaf.path, chosen.value), null, 2)}\n`);
      const loaded = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, cli: {}, trust: { isTrusted: () => true }, signal: signal() });
      const honoured = JSON.stringify(valueAt(loaded.settings, leaf.path)) === JSON.stringify(chosen.value);
      const received = (await rowOf(home, project, label)) ?? '';
      const expected = honoured ? `${shownValue(chosen.value)} (project file)` : (untouched ?? 'no row');
      return { key: leaf.key, label, expected, received };
    } finally {
      removeTempDir(root);
    }
  };

  it.for([['auto', false], ['bypassPermissions', false], ['acceptEdits', true]] as const)('the start mode that /permissions shows is the one the loader has in force when the project file sets %s', async ([mode, honoured]) => {
    const root = createTempDir();
    try {
      const home = path.join(root, 'home');
      const project = path.join(root, 'project');
      fs.mkdirSync(home);
      fs.mkdirSync(path.join(project, '.momonga'), { recursive: true });
      fs.writeFileSync(path.join(project, '.momonga', 'settings.json'), `${JSON.stringify({ permissions: { defaultMode: mode } }, null, 2)}\n`);
      const loaded = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, cli: {}, trust: { isTrusted: () => true }, signal: signal() });
      const snapshot = await readSettingsSnapshot({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, trusted: true, signal: signal() });
      expect(loaded.settings.permissions.defaultMode === mode).toBe(honoured);
      expect(currentOf(snapshot, ['permissions', 'defaultMode'])).toEqual(honoured ? { value: mode, source: 'project' } : { value: loaded.settings.permissions.defaultMode, source: 'default' });
    } finally {
      removeTempDir(root);
    }
  });

  const ROWS = settingLeaves().flatMap((leaf) => (SETTING_ROWS[leaf.key] === undefined ? [] : [{ leaf, label: SETTING_ROWS[leaf.key]?.label ?? '' }]));

  it('lists every row of the settings screen', () => {
    expect(ROWS.length).toBeGreaterThan(50);
  });

  it.for(ROWS.map(({ leaf, label }) => [leaf.key, leaf, label] as const))('the row of %s shows what the loader has in force when only a trusted project file sets it', { timeout: 120_000 }, async ([key, leaf, label]) => {
    const result = await checked(leaf, label);
    if ('skipped' in result) expect({ key, refusal: result.skipped }).toEqual({ key, refusal: SKIPPED[key] });
    else {
      expect(SKIPPED[key]).toBeUndefined();
      expect(result.received).toBe(result.expected);
    }
  });

  it('the row Environment variables shows the value in force when the project file sets a name off the project allowlist', async () => {
    const root = createTempDir();
    try {
      const home = path.join(root, 'home');
      const project = path.join(root, 'project');
      fs.mkdirSync(home);
      fs.mkdirSync(path.join(project, '.momonga'), { recursive: true });
      const untouched = await rowOf(home, project, 'Environment variables');
      fs.writeFileSync(path.join(project, '.momonga', 'settings.json'), `${JSON.stringify({ env: { VALUE: 'value' } }, null, 2)}\n`);
      const loaded = await loadSettings({ planProfiles: PLAN_PROFILES, env: process.env, home, projectDir: project, cli: {}, trust: { isTrusted: () => true }, signal: signal() });
      expect(loaded.settings.env['VALUE']).toBeUndefined();
      expect(await rowOf(home, project, 'Environment variables')).toBe(untouched);
    } finally {
      removeTempDir(root);
    }
  });
});
