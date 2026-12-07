import path from 'node:path';
import {
  ATTESTATION_SCHEMA_VERSION,
  PR_PROOF_BUNDLE_KIND,
  PR_PROOF_BUNDLE_SCHEMA_VERSION,
  attestationKeyIdOf,
  currentSocketResolver,
  extractPrProofZ3Summary,
  formatAttestationMarkdown,
  formatPrProofBundleMarkdown,
  generateAttestationKeyPair,
  isProofCarryingAttestation,
  isProofCarryingPrBundle,
  parseOutsideJson,
  sha256Hex,
  signAttestation,
  signPrProofBundle,
  verifyAttestation,
  verifyPrProofBundle,
} from '@momonga/foundation';
import type {
  AttestationGitSnapshot,
  AttestationKeyPair,
  AttestationPayload,
  AttestationVerificationResult,
  MomongaPaths,
  PrProofBundlePayload,
  PrProofVerificationResult,
  ProofCarryingAttestation,
  ProofCarryingPrBundle,
} from '@momonga/foundation';
import { ERROR_TYPE_ATTRIBUTE, MOMONGA_ATTRIBUTES, anatomyLayerEntries, describeFallbackCauseOn, isSpanFallbackCauseList } from '@momonga/protocol';
import type { RunTraceCall, SpanFallbackCause, RunTraceEvent, RunTraceSpan, RunTraceView, TokenAnatomy, TraceContentPage } from '@momonga/protocol';
import { createGatewayClient } from '../client/gateway-client.ts';
import { ensureCurrentDaemon } from '../daemon/ensure-daemon.ts';
import type { CliPorts } from '../ports.ts';
import { formatTraceLedgerVerification } from '../memory/format.ts';
import { connectRuntime } from '../run/open-session.ts';
import { escapedLines } from '../terminal-writer.ts';
import { UsageError } from '../usage-error.ts';
import { latestRunIdOf } from './targets.ts';

const appendSpanLines = (byParent: ReadonlyMap<string, readonly RunTraceSpan[]>, parent: string, depth: number, out: string[]): void => {
  const children = byParent.get(parent);
  if (children === undefined) return;
  const indent = '  '.repeat(depth);
  for (const span of children) {
    out.push(`${indent}${span.name}  ${span.endMs - span.startMs} ms  ${span.status}${chatDetail(span)}`);
    appendSpanLines(byParent, span.spanId, depth + 1, out);
  }
};

const layerText = (anatomy: TokenAnatomy, name: string, tokens: number): string => {
  if (name !== 'tools') return `${name} ${tokens}`;
  const perTool = Object.entries(anatomy.tools).map(([tool, count]) => `${tool} ${count}`);
  return `tools ${tokens} (${perTool.join(', ')})`;
};

const callLine = (call: RunTraceCall): string => {
  const causes = call.prefix === undefined || call.prefix.causes.length === 0 ? '' : ` [prefix broken by ${call.prefix.causes.join(', ')}]`;
  const prefix = `step ${call.step}, attempt ${call.attempt}:${causes}`;
  const { anatomy } = call;
  if (anatomy === undefined) return `${prefix} layers not recorded`;
  const layers = anatomyLayerEntries(anatomy.layers)
    .filter(([, tokens]) => tokens > 0)
    .map(([name, tokens]) => layerText(anatomy, name, tokens));
  return `${prefix} ${anatomy.total} tokens (estimated) ${layers.join(', ')}`;
};

const eventLine = (event: RunTraceEvent): string =>
  event.type === 'tool.loaded' ? `step ${event.step}: loaded tools: ${event.names.join(', ')}` : `step ${event.step}: loop warned: ${event.signature}`;

