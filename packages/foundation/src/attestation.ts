import crypto from 'node:crypto';
import path from 'node:path';
import { writeFileAtomically } from './atomic-file.ts';
import { canonicalJson, sha256Hex } from './canonical-json.ts';
import { isRecord } from './json.ts';
import type { FileSystem } from './node-file-system.ts';
import type { KernelLockMechanism } from './platform/kernel-lock.ts';
import type { Random } from './random.ts';

export const ATTESTATION_SCHEMA_VERSION = 1 as const;
export const ATTESTATION_DOMAIN_PREFIX = 'momonga-attestation-v1\n';
export const ATTESTATION_ALGORITHM = 'ed25519' as const;

export type AttestationGitSnapshot = {
  readonly headCommit: string | null;
  readonly branch: string | null;
  readonly worktreeDirty: boolean;
  readonly diffSha256: string;
  readonly changedFiles: readonly string[];
};

export type AttestationLedgerSummary = {
  readonly status: 'valid' | 'unsealed' | 'tampered' | 'key_missing' | 'legacy';
  readonly entries: number;
  readonly lastMutationSeq: number;
  readonly tailMac: string | null;
  readonly findingsCount: number;
};

export type AttestationVerifiedCheck = {
  readonly conditionId: string;
  readonly command: string;
  readonly exitCode: number | undefined;
  readonly outcome: string;
  readonly screenshotSha256?: string;
  readonly eventSeq: number;
  readonly mutationSeq: number;
  readonly ledgerSeq: number;
  readonly ledgerMac: string | null;
};

export type AttestationBoundary = {
  readonly sandbox: string;
  readonly sandboxNetwork: string;
  readonly permissionMode: string;
  readonly policyDigest: string;
};

export type AttestationPayload = {
  readonly schemaVersion: typeof ATTESTATION_SCHEMA_VERSION;
  readonly issuedAt: string;
  readonly runId: string;
  readonly git: AttestationGitSnapshot;
  readonly ledger: AttestationLedgerSummary;
  readonly verifiedChecks: readonly AttestationVerifiedCheck[];
  readonly boundary: AttestationBoundary;
};

export type AttestationSignature = {
  readonly algorithm: typeof ATTESTATION_ALGORITHM;
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly payloadSha256: string;
  readonly valueBase64: string;
};

export type ProofCarryingAttestation = {
  readonly payload: AttestationPayload;
  readonly signature: AttestationSignature;
};

export type AttestationKeyPair = {
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  readonly privateKeyPath: string;
  readonly publicKeyPath: string;
};

export type AttestationVerificationOptions = {
  readonly trustedPublicKeyPem?: string;
  readonly expectedGit?: Pick<AttestationGitSnapshot, 'headCommit' | 'diffSha256'>;
};

export type AttestationVerificationResult = {
  readonly ok: boolean;
  readonly signatureValid: boolean;
  readonly ledgerValid: boolean;
  readonly keyId: string;
  readonly keyTrusted: boolean;
  readonly gitMatched: boolean | null;
  readonly findings: readonly string[];
};

export const attestationKeyIdOf = (publicKeyPem: string): string => {
  const key = crypto.createPublicKey(publicKeyPem);
  const der = key.export({ type: 'spki', format: 'der' });
  return `ed25519:${sha256Hex(der).slice(0, 16)}`;
};

export const generateAttestationKeyPair = (): { keyId: string; privateKeyPem: string; publicKeyPem: string } => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { keyId: attestationKeyIdOf(publicKeyPem), privateKeyPem, publicKeyPem };
};

export type AttestationKeyStorePorts = {
  readonly files: Pick<FileSystem, 'mkdirPrivate' | 'readTextFile' | 'open' | 'rename' | 'rm' | 'link'>;
  readonly random: Random;
  readonly lock: KernelLockMechanism;
};

