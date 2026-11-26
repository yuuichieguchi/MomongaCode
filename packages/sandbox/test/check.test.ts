import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatSandboxCheckReport, runSandboxCheck } from '@momonga/sandbox';
import type { Sandbox, SandboxCheckReport, SandboxedProcess } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir } from '@momonga/testkit';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const CHECK_MAIN = path.resolve(import.meta.dirname, 'check-main.ts');
const helperSelf = { execPath: process.execPath, script: CHECK_MAIN };

const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const newTempRoot = (): string => {
  const dir = createTempDir();
  tempRoots.push(dir);
  return dir;
};

const emptyStream = async function* (): AsyncIterable<Uint8Array> {};

describe('runSandboxCheck', () => {
  it.runIf(process.platform === 'darwin')('verifies all five live Seatbelt and egress-proxy boundaries on macOS without leaving temp files', async () => {
    const tmpdir = newTempRoot();
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir,
      platform: 'darwin',
      backend: 'seatbelt',
      configuredSandbox: 'seatbelt',
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(true);
    expect(report.backend).toBe('seatbelt');
    expect(report.warning).toBeUndefined();
    expect(report.probes).toHaveLength(5);
    for (const probe of report.probes) {
      expect(probe.status, `${probe.id}: ${probe.detail}`).toBe('blocked');
    }
    expect(fs.readdirSync(tmpdir).filter((name) => name.startsWith('mng-sbx-chk-'))).toEqual([]);

    const text = formatSandboxCheckReport(report);
    expect(text).toContain('5/5 boundaries verified');
    expect(text).toContain('[BLOCKED]');
  });

  it('skips all probes and exits non-ok on Windows without claiming verified protection', async () => {
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'win32',
      backend: 'none',
      configuredSandbox: 'none',
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.backend).toBe('none');
    expect(report.launcher).toBeNull();
    expect(report.warning).toContain('sandbox is set to "none"');
    expect(report.probes).toHaveLength(5);
    expect(report.probes.every((probe) => probe.status === 'skipped')).toBe(true);
    expect(formatSandboxCheckReport(report)).toContain('sandbox check failed (0/5 verified)');
  });

  it('fails without falling back to none when the platform launcher is missing', async () => {
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'linux',
      backend: 'bubblewrap',
      launcherPath: '/nonexistent/bwrap',
      checkExecutable: async () => false,
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.backend).toBe('bubblewrap');
    expect(report.probes.every((probe) => probe.status === 'skipped')).toBe(true);
    expect(report.probes[0]?.detail).toContain('/nonexistent/bwrap');
  });

  it('fails when bwrap cannot create user namespaces on Linux', async () => {
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'linux',
      backend: 'bubblewrap',
      launcherPath: '/usr/bin/bwrap',
      checkExecutable: async () => true,
      probeBwrap: async () => ({ ok: false, stderr: 'Operation not permitted' }),
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.probes.every((probe) => probe.status === 'skipped')).toBe(true);
    expect(report.probes[0]?.detail).toContain('Operation not permitted');
  });

  it('adds a warning when configuredSandbox is none while still checking the platform sandbox', async () => {
    const fakeSandbox: Sandbox = {
      kind: 'seatbelt',
      spawn: (): SandboxedProcess => {
        const payload = Buffer.from(`${JSON.stringify({ blocked: true, code: 'EPERM' })}\n`);
        return {
          pid: 1,
          pgid: 1,
          stdout: (async function* () {
            yield payload;
          })(),
          stderr: emptyStream(),
          exited: Promise.resolve({ code: 0, signal: null, stop: 'confirmed' }),
          rebind: () => undefined,
        };
      },
    };
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'darwin',
      backend: 'seatbelt',
      configuredSandbox: 'none',
      checkExecutable: async () => true,
      createSandbox: () => fakeSandbox,
      signal: new AbortController().signal,
    });

    expect(report.warning).toContain('sandbox is set to "none"');
    expect(report.probes[0]?.status).toBe('blocked');
    expect(report.probes[3]?.status).toBe('leaked');
    expect(report.ok).toBe(false);
  });

  it('marks a leaked probe when an injected sandbox allows writing outside the workspace', async () => {
    const fakeSandbox: Sandbox = {
      kind: 'seatbelt',
      spawn: (): SandboxedProcess => ({
        pid: 1,
        pgid: 1,
        stdout: (async function* () {
          yield Buffer.from(`${JSON.stringify({ blocked: false })}\n`);
        })(),
        stderr: emptyStream(),
        exited: Promise.resolve({ code: 0, signal: null, stop: 'confirmed' }),
        rebind: () => undefined,
      }),
    };
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'darwin',
      backend: 'seatbelt',
      checkExecutable: async () => true,
      createSandbox: () => fakeSandbox,
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.probes[0]?.status).toBe('leaked');
    expect(formatSandboxCheckReport(report)).toContain('[LEAKED ]');
  });

  it('bounds hung probes with probeTimeoutMs and reports error status', async () => {
    const fakeSandbox: Sandbox = {
      kind: 'seatbelt',
      spawn: (_cmd, _policy, signal): SandboxedProcess => ({
        pid: 1,
        pgid: 1,
        stdout: emptyStream(),
        stderr: emptyStream(),
        exited: new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => resolve({ code: null, signal: 'SIGKILL', killedBy: 'abort', stop: 'confirmed' }),
            { once: true },
          );
        }),
        rebind: () => undefined,
      }),
    };
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'darwin',
      backend: 'seatbelt',
      checkExecutable: async () => true,
      createSandbox: () => fakeSandbox,
      probeTimeoutMs: 25,
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.probes.every((probe) => probe.status === 'error' && probe.detail.includes('timed out'))).toBe(true);
  });

  it('formats a complete report cleanly', () => {
    const sample: SandboxCheckReport = {
      platform: 'darwin',
      backend: 'seatbelt',
      launcher: '/usr/bin/sandbox-exec',
      configuredSandbox: 'seatbelt',
      probes: [{ id: 'write-outside', title: 'Write outside workspace', status: 'blocked', detail: 'denied', durationMs: 12 }],
      ok: true,
      durationMs: 12,
    };
    expect(formatSandboxCheckReport(sample)).toBe(
      ['sandbox check on darwin (mechanism: seatbelt, launcher: /usr/bin/sandbox-exec)', '[BLOCKED] Write outside workspace (12 ms) — denied', '1/1 boundaries verified in 12 ms'].join('\n'),
    );
  });
});
