import { describe, expect, it } from 'vitest';
import { ADAPTERS, takesKey, upstreamEndpointOf } from '@momonga/config';
import { DEFAULT_GEMINI_BASE_URL } from '@momonga/protocol';
import { loadModelsSection } from './load-models.ts';

const UNDECLARED_REASONING = 'capabilities.reasoning is not declared, so no thinking level is known and the model is sent none; declare { control: "reasoning_effort", lowest, efforts } with the levels this model accepts to choose one';

const CAPABILITIES = { contextWindow: 1_048_576, maxOutputTokens: 65_536 };

const geminiConnection = (connection: Record<string, unknown> = {}, capabilities: Record<string, unknown> = {}) => ({
  adapter: 'gemini',
  provider: 'gemini-work',
  apiKeyEnv: 'GEMINI_API_KEY',
  ...connection,
  models: [{ id: 'gemini-x', capabilities: { ...CAPABILITIES, ...capabilities } }],
});

const load = (connection: Record<string, unknown>) => loadModelsSection({ connections: [connection] });

const resolvedOf = async (connection: Record<string, unknown>) => {
  const loaded = await load(connection);
  const model = loaded.models.models.get('gemini-work/gemini-x');
  if (model === undefined) throw new Error('the gemini model is not resolved');
  return { model, warnings: loaded.warnings, file: loaded.file };
};

describe('the gemini adapter kind in the settings', () => {
  it('declares the traits of the design: a key, a written address, many models, no probe, never measured, not listed by server reading', () => {
    expect(ADAPTERS.gemini).toEqual({
      outputKind: 'text',
      credentials: 'key',
      address: 'written',
      models: 'many',
      toolCallingSetting: false,
      jsonOnlyForm: true,
      probeRecord: 'none',
      probe: 'none',
      measured: 'never',
      serverListable: false,
      wire: { stopSequences: false, parallelToolCalls: true },
      undeclaredReasoning: UNDECLARED_REASONING,
    });
    expect(takesKey('gemini')).toBe(true);
  });

  it('resolves a connection with a key from the environment, as a native tool caller', async () => {
    const { model } = await resolvedOf(geminiConnection({ baseUrl: 'https://gemini.example.com/v1beta' }));
    expect(model).toMatchObject({ adapter: 'gemini', model: 'gemini-x', toolCalling: 'native', apiKeyEnv: 'GEMINI_API_KEY', baseUrl: 'https://gemini.example.com/v1beta' });
  });

  it('sends a connection that names no address to the Gemini API base address', async () => {
    expect(DEFAULT_GEMINI_BASE_URL).toBe('https://generativelanguage.googleapis.com/v1beta');
    const { model } = await resolvedOf(geminiConnection());
    expect(upstreamEndpointOf(model as unknown as Parameters<typeof upstreamEndpointOf>[0])).toEqual({ kind: 'tcp', baseUrl: DEFAULT_GEMINI_BASE_URL });
  });

  it('accepts a key from the secret store', async () => {
    const { apiKeyEnv: _env, ...connection } = geminiConnection();
    const { model } = await resolvedOf({ ...connection, apiKeySecret: 'gemini-main' });
    expect(model).toMatchObject({ apiKeySecret: 'gemini-main' });
  });

  it('refuses a connection with no key', async () => {
    const { apiKeyEnv: _env, ...connection } = geminiConnection();
    await expect(load(connection)).rejects.toThrow(/apiKeyEnv or apiKeySecret|apiKeyEnv|apiKeySecret/);
  });

  it('refuses a connection with both keys', async () => {
    await expect(load(geminiConnection({ apiKeySecret: 'gemini-main' }))).rejects.toThrow(/apiKeyEnv|apiKeySecret/);
  });

  it('refuses a socket address, which the Gemini API has no use for', async () => {
    await expect(load(geminiConnection({ socketPath: '/tmp/gemini.sock' }))).rejects.toThrow(/socketPath/);
  });

  it('refuses x-goog-api-key as the idempotency key header, since the request already carries it', async () => {
    await expect(load(geminiConnection({ idempotencyKeyHeader: 'X-Goog-Api-Key' }))).rejects.toThrow(/idempotencyKeyHeader "X-Goog-Api-Key" is a header the request already carries/);
  });
});

describe('the reasoning of a gemini model is declared, never guessed', () => {
  it('puts the notice on the model, not among the settings warnings, when reasoning is not declared', async () => {
    const { model, warnings, file } = await resolvedOf(geminiConnection());
    expect(model['reasoningNotice']).toBe(`${file}: models.connections[0].models[0]: ${UNDECLARED_REASONING}`);
    expect(warnings.some((warning) => warning.includes('capabilities.reasoning is not declared'))).toBe(false);
  });

  it('accepts declared efforts among minimal, low, medium, high and xhigh, without a warning', async () => {
    const reasoning = { control: 'reasoning_effort', lowest: 'minimal', efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] };
    const { model, warnings } = await resolvedOf(geminiConnection({}, { reasoning }));
    expect((model as { capabilities: Record<string, unknown> }).capabilities['reasoning']).toEqual(reasoning);
    expect(model).not.toHaveProperty('reasoningNotice');
    expect(warnings.some((warning) => warning.includes('capabilities.reasoning is not declared'))).toBe(false);
  });

  it('accepts control none', async () => {
    const { model } = await resolvedOf(geminiConnection({}, { reasoning: { control: 'none' } }));
    expect((model as { capabilities: Record<string, unknown> }).capabilities['reasoning']).toEqual({ control: 'none' });
  });

  it.for([
    ['the effort none', { control: 'reasoning_effort', lowest: 'low', efforts: ['none', 'low'] }],
    ['the effort max', { control: 'reasoning_effort', lowest: 'low', efforts: ['low', 'max'] }],
    ['a lowest of none', { control: 'reasoning_effort', lowest: 'none', efforts: ['low'] }],
    ['no efforts', { control: 'reasoning_effort', lowest: 'low' }],
    ['a thinking form', { control: 'thinking', form: 'adaptive', efforts: ['low'] }],
  ] as const)('refuses %s', async ([, reasoning]) => {
    await expect(load(geminiConnection({}, { reasoning }))).rejects.toThrow(/reasoning/);
  });
});
