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

export const PR_PROOF_BUNDLE_SCHEMA_VERSION = 1 as const;
export const PR_PROOF_BUNDLE_KIND = 'pr-proof-bundle' as const;
export const PR_PROOF_BUNDLE_DOMAIN_PREFIX = 'momonga-pr-proof-v1\n';

export const PR_PROOF_Z3_PROPERTY_STATUSES = ['proved', 'noted', 'refuted', 'unknown'] as const;
export type PrProofZ3PropertyStatus = (typeof PR_PROOF_Z3_PROPERTY_STATUSES)[number];

export const PR_PROOF_Z3_VERDICTS = ['proved', 'refuted', 'unknown', 'unverified'] as const;
export type PrProofZ3Verdict = (typeof PR_PROOF_Z3_VERDICTS)[number];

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

export type PrProofZ3PropertySummary = {
  readonly id: string;
  readonly status: PrProofZ3PropertyStatus;
};

export type PrProofZ3Summary = {
  readonly verdict: PrProofZ3Verdict;
  readonly fingerprint: string;
  readonly solver: string;
  readonly properties: readonly PrProofZ3PropertySummary[];
};

export type PrProofSovereignConsultation = {
  readonly payloadSha256: string;
  readonly detail: string;
};

export type PrProofProvenanceSummary = {
  readonly tainted: boolean;
  readonly taintReasons: readonly string[];
  readonly stepsCount: number;
  readonly networkStepsCount: number;
  readonly sovereignConsultations: readonly PrProofSovereignConsultation[];
};

export type PrProofBundlePayload = {
  readonly schemaVersion: typeof PR_PROOF_BUNDLE_SCHEMA_VERSION;
  readonly kind: typeof PR_PROOF_BUNDLE_KIND;
  readonly issuedAt: string;
  readonly runId: string;
  readonly git: AttestationGitSnapshot;
  readonly ledger: AttestationLedgerSummary;
  readonly verifiedChecks: readonly AttestationVerifiedCheck[];
  readonly boundary: AttestationBoundary;
  readonly z3: PrProofZ3Summary;
  readonly provenance: PrProofProvenanceSummary;
};