const fallbackCausesOf = (span: RunTraceSpan): SpanFallbackCause[] => {
  const value = span.attributes[MOMONGA_ATTRIBUTES.fallbackCauses];
  if (value === undefined) return [];
  if (typeof value !== 'string') throw new TypeError(`span ${span.spanId} attribute ${MOMONGA_ATTRIBUTES.fallbackCauses} must be a string`);
  const causes: unknown = JSON.parse(value);
  if (!isSpanFallbackCauseList(causes)) throw new TypeError(`span ${span.spanId} attribute ${MOMONGA_ATTRIBUTES.fallbackCauses} must hold a list of fallback causes`);
  return causes;
};

const chatDetail = (span: RunTraceSpan): string => {
  const target = span.attributes[MOMONGA_ATTRIBUTES.target];
  if (typeof target !== 'string') return '';
  const attempt = span.attributes[MOMONGA_ATTRIBUTES.attempt];
  const retryOf = span.attributes[MOMONGA_ATTRIBUTES.retryOf];
  const where = `target ${target}${typeof attempt === 'number' ? `, attempt ${attempt}` : ''}${typeof retryOf === 'number' ? `, retry of recorded call ${retryOf}` : ''}`;
  const failure = span.attributes[MOMONGA_ATTRIBUTES.failureMessage];
  if (typeof failure === 'string') {
    const errorType = span.attributes[ERROR_TYPE_ATTRIBUTE];
    return `  ${where}: ${typeof errorType === 'string' ? `${errorType}: ` : ''}${failure}`;
  }
  const causes = fallbackCausesOf(span);
  return `  ${where}${causes.length === 0 ? '' : `, answered after ${causes.map((cause) => describeFallbackCauseOn(cause, 'cli')).join('; ')}`}`;
};

const compareByStartMs = (left: RunTraceSpan, right: RunTraceSpan): number => left.startMs - right.startMs;

export const renderTrace = (trace: RunTraceView): string => {
  const known = new Set(trace.spans.map((span) => span.spanId));
  const roots: RunTraceSpan[] = [];
  const byParent = new Map<string, RunTraceSpan[]>();
  for (const span of trace.spans) {
    if (span.parentSpanId === null || !known.has(span.parentSpanId)) {
      roots.push(span);
    } else {
      let bucket = byParent.get(span.parentSpanId);
      if (bucket === undefined) {
        bucket = [];
        byParent.set(span.parentSpanId, bucket);
      }
      bucket.push(span);
    }
  }
  roots.sort(compareByStartMs);
  for (const children of byParent.values()) {
    if (children.length > 1) children.sort(compareByStartMs);
  }
  const treeLines: string[] = [];
  for (const root of roots) {
    treeLines.push(`${root.name}  ${root.endMs - root.startMs} ms  ${root.status}`);
    appendSpanLines(byParent, root.spanId, 1, treeLines);
  }
  const { summary } = trace;
  return escapedLines([
    `run ${trace.runId}: ${summary.steps} steps, ${summary.chatCalls} model calls, ${summary.toolCalls} tool calls, ${summary.errorCount} errors, ${summary.durationMs} ms`,
    `tokens: ${summary.inputTokens} in, ${summary.outputTokens} out`,
    ...(trace.calls ?? []).map(callLine),
    ...(trace.events ?? []).map(eventLine),
    ...treeLines,
  ]);
};

export type ContentSource = { name: string; page(runId: string, after: number, limit: number): Promise<TraceContentPage> };

export const writeTraceContent = async (sources: readonly ContentSource[], runId: string, { json, pageSize }: { json: boolean; pageSize: number }, write: (text: string) => void): Promise<void> => {
  let shown = 0;
  for (const source of sources) {
    let after: number | null = 0;
    while (after !== null) {
      const page: TraceContentPage = await source.page(runId, after, pageSize);
      for (const body of page.bodies) {
        shown += 1;
        write(
          json
            ? `${JSON.stringify({ store: source.name, ...body })}\n`
            : `${escapedLines([`${source.name} body ${body.id}  span ${body.spanId}  ${body.kind}`, ...body.content.split('\n')])}\n`,
        );
      }
      after = page.next;
    }
  }
  if (shown === 0 && !json) {
    write(`${escapedLines([`No stored content for run ${runId}: message content is stored only while telemetry.captureMessageContent is on, and each body is removed when it expires.`])}\n`);
  }
};

