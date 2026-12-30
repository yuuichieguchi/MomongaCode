import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUTH_MODE,
  DEFAULT_GPU,
  DEFAULT_MAX_MINUTES,
  DEFAULT_MODEL,
  EXIT_FAILED,
  EXIT_INTERRUPTED,
  EXIT_PASSED,
  EXIT_PREFLIGHT,
  EXIT_STOP_FAILED,
  buildRemoteBootstrapScript,
  buildSshTunnelArgs,
  createWorkspace,
  isCheckSessionName,
  parseColabCheckArgs,
  parseColabSessions,
  runColabRealCheck,
  runNodeCommand,
} from './colab-real-check.ts';
import type { ColabCheckDeps, ColabCheckWorkspace, CommandResult, ManagedProcess } from './colab-real-check.ts';
import { createTempRoot, removeTempRoot } from './support/temp.ts';

type FakeColabOptions = {
  initialSessions?: readonly string[];
  failPreflight?: string;
  failNew?: string;
  failBootstrap?: boolean;
  failPrompt?: boolean;
  failPty?: boolean;
  refuseStopFor?: ReadonlySet<string>;
  missingColab?: boolean;
  missingSsh?: boolean;
  missingBundle?: boolean;
  missingSshKey?: boolean;
  interruptAtStep?: 'exec' | 'prompt';
};

