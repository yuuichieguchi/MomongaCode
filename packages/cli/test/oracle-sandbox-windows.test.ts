import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError } from '@momonga/config';
import { ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import type { CommandResult, CommandRunner, LayoutLocks, MomongaPaths } from '@momonga/foundation';
import { workspaceCommandSandbox } from '@momonga/runtime';
import { childProtectionFor } from '@momonga/sandbox';
import { createTempDir, removeTempDir } from '@momonga/testkit';
import { createSandboxOf } from '../../runtime/src/process/sandbox-of.ts';
import { ABSENT_ANSWER, FAKE_EXECUTOR, NONE_BASH_ONLY, NO_FEATURE, NO_PROGRAM, USABLE_ANSWER, failureOf, mxcRefusalText, recordingRunner, unprotectedReasonOn } from '../../runtime/test/process/windows-sandbox-host.ts';

const temps: string[] = [];

afterEach(async () => {
  await Promise.all(temps.splice(0).map(removeTempDir));
});

const tempHome = (): string => {
  const dir = fs.realpathSync(createTempDir({ asHome: true }));
  temps.push(dir);
  return dir;
};

const NO_DECLARED_CREDENTIALS = { models: { connections: [] }, credentials: { env: [], keep: [], valuePatterns: [] } };

type Setting = 'none' | 'mxc' | 'seatbelt' | 'bubblewrap';

type OracleCase = { platform: NodeJS.Platform; setting: Setting; answer: CommandResult; sandboxExecPath?: string };

const onHostPlatform =
  (platform: NodeJS.Platform, home: string, sandboxExecPath: string | undefined): typeof createSandboxOf =>
  (host) =>
    createSandboxOf({ ...host, platform, noneProtection: childProtectionFor({ sandbox: 'none', home, platform, env: {}, bubblewrap: false }), ...(sandboxExecPath === undefined ? {} : { sandboxExecPath }) });

const oracle = async ({ platform, setting, answer, sandboxExecPath }: OracleCase) => {
  const home = tempHome();
  const env = { PATH: '/usr/bin:/bin', HOME: home };
  const warnings: string[] = [];
  const sources: string[] = [];
  const { run, runs } = recordingRunner(() => answer);
  const mxcExecutor = async (paths: Pick<MomongaPaths, 'executables'>, _locks: LayoutLocks) => {
    sources.push(paths.executables);
    return () => FAKE_EXECUTOR;
  };
  await ensureMomongaDirs(momongaPaths(home, process.platform, env));
  const input = { home, platform: process.platform, env, signal: new AbortController().signal, sandbox: setting, network: 'deny' as const, warn: (text: string) => warnings.push(text), credentialNaming: NO_DECLARED_CREDENTIALS, mxcExecutor, mxcProbeRunner: run as CommandRunner };
  const built = await failureOf(workspaceCommandSandbox(input as Parameters<typeof workspaceCommandSandbox>[0], onHostPlatform(platform, home, sandboxExecPath)));
  return { built, warnings, runs, sources, paths: momongaPaths(home, process.platform, env), home };
};

describe('the oracle of momonga evaluate refuses wherever the runtime refuses, and never builds a powershell slot (W9)', () => {
  it('Windows, explicit mxc, not usable: refused with the probe reason, the probe asked once with the executable built from the oracle\'s own paths', async () => {
    const seen = await oracle({ platform: 'win32', setting: 'mxc', answer: ABSENT_ANSWER });
    expect(seen.built instanceof ConfigError).toBe(true);
    expect((seen.built as Error).message).toBe(mxcRefusalText(NO_FEATURE, seen.paths.settingsFile));
    expect(seen.runs.map(({ file, args }) => ({ file, args }))).toEqual([{ file: FAKE_EXECUTOR, args: ['--probe'] }]);
    expect(seen.sources).toEqual([seen.paths.executables]);
    expect(seen.warnings).toEqual([]);
  });

  it('Windows, explicit mxc, usable: the bound none part is built with the bound none warn lines', async () => {
    const seen = await oracle({ platform: 'win32', setting: 'mxc', answer: USABLE_ANSWER });
    expect(seen.built).toBeUndefined();
    expect(seen.warnings).toEqual([NONE_BASH_ONLY, unprotectedReasonOn(seen.home, 'win32')]);
    expect(seen.runs).toHaveLength(1);
  });

  it('(unchanged) Windows, none: today\'s bound none and warn lines, no probe', async () => {
    const seen = await oracle({ platform: 'win32', setting: 'none', answer: USABLE_ANSWER });
    expect(seen.built).toBeUndefined();
    expect(seen.warnings).toEqual([NONE_BASH_ONLY, unprotectedReasonOn(seen.home, 'win32')]);
    expect(seen.runs).toEqual([]);
    expect(seen.sources).toEqual([]);
  });

  it('(unchanged) Windows, unset: the oracle input has no sandboxWritten, so unset is the none input; today\'s bound none and warn lines, no probe', async () => {
    const seen = await oracle({ platform: 'win32', setting: 'none', answer: ABSENT_ANSWER });
    expect(seen.built).toBeUndefined();
    expect(seen.warnings).toEqual([NONE_BASH_ONLY, unprotectedReasonOn(seen.home, 'win32')]);
    expect(seen.runs).toEqual([]);
    expect(seen.sources).toEqual([]);
  });

  for (const [setting, launcherName, launcherPath] of [
    ['seatbelt', 'sandbox-exec', '/nonexistent/sandbox-exec'],
    ['bubblewrap', 'bwrap', '/nonexistent/bwrap'],
  ] as const) {
    it(`(unchanged) Windows, ${setting} whose launcher is missing: refused with today's ConfigError naming the launchers looked for, and no probe`, async () => {
      const seen = await oracle({ platform: 'win32', setting, answer: USABLE_ANSWER, sandboxExecPath: launcherPath });
      expect(seen.built instanceof ConfigError).toBe(true);
      expect((seen.built as Error).message).toBe(
        `${launcherName} is not available at ${launcherPath}; the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap); set "sandbox": "none" in ${seen.paths.settingsFile} to run without a sandbox (Bash will then ask before every command)`,
      );
      expect(seen.warnings).toEqual([]);
      expect(seen.runs).toEqual([]);
      expect(seen.sources).toEqual([]);
    });
  }

  for (const platform of ['darwin', 'linux'] as const) {
    it(`(unchanged) ${platform}, explicit mxc: today's refusal with this build has no Windows sandbox program, no probe even when one would answer usable`, async () => {
      const seen = await oracle({ platform, setting: 'mxc', answer: USABLE_ANSWER });
      expect(seen.built instanceof ConfigError).toBe(true);
      expect((seen.built as Error).message).toBe(mxcRefusalText(NO_PROGRAM, seen.paths.settingsFile));
      expect(seen.runs).toEqual([]);
      expect(seen.sources).toEqual([]);
    });

    it(`(unchanged) ${platform}, none: today's bound none and warn lines, no probe`, async () => {
      const seen = await oracle({ platform, setting: 'none', answer: USABLE_ANSWER });
      expect(seen.built).toBeUndefined();
      expect(seen.warnings[0]).toBe(NONE_BASH_ONLY);
      expect(seen.runs).toEqual([]);
    });
  }
});