export type TraceOptions = { json: boolean; content: boolean; pageSize: number };

export const showTrace = async (ports: CliPorts, paths: MomongaPaths, runId: string | undefined, options: TraceOptions): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    const gateway = createGatewayClient({ resolveSocket: currentSocketResolver(paths, 'gateway') });
    try {
      if (options.content) {
        const id = runId ?? (await latestRunIdOf(client, ports.cwd));
        await writeTraceContent(
          [
            { name: 'runtime', page: (run, after, limit) => client.traceContent(run, { after, limit }) },
            { name: 'gateway', page: (run, after, limit) => gateway.contentOf(run, { after, limit }) },
          ],
          id,
          { json: options.json, pageSize: options.pageSize },
          (text) => ports.stdout.write(text),
        );
        return 0;
      }
      const trace = await client.trace(runId ?? (await latestRunIdOf(client, ports.cwd)));
      ports.stdout.write(`${options.json ? JSON.stringify(trace) : renderTrace(trace)}\n`);
    } finally {
      await gateway.close();
    }
    return 0;
  } finally {
    await client.close();
  }
};

export const verifyTraceLedger = async (ports: CliPorts, paths: MomongaPaths, runId: string | undefined, json: boolean): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    const id = runId ?? (await latestRunIdOf(client, ports.cwd));
    const report = await client.verifyTraceLedger(id);
    ports.stdout.write(`${json ? JSON.stringify(report) : formatTraceLedgerVerification(report)}\n`);
    return report.status === 'valid' || report.status === 'unsealed' || report.status === 'legacy' ? 0 : 1;
  } finally {
    await client.close();
  }
};

export type AttestTraceOptions = {
  readonly out?: string;
  readonly markdown: boolean;
  readonly json: boolean;
};

export type VerifyAttestationOptions = {
  readonly publicKey?: string;
  readonly checkGit: boolean;
  readonly json: boolean;
};

export type VerifyPrProofOptions = {
  readonly publicKey?: string;
  readonly checkGit: boolean;
  readonly requireChecks: boolean;
  readonly requireZ3: boolean;
  readonly requireUntainted: boolean;
  readonly json: boolean;
};

const describeFileError = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT') return 'file does not exist';
  if (code === 'EISDIR') return 'path is a folder';
  if (code === 'EACCES' || code === 'EPERM') return 'permission denied';
  return error instanceof Error ? error.message : String(error);
};

const readRequiredTextFile = async (ports: CliPorts, resolvedPath: string, displayPath: string, label: string): Promise<string> => {
  try {
    return await ports.files.readTextFile(resolvedPath);
  } catch (error) {
    throw new UsageError(`cannot read ${label} "${displayPath}": ${describeFileError(error)}`);
  }
};

const writeBundleOutputFile = async (ports: CliPorts, rawOut: string, content: string): Promise<void> => {
  const trimmed = rawOut.trim();
  if (trimmed === '') throw new UsageError('--out path must not be empty');
  const destination = path.resolve(ports.cwd, trimmed);
  try {
    await ports.files.mkdir(path.dirname(destination));
    await ports.files.writeTextAtomically(destination, content, 0o644);
  } catch (error) {
    throw new UsageError(`cannot write output file "${rawOut}": ${describeFileError(error)}`);
  }
};

const runGit = async (ports: CliPorts, args: readonly string[]): Promise<string | undefined> => {
  try {
    const result = await ports.exec('git', ['-C', ports.cwd, ...args], { signal: ports.interrupt });
    return result.exitCode === 0 ? result.stdout : undefined;
  } catch {
    return undefined;
  }
};