const makeHarness = (root: string, options: FakeColabOptions = {}) => {
  const activeSessions = new Set(options.initialSessions ?? []);
  const calls: string[] = [];
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const listeners = new Map<'SIGINT' | 'SIGTERM', Set<() => void>>();
  let workspaceCleaned = false;
  let tunnelKilled = false;

  const formatSessions = (): string => {
    if (activeSessions.size === 0) return '[colab] No active sessions found on server.\n';
    return [...activeSessions]
      .map((name) => `[${name}] m-s-${name} | Hardware: G4 | Shape: STANDARD | Variant: GPU`)
      .join('\n')
      .concat('\n');
  };

  const triggerSignal = (sig: 'SIGINT' | 'SIGTERM'): void => {
    for (const listener of listeners.get(sig) ?? []) listener();
  };

  const fakeProcess = (): ManagedProcess => {
    let exitCode: number | null = null;
    let resolveExit: ((res: CommandResult) => void) | undefined;
    const exited = new Promise<CommandResult>((resolve) => {
      resolveExit = resolve;
    });
    return {
      pid: 42424,
      stdoutText: () => '',
      stderrText: () => '',
      exitCode: () => exitCode,
      exited,
      kill: () => {
        tunnelKilled = true;
        if (exitCode === null) {
          exitCode = 0;
          resolveExit?.({ code: 0, signal: 'SIGTERM', stdout: '', stderr: '' });
        }
      },
    };
  };

  const deps: ColabCheckDeps = {
    repoRoot: root,
    platform: 'darwin',
    arch: 'arm64',
    homeDir: root,
    env: { PATH: '/usr/bin:/bin' },
    out: (text) => {
      stdoutChunks.push(text);
    },
    err: (text) => {
      stderrChunks.push(text);
    },
    which: (program) => {
      if (program === 'colab') return options.missingColab ? undefined : '/usr/local/bin/colab';
      if (program === 'ssh') return options.missingSsh ? undefined : '/usr/bin/ssh';
      return `/usr/bin/${program}`;
    },
    exists: (target) => {
      if (target.endsWith(path.join('packages', 'cli', 'dist', 'main.js'))) return !options.missingBundle;
      return true;
    },
    hasSshKey: () => !options.missingSshKey,
    runCommand: async (file, args) => {
      const cmd = `${file} ${args.join(' ')}`;
      calls.push(cmd);

      if (file.endsWith('colab')) {
        const subIndex = args[0] === '--auth' ? 2 : 0;
        const sub = args[subIndex];
        if (sub === 'sessions') {
          if (options.failPreflight !== undefined) {
            return { code: 1, signal: null, stdout: '', stderr: options.failPreflight };
          }
          return { code: 0, signal: null, stdout: formatSessions(), stderr: '' };
        }
        if (sub === 'new') {
          if (options.failNew !== undefined) {
            return { code: 1, signal: null, stdout: '', stderr: options.failNew };
          }
          const sIdx = args.indexOf('-s');
          const name = sIdx >= 0 ? args[sIdx + 1] : undefined;
          if (name !== undefined) activeSessions.add(name);
          return { code: 0, signal: null, stdout: '[colab] Session READY.\n', stderr: '' };
        }
        if (sub === 'exec') {
          if (options.interruptAtStep === 'exec') {
            triggerSignal('SIGINT');
            return { code: 0, signal: null, stdout: 'MOMONGA_COLAB_READY:{"ready":true}\n', stderr: '' };
          }
          if (options.failBootstrap) {
            return { code: 1, signal: null, stdout: '', stderr: 'bootstrap error' };
          }
          return { code: 0, signal: null, stdout: 'MOMONGA_COLAB_READY:{"ready":true}\n', stderr: '' };
        }
        if (sub === 'stop') {
          const sIdx = args.indexOf('-s');
          const name = sIdx >= 0 ? args[sIdx + 1] : undefined;
          if (name !== undefined && !(options.refuseStopFor?.has(name) ?? false)) {
            activeSessions.delete(name);
          }
          return { code: 0, signal: null, stdout: '[colab] Session terminated.\n', stderr: '' };
        }
      }

      if (args.includes('trust')) {
        return { code: 0, signal: null, stdout: '', stderr: '' };
      }
      if (args.includes('-p')) {
        if (options.interruptAtStep === 'prompt') {
          triggerSignal('SIGINT');
          return { code: 0, signal: null, stdout: 'OK', stderr: '' };
        }
        if (options.failPrompt) {
          return { code: 1, signal: null, stdout: '', stderr: 'model request failed' };
        }
        return { code: 0, signal: null, stdout: 'OK momonga colab check\n', stderr: '' };
      }
      if (args.includes('eval')) {
        return { code: 0, signal: null, stdout: '{"passed":1}\n', stderr: '' };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    },
    spawnProcess: (file, args) => {
      calls.push(`SPAWN ${file} ${args.join(' ')}`);
      return fakeProcess();
    },
    allocatePort: async () => 28_434,
    waitForHttp: async () => undefined,
    prepareWorkspace: ({ localPort, model }): ColabCheckWorkspace => {
      const wsRoot = path.join(root, `ws-${localPort}`);
      const home = path.join(wsRoot, 'home');
      const project = path.join(wsRoot, 'project');
      fs.mkdirSync(home, { recursive: true });
      fs.mkdirSync(project, { recursive: true });
      calls.push(`WORKSPACE port=${localPort} model=${model}`);
      return {
        root: wsRoot,
        home,
        project,
        fakeBin: path.join(wsRoot, 'fake-bin'),
        fakeBrowser: path.join(wsRoot, 'fake-bin', 'browser'),
        cleanup: () => {
          workspaceCleaned = true;
        },
      };
    },
    runPtySmoke: async () => {
      calls.push('PTY_SMOKE');
      if (options.failPty) throw new Error('sandbox check missing');
    },
    sleep: async () => undefined,
    nowMs: () => 1_000_000,
    onSignal: (sig, listener) => {
      const set = listeners.get(sig) ?? new Set();
      set.add(listener);
      listeners.set(sig, set);
    },
    offSignal: (sig, listener) => {
      listeners.get(sig)?.delete(listener);
    },
  };

  return {
    deps,
    calls,
    activeSessions,
    stdout: () => stdoutChunks.join(''),
    stderr: () => stderrChunks.join(''),
    wasWorkspaceCleaned: () => workspaceCleaned,
    wasTunnelKilled: () => tunnelKilled,
  };
};

describe('colab-real-check argument parsing and helpers', () => {
  it('uses defaults (G4, qwen3-coder:30b, 15m, oauth2) and validates flags', () => {
    const fixedDate = new Date('2026-11-28T03:04:05Z');
    const defaults = parseColabCheckArgs([], fixedDate);
    expect(defaults.gpu).toBe(DEFAULT_GPU);
    expect(defaults.model).toBe(DEFAULT_MODEL);
    expect(defaults.maxMinutes).toBe(DEFAULT_MAX_MINUTES);
    expect(defaults.auth).toBe(DEFAULT_AUTH_MODE);
    expect(defaults.session.startsWith('momonga-check-20261128-030405-')).toBe(true);

    const custom = parseColabCheckArgs(['--gpu', 'a100', '--model', 'llama3.3:70b', '--max-minutes', '30', '--auth', 'adc', '--session', 'momonga-check-manual', '--eval']);
    expect(custom).toMatchObject({ gpu: 'A100', model: 'llama3.3:70b', maxMinutes: 30, auth: 'adc', session: 'momonga-check-manual', runEval: true });

    expect(() => parseColabCheckArgs(['--gpu', 'V100'])).toThrow(/unsupported --gpu/);
    expect(() => parseColabCheckArgs(['--max-minutes', '31'])).toThrow(/between 1 and 30/);
    expect(() => parseColabCheckArgs(['--max-minutes', '0'])).toThrow(/between 1 and 30/);
    expect(() => parseColabCheckArgs(['--auth', 'magic'])).toThrow(/unsupported --auth/);
    expect(() => parseColabCheckArgs(['--session', 'bad name'])).toThrow(/--session/);
    expect(() => parseColabCheckArgs(['--unknown'])).toThrow(/unknown argument/);
  });

  it('parses colab sessions output and builds SSH tunnel + VM watchdog scripts', () => {
    const parsed = parseColabSessions(
      [
        '[momonga-check-1] m-s-abc | Hardware: G4 | Shape: STANDARD | Variant: GPU',
        '[other-notebook] m-s-def | Hardware: T4 | Shape: HIGH_RAM | Variant: GPU',
        '[?] m-s-orphan | Hardware: A100 | Shape: STANDARD | Variant: GPU',
      ].join('\n'),
    );
    expect(parsed.map((p) => ({ name: p.name, hardware: p.hardware }))).toEqual([
      { name: 'momonga-check-1', hardware: 'G4' },
      { name: 'other-notebook', hardware: 'T4' },
      { name: '?', hardware: 'A100' },
    ]);
    expect(isCheckSessionName('momonga-check-1')).toBe(true);
    expect(isCheckSessionName('other-notebook')).toBe(false);

    const sshArgs = buildSshTunnelArgs({
      colabBin: '/usr/local/bin/colab',
      auth: 'oauth2',
      session: 'momonga-check-1',
      localPort: 19_000,
    });
    expect(sshArgs).toContain('127.0.0.1:19000:127.0.0.1:11434');
    expect(sshArgs.some((arg) => arg.includes('--proxy-mode') && arg.includes('--rm') && arg.includes('momonga-check-1'))).toBe(true);

    const script = buildRemoteBootstrapScript({ model: 'qwen3-coder:30b', maxMinutes: 12 });
    expect(script).toContain('HARD_TTL_SECONDS = 720');
    expect(script).toContain('MODEL_NAME = "qwen3-coder:30b"');
    expect(script).toContain('OLLAMA_CONTEXT_LENGTH');
    expect(script).toContain('32768');
    expect(script).toContain('warming up');
    expect(script).toContain('/api/chat');
    expect(script).toContain('start_new_session=True');
    expect(script).toContain('os.kill(kernel_pid, sig)');
  });

  it('allocates temp home under shortTempBase so Unix socket paths stay well below 90 bytes', async () => {
    const root = createTempRoot();
    try {
      const ws = createWorkspace({
        localPort: 19_000,
        model: 'qwen3-coder:30b',
        repoRoot: root,
        platform: process.platform,
        arch: process.arch,
      });
      try {
        const socketPath = path.join(ws.home, '.momonga', 'run', 'g1', 'supervisor.sock');
        expect(Buffer.byteLength(socketPath)).toBeLessThan(90);
        const settingsPath = path.join(ws.home, '.momonga', 'settings.json');
        expect(fs.existsSync(settingsPath)).toBe(true);
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
          models: { connections: Array<{ adapter: string; baseUrl: string; models: Array<{ capabilities: { maxOutputTokens: number } }> }> };
        };
        expect(settings.models.connections[0]?.adapter).toBe('ollama');
        expect(settings.models.connections[0]?.baseUrl).toBe('http://127.0.0.1:19000');
        expect(settings.models.connections[0]?.models[0]?.capabilities.maxOutputTokens).toBe(8_192);
      } finally {
        await ws.cleanup();
      }
    } finally {
      await removeTempRoot(root);
    }
  });

  it('runNodeCommand closes child stdin so momonga -p never blocks waiting for piped EOF', async () => {
    const result = await runNodeCommand(
      process.execPath,
      ['-e', 'let n = 0; process.stdin.on("data", (c) => { n += c.length; }); process.stdin.on("end", () => { console.log("EOF:" + n); });'],
      { timeoutMs: 5_000 },
    );
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('EOF:0');
  });
});

