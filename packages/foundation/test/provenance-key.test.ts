import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CREDENTIAL_KEY_MARKER_FILE,
  computeChainMac,
  createProvenanceKeyProvider,
  createUnsealedProvenanceKeyProvider,
  verifyChainMac,
} from '@momonga/foundation';
import {
  POEM_LEDGER_HKDF_INFO,
  TMA_NM_AUTHORITY_HKDF_INFO,
  createStaticProvenanceKeyProvider,
  deriveDomainKey,
} from '../src/provenance-key.ts';
import { testKernelLock } from '@momonga/testkit';
import { createFakeKeyStore } from './support/credential-key-fakes.ts';
import { makeTemporaryDirectory as makeDir } from './support/temporary-directory.ts';

const SIGNAL = new AbortController().signal;
const SAMPLE_ROOT_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

describe('provenance key provider and HMAC chain (PoEM + TMA-NM)', () => {
  it('derives distinct 32-byte HKDF keys per domain info', () => {
    const ledgerKey = deriveDomainKey(SAMPLE_ROOT_HEX, POEM_LEDGER_HKDF_INFO);
    const memoryKey = deriveDomainKey(SAMPLE_ROOT_HEX, TMA_NM_AUTHORITY_HKDF_INFO);
    expect(ledgerKey).toHaveLength(32);
    expect(memoryKey).toHaveLength(32);
    expect(ledgerKey.equals(memoryKey)).toBe(false);
    expect(deriveDomainKey(SAMPLE_ROOT_HEX, POEM_LEDGER_HKDF_INFO).equals(ledgerKey)).toBe(true);
  });

  it('chains HMACs and detects payload modification, reordering, and truncation', () => {
    const key = deriveDomainKey(SAMPLE_ROOT_HEX, POEM_LEDGER_HKDF_INFO);
    const mac1 = computeChainMac(key, null, '{"seq":1,"cmd":"npm test"}');
    const mac2 = computeChainMac(key, mac1, '{"seq":2,"cmd":"npm run typecheck"}');

    expect(verifyChainMac(key, null, '{"seq":1,"cmd":"npm test"}', mac1)).toBe(true);
    expect(verifyChainMac(key, mac1, '{"seq":2,"cmd":"npm run typecheck"}', mac2)).toBe(true);

    // Payload modification
    expect(verifyChainMac(key, mac1, '{"seq":2,"cmd":"true"}', mac2)).toBe(false);
    // Reordering / wrong prevMac
    expect(verifyChainMac(key, null, '{"seq":2,"cmd":"npm run typecheck"}', mac2)).toBe(false);
    // Domain separation: memory key must not verify ledger MAC
    const memoryKey = deriveDomainKey(SAMPLE_ROOT_HEX, TMA_NM_AUTHORITY_HKDF_INFO);
    expect(verifyChainMac(memoryKey, null, '{"seq":1,"cmd":"npm test"}', mac1)).toBe(false);
  });

  it('returns unsealed without writing a plaintext key when secretStore is none', async () => {
    const stateDirectory = path.join(makeDir(), 'state');
    const provider = createProvenanceKeyProvider({
      stateDirectory,
      secretStore: { kind: 'none', reason: 'no OS secret store in CI' },
      lock: testKernelLock(),
    });
    const status = await provider.resolve(SIGNAL);
    expect(status).toEqual({ kind: 'unsealed', reason: 'no OS secret store in CI' });
    expect(fs.existsSync(path.join(stateDirectory, CREDENTIAL_KEY_MARKER_FILE))).toBe(false);
    expect(await provider.resolveForKeyId('credential-key-deadbeefdeadbeef', SIGNAL)).toEqual({
      kind: 'key_missing',
      keyId: 'credential-key-deadbeefdeadbeef',
      reason: 'no OS secret store in CI',
    });
  });

  it('creates an OS-backed key on first resolve, caches it, and detects key_missing when deleted', async () => {
    const stateDirectory = path.join(makeDir(), 'state');
    const fakeStore = createFakeKeyStore();
    const provider = createProvenanceKeyProvider({
      stateDirectory,
      secretStore: { kind: 'available', store: fakeStore },
      lock: testKernelLock(),
    });
    const first = await provider.resolve(SIGNAL);
    expect(first.kind).toBe('ready');
    if (first.kind !== 'ready') throw new Error('expected ready');
    expect(fakeStore.writes).toEqual([first.keyId]);

    // A second provider instance reads the existing marker and derives the identical keys
    const secondProvider = createProvenanceKeyProvider({
      stateDirectory,
      secretStore: { kind: 'available', store: fakeStore },
      lock: testKernelLock(),
    });
    const second = await secondProvider.resolveForKeyId(first.keyId, SIGNAL);
    expect(second.kind).toBe('ready');
    if (second.kind !== 'ready') throw new Error('expected ready');
    expect(second.ledgerKey.equals(first.ledgerKey)).toBe(true);
    expect(second.memoryKey.equals(first.memoryKey)).toBe(true);

    // If the OS item is deleted, a fresh provider reports key_missing instead of silently recreating
    fakeStore.items.delete(first.keyId);
    const afterDelete = await createProvenanceKeyProvider({
      stateDirectory,
      secretStore: { kind: 'available', store: fakeStore },
      lock: testKernelLock(),
    }).resolve(SIGNAL);
    expect(afterDelete.kind).toBe('key_missing');
    if (afterDelete.kind === 'key_missing') expect(afterDelete.keyId).toBe(first.keyId);
  });

  it('answers resolveForKeyId from its cache without reading the secret store again, and never caches a missing key', async () => {
    const stateDirectory = path.join(makeDir(), 'state');
    const fakeStore = createFakeKeyStore();
    const provider = createProvenanceKeyProvider({
      stateDirectory,
      secretStore: { kind: 'available', store: fakeStore },
      lock: testKernelLock(),
    });
    const resolved = await provider.resolve(SIGNAL);
    if (resolved.kind !== 'ready') throw new Error('expected ready');
    const readsAfterResolve = fakeStore.reads.length;
    expect(await provider.resolveForKeyId(resolved.keyId, SIGNAL)).toBe(resolved);
    expect(fakeStore.reads).toHaveLength(readsAfterResolve);

    const other = createProvenanceKeyProvider({
      stateDirectory,
      secretStore: { kind: 'available', store: fakeStore },
      lock: testKernelLock(),
    });
    const first = await other.resolveForKeyId(resolved.keyId, SIGNAL);
    expect(first.kind).toBe('ready');
    const readsAfterFirst = fakeStore.reads.length;
    expect(await other.resolveForKeyId(resolved.keyId, SIGNAL)).toBe(first);
    expect(fakeStore.reads).toHaveLength(readsAfterFirst);

    const absent = 'credential-key-0000000000000000';
    expect((await other.resolveForKeyId(absent, SIGNAL)).kind).toBe('key_missing');
    fakeStore.items.set(absent, SAMPLE_ROOT_HEX);
    expect((await other.resolveForKeyId(absent, SIGNAL)).kind).toBe('ready');
  });

  it('provides static and unsealed test helpers', async () => {
    const staticProvider = createStaticProvenanceKeyProvider(SAMPLE_ROOT_HEX, 'k1');
    expect((await staticProvider.resolve()).kind).toBe('ready');
    expect((await staticProvider.resolveForKeyId('other')).kind).toBe('key_missing');

    const unsealed = createUnsealedProvenanceKeyProvider('disabled');
    expect(await unsealed.resolve()).toEqual({ kind: 'unsealed', reason: 'disabled' });
    expect(await unsealed.resolveForKeyId('k1')).toEqual({ kind: 'key_missing', keyId: 'k1', reason: 'disabled' });
  });
});