export type ProofCarryingPrBundle = {
  readonly payload: PrProofBundlePayload;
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

export type PrProofVerificationOptions = {
  readonly trustedPublicKeyPem?: string;
  readonly expectedGit?: Pick<AttestationGitSnapshot, 'headCommit' | 'diffSha256'>;
  readonly requireChecks?: boolean;
  readonly requireZ3?: boolean;
  readonly requireUntainted?: boolean;
};

export type PrProofVerificationResult = {
  readonly ok: boolean;
  readonly signatureValid: boolean;
  readonly ledgerValid: boolean;
  readonly checksPassed: boolean;
  readonly z3Proved: boolean;
  readonly untainted: boolean;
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

const signingBytesOf = (domainPrefix: string, canonicalPayload: string): Buffer =>
  Buffer.from(`${domainPrefix}${canonicalPayload}`, 'utf8');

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

const canonicalBaseFieldsOf = (payload: AttestationPayload | PrProofBundlePayload): Record<string, unknown> => ({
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

const canonicalPayloadOf = (payload: AttestationPayload): string => canonicalJson(canonicalBaseFieldsOf(payload));

const canonicalPrProofPayloadOf = (payload: PrProofBundlePayload): string =>
  canonicalJson({
    ...canonicalBaseFieldsOf(payload),
    kind: payload.kind,
    z3: {
      verdict: payload.z3.verdict,
      fingerprint: payload.z3.fingerprint,
      solver: payload.z3.solver,
      properties: payload.z3.properties.map((prop) => ({ id: prop.id, status: prop.status })),
    },
    provenance: {
      tainted: payload.provenance.tainted,
      taintReasons: [...payload.provenance.taintReasons],
      stepsCount: payload.provenance.stepsCount,
      networkStepsCount: payload.provenance.networkStepsCount,
      sovereignConsultations: payload.provenance.sovereignConsultations.map((entry) => ({
        payloadSha256: entry.payloadSha256,
        detail: entry.detail,
      })),
    },
  });

export const signAttestation = (
  payload: AttestationPayload,
  keyPair: Pick<AttestationKeyPair, 'keyId' | 'privateKeyPem' | 'publicKeyPem'>,
): ProofCarryingAttestation => {
  const canonical = canonicalPayloadOf(payload);
  const payloadSha256 = sha256Hex(canonical);
  const privateKey = crypto.createPrivateKey(keyPair.privateKeyPem);
  const sig = crypto.sign(null, signingBytesOf(ATTESTATION_DOMAIN_PREFIX, canonical), privateKey);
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

const isSignatureRecord = (signature: unknown): signature is AttestationSignature => {
  if (!isRecord(signature)) return false;
  if (signature['algorithm'] !== ATTESTATION_ALGORITHM) return false;
  return (
    typeof signature['keyId'] === 'string' &&
    typeof signature['publicKeyPem'] === 'string' &&
    typeof signature['payloadSha256'] === 'string' &&
    typeof signature['valueBase64'] === 'string'
  );
};

export const isProofCarryingAttestation = (value: unknown): value is ProofCarryingAttestation => {
  if (!isRecord(value)) return false;
  const payload = value['payload'];
  if (!isRecord(payload) || !isSignatureRecord(value['signature'])) return false;
  if (payload['schemaVersion'] !== ATTESTATION_SCHEMA_VERSION || payload['kind'] !== undefined) return false;
  if (typeof payload['issuedAt'] !== 'string' || typeof payload['runId'] !== 'string') return false;
  if (!isRecord(payload['git']) || !isRecord(payload['ledger']) || !Array.isArray(payload['verifiedChecks']) || !isRecord(payload['boundary'])) return false;
  return true;
};

const verifyEnvelopeSignature = (
  domainPrefix: string,
  canonical: string,
  signature: AttestationSignature,
  trustedPublicKeyPem: string | undefined,
  findings: string[],
): { signatureValid: boolean; keyTrusted: boolean } => {
  if (signature.algorithm !== ATTESTATION_ALGORITHM) {
    findings.push(`Unsupported signature algorithm: ${String(signature.algorithm)}`);
  }

  const computedPayloadSha = canonical === '' ? '' : sha256Hex(canonical);
  if (computedPayloadSha !== signature.payloadSha256) {
    findings.push('Attestation payload SHA-256 mismatch (payload was modified after signing).');
  }

  try {
    const embeddedKeyId = attestationKeyIdOf(signature.publicKeyPem);
    if (embeddedKeyId !== signature.keyId) {
      findings.push(`Key ID mismatch: declared ${signature.keyId}, public key hashes to ${embeddedKeyId}.`);
    }
  } catch (error) {
    findings.push(`Invalid embedded public key: ${error instanceof Error ? error.message : String(error)}`);
  }

  let keyTrusted = false;
  let verifyKeyPem = signature.publicKeyPem;
  if (trustedPublicKeyPem !== undefined) {
    try {
      const trustedId = attestationKeyIdOf(trustedPublicKeyPem);
      if (trustedId !== signature.keyId) {
        findings.push(`Untrusted signing key: attestation signed by ${signature.keyId}, expected ${trustedId}.`);
      } else {
        keyTrusted = true;
        verifyKeyPem = trustedPublicKeyPem;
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
      signatureValid = crypto.verify(null, signingBytesOf(domainPrefix, canonical), pubKey, sigBytes);
      if (!signatureValid) findings.push('Ed25519 signature verification failed.');
    } catch (error) {
      findings.push(`Signature verification error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { signatureValid, keyTrusted };
};

const verifyLedgerAndGit = (
  ledger: AttestationLedgerSummary,
  git: AttestationGitSnapshot,
  expectedGit: Pick<AttestationGitSnapshot, 'headCommit' | 'diffSha256'> | undefined,
  findings: string[],
): { ledgerValid: boolean; gitMatched: boolean | null } => {
  const ledgerValid = ledger.status !== 'tampered' && ledger.status !== 'key_missing' && ledger.findingsCount === 0;
  if (!ledgerValid) {
    findings.push(`Execution ledger is not clean (status=${ledger.status}, findings=${ledger.findingsCount}).`);
  }

  let gitMatched: boolean | null = null;
  if (expectedGit !== undefined) {
    const commitOk = git.headCommit === expectedGit.headCommit;
    const diffOk = git.diffSha256 === expectedGit.diffSha256;
    gitMatched = commitOk && diffOk;
    if (!commitOk) {
      findings.push(`Git HEAD mismatch: attestation recorded ${git.headCommit ?? 'none'}, workspace is at ${expectedGit.headCommit ?? 'none'}.`);
    }
    if (!diffOk) {
      findings.push(`Git diff SHA-256 mismatch: attestation recorded ${git.diffSha256}, workspace has ${expectedGit.diffSha256}.`);
    }
  }

  return { ledgerValid, gitMatched };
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

  let canonical = '';
  try {
    canonical = canonicalPayloadOf(payload);
  } catch (error) {
    findings.push(`Failed to canonicalize attestation payload: ${error instanceof Error ? error.message : String(error)}`);
  }

  const { signatureValid, keyTrusted } = verifyEnvelopeSignature(
    ATTESTATION_DOMAIN_PREFIX,
    canonical,
    signature,
    options.trustedPublicKeyPem,
    findings,
  );
  const { ledgerValid, gitMatched } = verifyLedgerAndGit(payload.ledger, payload.git, options.expectedGit, findings);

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

const isPrProofZ3PropertyStatus = (value: unknown): value is PrProofZ3PropertyStatus =>
  typeof value === 'string' && (PR_PROOF_Z3_PROPERTY_STATUSES as readonly string[]).includes(value);

const isPrProofZ3Verdict = (value: unknown): value is PrProofZ3Verdict =>
  typeof value === 'string' && (PR_PROOF_Z3_VERDICTS as readonly string[]).includes(value);

/**
 * Extracts a deterministic Z3 policy verification summary from a `PolicyVerifyResponse` payload.
 */
export const extractPrProofZ3Summary = (
  fingerprint: string,
  exitCode: number,
  rawFindings: Record<string, unknown>,
): PrProofZ3Summary => {
  const solver =
    typeof rawFindings['solver'] === 'string' && rawFindings['solver'].trim() !== ''
      ? rawFindings['solver'].trim()
      : 'z3-wasm';
  const properties: PrProofZ3PropertySummary[] = [];
  const rawResults = rawFindings['results'];
  if (Array.isArray(rawResults)) {
    for (const entry of rawResults) {
      if (!isRecord(entry) || typeof entry['id'] !== 'string') continue;
      const verdictObj = entry['verdict'];
      if (!isRecord(verdictObj)) continue;
      const status = verdictObj['status'];
      if (!isPrProofZ3PropertyStatus(status)) continue;
      properties.push({ id: entry['id'], status });
    }
  }
  const mismatchesCount = Array.isArray(rawFindings['mismatches']) ? rawFindings['mismatches'].length : 0;
  let verdict: PrProofZ3Verdict;
  if (properties.some((prop) => prop.status === 'refuted') || mismatchesCount > 0) {
    verdict = 'refuted';
  } else if (properties.some((prop) => prop.status === 'unknown')) {
    verdict = 'unknown';
  } else if (exitCode !== 0) {
    verdict = 'refuted';
  } else if (properties.length === 0) {
    verdict = 'unverified';
  } else {
    verdict = 'proved';
  }
  return {
    verdict,
    fingerprint,
    solver,
    properties,
  };
};

/**
 * Signs a self-contained Proof-Carrying PR bundle with Ed25519 domain separation.
 */
export const signPrProofBundle = (
  payload: PrProofBundlePayload,
  keyPair: Pick<AttestationKeyPair, 'keyId' | 'privateKeyPem' | 'publicKeyPem'>,
): ProofCarryingPrBundle => {
  const canonical = canonicalPrProofPayloadOf(payload);
  const payloadSha256 = sha256Hex(canonical);
  const privateKey = crypto.createPrivateKey(keyPair.privateKeyPem);
  const sig = crypto.sign(null, signingBytesOf(PR_PROOF_BUNDLE_DOMAIN_PREFIX, canonical), privateKey);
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

export const isProofCarryingPrBundle = (value: unknown): value is ProofCarryingPrBundle => {
  if (!isRecord(value)) return false;
  const payload = value['payload'];
  if (!isRecord(payload) || !isSignatureRecord(value['signature'])) return false;
  if (payload['schemaVersion'] !== PR_PROOF_BUNDLE_SCHEMA_VERSION || payload['kind'] !== PR_PROOF_BUNDLE_KIND) return false;
  if (typeof payload['issuedAt'] !== 'string' || typeof payload['runId'] !== 'string') return false;
  if (!isRecord(payload['git']) || !isRecord(payload['ledger']) || !Array.isArray(payload['verifiedChecks']) || !isRecord(payload['boundary'])) {
    return false;
  }
  const z3 = payload['z3'];
  if (
    !isRecord(z3) ||
    !isPrProofZ3Verdict(z3['verdict']) ||
    typeof z3['fingerprint'] !== 'string' ||
    typeof z3['solver'] !== 'string' ||
    !Array.isArray(z3['properties']) ||
    !z3['properties'].every((prop) => isRecord(prop) && typeof prop['id'] === 'string' && isPrProofZ3PropertyStatus(prop['status']))
  ) {
    return false;
  }
  const prov = payload['provenance'];
  if (
    !isRecord(prov) ||
    typeof prov['tainted'] !== 'boolean' ||
    !Array.isArray(prov['taintReasons']) ||
    !prov['taintReasons'].every((item) => typeof item === 'string') ||
    typeof prov['stepsCount'] !== 'number' ||
    typeof prov['networkStepsCount'] !== 'number' ||
    !Array.isArray(prov['sovereignConsultations']) ||
    !prov['sovereignConsultations'].every(
      (item) => isRecord(item) && typeof item['payloadSha256'] === 'string' && typeof item['detail'] === 'string',
    )
  ) {
    return false;
  }
  return true;
};

/**
 * Verifies a Proof-Carrying PR bundle offline without a daemon, Z3 runtime, or model connection.
 */
export const verifyPrProofBundle = (
  bundle: ProofCarryingPrBundle,
  options: PrProofVerificationOptions = {},
): PrProofVerificationResult => {
  const findings: string[] = [];
  const { payload, signature } = bundle;

  if (payload.schemaVersion !== PR_PROOF_BUNDLE_SCHEMA_VERSION) {
    findings.push(`Unsupported PR proof bundle schemaVersion: ${String(payload.schemaVersion)}`);
  }
  if (payload.kind !== PR_PROOF_BUNDLE_KIND) {
    findings.push(`Unsupported PR proof bundle kind: ${String(payload.kind)}`);
  }

  let canonical = '';
  try {
    canonical = canonicalPrProofPayloadOf(payload);
  } catch (error) {
    findings.push(`Failed to canonicalize PR proof bundle payload: ${error instanceof Error ? error.message : String(error)}`);
  }

  const { signatureValid, keyTrusted } = verifyEnvelopeSignature(
    PR_PROOF_BUNDLE_DOMAIN_PREFIX,
    canonical,
    signature,
    options.trustedPublicKeyPem,
    findings,
  );
  const { ledgerValid, gitMatched } = verifyLedgerAndGit(payload.ledger, payload.git, options.expectedGit, findings);

  const checksPassed =
    payload.verifiedChecks.length > 0 &&
    payload.verifiedChecks.every((check) => check.outcome === 'passed' && (check.exitCode === undefined || check.exitCode === 0));

  const allPropertiesPass =
    payload.z3.properties.length > 0 &&
    payload.z3.properties.every((prop) => prop.status === 'proved' || prop.status === 'noted');
  if (payload.z3.verdict === 'proved' && !allPropertiesPass) {
    findings.push('Inconsistent Z3 summary: verdict is "proved" while properties are empty or contain unproved entries.');
  }
  const z3Proved = payload.z3.verdict === 'proved' && allPropertiesPass;

  if (!payload.provenance.tainted && payload.provenance.taintReasons.length > 0) {
    findings.push('Inconsistent provenance summary: tainted is false while taintReasons is non-empty.');
  }
  const untainted = !payload.provenance.tainted && payload.provenance.taintReasons.length === 0;

  if (options.requireChecks === true && !checksPassed) {
    findings.push('PR proof gate requires at least one passing verified check after the last mutation.');
  }
  if (options.requireZ3 === true && !z3Proved) {
    findings.push(`PR proof gate requires Z3 policy verdict "proved" (bundle recorded "${payload.z3.verdict}").`);
  }
  if (options.requireUntainted === true && !untainted) {
    const reasons = payload.provenance.taintReasons.length > 0 ? payload.provenance.taintReasons.join(', ') : 'tainted';
    findings.push(`PR proof gate requires an untainted run (bundle recorded ${reasons}).`);
  }

  const ok =
    findings.length === 0 &&
    signatureValid &&
    ledgerValid &&
    (gitMatched === null || gitMatched) &&
    (options.requireChecks !== true || checksPassed) &&
    (options.requireZ3 !== true || z3Proved) &&
    (options.requireUntainted !== true || untainted);

  return {
    ok,
    signatureValid,
    ledgerValid,
    checksPassed,
    z3Proved,
    untainted,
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

/**
 * Renders a PR-ready Markdown certificate for a `ProofCarryingPrBundle` including its universal offline CI gate command.
 */
export const formatPrProofBundleMarkdown = (bundle: ProofCarryingPrBundle, filePath?: string): string => {
  const { payload, signature } = bundle;
  const z3PropsLabel =
    payload.z3.properties.length === 0
      ? 'none'
      : payload.z3.properties.map((prop) => `${prop.id}=${prop.status}`).join(', ');
  const taintLabel = payload.provenance.tainted
    ? `tainted (${payload.provenance.taintReasons.join(', ') || 'unspecified'})`
    : 'untainted';
  const lines: string[] = [
    '## MomongaCode Proof-Carrying PR Bundle',
    '',
    '| Field | Value |',
    '|---|---|',
    `| Run ID | \`${payload.runId}\` |`,
    `| Issued At | \`${payload.issuedAt}\` |`,
    `| Signing Key | \`${signature.keyId}\` (\`ed25519\`) |`,
    `| Git HEAD | \`${payload.git.headCommit ?? 'none'}\`${payload.git.branch ? ` (\`${payload.git.branch}\`)` : ''} |`,
    `| Diff SHA-256 | \`${payload.git.diffSha256}\` |`,
    `| Execution Ledger | \`${payload.ledger.status}\` (${payload.ledger.entries} entries, last mutation seq ${payload.ledger.lastMutationSeq}) |`,
    `| Z3 Policy Verdict | \`${payload.z3.verdict}\` (\`${payload.z3.solver}\`, fingerprint \`${payload.z3.fingerprint.slice(0, 16)}…\`) |`,
    `| Z3 Properties | ${z3PropsLabel} |`,
    `| Provenance & Taint | \`${taintLabel}\` (${payload.provenance.stepsCount} step(s), ${payload.provenance.networkStepsCount} network) |`,
    `| Sovereign Split-Exec | ${payload.provenance.sovereignConsultations.length} Z3-proved consultation(s) |`,
    `| Sandbox / Network | \`${payload.boundary.sandbox}\` / \`${payload.boundary.sandboxNetwork}\` (\`${payload.boundary.permissionMode}\`) |`,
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

  if (payload.provenance.sovereignConsultations.length > 0) {
    lines.push('### Sovereign Split-Execution Receipts', '');
    for (const receipt of payload.provenance.sovereignConsultations) {
      lines.push(`- \`${receipt.payloadSha256.slice(0, 16)}…\` — ${receipt.detail}`);
    }
    lines.push('');
  }

  const bundleFile = filePath ?? 'momonga-pr-proof.json';
  const gateFlags = [
    '--check-git',
    ...(payload.z3.verdict === 'proved' ? ['--require-z3'] : []),
    ...(!payload.provenance.tainted ? ['--require-untainted'] : []),
    ...(payload.verifiedChecks.length > 0 ? ['--require-checks'] : []),
  ].join(' ');
  lines.push(
    '### Universal Offline CI Gate',
    '',
    '```sh',
    `momonga trace verify-pr ${bundleFile} ${gateFlags}`,
    '```',
  );
  return lines.join('\n');
};
