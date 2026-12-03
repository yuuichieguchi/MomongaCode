import { describe, expect, it } from 'vitest';
import {
  ADAPTERS,
  LOCAL_GUARD_CATALOG,
  LOCAL_GUARD_PROVIDER,
  SETTINGS_SCHEMA,
  autoFitKeyOf,
  classifierCodeDigestOf,
  classifierIdentityOf,
  localGuardPlatformOf,
  planModelsEdit,
  resolveModels,
  serverRegistryOf,
} from '../src/index.ts';
import type { ModelConnection, ModelsSettings } from '../src/index.ts';
import { defineProductSchema } from '@momonga/foundation';
import { SERVER_KINDS } from '@momonga/protocol';

const validateSettings = defineProductSchema<Record<string, unknown>>('test/local-guard-settings', SETTINGS_SCHEMA);

const textConnection = (): ModelConnection => ({
  adapter: 'open-responses',
  provider: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKeyEnv: 'OPENAI_API_KEY',
  models: [{ id: 'gpt-5', capabilities: { contextWindow: 128_000, maxOutputTokens: 16_384 } }],
});

const localGuardConnection = (ids: readonly string[] = ['momonga-guard-small']): ModelConnection =>
  ({
    adapter: 'local-guard',
    models: ids.map((id) => ({ id })),
  }) as unknown as ModelConnection;

const resolve = (models: ModelsSettings, opts: { classifier?: string; memoryReviewModel?: string } = {}) =>
  resolveModels(models, {
    source: 'settings.json',
    warnings: [],
    servers: serverRegistryOf(undefined, 'settings.json'),
    ...opts,
  });

describe('local-guard adapter traits, schema & catalog', () => {
  it('registers local-guard as permission-only, address-none, non-listable, key-free', () => {
    const traits = ADAPTERS['local-guard'];
    expect(traits.outputKind).toBe('permission');
    expect(traits.address).toBe('none');
    expect(traits.serverListable).toBe(false);
    expect(traits.credentials).toBe('none');
    expect(traits.probe).toBe('none');
  });

  it('lists small before base in catalog with pinned sha256 hashes', () => {
    expect(LOCAL_GUARD_CATALOG.map((entry) => entry.id)).toEqual(['momonga-guard-small', 'momonga-guard-base']);
    for (const entry of LOCAL_GUARD_CATALOG) {
      expect(entry.maxLength).toBe(1024);
      expect(entry.onnxSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.files).toHaveLength(4);
      expect(entry.totalBytes).toBe(entry.files.reduce((sum, file) => sum + file.size, 0));
    }
  });

  it('maps supported platforms and rejects unsupported platforms cleanly', () => {
    expect(localGuardPlatformOf('darwin', 'arm64')?.napiDir).toBe('darwin/arm64');
    expect(localGuardPlatformOf('linux', 'x64')?.napiDir).toBe('linux/x64');
    expect(localGuardPlatformOf('linux', 'arm64')?.napiDir).toBe('linux/arm64');
    expect(localGuardPlatformOf('win32', 'x64')?.napiDir).toBe('win32/x64');
    expect(localGuardPlatformOf('win32', 'arm64')?.napiDir).toBe('win32/arm64');
    expect(localGuardPlatformOf('darwin', 'x64')).toBeUndefined();
    expect(localGuardPlatformOf('freebsd', 'amd64')).toBeUndefined();
  });

  it('accepts minimal local-guard connection without baseUrl, key, or capabilities', () => {
    expect(validateSettings({ models: { connections: [localGuardConnection()] } }).valid).toBe(true);
  });

  it('rejects unknown local-guard catalog models during resolution', () => {
    expect(() => resolve({ connections: [localGuardConnection(['momonga-guard-unknown'])] })).toThrow('unknown local-guard model');
  });
});

describe('resolveModels & auto-fit with permission-only local-guard models', () => {
  const canonSmall = `${LOCAL_GUARD_PROVIDER}/momonga-guard-small`;

  it('defaults billing to local, contextWindow to 1024, outputKind to permission, and refuses non-classifier roles including memoryReview', () => {
    const resolved = resolve({ connections: [textConnection(), localGuardConnection()] }, { classifier: 'momonga-guard-small' });
    expect(resolved.start).toBe('openai/gpt-5');
    expect(resolved.classifier).toBe(canonSmall);
    expect(resolved.chains.get(canonSmall)).toEqual([canonSmall]);
    const guard = resolved.models.get(canonSmall);
    expect(guard?.outputKind).toBe('permission');
    expect(guard?.billing).toBe('local');
    expect(guard?.capabilities?.contextWindow).toBe(1024);

    expect(() => resolve({ connections: [textConnection(), localGuardConnection()] }, { memoryReviewModel: 'momonga-guard-small' })).toThrow(
      'momonga-guard-small only judges approvals; it cannot be the model for memory auto review.',
    );
    expect(() => resolve({ connections: [textConnection(), localGuardConnection()], start: 'momonga-guard-small' })).toThrow(
      'momonga-guard-small only judges approvals; it cannot be the model for new sessions.',
    );
  });

  it('computes auto-fit identity from catalog onnxSha256 and hashes choiceQuestions for permission kind', () => {
    const resolved = resolve({ connections: [localGuardConnection()] }, { classifier: 'momonga-guard-small' });
    const guard = resolved.models.get(canonSmall)!;
    expect(classifierIdentityOf(guard, undefined)).toBe(`local-guard:momonga-guard-small:${LOCAL_GUARD_CATALOG[0]!.onnxSha256}`);

    const code = { instructions: 'text-inst', verdictSchema: { type: 'object' }, choiceQuestions: { verdict: { type: 'choice' } } };
    expect(classifierCodeDigestOf(code, 'permission')).toBe(classifierCodeDigestOf(code, 'choice'));
    const fit = autoFitKeyOf(resolved, canonSmall, code, new Map());
    expect(fit.kind).toBe('known');
  });

  it('plans addModel and removeModel on one grouped local-guard connection and refuses memoryReview assignment', () => {
    const settings = { models: { connections: [textConnection()] } };
    const added = planModelsEdit(
      settings,
      [{ kind: 'addModel', choice: { connection: { adapter: 'local-guard' }, model: { id: 'momonga-guard-small' } } }],
      { kinds: SERVER_KINDS },
    );
    expect('refused' in added).toBe(false);

    const memRefused = planModelsEdit(
      { models: { connections: [textConnection(), localGuardConnection()] } },
      [{ kind: 'setMemoryReviewModel', model: canonSmall }],
      { kinds: SERVER_KINDS },
    );
    expect('refused' in memRefused ? memRefused.refused.message : '').toContain('only judges approvals; it cannot be the model for memory auto review.');
  });
});
