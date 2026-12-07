import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_SCHEMA_VERSION,
  PR_PROOF_BUNDLE_KIND,
  PR_PROOF_BUNDLE_SCHEMA_VERSION,
  generateAttestationKeyPair,
  nodeFileSystem,
  sha256Hex,
  signAttestation,
  signPrProofBundle,
} from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import { showAttestationPublicKey, verifyPrTraceBundle, verifyTraceAttestation } from '../src/commands/trace.ts';
import { SHELL_SLASH_COMMANDS } from '../src/tui/commands/shell-commands.ts';
import type { CliPorts } from '../src/ports.ts';

const fakePorts = (home: string, cwd: string): { ports: CliPorts; stdout: string[] } => {
  const stdout: string[] = [];
  const ports = {
    home,
    cwd,
    interrupt: new AbortController().signal,
    stdout: { write: (text: string) => stdout.push(text) },
    stderr: { write: () => undefined },
    clock: { now: () => Date.parse('2026-12-06T08:00:00.000Z'), sleep: async () => undefined },
    files: {
      mkdir: nodeFileSystem.mkdir,
      mkdirPrivate: nodeFileSystem.mkdirPrivate,
      readTextFile: nodeFileSystem.readTextFile,
      readTextIfPresent: async (file: string) => {
        try {
          return await nodeFileSystem.readTextFile(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        }
      },
      writeTextAtomically: async (file: string, text: string, mode: number) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, { mode });
      },
    },
    exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }),
  } as unknown as CliPorts;
  return { ports, stdout };
};

