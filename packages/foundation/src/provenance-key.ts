import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { writeFileAtomically } from './atomic-file.ts';
import {
  CREDENTIAL_KEY_CREATION_STEPS,
  CREDENTIAL_KEY_LOCK_NAME,
  CREDENTIAL_KEY_MARKER_FILE,
  CREDENTIAL_KEY_PREFIX,
} from './encrypted-credential-store.ts';
import type { CredentialSecretStore } from './encrypted-credential-store.ts';
import { systemFileLockPorts, withFileLock } from './file-lock.ts';
import type { FileLockPorts } from './file-lock.ts';
import { parseOutsideJson } from './json-depth.ts';
import { nodeFileSystem } from './node-file-system.ts';
import type { KernelLockMechanism } from './platform/kernel-lock.ts';
import type { Random } from './random.ts';
import { SecretStoreAbsentError } from './secret-store-failures.ts';
import { SecretNotFoundError } from './secret-store.ts';
import type { SecretStore } from './secret-store.ts';
import { systemRandom } from './system-random.ts';

export const POEM_LEDGER_HKDF_INFO = 'momonga/poem-ledger/v1';
export const TMA_NM_AUTHORITY_HKDF_INFO = 'momonga/tma-nm-authority/v1';

const KEY_BYTES = 32;
const KEY_NAME_BYTES = 8;
const FILE_MODE = 0o600;
const HEX_KEY_PATTERN = /^[0-9a-f]{64}$/i;
const KEY_NAME_PATTERN = new RegExp(`^${CREDENTIAL_KEY_PREFIX}[0-9a-f]{${KEY_NAME_BYTES * 2}}$`);

export type ProvenanceKeyStatus =
  | { kind: 'ready'; keyId: string; ledgerKey: Buffer; memoryKey: Buffer }
  | { kind: 'unsealed'; reason: string }
  | { kind: 'key_missing'; keyId: string; reason: string };

export type ProvenanceKeyProvider = {
  resolve(signal?: AbortSignal): Promise<ProvenanceKeyStatus>;
  resolveForKeyId(keyId: string, signal?: AbortSignal): Promise<ProvenanceKeyStatus>;
  peek(): ProvenanceKeyStatus | undefined;
  peekForKeyId(keyId: string): ProvenanceKeyStatus | undefined;
};

