import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_SCHEMA_VERSION,
  attestationKeyIdOf,
  formatAttestationMarkdown,
  generateAttestationKeyPair,
  isProofCarryingAttestation,
  nodeFileSystem,
  sha256Hex,
  signAttestation,
  systemRandom,
  verifyAttestation,
} from '@momonga/foundation';
import type { AttestationPayload } from '@momonga/foundation';
import { ensureAttestationKeyPair } from '../src/attestation.ts';
import { testKernelLock, withTempDir } from '@momonga/testkit';

const samplePayload = (overrides: Partial<AttestationPayload> = {}): AttestationPayload => ({
  schemaVersion: ATTESTATION_SCHEMA_VERSION,
  issuedAt: '2026-12-06T08:00:00.000Z',
  runId: 'run-attest-1',
  git: {
    headCommit: 'abcdef1234567890abcdef1234567890abcdef12',
    branch: 'feat/example',
    worktreeDirty: false,
    diffSha256: sha256Hex('diff --git a/a.ts b/a.ts\n'),
    changedFiles: ['a.ts'],
  },
  ledger: {
    status: 'valid',
    entries: 5,
    lastMutationSeq: 3,
    tailMac: 'a'.repeat(64),
    findingsCount: 0,
  },
  verifiedChecks: [
    {
      conditionId: 'unit-tests',
      command: 'npm test',
      exitCode: 0,
      outcome: 'passed',
      eventSeq: 4,
      mutationSeq: 3,
      ledgerSeq: 5,
      ledgerMac: 'b'.repeat(64),
      screenshotSha256: 'c'.repeat(64),
    },
  ],
  boundary: {
    sandbox: 'seatbelt',
    sandboxNetwork: 'deny',
    permissionMode: 'default',
    policyDigest: sha256Hex('policy'),
  },
  ...overrides,
});

describe('Proof-Carrying PR Ed25519 attestation', () => {
  it('generates and persists an Ed25519 key pair once and reuses it across calls', async (ctx) => {
    const home = withTempDir(ctx);
    const ports = { files: nodeFileSystem, random: systemRandom, lock: testKernelLock() };
    const first = await ensureAttestationKeyPair(home, ports);
    const second = await ensureAttestationKeyPair(home, ports);
    expect(first.keyId).toMatch(/^ed25519:[0-9a-f]{16}$/);
    expect(second.keyId).toBe(first.keyId);
    expect(second.publicKeyPem).toBe(first.publicKeyPem);
    expect(second.privateKeyPem).toBe(first.privateKeyPem);
    expect(attestationKeyIdOf(first.publicKeyPem)).toBe(first.keyId);
  });

  it('signs and verifies an attestation bundle offline and detects payload, signature, key, ledger, and git tampering', () => {
    const keyPair = generateAttestationKeyPair();
    const otherKey = generateAttestationKeyPair();
    const payload = samplePayload();
    const bundle = signAttestation(payload, keyPair);

    expect(isProofCarryingAttestation(bundle)).toBe(true);

    const selfVerified = verifyAttestation(bundle);
    expect(selfVerified.ok).toBe(true);
    expect(selfVerified.signatureValid).toBe(true);
    expect(selfVerified.ledgerValid).toBe(true);
    expect(selfVerified.keyTrusted).toBe(false);
    expect(selfVerified.gitMatched).toBeNull();
    expect(selfVerified.findings).toEqual([]);

    const trustedVerified = verifyAttestation(bundle, {
      trustedPublicKeyPem: keyPair.publicKeyPem,
      expectedGit: { headCommit: payload.git.headCommit, diffSha256: payload.git.diffSha256 },
    });
    expect(trustedVerified.ok).toBe(true);
    expect(trustedVerified.keyTrusted).toBe(true);
    expect(trustedVerified.gitMatched).toBe(true);

    const tamperedPayload = {
      ...bundle,
      payload: { ...bundle.payload, runId: 'run-forged' },
    };
    const tamperedRes = verifyAttestation(tamperedPayload);
    expect(tamperedRes.ok).toBe(false);
    expect(tamperedRes.signatureValid).toBe(false);

    const untrustedRes = verifyAttestation(bundle, { trustedPublicKeyPem: otherKey.publicKeyPem });
    expect(untrustedRes.ok).toBe(false);
    expect(untrustedRes.keyTrusted).toBe(false);

    const gitMismatchRes = verifyAttestation(bundle, {
      expectedGit: { headCommit: payload.git.headCommit, diffSha256: sha256Hex('modified diff') },
    });
    expect(gitMismatchRes.ok).toBe(false);
    expect(gitMismatchRes.gitMatched).toBe(false);

    const tamperedLedgerBundle = signAttestation(
      samplePayload({ ledger: { status: 'tampered', entries: 5, lastMutationSeq: 3, tailMac: null, findingsCount: 1 } }),
      keyPair,
    );
    const tamperedLedgerRes = verifyAttestation(tamperedLedgerBundle);
    expect(tamperedLedgerRes.ok).toBe(false);
    expect(tamperedLedgerRes.signatureValid).toBe(true);
    expect(tamperedLedgerRes.ledgerValid).toBe(false);
  });

  it('renders a PR-ready Markdown certificate with offline verification command', () => {
    const keyPair = generateAttestationKeyPair();
    const bundle = signAttestation(samplePayload(), keyPair);
    const md = formatAttestationMarkdown(bundle, 'docs/attestation.json');
    expect(md).toContain('## MomongaCode Execution Attestation (Proof-Carrying PR)');
    expect(md).toContain(keyPair.keyId);
    expect(md).toContain('`npm test`');
    expect(md).toContain('momonga trace verify-attestation docs/attestation.json --check-git');
  });
});