const requireGitSnapshotForCheck = async (ports: CliPorts): Promise<AttestationGitSnapshot> => {
  const inside = await runGit(ports, ['rev-parse', '--is-inside-work-tree']);
  if (inside?.trim() !== 'true') {
    throw new UsageError(`cannot verify --check-git in ${ports.cwd}: folder is not inside a git worktree`);
  }
  return collectGitSnapshot(ports);
};

const collectGitSnapshot = async (ports: CliPorts): Promise<AttestationGitSnapshot> => {
  const [headRaw, branchRaw, statusRaw, diffRaw, filesRaw] = await Promise.all([
    runGit(ports, ['rev-parse', 'HEAD']),
    runGit(ports, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(ports, ['status', '--porcelain']),
    runGit(ports, ['diff', 'HEAD']),
    runGit(ports, ['diff', '--name-only', 'HEAD']),
  ]);
  const headCommit = headRaw === undefined || headRaw.trim() === '' ? null : headRaw.trim();
  const branchText = branchRaw?.trim();
  const branch = branchText === undefined || branchText === '' || branchText === 'HEAD' ? null : branchText;
  const worktreeDirty = statusRaw !== undefined && statusRaw.trim() !== '';
  const diffSha256 = sha256Hex(diffRaw ?? '');
  const changedFiles =
    filesRaw === undefined
      ? []
      : filesRaw
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line !== '')
          .sort();
  return { headCommit, branch, worktreeDirty, diffSha256, changedFiles };
};

const ensurePortAttestationKeyPair = async (ports: CliPorts, paths: Pick<MomongaPaths, 'root'>): Promise<AttestationKeyPair> => {
  const folder = path.join(paths.root, 'attestation');
  const privateKeyPath = path.join(folder, 'ed25519.key');
  const publicKeyPath = path.join(folder, 'ed25519.pub');
  const existingPrivate = await ports.files.readTextIfPresent(privateKeyPath);
  const existingPublic = await ports.files.readTextIfPresent(publicKeyPath);
  if (existingPrivate !== undefined && existingPublic !== undefined) {
    return {
      keyId: attestationKeyIdOf(existingPublic),
      privateKeyPem: existingPrivate,
      publicKeyPem: existingPublic,
      privateKeyPath,
      publicKeyPath,
    };
  }
  await ports.files.mkdirPrivate(folder);
  const generated = generateAttestationKeyPair();
  await ports.files.writeTextAtomically(privateKeyPath, generated.privateKeyPem, 0o600);
  await ports.files.writeTextAtomically(publicKeyPath, generated.publicKeyPem, 0o644);
  return { ...generated, privateKeyPath, publicKeyPath };
};

export const formatAttestationVerification = (result: AttestationVerificationResult, filePath: string): string => {
  const lines = [
    `attestation ${filePath}: ${result.ok ? 'VALID' : 'INVALID'}`,
    `  key: ${result.keyId} (${result.keyTrusted ? 'trusted' : 'self-contained'})`,
    `  signature: ${result.signatureValid ? 'valid' : 'invalid'}`,
    `  ledger: ${result.ledgerValid ? 'valid' : 'invalid'}`,
  ];
  if (result.gitMatched !== null) {
    lines.push(`  git workspace: ${result.gitMatched ? 'matched' : 'mismatch'}`);
  }
  for (const finding of result.findings) {
    lines.push(`  finding: ${finding}`);
  }
  return escapedLines(lines);
};

export const formatPrProofVerification = (result: PrProofVerificationResult, filePath: string): string => {
  const lines = [
    `pr-proof ${filePath}: ${result.ok ? 'VALID' : 'INVALID'}`,
    `  key: ${result.keyId} (${result.keyTrusted ? 'trusted' : 'self-contained'})`,
    `  signature: ${result.signatureValid ? 'valid' : 'invalid'}`,
    `  ledger: ${result.ledgerValid ? 'valid' : 'invalid'}`,
    `  checks: ${result.checksPassed ? 'passed' : 'none-or-failed'}`,
    `  z3 policy: ${result.z3Proved ? 'proved' : 'not-proved'}`,
    `  provenance: ${result.untainted ? 'untainted' : 'tainted'}`,
  ];
  if (result.gitMatched !== null) {
    lines.push(`  git workspace: ${result.gitMatched ? 'matched' : 'mismatch'}`);
  }
  for (const finding of result.findings) {
    lines.push(`  finding: ${finding}`);
  }
  return escapedLines(lines);
};