export type ProvenanceKeyProviderOptions = {
  stateDirectory: string;
  secretStore: CredentialSecretStore;
  lock: KernelLockMechanism;
  ports?: FileLockPorts;
  random?: Random;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const deriveDomainKey = (rootKeyHex: string, info: string): Buffer => {
  if (!HEX_KEY_PATTERN.test(rootKeyHex)) {
    throw new TypeError(`rootKeyHex must be ${KEY_BYTES} bytes of hex`);
  }
  const derived = hkdfSync('sha256', Buffer.from(rootKeyHex, 'hex'), Buffer.alloc(0), Buffer.from(info, 'utf8'), KEY_BYTES);
  return Buffer.from(derived);
};

export const computeChainMac = (key: Buffer, prevMac: string | null, canonicalPayload: string): string =>
  createHmac('sha256', key)
    .update(`${prevMac ?? 'genesis'}\0${canonicalPayload}`, 'utf8')
    .digest('hex');

export const verifyChainMac = (key: Buffer, prevMac: string | null, canonicalPayload: string, expectedHex: string): boolean => {
  if (!HEX_KEY_PATTERN.test(expectedHex)) return false;
  const actual = Buffer.from(computeChainMac(key, prevMac, canonicalPayload), 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
};

const readyOf = (keyId: string, rootKeyHex: string): ProvenanceKeyStatus => ({
  kind: 'ready',
  keyId,
  ledgerKey: deriveDomainKey(rootKeyHex, POEM_LEDGER_HKDF_INFO),
  memoryKey: deriveDomainKey(rootKeyHex, TMA_NM_AUTHORITY_HKDF_INFO),
});

export const createStaticProvenanceKeyProvider = (rootKeyHex: string, keyId = 'static-test-key'): ProvenanceKeyProvider => {
  const ready = readyOf(keyId, rootKeyHex);
  const forKeyId = (requestedKeyId: string): ProvenanceKeyStatus =>
    requestedKeyId === keyId
      ? ready
      : { kind: 'key_missing', keyId: requestedKeyId, reason: `key ${requestedKeyId} is not present in static provider` };
  return {
    resolve: async () => ready,
    resolveForKeyId: async (requestedKeyId) => forKeyId(requestedKeyId),
    peek: () => ready,
    peekForKeyId: forKeyId,
  };
};

export const createUnsealedProvenanceKeyProvider = (reason = 'no secret store is configured'): ProvenanceKeyProvider => ({
  resolve: async () => ({ kind: 'unsealed', reason }),
  resolveForKeyId: async (keyId) => ({ kind: 'key_missing', keyId, reason }),
  peek: () => ({ kind: 'unsealed', reason }),
  peekForKeyId: (keyId) => ({ kind: 'key_missing', keyId, reason }),
});

const keyNameOfMarker = (text: string, markerFile: string): string => {
  const parsed: unknown = parseOutsideJson(text);
  const name = isRecord(parsed) ? parsed['name'] : undefined;
  if (typeof name !== 'string' || !KEY_NAME_PATTERN.test(name)) {
    throw new Error(`the marker ${markerFile} does not name a credential key`);
  }
  return name;
};

type KeyReading =
  | { kind: 'no-marker' }
  | { kind: 'gone'; keyId: string; reason: string }
  | { kind: 'absent'; reason: string }
  | { kind: 'key'; keyId: string; keyHex: string };

export const createProvenanceKeyProvider = (options: ProvenanceKeyProviderOptions): ProvenanceKeyProvider => {
  const ports = options.ports ?? systemFileLockPorts;
  const random = options.random ?? systemRandom;
  const markerFile = path.join(options.stateDirectory, CREDENTIAL_KEY_MARKER_FILE);
  const lockFile = path.join(options.stateDirectory, CREDENTIAL_KEY_LOCK_NAME);
  const cache = new Map<string, ProvenanceKeyStatus>();
  let currentKeyId: string | undefined;

  const readMarker = async (): Promise<string | undefined> => {
    const text = await nodeFileSystem.readOwnerOnlyTextFile(markerFile, `credential key marker ${markerFile}`);
    return text === undefined ? undefined : keyNameOfMarker(text, markerFile);
  };

  const readNamedKey = async (store: SecretStore, keyId: string, signal: AbortSignal): Promise<KeyReading> => {
    try {
      const keyHex = await store.read(keyId, signal);
      return { kind: 'key', keyId, keyHex };
    } catch (error) {
      if (error instanceof SecretNotFoundError) return { kind: 'gone', keyId, reason: messageOf(error) };
      if (error instanceof SecretStoreAbsentError) return { kind: 'absent', reason: error.reason };
      throw error;
    }
  };

  const createKey = async (store: SecretStore, signal: AbortSignal): Promise<{ keyId: string; keyHex: string } | { absent: string }> => {
    let found: { keyId: string; keyHex: string } | undefined;
    let created: { keyId: string; keyHex: string } | undefined;
    for (const step of CREDENTIAL_KEY_CREATION_STEPS) {
      if (step === 'read_marker_again') {
        const existingName = await readMarker();
        if (existingName !== undefined) {
          const reading = await readNamedKey(store, existingName, signal);
          if (reading.kind === 'key') found = { keyId: reading.keyId, keyHex: reading.keyHex };
          else if (reading.kind === 'absent') return { absent: reading.reason };
          else if (reading.kind === 'gone') throw new Error(`credential key ${existingName} is missing from secret store: ${reading.reason}`);
          else throw new Error(`credential key marker ${existingName} disappeared before it could be read`);
        }
      } else if (step === 'write_os_item') {
        const keyHex = Buffer.from(random.bytes(KEY_BYTES)).toString('hex');
        const keyId = `${CREDENTIAL_KEY_PREFIX}${Buffer.from(random.bytes(KEY_NAME_BYTES)).toString('hex')}`;
        try {
          await store.write(keyId, keyHex, signal);
        } catch (error) {
          if (error instanceof SecretStoreAbsentError) return { absent: error.reason };
          throw error;
        }
        created = { keyId, keyHex };
      } else if (step === 'write_marker') {
        const { keyId } = created as { keyId: string; keyHex: string };
        await writeFileAtomically(nodeFileSystem, ports.random, markerFile, `${JSON.stringify({ name: keyId })}\n`, { mode: FILE_MODE, lock: options.lock });
      }
      if (found !== undefined) return found;
    }
    return created as { keyId: string; keyHex: string };
  };

  const resolveForKeyId = async (keyId: string, signal = new AbortController().signal): Promise<ProvenanceKeyStatus> => {
    const cached = cache.get(keyId);
    if (cached !== undefined) return cached;
    if (options.secretStore.kind === 'none') {
      const missing: ProvenanceKeyStatus = { kind: 'key_missing', keyId, reason: options.secretStore.reason };
      cache.delete(keyId);
      return missing;
    }
    const reading = await readNamedKey(options.secretStore.store, keyId, signal);
    if (reading.kind === 'key') {
      const status = readyOf(reading.keyId, reading.keyHex);
      cache.set(keyId, status);
      return status;
    }
    cache.delete(keyId);
    if (reading.kind === 'absent') {
      return { kind: 'key_missing', keyId, reason: reading.reason };
    }
    return { kind: 'key_missing', keyId, reason: reading.kind === 'gone' ? reading.reason : 'key not found' };
  };

  const resolve = async (signal = new AbortController().signal): Promise<ProvenanceKeyStatus> => {
    if (currentKeyId !== undefined) {
      const cached = cache.get(currentKeyId);
      if (cached !== undefined) return cached;
    }
    if (options.secretStore.kind === 'none') {
      return { kind: 'unsealed', reason: options.secretStore.reason };
    }
    const markerKey = await readMarker();
    if (markerKey !== undefined) {
      const reading = await readNamedKey(options.secretStore.store, markerKey, signal);
      if (reading.kind === 'key') {
        currentKeyId = reading.keyId;
        const status = readyOf(reading.keyId, reading.keyHex);
        cache.set(reading.keyId, status);
        return status;
      }
      if (reading.kind === 'absent') {
        return { kind: 'unsealed', reason: reading.reason };
      }
      return { kind: 'key_missing', keyId: markerKey, reason: reading.kind === 'gone' ? reading.reason : 'key not found' };
    }
    await nodeFileSystem.mkdirPrivate(options.stateDirectory);
    const created = await withFileLock(lockFile, () => createKey(options.secretStore.kind === 'available' ? options.secretStore.store : (() => { throw new Error('unreachable'); })(), signal), {
      ports,
      mechanism: options.lock,
      signal,
    });
    if ('absent' in created) {
      return { kind: 'unsealed', reason: created.absent };
    }
    currentKeyId = created.keyId;
    const status = readyOf(created.keyId, created.keyHex);
    cache.set(created.keyId, status);
    return status;
  };

  const peek = (): ProvenanceKeyStatus | undefined => {
    if (currentKeyId !== undefined) return cache.get(currentKeyId);
    if (options.secretStore.kind === 'none') return { kind: 'unsealed', reason: options.secretStore.reason };
    return undefined;
  };

  const peekForKeyId = (keyId: string): ProvenanceKeyStatus | undefined => {
    const cached = cache.get(keyId);
    if (cached !== undefined) return cached;
    if (options.secretStore.kind === 'none') return { kind: 'key_missing', keyId, reason: options.secretStore.reason };
    return undefined;
  };

  return { resolve, resolveForKeyId, peek, peekForKeyId };
};
