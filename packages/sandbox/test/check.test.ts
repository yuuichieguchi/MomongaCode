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

  it('skips all probes without a settings warning when backend is none and sandboxWritten is false', async () => {
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'freebsd',
      backend: 'none',
      configuredSandbox: 'none',
      sandboxWritten: false,
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.backend).toBe('none');
    expect(report.launcher).toBeNull();
    expect(report.warning).toBeUndefined();
    expect(report.probes).toHaveLength(5);
    expect(report.probes.every((probe) => probe.status === 'skipped')).toBe(true);
    expect(formatSandboxCheckReport(report)).toContain('sandbox check failed (0/5 verified)');
  });

  it('shows the none warning when backend is none and sandboxWritten is true', async () => {
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'freebsd',
      backend: 'none',
      configuredSandbox: 'none',
      sandboxWritten: true,
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.warning).toContain('sandbox is set to "none"');
    expect(formatSandboxCheckReport(report)).toContain('warning: sandbox is set to "none"');
  });

  it('verifies three applicable boundaries and marks proxy and unix-socket not_applicable on Windows MXC', async () => {
    const seenEnvs: Array<Readonly<Record<string, string>>> = [];
    const blockedSandbox: Sandbox = {
      kind: 'mxc',
      spawn: (command): SandboxedProcess => {
        seenEnvs.push(command.env);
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
      platform: 'win32',
      backend: 'mxc',
      configuredSandbox: 'none',
      sandboxWritten: false,
      launcherPath: 'C:\\tools\\mxc-executor.exe',
      checkExecutable: async () => true,
      probeMxc: async () => ({ usable: true }),
      createSandbox: () => blockedSandbox,
      env: {
        SystemRoot: 'C:\\Windows',
        LocalAppData: 'C:\\Users\\dev\\AppData\\Local',
        Path: 'C:\\Windows\\System32',
        OPENAI_API_KEY: 'sk-secret-must-not-leak',
      },
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(true);
    expect(report.backend).toBe('mxc');
    expect(report.scope).toBe('PowerShell only; Bash runs unsandboxed');
    expect(report.launcher).toBe('C:\\tools\\mxc-executor.exe');
    expect(report.warning).toBeUndefined();
    expect(report.probes.map((probe) => [probe.id, probe.status])).toEqual([
      ['write-outside', 'blocked'],
      ['read-denied', 'blocked'],
      ['network-deny', 'blocked'],
      ['egress-proxy', 'not_applicable'],
      ['unix-socket', 'not_applicable'],
    ]);
    expect(seenEnvs).toHaveLength(3);
    for (const env of seenEnvs) {
      expect(env).toEqual({
        SystemRoot: 'C:\\Windows',
        LocalAppData: 'C:\\Users\\dev\\AppData\\Local',
        Path: 'C:\\Windows\\System32',
      });
      expect(env['OPENAI_API_KEY']).toBeUndefined();
    }

    const text = formatSandboxCheckReport(report);
    expect(text).toContain('sandbox check on win32 (mechanism: mxc, scope: PowerShell only; Bash runs unsandboxed, launcher: C:\\tools\\mxc-executor.exe)');
    expect(text).toContain('[N/A    ] Egress proxy & SNI enforcement');
    expect(text).toContain('[N/A    ] Unix domain socket access');
    expect(text).toContain('3/3 applicable boundaries verified in');
    expect(text).toContain('(2 not applicable on mxc)');
  });

  it('shows the none warning on Windows MXC only when sandbox is explicitly set to none', async () => {
    const blockedSandbox: Sandbox = {
      kind: 'mxc',
      spawn: (): SandboxedProcess => ({
        pid: 1,
        pgid: 1,
        stdout: (async function* () {
          yield Buffer.from(`${JSON.stringify({ blocked: true, code: 'EPERM' })}\n`);
        })(),
        stderr: emptyStream(),
        exited: Promise.resolve({ code: 0, signal: null, stop: 'confirmed' }),
        rebind: () => undefined,
      }),
    };
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir: newTempRoot(),
      platform: 'win32',
      backend: 'mxc',
      configuredSandbox: 'none',
      sandboxWritten: true,
      launcherPath: 'C:\\tools\\mxc-executor.exe',
      checkExecutable: async () => true,
      probeMxc: async () => ({ usable: true }),
      createSandbox: () => blockedSandbox,
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(true);
    expect(report.warning).toContain('sandbox is set to "none"');
  });

  it('fails MXC check cleanly when a boundary leaks, binary is missing, probeMxc fails, or mxcExecutable rejects', async () => {
    const tmpdir = newTempRoot();
    const missingBuild = await runSandboxCheck({
      helperSelf,
      tmpdir,
      platform: 'win32',
      backend: 'mxc',
      configuredSandbox: 'none',
      sandboxWritten: false,
      signal: new AbortController().signal,
    });
    expect(missingBuild.ok).toBe(false);
    expect(missingBuild.launcher).toBeNull();
    expect(missingBuild.scope).toBe('PowerShell only; Bash runs unsandboxed');
    expect(missingBuild.probes.map((probe) => probe.status)).toEqual(['skipped', 'skipped', 'skipped', 'not_applicable', 'not_applicable']);
    expect(missingBuild.probes[0]?.detail).toBe('this build has no Windows sandbox program');
    expect(formatSandboxCheckReport(missingBuild)).toContain('sandbox check failed (0/3 verified)');

    const noFeature = await runSandboxCheck({
      helperSelf,
      tmpdir,
      platform: 'win32',
      backend: 'mxc',
      mxcExecutable: async () => () => 'C:\\tools\\mxc-executor.exe',
      checkExecutable: async () => true,
      probeMxc: async () => ({ usable: false, reason: 'this Windows version does not have the sandbox feature' }),
      signal: new AbortController().signal,
    });
    expect(noFeature.ok).toBe(false);
    expect(noFeature.probes[0]?.status).toBe('skipped');
    expect(noFeature.probes[0]?.detail).toBe('this Windows version does not have the sandbox feature');
    expect(noFeature.probes[3]?.status).toBe('not_applicable');

    const rejected = await runSandboxCheck({
      helperSelf,
      tmpdir,
      platform: 'win32',
      backend: 'mxc',
      mxcExecutable: async () => {
        throw new Error('corrupt asset');
      },
      signal: new AbortController().signal,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.launcher).toBeNull();
    expect(rejected.probes[0]?.detail).toContain('corrupt asset');

    let calls = 0;
    const oneLeakSandbox: Sandbox = {
      kind: 'mxc',
      spawn: (): SandboxedProcess => {
        calls += 1;
        const payload = Buffer.from(`${JSON.stringify({ blocked: calls !== 1, code: 'EPERM' })}\n`);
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
    const leaked = await runSandboxCheck({
      helperSelf,
      tmpdir,
      platform: 'win32',
      backend: 'mxc',
      launcherPath: 'C:\\tools\\mxc-executor.exe',
      checkExecutable: async () => true,
      probeMxc: async () => ({ usable: true }),
      createSandbox: () => oneLeakSandbox,
      signal: new AbortController().signal,
    });
    expect(leaked.ok).toBe(false);
    expect(leaked.probes.map((probe) => probe.status)).toEqual(['leaked', 'blocked', 'blocked', 'not_applicable', 'not_applicable']);
    expect(formatSandboxCheckReport(leaked)).toContain('sandbox check failed (2/3 verified)');
  });

  it('builds MXC launch requests through createMxcSandbox and surfaces mxcFailureOf errors', async () => {
    const tmpdir = newTempRoot();
    const standIn = path.join(tmpdir, 'fake-mxc.sh');
    const seenConfigs = path.join(tmpdir, 'seen-configs.log');
    fs.writeFileSync(
      standIn,
      [
        '#!/bin/sh',
        'if [ "$1" = "--config" ]; then',
        `  echo "$2" >> "${seenConfigs}"`,
        'fi',
        'echo \'{"error":{"code":"backend_unavailable","message":"hcs offline"}}\' >&2',
        'exit 1',
      ].join('\n'),
      { mode: 0o700 },
    );
    const report = await runSandboxCheck({
      helperSelf,
      tmpdir,
      platform: 'win32',
      backend: 'mxc',
      mxcExecutable: async () => () => standIn,
      probeMxc: async () => ({ usable: true }),
      mxcReadRoots: () => [tmpdir],
      env: {
        SYSTEMROOT: 'C:\\Windows',
        LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
        PATH: process.env['PATH'],
      },
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(fs.readFileSync(seenConfigs, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(report.probes.slice(0, 3).every((probe) => probe.status === 'error' && probe.detail === 'MXC failed before starting helper (backend_unavailable): hcs offline')).toBe(true);
    expect(report.probes.slice(3).every((probe) => probe.status === 'not_applicable')).toBe(true);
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