describe('trace attestation commands', () => {
  it('exposes /trace attest, /trace verify-attestation, /trace attest-pr, /trace verify-pr, and /trace pubkey in TUI slash commands', () => {
    const trace = SHELL_SLASH_COMMANDS.find((cmd) => cmd.name === 'trace');
    expect(trace).toBeDefined();
    const names = (trace?.subcommands ?? []).map((sub) => sub.name);
    expect(names).toEqual(
      expect.arrayContaining(['verify', 'attest', 'verify-attestation', 'attest-pr', 'verify-pr', 'pubkey']),
    );
  });

  it('generates and displays the local Ed25519 public key offline via showAttestationPublicKey under .momonga/attestation', async (ctx) => {
    const dir = withTempDir(ctx);
    const home = path.join(dir, 'home');
    const root = path.join(home, '.momonga');
    const { ports, stdout } = fakePorts(home, dir);
    const code = await showAttestationPublicKey(ports, { root }, true);
    expect(code).toBe(0);
    const parsed = JSON.parse(stdout.join('')) as { keyId: string; publicKeyPath: string; publicKeyPem: string };
    expect(parsed.keyId).toMatch(/^ed25519:[0-9a-f]{16}$/);
    expect(parsed.publicKeyPem).toContain('BEGIN PUBLIC KEY');
    expect(parsed.publicKeyPath).toBe(path.join(root, 'attestation', 'ed25519.pub'));
    expect(fs.existsSync(parsed.publicKeyPath)).toBe(true);
  });

  it('verifies a valid attestation offline and rejects tampered or untrusted bundles', async (ctx) => {
    const dir = withTempDir(ctx);
    const keyPair = generateAttestationKeyPair();
    const bundle = signAttestation(
      {
        schemaVersion: ATTESTATION_SCHEMA_VERSION,
        issuedAt: '2026-12-06T08:00:00.000Z',
        runId: 'run-cli-1',
        git: {
          headCommit: '1111111111111111111111111111111111111111',
          branch: 'main',
          worktreeDirty: false,
          diffSha256: sha256Hex(''),
          changedFiles: [],
        },
        ledger: { status: 'valid', entries: 2, lastMutationSeq: 1, tailMac: 'a'.repeat(64), findingsCount: 0 },
        verifiedChecks: [],
        boundary: { sandbox: 'seatbelt', sandboxNetwork: 'deny', permissionMode: 'default', policyDigest: sha256Hex('p') },
      },
      keyPair,
    );
    const bundlePath = path.join(dir, 'attestation.json');
    const pubKeyPath = path.join(dir, 'trusted.pub');
    fs.writeFileSync(bundlePath, JSON.stringify(bundle));
    fs.writeFileSync(pubKeyPath, keyPair.publicKeyPem);

    const okRun = fakePorts(path.join(dir, 'home'), dir);
    expect(await verifyTraceAttestation(okRun.ports, bundlePath, { publicKey: pubKeyPath, checkGit: false, json: true })).toBe(0);
    const okJson = JSON.parse(okRun.stdout.join('')) as { ok: boolean; keyTrusted: boolean };
    expect(okJson.ok).toBe(true);
    expect(okJson.keyTrusted).toBe(true);

    const forgedPath = path.join(dir, 'forged.json');
    fs.writeFileSync(forgedPath, JSON.stringify({ ...bundle, payload: { ...bundle.payload, runId: 'run-tampered' } }));
    const badRun = fakePorts(path.join(dir, 'home'), dir);
    expect(await verifyTraceAttestation(badRun.ports, forgedPath, { checkGit: false, json: true })).toBe(1);
    const badJson = JSON.parse(badRun.stdout.join('')) as { ok: boolean; signatureValid: boolean };
    expect(badJson.ok).toBe(false);
    expect(badJson.signatureValid).toBe(false);
  });

  it('verifies a Proof-Carrying PR bundle offline via verifyPrTraceBundle and enforces --require-checks, --require-z3, and --require-untainted', async (ctx) => {
    const dir = withTempDir(ctx);
    const keyPair = generateAttestationKeyPair();
    const cleanBundle = signPrProofBundle(
      {
        schemaVersion: PR_PROOF_BUNDLE_SCHEMA_VERSION,
        kind: PR_PROOF_BUNDLE_KIND,
        issuedAt: '2026-12-07T08:00:00.000Z',
        runId: 'run-pr-1',
        git: {
          headCommit: '2222222222222222222222222222222222222222',
          branch: 'feat/pr-proof',
          worktreeDirty: false,
          diffSha256: sha256Hex('diff'),
          changedFiles: ['src/index.ts'],
        },
        ledger: { status: 'valid', entries: 4, lastMutationSeq: 2, tailMac: 'b'.repeat(64), findingsCount: 0 },
        verifiedChecks: [
          {
            conditionId: 'test',
            command: 'npm test',
            exitCode: 0,
            outcome: 'passed',
            eventSeq: 4,
            mutationSeq: 2,
            ledgerSeq: 4,
            ledgerMac: 'c'.repeat(64),
          },
        ],
        boundary: { sandbox: 'seatbelt', sandboxNetwork: 'deny', permissionMode: 'default', policyDigest: sha256Hex('p') },
        z3: {
          verdict: 'proved',
          fingerprint: sha256Hex('fp'),
          solver: 'z3-wasm',
          properties: [
            { id: 'deny-precedence', status: 'proved' },
            { id: 'secret-reach', status: 'proved' },
          ],
        },
        provenance: {
          tainted: false,
          taintReasons: [],
          stepsCount: 3,
          networkStepsCount: 0,
          sovereignConsultations: [{ payloadSha256: sha256Hex('sov'), detail: 'Sovereign Z3 proved' }],
        },
      },
      keyPair,
    );
    const cleanPath = path.join(dir, 'pr-proof.json');
    const pubKeyPath = path.join(dir, 'trusted.pub');
    fs.writeFileSync(cleanPath, JSON.stringify(cleanBundle));
    fs.writeFileSync(pubKeyPath, keyPair.publicKeyPem);

    const passRun = fakePorts(path.join(dir, 'home'), dir);
    const passCode = await verifyPrTraceBundle(passRun.ports, cleanPath, {
      publicKey: pubKeyPath,
      checkGit: false,
      requireChecks: true,
      requireZ3: true,
      requireUntainted: true,
      json: true,
    });
    expect(passCode).toBe(0);
    const passJson = JSON.parse(passRun.stdout.join('')) as {
      ok: boolean;
      checksPassed: boolean;
      z3Proved: boolean;
      untainted: boolean;
    };
    expect(passJson).toMatchObject({ ok: true, checksPassed: true, z3Proved: true, untainted: true });

    const taintedBundle = signPrProofBundle(
      {
        ...cleanBundle.payload,
        verifiedChecks: [],
        provenance: {
          ...cleanBundle.payload.provenance,
          tainted: true,
          taintReasons: ['mcp'],
        },
      },
      keyPair,
    );
    const taintedPath = path.join(dir, 'tainted-pr-proof.json');
    fs.writeFileSync(taintedPath, JSON.stringify(taintedBundle));

    const failRun = fakePorts(path.join(dir, 'home'), dir);
    const failCode = await verifyPrTraceBundle(failRun.ports, taintedPath, {
      checkGit: false,
      requireChecks: true,
      requireZ3: true,
      requireUntainted: true,
      json: false,
    });
    expect(failCode).toBe(1);
    expect(failRun.stdout.join('')).toContain('INVALID');
    expect(failRun.stdout.join('')).toContain('require');

    await expect(
      verifyPrTraceBundle(fakePorts(path.join(dir, 'home'), dir).ports, 'missing-bundle.json', {
        checkGit: false,
        requireChecks: false,
        requireZ3: false,
        requireUntainted: false,
        json: false,
      }),
    ).rejects.toThrow(/cannot read PR proof bundle "missing-bundle.json": file does not exist/);

    await expect(
      verifyTraceAttestation(fakePorts(path.join(dir, 'home'), dir).ports, dir, {
        checkGit: false,
        json: false,
      }),
    ).rejects.toThrow(/path is a folder/);

    const malformedPath = path.join(dir, 'malformed.json');
    fs.writeFileSync(malformedPath, '{not-valid-json');
    const malformedRun = fakePorts(path.join(dir, 'home'), dir);
    const malformedCode = await verifyPrTraceBundle(malformedRun.ports, malformedPath, {
      checkGit: false,
      requireChecks: false,
      requireZ3: false,
      requireUntainted: false,
      json: true,
    });
    expect(malformedCode).toBe(1);
    const malformedJson = JSON.parse(malformedRun.stdout.join('')) as { ok: boolean; findings: string[] };
    expect(malformedJson.ok).toBe(false);
    expect(malformedJson.findings[0]).toContain('Invalid JSON');

    await expect(
      verifyPrTraceBundle(fakePorts(path.join(dir, 'home'), dir).ports, cleanPath, {
        publicKey: 'missing.pub',
        checkGit: false,
        requireChecks: false,
        requireZ3: false,
        requireUntainted: false,
        json: false,
      }),
    ).rejects.toThrow(/cannot read public key "missing.pub": file does not exist/);

    await expect(
      verifyPrTraceBundle(fakePorts(path.join(dir, 'home'), dir).ports, cleanPath, {
        checkGit: true,
        requireChecks: false,
        requireZ3: false,
        requireUntainted: false,
        json: false,
      }),
    ).rejects.toThrow(/folder is not inside a git worktree/);
  });
});