export const attestTrace = async (ports: CliPorts, paths: MomongaPaths, runId: string | undefined, options: AttestTraceOptions): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    const id = runId ?? (await latestRunIdOf(client, ports.cwd));
    const [evidence, git, keyPair] = await Promise.all([
      client.traceAttestationEvidence(id),
      collectGitSnapshot(ports),
      ensurePortAttestationKeyPair(ports, paths),
    ]);
    const payload: AttestationPayload = {
      schemaVersion: ATTESTATION_SCHEMA_VERSION,
      issuedAt: new Date(ports.clock.now()).toISOString(),
      runId: evidence.runId,
      git,
      ledger: evidence.ledger,
      verifiedChecks: evidence.verifiedChecks.map((check) => ({
        conditionId: check.conditionId,
        command: check.command,
        exitCode: check.exitCode,
        outcome: check.outcome,
        ...(check.screenshotSha256 === undefined ? {} : { screenshotSha256: check.screenshotSha256 }),
        eventSeq: check.eventSeq,
        mutationSeq: check.mutationSeq,
        ledgerSeq: check.ledgerSeq,
        ledgerMac: check.ledgerMac,
      })),
      boundary: evidence.boundary,
    };
    const attestation: ProofCarryingAttestation = signAttestation(payload, keyPair);
    if (options.out !== undefined) {
      await writeBundleOutputFile(ports, options.out, `${JSON.stringify(attestation, null, 2)}\n`);
    }
    if (options.json) {
      ports.stdout.write(`${JSON.stringify(attestation)}\n`);
    } else if (options.markdown) {
      ports.stdout.write(`${formatAttestationMarkdown(attestation, options.out)}\n`);
    } else {
      const lines = [
        `Attestation signed for run ${payload.runId}`,
        `  key: ${attestation.signature.keyId} (ed25519)`,
        `  ledger: ${payload.ledger.status} (${payload.ledger.entries} entries, ${payload.verifiedChecks.length} verified check(s) after last mutation)`,
        `  git: ${payload.git.headCommit ?? 'none'} (diff sha256: ${payload.git.diffSha256.slice(0, 16)}...)`,
        ...(options.out === undefined ? [] : [`  wrote: ${options.out}`]),
        `  verify: momonga trace verify-attestation ${options.out ?? '<file>'} --check-git`,
      ];
      ports.stdout.write(`${escapedLines(lines)}\n`);
    }
    return 0;
  } finally {
    await client.close();
  }
};

