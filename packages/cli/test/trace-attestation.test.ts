import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_SCHEMA_VERSION,
  generateAttestationKeyPair,
  nodeFileSystem,
  sha256Hex,
  signAttestation,
} from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import { showAttestationPublicKey, verifyTraceAttestation } from '../src/commands/trace.ts';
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
  it('exposes /trace attest, /trace verify-attestation, and /trace pubkey in TUI slash commands', () => {
    const trace = SHELL_SLASH_COMMANDS.find((cmd) => cmd.name === 'trace');
    expect(trace).toBeDefined();
    const names = (trace?.subcommands ?? []).map((sub) => sub.name);
    expect(names).toEqual(expect.arrayContaining(['verify', 'attest', 'verify-attestation', 'pubkey']));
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
});
