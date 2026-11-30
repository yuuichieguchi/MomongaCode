import { describe, expect, it } from 'vitest';
import type { ProbeRunner } from '@momonga/sandbox';
import { ShellNotFoundError } from '@momonga/tools';
import { sandboxKindUsability } from '../../src/process/sandbox-of.ts';
import type { SandboxUsabilityHost } from '../../src/process/sandbox-of.ts';

const LOOKED_FOR = 'the sandbox launchers looked for are /usr/bin/sandbox-exec (seatbelt) and /usr/bin/bwrap (bubblewrap)';
const NO_WINDOWS_PROGRAM = 'this build has no Windows sandbox program';
const BASH = '/bin/bash';

type Timer = { run: () => void; ms: number; cleared: boolean };

const fakeTiming = (): { timing: SandboxUsabilityHost['timing']; timers: Timer[] } => {
  const timers: Timer[] = [];
  return {
    timers,
    timing: {
      setTimeout: (run, ms) => {
        const timer = { run, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimeout: (handle) => {
        (handle as Timer).cleared = true;
      },
    },
  };
};

type Recorded = { checked: string[]; probed: { file: string; signal: AbortSignal }[]; mxcAsked: number };

const hostOf = (overrides: Partial<SandboxUsabilityHost> & { executable?: readonly string[]; probe?: ProbeRunner } = {}): { host: SandboxUsabilityHost; recorded: Recorded; timers: Timer[] } => {
  const recorded: Recorded = { checked: [], probed: [], mxcAsked: 0 };
  const { timing, timers } = fakeTiming();
  const executable = overrides.executable ?? [];
  const probe: ProbeRunner = overrides.probe ?? (async () => ({ status: 0, stderr: '' }));
  const host: SandboxUsabilityHost = {
    platform: 'darwin',
    isExecutable: async (file) => {
      recorded.checked.push(file);
      return executable.includes(file);
    },
    bashPath: async () => BASH,
    probeRun: (file, args, signal) => {
      recorded.probed.push({ file, signal });
      return probe(file, args, signal);
    },
    timing,
    ...overrides,
  };
  return { host, recorded, timers };
};

const signal = (): AbortSignal => new AbortController().signal;

describe('sandboxKindUsability', () => {
  it('counts none as usable without checking a file or starting a program', async () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const { host, recorded } = hostOf({ platform });
      expect(await sandboxKindUsability(host)('none', signal())).toEqual({ usable: true });
      expect(recorded).toEqual({ checked: [], probed: [], mxcAsked: 0 });
    }
  });

  it('counts seatbelt as usable when sandbox-exec is executable, with one file check and no program run', async () => {
    const { host, recorded } = hostOf({ executable: ['/usr/bin/sandbox-exec'] });
    expect(await sandboxKindUsability(host)('seatbelt', signal())).toEqual({ usable: true });
    expect(recorded.checked).toEqual(['/usr/bin/sandbox-exec']);
    expect(recorded.probed).toEqual([]);
  });

  it('gives the runtime sentence for a missing sandbox-exec, cut before its set "sandbox" advice', async () => {
    const { host } = hostOf({ platform: 'linux' });
    expect(await sandboxKindUsability(host)('seatbelt', signal())).toEqual({ usable: false, reason: `sandbox-exec is not available at /usr/bin/sandbox-exec; ${LOOKED_FOR}` });
  });

  it('gives the runtime sentence for a missing bwrap on macOS and starts no program', async () => {
    const { host, recorded } = hostOf({ executable: ['/usr/bin/sandbox-exec'] });
    expect(await sandboxKindUsability(host)('bubblewrap', signal())).toEqual({ usable: false, reason: `bwrap is not available at /usr/bin/bwrap; ${LOOKED_FOR}` });
    expect(recorded.checked).toEqual(['/usr/bin/bwrap']);
    expect(recorded.probed).toEqual([]);
  });

  it('counts bubblewrap as usable when bwrap is executable and its probe ends with status 0, and clears the bound', async () => {
    const { host, recorded, timers } = hostOf({ platform: 'linux', executable: ['/usr/bin/bwrap'] });
    expect(await sandboxKindUsability(host)('bubblewrap', signal())).toEqual({ usable: true });
    expect(recorded.probed.map((call) => call.file)).toEqual(['/usr/bin/bwrap']);
    expect(timers.map((timer) => [timer.ms, timer.cleared])).toEqual([[5000, true]]);
  });

  it('gives the runtime sentence of a failing bwrap probe, cut before its set "sandbox" advice', async () => {
    const { host } = hostOf({ platform: 'linux', executable: ['/usr/bin/bwrap'], probe: async () => ({ status: 1, stderr: 'bwrap: No permissions to create new namespace\n' }) });
    expect(await sandboxKindUsability(host)('bubblewrap', signal())).toEqual({ usable: false, reason: 'bwrap at /usr/bin/bwrap cannot create a sandbox on this host: bwrap: No permissions to create new namespace' });
  });

  it('bounds the bwrap probe at 5 seconds: the probe is aborted and the kind is unusable with the no-answer reason', async () => {
    const { host, recorded, timers } = hostOf({
      platform: 'linux',
      executable: ['/usr/bin/bwrap'],
      probe: (_file, _args, probeSignal) => new Promise((_resolve, reject) => probeSignal.addEventListener('abort', () => reject(probeSignal.reason), { once: true })),
    });
    const answer = sandboxKindUsability(host)('bubblewrap', signal());
    await expect.poll(() => timers.length).toBe(1);
    expect(timers[0]?.ms).toBe(5000);
    expect(recorded.probed[0]?.signal.aborted).toBe(false);
    timers[0]?.run();
    expect(await answer).toEqual({ usable: false, reason: 'bwrap did not answer within 5 seconds' });
    expect(recorded.probed[0]?.signal.aborted).toBe(true);
  });

  it('counts bubblewrap as unusable with the runtime sentence when bash is not found, and starts no program', async () => {
    const missing = 'bash was not found on this machine';
    const { host, recorded, timers } = hostOf({ platform: 'linux', executable: ['/usr/bin/bwrap'], bashPath: async () => { throw new ShellNotFoundError(missing); } });
    expect(await sandboxKindUsability(host)('bubblewrap', signal())).toEqual({ usable: false, reason: missing });
    expect(recorded.probed).toEqual([]);
    expect(timers).toEqual([]);
  });

  it('counts mxc as unusable off Windows without asking the mxc probe', async () => {
    for (const platform of ['darwin', 'linux'] as const) {
      let asked = 0;
      const { host } = hostOf({ platform, mxcProbe: async () => { asked += 1; return { usable: true, executable: () => 'C:\\mxc.exe' }; } });
      expect(await sandboxKindUsability(host)('mxc', signal())).toEqual({ usable: false, reason: NO_WINDOWS_PROGRAM });
      expect(asked).toBe(0);
    }
  });

  it('counts mxc on Windows as the mxc probe says', async () => {
    const usable = hostOf({ platform: 'win32', mxcProbe: async () => ({ usable: true, executable: () => 'C:\\mxc.exe' }) });
    expect(await sandboxKindUsability(usable.host)('mxc', signal())).toEqual({ usable: true });
    const refused = hostOf({ platform: 'win32', mxcProbe: async () => ({ usable: false, reason: 'the Windows sandbox did not answer within 5 seconds' }) });
    expect(await sandboxKindUsability(refused.host)('mxc', signal())).toEqual({ usable: false, reason: 'the Windows sandbox did not answer within 5 seconds' });
    const absent = hostOf({ platform: 'win32' });
    expect(await sandboxKindUsability(absent.host)('mxc', signal())).toEqual({ usable: false, reason: NO_WINDOWS_PROGRAM });
  });
});