describe('colab-real-check lifecycle and leak prevention', () => {
  it('supports --dry-run without invoking colab or ssh', async () => {
    const root = createTempRoot();
    try {
      const h = makeHarness(root);
      const code = await runColabRealCheck(['--dry-run', '--session', 'momonga-check-dry'], h.deps);
      expect(code).toBe(EXIT_PASSED);
      expect(h.calls).toEqual([]);
      expect(h.stdout()).toContain('momonga-check-dry');
      expect(h.stdout()).toContain('G4');
      expect(h.stdout()).toContain('--proxy-mode');
    } finally {
      await removeTempRoot(root);
    }
  });

  it('runs the full lifecycle and confirms session termination in colab sessions', async () => {
    const root = createTempRoot();
    try {
      const h = makeHarness(root);
      const code = await runColabRealCheck(['--session', 'momonga-check-run1', '--eval'], h.deps);
      expect(code).toBe(EXIT_PASSED);
      expect(h.activeSessions.size).toBe(0);
      expect(h.wasWorkspaceCleaned()).toBe(true);
      expect(h.wasTunnelKilled()).toBe(true);
      expect(h.calls.some((c) => c.includes('new -s momonga-check-run1 --gpu G4'))).toBe(true);
      expect(h.calls.some((c) => c.includes('stop -s momonga-check-run1'))).toBe(true);
      expect(h.calls.some((c) => c.includes('PTY_SMOKE'))).toBe(true);
      expect(h.calls.some((c) => c.includes('eval'))).toBe(true);
      expect(h.stdout()).toContain('verified session "momonga-check-run1" is no longer active');
    } finally {
      await removeTempRoot(root);
    }
  });

  it('stops and verifies the Colab session even when verification fails', async () => {
    const root = createTempRoot();
    try {
      const h = makeHarness(root, { failPty: true });
      const code = await runColabRealCheck(['--session', 'momonga-check-fail'], h.deps);
      expect(code).toBe(EXIT_FAILED);
      expect(h.activeSessions.size).toBe(0);
      expect(h.wasWorkspaceCleaned()).toBe(true);
      expect(h.wasTunnelKilled()).toBe(true);
      expect(h.calls.some((c) => c.includes('stop -s momonga-check-fail'))).toBe(true);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('stops and verifies the Colab session on SIGINT and exits 130', async () => {
    const root = createTempRoot();
    try {
      const h = makeHarness(root, { interruptAtStep: 'prompt' });
      const code = await runColabRealCheck(['--session', 'momonga-check-int'], h.deps);
      expect(code).toBe(EXIT_INTERRUPTED);
      expect(h.activeSessions.size).toBe(0);
      expect(h.wasTunnelKilled()).toBe(true);
      expect(h.calls.some((c) => c.includes('stop -s momonga-check-int'))).toBe(true);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('retries stop 3 times and returns exit code 3 with a loud manual stop command if session persists', async () => {
    const root = createTempRoot();
    try {
      const h = makeHarness(root, { refuseStopFor: new Set(['momonga-check-stuck']) });
      const code = await runColabRealCheck(['--session', 'momonga-check-stuck'], h.deps);
      expect(code).toBe(EXIT_STOP_FAILED);
      const stopCalls = h.calls.filter((c) => c.includes('stop -s momonga-check-stuck'));
      expect(stopCalls).toHaveLength(3);
      expect(h.stderr()).toContain('CRITICAL: Colab session "momonga-check-stuck" is STILL active');
      expect(h.stderr()).toContain('colab --auth=oauth2 stop -s momonga-check-stuck');
    } finally {
      await removeTempRoot(root);
    }
  });

  it('exits 2 without calling stop when auth or quota fails before allocation', async () => {
    const root = createTempRoot();
    try {
      const hAuth = makeHarness(root, { failPreflight: '401 Unauthorized: OAuth login required' });
      expect(await runColabRealCheck(['--session', 'momonga-check-auth'], hAuth.deps)).toBe(EXIT_PREFLIGHT);
      expect(hAuth.calls.some((c) => c.includes('new '))).toBe(false);
      expect(hAuth.calls.some((c) => c.includes('stop '))).toBe(false);

      const hQuota = makeHarness(root, { failNew: '400 Backend rejected accelerator G4: no quota' });
      expect(await runColabRealCheck(['--session', 'momonga-check-quota'], hQuota.deps)).toBe(EXIT_PREFLIGHT);
      expect(hQuota.calls.some((c) => c.includes('stop '))).toBe(false);
    } finally {
      await removeTempRoot(root);
    }
  });

  it('--cleanup stops only momonga-check-* sessions and leaves unrelated sessions alone', async () => {
    const root = createTempRoot();
    try {
      const h = makeHarness(root, { initialSessions: ['momonga-check-old-1', 'momonga-check-old-2', 'user-notebook'] });
      const code = await runColabRealCheck(['--cleanup'], h.deps);
      expect(code).toBe(EXIT_PASSED);
      expect([...h.activeSessions]).toEqual(['user-notebook']);
      expect(h.calls.some((c) => c.includes('stop -s momonga-check-old-1'))).toBe(true);
      expect(h.calls.some((c) => c.includes('stop -s momonga-check-old-2'))).toBe(true);
      expect(h.calls.some((c) => c.includes('stop -s user-notebook'))).toBe(false);
    } finally {
      await removeTempRoot(root);
    }
  });
});
