import { momongaPaths } from '@momonga/foundation';
import { describe, expect, it, vi } from 'vitest';
import { policyVerify } from '../src/commands/policy.ts';
import { sandboxCheck } from '../src/commands/sandbox.ts';
import type { CliPorts } from '../src/ports.ts';
import { UsageError } from '../src/usage-error.ts';

const portsOf = (overrides: Partial<CliPorts> = {}): { ports: CliPorts; stdout: string[]; stderr: string[] } => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const ports = {
    version: '0.4.3',
    platform: process.platform,
    env: {},
    cwd: '/tmp/work',
    home: '/tmp/home',
    interrupt: new AbortController().signal,
    stdout: { write: (text: string) => void stdout.push(text) },
    stderr: { write: (text: string) => void stderr.push(text) },
    ...overrides,
  } as unknown as CliPorts;
  return { ports, stdout, stderr };
};

const sampleVerificationReport = (exitCode: 0 | 1): Record<string, unknown> => ({
  mode: 'manual',
  ruleCount: 1,
  solver: 'Z3 4.15.0',
  results: [],
  mismatches: [],
  timings: [],
  outsideProof: [],
  unixSockets: { kind: 'limited', allowed: [] },
  exitCode,
});

describe('momonga policy verify --file', () => {
  it('verifies files offline via ports.verifyPolicyFiles without touching the daemon', async () => {
    const verifyPolicyFiles = vi.fn(async () => ({
      format: 'settings-json' as const,
      files: ['/tmp/work/.claude/settings.json'],
      report: sampleVerificationReport(0),
      text: 'No rule is refuted',
      exitCode: 0 as const,
    }));
    const { ports, stdout } = portsOf({ verifyPolicyFiles });
    const paths = momongaPaths(ports.home, ports.platform, ports.env);

    const code = await policyVerify(ports, paths, {
      json: false,
      secrets: ['~/vault'],
      mode: 'plan',
      files: ['.claude/settings.json'],
      format: 'settings-json',
    });

    expect(code).toBe(0);
    expect(verifyPolicyFiles).toHaveBeenCalledWith({
      files: ['.claude/settings.json'],
      format: 'settings-json',
      home: '/tmp/home',
      cwd: '/tmp/work',
      secrets: ['/tmp/home/vault'],
      modeOverride: 'plan',
      signal: ports.interrupt,
    });
    expect(stdout.join('')).toBe('No rule is refuted\n');
  });

  it('prints JSON with files and format when --json is set', async () => {
    const verifyPolicyFiles = vi.fn(async () => ({
      format: 'opencode-json' as const,
      files: ['/tmp/work/opencode.jsonc'],
      report: sampleVerificationReport(1),
      text: 'Refuted',
      exitCode: 1 as const,
    }));
    const { ports, stdout } = portsOf({ verifyPolicyFiles });
    const paths = momongaPaths(ports.home, ports.platform, ports.env);

    const code = await policyVerify(ports, paths, { json: true, secrets: [], files: ['opencode.jsonc'] });
    expect(code).toBe(1);
    expect(JSON.parse(stdout.join(''))).toEqual({
      ...sampleVerificationReport(1),
      files: ['/tmp/work/opencode.jsonc'],
      format: 'opencode-json',
    });
  });

  it('rejects --file with --mandate, --format without --file, and maps PolicyFileError to UsageError', async () => {
    const { ports } = portsOf({
      verifyPolicyFiles: vi.fn(async () => {
        throw Object.assign(new Error('bad file'), { name: 'PolicyFileError' });
      }),
    });
    const paths = momongaPaths(ports.home, ports.platform, ports.env);

    await expect(policyVerify(ports, paths, { json: false, secrets: [], files: ['a.json'], mandate: 'release' })).rejects.toBeInstanceOf(UsageError);
    await expect(policyVerify(ports, paths, { json: false, secrets: [], format: 'settings-json' })).rejects.toBeInstanceOf(UsageError);
    await expect(policyVerify(ports, paths, { json: false, secrets: [], files: ['bad.json'] })).rejects.toBeInstanceOf(UsageError);
  });
});

describe('momonga sandbox check', () => {
  const outcomeOf = (ok: boolean) => {
    const report = {
      platform: 'darwin',
      backend: 'seatbelt',
      launcher: '/usr/bin/sandbox-exec',
      configuredSandbox: 'seatbelt',
      probes: [{ id: 'write-outside', title: 'Write outside workspace', status: ok ? 'blocked' : 'leaked', detail: 'checked', durationMs: 5 }],
      ok,
      durationMs: 5,
    };
    return { report, text: ok ? '1/1 boundaries verified' : 'sandbox check failed (0/1 verified)', ok };
  };

  it('returns exit 0 and prints formatted text when all boundaries hold', async () => {
    const { ports, stdout } = portsOf({ sandboxCheck: vi.fn(async () => outcomeOf(true)) });
    expect(await sandboxCheck(ports, false)).toBe(0);
    expect(stdout.join('')).toContain('1/1 boundaries verified');
  });

  it('returns exit 1 and prints JSON when --json is passed and check fails', async () => {
    const outcome = outcomeOf(false);
    const { ports, stdout } = portsOf({ sandboxCheck: vi.fn(async () => outcome) });
    expect(await sandboxCheck(ports, true)).toBe(1);
    expect(JSON.parse(stdout.join(''))).toEqual(outcome.report);
  });

  it('returns exit 0 and passes through MXC scope and not_applicable probes in --json output', async () => {
    const mxcReport = {
      platform: 'win32',
      backend: 'mxc',
      scope: 'PowerShell only; Bash runs unsandboxed',
      launcher: 'C:\\mxc-executor.exe',
      configuredSandbox: 'mxc',
      probes: [
        { id: 'write-outside', title: 'Write outside workspace', status: 'blocked', detail: 'denied', durationMs: 4 },
        { id: 'read-denied', title: 'Read denied secret path', status: 'blocked', detail: 'denied', durationMs: 4 },
        { id: 'network-deny', title: 'Direct outbound network (deny)', status: 'blocked', detail: 'refused', durationMs: 4 },
        { id: 'egress-proxy', title: 'Egress proxy & SNI enforcement', status: 'not_applicable', detail: 'MXC does not support named-host egress proxies', durationMs: 0 },
        { id: 'unix-socket', title: 'Unix domain socket access', status: 'not_applicable', detail: 'MXC does not restrict Unix domain sockets', durationMs: 0 },
      ],
      ok: true,
      durationMs: 12,
    };
    const { ports, stdout } = portsOf({
      sandboxCheck: vi.fn(async () => ({
        report: mxcReport,
        text: '3/3 applicable boundaries verified in 12 ms (2 not applicable on mxc)',
        ok: true,
      })),
    });
    expect(await sandboxCheck(ports, true)).toBe(0);
    expect(JSON.parse(stdout.join(''))).toEqual(mxcReport);
  });
});