export const attestPrTrace = async (ports: CliPorts, paths: MomongaPaths, runId: string | undefined, options: AttestTraceOptions): Promise<number> => {
  await ensureCurrentDaemon(ports, paths);
  const client = connectRuntime(ports, paths);
  try {
    const id = runId ?? (await latestRunIdOf(client, ports.cwd));
    const folderPayload: Record<'project', string> & { secrets: string[] } = { ['project']: ports.cwd, secrets: [] };
    const [evidence, skillSource, policyRes, git, keyPair] = await Promise.all([
      client.traceAttestationEvidence(id),
      client.runSkillSource(id),
      client.policyVerify(folderPayload),
      collectGitSnapshot(ports),
      ensurePortAttestationKeyPair(ports, paths),
    ]);
    const z3 = extractPrProofZ3Summary(policyRes.fingerprint, policyRes.exitCode, policyRes.findings);
    const payload: PrProofBundlePayload = {
      schemaVersion: PR_PROOF_BUNDLE_SCHEMA_VERSION,
      kind: PR_PROOF_BUNDLE_KIND,
      issuedAt: new Date(ports.clock.now()).toISOString(),
      runId: evidence.runId,
      git,
      ledger: evidence.ledger,
      verifiedChecks: evidence.verifiedChecks.map((check) => ({
        conditionId: check.conditionId,
        command: check.command,
        exitCode: check.exitCode,
        outcome: check.outcome,
        ...(check.screenshotSha256 === undefined ? {} : { screenshotSha256: check.screenshotSha256 }),
        eventSeq: check.eventSeq,
        mutationSeq: check.mutationSeq,
        ledgerSeq: check.ledgerSeq,
        ledgerMac: check.ledgerMac,
      })),
      boundary: evidence.boundary,
      z3,
      provenance: {
        tainted: skillSource.tainted,
        taintReasons: skillSource.taintReasons,
        stepsCount: skillSource.steps.length,
        networkStepsCount: skillSource.steps.filter((step) => step.usesNetwork).length,
        sovereignConsultations: evidence.sovereignConsultations ?? [],
      },
    };
    const bundle: ProofCarryingPrBundle = signPrProofBundle(payload, keyPair);
    if (options.out !== undefined) {
      await writeBundleOutputFile(ports, options.out, `${JSON.stringify(bundle, null, 2)}\n`);
    }
    if (options.json) {
      ports.stdout.write(`${JSON.stringify(bundle)}\n`);
    } else if (options.markdown) {
      ports.stdout.write(`${formatPrProofBundleMarkdown(bundle, options.out)}\n`);
    } else {
      const lines = [
        `Proof-Carrying PR bundle signed for run ${payload.runId}`,
        `  key: ${bundle.signature.keyId} (ed25519)`,
        `  ledger: ${payload.ledger.status} (${payload.ledger.entries} entries, ${payload.verifiedChecks.length} verified check(s) after last mutation)`,
        `  z3 policy: ${payload.z3.verdict} (${payload.z3.properties.length} property check(s), ${payload.z3.solver})`,
        `  provenance: ${payload.provenance.tainted ? `tainted (${payload.provenance.taintReasons.join(', ')})` : 'untainted'}, ${payload.provenance.sovereignConsultations.length} sovereign receipt(s)`,
        `  git: ${payload.git.headCommit ?? 'none'} (diff sha256: ${payload.git.diffSha256.slice(0, 16)}...)`,
        ...(options.out === undefined ? [] : [`  wrote: ${options.out}`]),
        `  verify: momonga trace verify-pr ${options.out ?? '<file>'} --check-git --require-z3 --require-untainted`,
      ];
      ports.stdout.write(`${escapedLines(lines)}\n`);
    }
    return 0;
  } finally {
    await client.close();
  }
};

export const verifyTraceAttestation = async (ports: CliPorts, filePath: string, options: VerifyAttestationOptions): Promise<number> => {
  const resolved = path.resolve(ports.cwd, filePath);
  const raw = await readRequiredTextFile(ports, resolved, filePath, 'attestation file');
  let parsed: unknown;
  try {
    parsed = parseOutsideJson(raw);
  } catch (error) {
    const failed: AttestationVerificationResult = {
      ok: false,
      signatureValid: false,
      ledgerValid: false,
      keyId: 'unknown',
      keyTrusted: false,
      gitMatched: null,
      findings: [`Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`],
    };
    ports.stdout.write(`${options.json ? JSON.stringify(failed) : formatAttestationVerification(failed, filePath)}\n`);
    return 1;
  }
  if (!isProofCarryingAttestation(parsed)) {
    const failed: AttestationVerificationResult = {
      ok: false,
      signatureValid: false,
      ledgerValid: false,
      keyId: 'unknown',
      keyTrusted: false,
      gitMatched: null,
      findings: ['File is not a valid MomongaCode execution attestation JSON document.'],
    };
    ports.stdout.write(`${options.json ? JSON.stringify(failed) : formatAttestationVerification(failed, filePath)}\n`);
    return 1;
  }
  const trustedPublicKeyPem =
    options.publicKey === undefined
      ? undefined
      : await readRequiredTextFile(ports, path.resolve(ports.cwd, options.publicKey), options.publicKey, 'public key');
  const expectedGit = options.checkGit ? await requireGitSnapshotForCheck(ports) : undefined;
  const result = verifyAttestation(parsed, {
    ...(trustedPublicKeyPem === undefined ? {} : { trustedPublicKeyPem }),
    ...(expectedGit === undefined ? {} : { expectedGit }),
  });
  ports.stdout.write(`${options.json ? JSON.stringify(result) : formatAttestationVerification(result, filePath)}\n`);
  return result.ok ? 0 : 1;
};