const readTextIfPresent = async (files: Pick<FileSystem, 'readTextFile'>, file: string): Promise<string | undefined> => {
  try {
    return await files.readTextFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};

export const ensureAttestationKeyPair = async (home: string, ports: AttestationKeyStorePorts): Promise<AttestationKeyPair> => {
  const directory = path.join(home, 'attestation');
  const privateKeyPath = path.join(directory, 'ed25519.key');
  const publicKeyPath = path.join(directory, 'ed25519.pub');
  const existingPrivate = await readTextIfPresent(ports.files, privateKeyPath);
  const existingPublic = await readTextIfPresent(ports.files, publicKeyPath);
  if (existingPrivate !== undefined && existingPublic !== undefined) {
    return {
      keyId: attestationKeyIdOf(existingPublic),
      privateKeyPem: existingPrivate,
      publicKeyPem: existingPublic,
      privateKeyPath,
      publicKeyPath,
    };
  }
  await ports.files.mkdirPrivate(directory);
  const generated = generateAttestationKeyPair();
  await writeFileAtomically(ports.files, ports.random, privateKeyPath, generated.privateKeyPem, { mode: 0o600, lock: ports.lock });
  await writeFileAtomically(ports.files, ports.random, publicKeyPath, generated.publicKeyPem, { mode: 0o644, lock: ports.lock });
  return { ...generated, privateKeyPath, publicKeyPath };
};

const signingBytesOf = (canonicalPayload: string): Buffer => Buffer.from(`${ATTESTATION_DOMAIN_PREFIX}${canonicalPayload}`, 'utf8');

const stripUndefinedCheckFields = (check: AttestationVerifiedCheck): Record<string, unknown> => ({
  conditionId: check.conditionId,
  command: check.command,
  ...(check.exitCode === undefined ? {} : { exitCode: check.exitCode }),
  outcome: check.outcome,
  ...(check.screenshotSha256 === undefined ? {} : { screenshotSha256: check.screenshotSha256 }),
  eventSeq: check.eventSeq,
  mutationSeq: check.mutationSeq,
  ledgerSeq: check.ledgerSeq,
  ledgerMac: check.ledgerMac,
});

const canonicalPayloadOf = (payload: AttestationPayload): string =>
  canonicalJson({
    schemaVersion: payload.schemaVersion,
    issuedAt: payload.issuedAt,
    runId: payload.runId,
    git: {
      headCommit: payload.git.headCommit,
      branch: payload.git.branch,
      worktreeDirty: payload.git.worktreeDirty,
      diffSha256: payload.git.diffSha256,
      changedFiles: [...payload.git.changedFiles],
    },
    ledger: {
      status: payload.ledger.status,
      entries: payload.ledger.entries,
      lastMutationSeq: payload.ledger.lastMutationSeq,
      tailMac: payload.ledger.tailMac,
      findingsCount: payload.ledger.findingsCount,
    },
    verifiedChecks: payload.verifiedChecks.map(stripUndefinedCheckFields),
    boundary: {
      sandbox: payload.boundary.sandbox,
      sandboxNetwork: payload.boundary.sandboxNetwork,
      permissionMode: payload.boundary.permissionMode,
      policyDigest: payload.boundary.policyDigest,
    },
  });

export const signAttestation = (
  payload: AttestationPayload,
  keyPair: Pick<AttestationKeyPair, 'keyId' | 'privateKeyPem' | 'publicKeyPem'>,
): ProofCarryingAttestation => {
  const canonical = canonicalPayloadOf(payload);
  const payloadSha256 = sha256Hex(canonical);
  const privateKey = crypto.createPrivateKey(keyPair.privateKeyPem);
  const sig = crypto.sign(null, signingBytesOf(canonical), privateKey);
  return {
    payload,
    signature: {
      algorithm: ATTESTATION_ALGORITHM,
      keyId: keyPair.keyId,
      publicKeyPem: keyPair.publicKeyPem,
      payloadSha256,
      valueBase64: sig.toString('base64'),
    },
  };
};

export const isProofCarryingAttestation = (value: unknown): value is ProofCarryingAttestation => {
  if (!isRecord(value)) return false;
  const payload = value['payload'];
  const signature = value['signature'];
  if (!isRecord(payload) || !isRecord(signature)) return false;
  if (payload['schemaVersion'] !== ATTESTATION_SCHEMA_VERSION) return false;
  if (typeof payload['issuedAt'] !== 'string' || typeof payload['runId'] !== 'string') return false;
  if (!isRecord(payload['git']) || !isRecord(payload['ledger']) || !Array.isArray(payload['verifiedChecks']) || !isRecord(payload['boundary'])) return false;
  if (signature['algorithm'] !== ATTESTATION_ALGORITHM) return false;
  if (
    typeof signature['keyId'] !== 'string' ||
    typeof signature['publicKeyPem'] !== 'string' ||
    typeof signature['payloadSha256'] !== 'string' ||
    typeof signature['valueBase64'] !== 'string'
  ) {
    return false;
  }
  return true;
};

export const verifyAttestation = (
  attestation: ProofCarryingAttestation,
  options: AttestationVerificationOptions = {},
): AttestationVerificationResult => {
  const findings: string[] = [];
  const { payload, signature } = attestation;

  if (payload.schemaVersion !== ATTESTATION_SCHEMA_VERSION) {
    findings.push(`Unsupported attestation schemaVersion: ${String(payload.schemaVersion)}`);
  }
  if (signature.algorithm !== ATTESTATION_ALGORITHM) {
    findings.push(`Unsupported signature algorithm: ${String(signature.algorithm)}`);
  }

  let canonical = '';
  try {
    canonical = canonicalPayloadOf(payload);
  } catch (error) {
    findings.push(`Failed to canonicalize attestation payload: ${error instanceof Error ? error.message : String(error)}`);
  }

  const computedPayloadSha = canonical === '' ? '' : sha256Hex(canonical);
  if (computedPayloadSha !== signature.payloadSha256) {
    findings.push('Attestation payload SHA-256 mismatch (payload was modified after signing).');
  }

  let embeddedKeyId = '';
  try {
    embeddedKeyId = attestationKeyIdOf(signature.publicKeyPem);
    if (embeddedKeyId !== signature.keyId) {
      findings.push(`Key ID mismatch: declared ${signature.keyId}, public key hashes to ${embeddedKeyId}.`);
    }
  } catch (error) {
    findings.push(`Invalid embedded public key: ${error instanceof Error ? error.message : String(error)}`);
  }

  let keyTrusted = false;
  let verifyKeyPem = signature.publicKeyPem;
  if (options.trustedPublicKeyPem !== undefined) {
    try {
      const trustedId = attestationKeyIdOf(options.trustedPublicKeyPem);
      if (trustedId !== signature.keyId) {
        findings.push(`Untrusted signing key: attestation signed by ${signature.keyId}, expected ${trustedId}.`);
      } else {
        keyTrusted = true;
        verifyKeyPem = options.trustedPublicKeyPem;
      }
    } catch (error) {
      findings.push(`Invalid trusted public key: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  let signatureValid = false;
  if (canonical !== '' && computedPayloadSha === signature.payloadSha256) {
    try {
      const pubKey = crypto.createPublicKey(verifyKeyPem);
      const sigBytes = Buffer.from(signature.valueBase64, 'base64');
      signatureValid = crypto.verify(null, signingBytesOf(canonical), pubKey, sigBytes);
      if (!signatureValid) findings.push('Ed25519 signature verification failed.');
    } catch (error) {
      findings.push(`Signature verification error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const ledgerValid =
    payload.ledger.status !== 'tampered' &&
    payload.ledger.status !== 'key_missing' &&
    payload.ledger.findingsCount === 0;
  if (!ledgerValid) {
    findings.push(`Execution ledger is not clean (status=${payload.ledger.status}, findings=${payload.ledger.findingsCount}).`);
  }

  let gitMatched: boolean | null = null;
  if (options.expectedGit !== undefined) {
    const commitOk = payload.git.headCommit === options.expectedGit.headCommit;
    const diffOk = payload.git.diffSha256 === options.expectedGit.diffSha256;
    gitMatched = commitOk && diffOk;
    if (!commitOk) {
      findings.push(`Git HEAD mismatch: attestation recorded ${payload.git.headCommit ?? 'none'}, workspace is at ${options.expectedGit.headCommit ?? 'none'}.`);
    }
    if (!diffOk) {
      findings.push(`Git diff SHA-256 mismatch: attestation recorded ${payload.git.diffSha256}, workspace has ${options.expectedGit.diffSha256}.`);
    }
  }

  const ok = findings.length === 0 && signatureValid && ledgerValid && (gitMatched === null || gitMatched);
  return {
    ok,
    signatureValid,
    ledgerValid,
    keyId: signature.keyId,
    keyTrusted,
    gitMatched,
    findings,
  };
};

export const formatAttestationMarkdown = (attestation: ProofCarryingAttestation, filePath?: string): string => {
  const { payload, signature } = attestation;
  const lines: string[] = [
    '## MomongaCode Execution Attestation (Proof-Carrying PR)',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Run ID | \`${payload.runId}\` |`,
    `| Issued At | \`${payload.issuedAt}\` |`,
    `| Signing Key | \`${signature.keyId}\` (\`ed25519\`) |`,
    `| Git HEAD | \`${payload.git.headCommit ?? 'none'}\`${payload.git.branch ? ` (\`${payload.git.branch}\`)` : ''} |`,
    `| Diff SHA-256 | \`${payload.git.diffSha256}\` |`,
    `| Execution Ledger | \`${payload.ledger.status}\` (${payload.ledger.entries} entries, last mutation seq ${payload.ledger.lastMutationSeq}) |`,
    `| Sandbox / Network | \`${payload.boundary.sandbox}\` / \`${payload.boundary.sandboxNetwork}\` (\`${payload.boundary.permissionMode}\`) |`,
    `| Policy Digest | \`${payload.boundary.policyDigest}\` |`,
    '',
  ];

  if (payload.verifiedChecks.length > 0) {
    lines.push('### Verified Checks After Last Mutation', '');
    for (const check of payload.verifiedChecks) {
      const shot = check.screenshotSha256 === undefined ? '' : `, screenshot \`${check.screenshotSha256.slice(0, 16)}…\``;
      lines.push(`- \`${check.command}\` — **${check.outcome}** (exit ${check.exitCode ?? '?'}, ledger seq ${check.ledgerSeq}${shot})`);
    }
    lines.push('');
  } else {
    lines.push('### Verified Checks After Last Mutation', '', '- None recorded.', '');
  }

  const targetFile = filePath ?? 'momonga-attestation.json';
  lines.push(
    '### Offline Verification',
    '',
    '```sh',
    `momonga trace verify-attestation ${targetFile} --check-git`,
    '```',
  );
  return lines.join('\n');
};