export const verifyPrTraceBundle = async (ports: CliPorts, filePath: string, options: VerifyPrProofOptions): Promise<number> => {
  const resolved = path.resolve(ports.cwd, filePath);
  const raw = await readRequiredTextFile(ports, resolved, filePath, 'PR proof bundle');
  let parsed: unknown;
  try {
    parsed = parseOutsideJson(raw);
  } catch (error) {
    const failed: PrProofVerificationResult = {
      ok: false,
      signatureValid: false,
      ledgerValid: false,
      checksPassed: false,
      z3Proved: false,
      untainted: false,
      keyId: 'unknown',
      keyTrusted: false,
      gitMatched: null,
      findings: [`Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`],
    };
    ports.stdout.write(`${options.json ? JSON.stringify(failed) : formatPrProofVerification(failed, filePath)}\n`);
    return 1;
  }
  if (!isProofCarryingPrBundle(parsed)) {
    const failed: PrProofVerificationResult = {
      ok: false,
      signatureValid: false,
      ledgerValid: false,
      checksPassed: false,
      z3Proved: false,
      untainted: false,
      keyId: 'unknown',
      keyTrusted: false,
      gitMatched: null,
      findings: ['File is not a valid MomongaCode Proof-Carrying PR bundle JSON document.'],
    };
    ports.stdout.write(`${options.json ? JSON.stringify(failed) : formatPrProofVerification(failed, filePath)}\n`);
    return 1;
  }
  const trustedPublicKeyPem =
    options.publicKey === undefined
      ? undefined
      : await readRequiredTextFile(ports, path.resolve(ports.cwd, options.publicKey), options.publicKey, 'public key');
  const expectedGit = options.checkGit ? await requireGitSnapshotForCheck(ports) : undefined;
  const result = verifyPrProofBundle(parsed, {
    ...(trustedPublicKeyPem === undefined ? {} : { trustedPublicKeyPem }),
    ...(expectedGit === undefined ? {} : { expectedGit }),
    ...(options.requireChecks ? { requireChecks: true } : {}),
    ...(options.requireZ3 ? { requireZ3: true } : {}),
    ...(options.requireUntainted ? { requireUntainted: true } : {}),
  });
  ports.stdout.write(`${options.json ? JSON.stringify(result) : formatPrProofVerification(result, filePath)}\n`);
  return result.ok ? 0 : 1;
};

export const showAttestationPublicKey = async (ports: CliPorts, paths: Pick<MomongaPaths, 'root'>, json: boolean): Promise<number> => {
  const keyPair = await ensurePortAttestationKeyPair(ports, paths);
  if (json) {
    ports.stdout.write(`${JSON.stringify({ keyId: keyPair.keyId, publicKeyPath: keyPair.publicKeyPath, publicKeyPem: keyPair.publicKeyPem })}\n`);
  } else {
    ports.stdout.write(`${escapedLines([`keyId: ${keyPair.keyId}`, `path: ${keyPair.publicKeyPath}`, keyPair.publicKeyPem.trimEnd()])}\n`);
  }
  return 0;
};
