import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MINIMAL_CHILD_PATH, releaseTargetOf, shortTempBase } from '@momonga/foundation';
import { stopSupervisorHolders } from '@momonga/testkit';
import { createFakePrograms, fakeBrowserOf, removeFakePrograms } from '../packages/testkit/src/fake-programs.ts';
import { createTerminalScreen } from '../packages/testkit/src/terminal-screen.ts';
import { RIPGREP_TARGETS, ripgrepCacheDir } from './ripgrep-release.ts';

export const SUPPORTED_GPUS = ['T4', 'L4', 'G4', 'A100', 'H100'] as const;
export type ColabGpu = (typeof SUPPORTED_GPUS)[number];

export const SUPPORTED_AUTH_MODES = ['oauth2', 'adc'] as const;
export type ColabAuthMode = (typeof SUPPORTED_AUTH_MODES)[number];

export const DEFAULT_GPU: ColabGpu = 'G4';
export const DEFAULT_MODEL = 'qwen3-coder:30b';
export const DEFAULT_MAX_MINUTES = 15;
export const HARD_MAX_MINUTES = 30;
export const DEFAULT_AUTH_MODE: ColabAuthMode = 'oauth2';
export const SESSION_PREFIX = 'momonga-check-';
export const DEFAULT_PROMPT = 'Reply with OK and the exact contents of hello.txt in this workspace.';

const SESSION_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const STOP_RETRY_LIMIT = 3;
const STOP_RETRY_DELAY_MS = 2_000;
const PREFLIGHT_TIMEOUT_MS = 30_000;
const NEW_SESSION_TIMEOUT_MS = 120_000;
const REMOTE_EXEC_TIMEOUT_MS = 600_000;
const TUNNEL_READY_TIMEOUT_MS = 45_000;
const PROMPT_CHECK_TIMEOUT_MS = 180_000;
const PTY_CHECK_TIMEOUT_MS = 90_000;
const EVAL_CHECK_TIMEOUT_MS = 180_000;
const STOP_COMMAND_TIMEOUT_MS = 30_000;
const REMOTE_OLLAMA_PORT = 11_434;

export const EXIT_PASSED = 0;
export const EXIT_FAILED = 1;
export const EXIT_PREFLIGHT = 2;
export const EXIT_STOP_FAILED = 3;
export const EXIT_INTERRUPTED = 130;

export class ColabCheckUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ColabCheckUsageError';
  }
}

export type ColabCheckOptions = {
  readonly gpu: ColabGpu;
  readonly model: string;
  readonly maxMinutes: number;
  readonly auth: ColabAuthMode;
  readonly session: string;
  readonly identity?: string;
  readonly prompt: string;
  readonly runEval: boolean;
  readonly cleanup: boolean;
  readonly dryRun: boolean;
  readonly help: boolean;
};

export type ColabSessionEntry = {
  readonly name: string;
  readonly endpoint: string;
  readonly hardware: string;
  readonly raw: string;
};

export type CommandResult = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type ManagedProcess = {
  readonly pid: number | undefined;
  readonly stdoutText: () => string;
  readonly stderrText: () => string;
  readonly exitCode: () => number | null;
  readonly exited: Promise<CommandResult>;
  kill(signal?: NodeJS.Signals): void;
};

export type ColabCheckWorkspace = {
  readonly root: string;
  readonly home: string;
  readonly project: string;
  readonly fakeBin: string;
  readonly fakeBrowser: string;
  readonly cleanup: () => Promise<void> | void;
};

export type ColabCheckDeps = {
  readonly repoRoot: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly which: (program: string) => string | undefined;
  readonly exists: (target: string) => boolean;
  readonly hasSshKey: (identity?: string) => boolean;
  readonly runCommand: (file: string, args: readonly string[], options?: { cwd?: string; env?: Readonly<Record<string, string | undefined>>; timeoutMs?: number }) => Promise<CommandResult>;
  readonly spawnProcess: (file: string, args: readonly string[], options?: { cwd?: string; env?: Readonly<Record<string, string | undefined>> }) => ManagedProcess;
  readonly allocatePort: () => Promise<number>;
  readonly waitForHttp: (url: string, options: { timeoutMs: number; isAborted: () => boolean; onAbort?: () => void; tunnelExited?: Promise<CommandResult> }) => Promise<void>;
  readonly prepareWorkspace: (options: { localPort: number; model: string; repoRoot: string; platform: NodeJS.Platform; arch: string }) => ColabCheckWorkspace;
  readonly runPtySmoke: (options: { cliBundle: string; workspace: ColabCheckWorkspace; env: Readonly<Record<string, string | undefined>>; timeoutMs: number; isAborted: () => boolean }) => Promise<void>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly nowMs: () => number;
  readonly onSignal: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => void;
  readonly offSignal: (signal: 'SIGINT' | 'SIGTERM', listener: () => void) => void;
};

export const COLAB_CHECK_USAGE = [
  'Usage: node scripts/colab-real-check.ts [options]',
  '',
  'Options:',
  `  --gpu <T4|L4|G4|A100|H100>   GPU variant (default: ${DEFAULT_GPU})`,
  `  --model <id>                 Ollama model id on Colab (default: ${DEFAULT_MODEL})`,
  `  --max-minutes <1..${HARD_MAX_MINUTES}>        Hard VM self-destruct limit in minutes (default: ${DEFAULT_MAX_MINUTES})`,
  `  --auth <oauth2|adc>          Colab CLI auth strategy (default: ${DEFAULT_AUTH_MODE})`,
  '  --session <name>             Session name (default: momonga-check-<timestamp>-<hex>)',
  '  --identity <path>            SSH identity file for colab ssh',
  '  --prompt <text>              Prompt for the one-shot CLI check',
  '  --eval                       Also run a minimal momonga eval smoke check',
  '  --cleanup                    Stop all leftover momonga-check-* sessions and exit',
  '  --dry-run                    Print planned commands without creating a Colab session',
  '  -h, --help                   Show this help text',
].join('\n');

const pad2 = (value: number): string => String(value).padStart(2, '0');

export const defaultSessionName = (now: Date = new Date(), suffix: string = randomBytes(2).toString('hex')): string => {
  const stamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}-${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}`;
  return `${SESSION_PREFIX}${stamp}-${suffix}`;
};

const isGpu = (value: string): value is ColabGpu => (SUPPORTED_GPUS as readonly string[]).includes(value);
const isAuthMode = (value: string): value is ColabAuthMode => (SUPPORTED_AUTH_MODES as readonly string[]).includes(value);

export const parseColabCheckArgs = (argv: readonly string[], now: Date = new Date()): ColabCheckOptions => {
  let gpu: ColabGpu = DEFAULT_GPU;
  let model = DEFAULT_MODEL;
  let maxMinutes = DEFAULT_MAX_MINUTES;
  let auth: ColabAuthMode = DEFAULT_AUTH_MODE;
  let session: string | undefined;
  let identity: string | undefined;
  let prompt = DEFAULT_PROMPT;
  let runEval = false;
  let cleanup = false;
  let dryRun = false;
  let help = false;

  const takeValue = (flag: string, index: number): string => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('-')) throw new ColabCheckUsageError(`${flag} requires a value`);
    return value;
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--eval') {
      runEval = true;
      continue;
    }
    if (arg === '--cleanup') {
      cleanup = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--gpu') {
      const normalized = takeValue(arg, index).toUpperCase();
      if (!isGpu(normalized)) throw new ColabCheckUsageError(`unsupported --gpu ${JSON.stringify(normalized)}; expected one of ${SUPPORTED_GPUS.join(', ')}`);
      gpu = normalized;
      index += 1;
      continue;
    }
    if (arg === '--model') {
      const value = takeValue(arg, index).trim();
      if (value === '') throw new ColabCheckUsageError('--model must not be empty');
      model = value;
      index += 1;
      continue;
    }
    if (arg === '--max-minutes') {
      const raw = takeValue(arg, index);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > HARD_MAX_MINUTES) {
        throw new ColabCheckUsageError(`--max-minutes must be an integer between 1 and ${HARD_MAX_MINUTES}, got ${JSON.stringify(raw)}`);
      }
      maxMinutes = parsed;
      index += 1;
      continue;
    }
    if (arg === '--auth') {
      const value = takeValue(arg, index);
      if (!isAuthMode(value)) throw new ColabCheckUsageError(`unsupported --auth ${JSON.stringify(value)}; expected oauth2 or adc`);
      auth = value;
      index += 1;
      continue;
    }
    if (arg === '--session') {
      const value = takeValue(arg, index);
      if (!SESSION_NAME_PATTERN.test(value)) throw new ColabCheckUsageError(`--session ${JSON.stringify(value)} must match ${String(SESSION_NAME_PATTERN)}`);
      session = value;
      index += 1;
      continue;
    }
    if (arg === '--identity') {
      identity = takeValue(arg, index);
      index += 1;
      continue;
    }
    if (arg === '--prompt') {
      const value = takeValue(arg, index);
      if (value.trim() === '') throw new ColabCheckUsageError('--prompt must not be empty');
      prompt = value;
      index += 1;
      continue;
    }
    throw new ColabCheckUsageError(`unknown argument: ${arg}`);
  }

  return {
    gpu,
    model,
    maxMinutes,
    auth,
    session: session ?? defaultSessionName(now),
    ...(identity === undefined ? {} : { identity }),
    prompt,
    runEval,
    cleanup,
    dryRun,
    help,
  };
};

const SESSION_LINE = /^\[([^\]]+)\]\s+(\S+)\s+\|\s+Hardware:\s*([^|]+?)\s*(?:\||$)/;

export const parseColabSessions = (stdout: string): ColabSessionEntry[] =>
  stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .flatMap((line) => {
      const match = SESSION_LINE.exec(line);
      if (match === null) return [];
      const [, name, endpoint, hardware] = match;
      if (name === undefined || endpoint === undefined || hardware === undefined) return [];
      return [{ name, endpoint, hardware: hardware.trim(), raw: line }];
    });

export const isCheckSessionName = (name: string): boolean => name.startsWith(SESSION_PREFIX);

export const shellQuote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

const privateKeyOf = (identity: string): string => (identity.endsWith('.pub') ? identity.slice(0, -4) : identity);

export const buildSshTunnelArgs = (options: {
  readonly colabBin: string;
  readonly auth: ColabAuthMode;
  readonly session: string;
  readonly localPort: number;
  readonly identity?: string;
}): string[] => {
  const proxyArgs = [
    options.colabBin,
    '--auth',
    options.auth,
    'ssh',
    '--proxy-mode',
    '--rm',
    '-s',
    options.session,
    ...(options.identity === undefined ? [] : ['--identity', options.identity]),
  ];
  const proxyCommand = proxyArgs.map(shellQuote).join(' ');
  return [
    '-N',
    '-L',
    `127.0.0.1:${options.localPort}:127.0.0.1:${REMOTE_OLLAMA_PORT}`,
    '-o',
    `ProxyCommand=${proxyCommand}`,
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'UserKnownHostsFile=/dev/null',
    '-o',
    'LogLevel=ERROR',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    ...(options.identity === undefined ? [] : ['-i', privateKeyOf(options.identity)]),
    'root@colab-runtime',
  ];
};

export const buildRemoteBootstrapScript = (options: { readonly model: string; readonly maxMinutes: number }): string => {
  const hardTtlSeconds = options.maxMinutes * 60;
  const modelLiteral = JSON.stringify(options.model);
  return [
    'import json',
    'import os',
    'import shutil',
    'import subprocess',
    'import sys',
    'import time',
    'import urllib.request',
    '',
    `HARD_TTL_SECONDS = ${hardTtlSeconds}`,
    `MODEL_NAME = ${modelLiteral}`,
    `OLLAMA_URL = 'http://127.0.0.1:${REMOTE_OLLAMA_PORT}'`,
    '',
    'kernel_pid = os.getppid()',
    'watchdog_code = """',
    'import os, signal, subprocess, sys, time',
    'ttl = int(sys.argv[1])',
    'kernel_pid = int(sys.argv[2])',
    'deadline = time.monotonic() + ttl',
    'while time.monotonic() < deadline:',
    '    time.sleep(5)',
    "subprocess.run(['pkill', '-TERM', '-f', 'ollama serve'], check=False)",
    'time.sleep(2)',
    "subprocess.run(['pkill', '-KILL', '-f', 'ollama serve'], check=False)",
    'for sig in (signal.SIGTERM, signal.SIGKILL):',
    '    try:',
    '        os.kill(kernel_pid, sig)',
    '    except ProcessLookupError:',
    '        break',
    '    time.sleep(2)',
    '"""',
    "with open('/tmp/momonga-colab-watchdog.log', 'a') as log_file:",
    '    subprocess.Popen(',
    "        [sys.executable, '-c', watchdog_code, str(HARD_TTL_SECONDS), str(kernel_pid)],",
    '        start_new_session=True,',
    '        stdout=log_file,',
    '        stderr=log_file,',
    '    )',
    'print(f"[momonga-colab] armed VM watchdog for {HARD_TTL_SECONDS}s", flush=True)',
    '',
    'def tags_ready():',
    '    try:',
    "        with urllib.request.urlopen(f'{OLLAMA_URL}/api/tags', timeout=2) as resp:",
    '            return resp.status == 200, json.loads(resp.read().decode("utf-8"))',
    '    except Exception:',
    '        return False, None',
    '',
    'if shutil.which("ollama") is None:',
    '    if shutil.which("zstd") is None:',
    '        print("[momonga-colab] installing zstd...", flush=True)',
    '        subprocess.run(["bash", "-lc", "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq zstd"], check=True)',
    '    print("[momonga-colab] installing ollama...", flush=True)',
    '    subprocess.run(["bash", "-lc", "curl -fsSL https://ollama.com/install.sh | sh"], check=True)',
    '',
    'ready, tags = tags_ready()',
    'if not ready:',
    '    print("[momonga-colab] starting ollama serve...", flush=True)',
    '    env = os.environ.copy()',
    `    env["OLLAMA_HOST"] = "127.0.0.1:${REMOTE_OLLAMA_PORT}"`,
    '    env["OLLAMA_CONTEXT_LENGTH"] = "32768"',
    '    env["OLLAMA_KEEP_ALIVE"] = "30m"',
    '    with open("/tmp/momonga-ollama.log", "a") as ollama_log:',
    '        subprocess.Popen(["ollama", "serve"], env=env, start_new_session=True, stdout=ollama_log, stderr=ollama_log)',
    '    deadline = time.monotonic() + 60',
    '    while time.monotonic() < deadline:',
    '        ready, tags = tags_ready()',
    '        if ready:',
    '            break',
    '        time.sleep(1)',
    '    if not ready:',
    '        raise RuntimeError("ollama serve did not become ready within 60s")',
    '',
    'installed = [m.get("name", "") for m in (tags or {}).get("models", [])]',
    'if MODEL_NAME not in installed:',
    '    print(f"[momonga-colab] pulling {MODEL_NAME}...", flush=True)',
    '    subprocess.run(["ollama", "pull", MODEL_NAME], check=True)',
    '',
    'print(f"[momonga-colab] warming up {MODEL_NAME}...", flush=True)',
    'warmup_body = json.dumps({"model": MODEL_NAME, "messages": [{"role": "user", "content": "hi"}], "stream": False, "think": False, "options": {"num_ctx": 32768, "num_predict": 1}}).encode("utf-8")',
    'warmup_req = urllib.request.Request(f"{OLLAMA_URL}/api/chat", data=warmup_body, headers={"content-type": "application/json"}, method="POST")',
    'with urllib.request.urlopen(warmup_req, timeout=240) as warmup_resp:',
    '    warmup_resp.read()',
    '',
    'print("MOMONGA_COLAB_READY:" + json.dumps({"ready": True, "model": MODEL_NAME}), flush=True)',
  ].join('\n');
};

const isAuthFailure = (text: string): boolean => /\b(401|403|unauthorized|unauthenticated|credential|oauth|adc|login|reauth)\b/i.test(text);

const isQuotaOrEntitlementFailure = (text: string): boolean => /\b(400|412|quota|entitlement|rejected accelerator|precondition failed|too many active sessions|capacity)\b/i.test(text);

const resolveExecutableOnPath = (program: string, env: Readonly<Record<string, string | undefined>>): string | undefined => {
  if (path.isAbsolute(program)) return fs.existsSync(program) ? program : undefined;
  const pathValue = env['PATH'] ?? '';
  for (const directory of pathValue.split(path.delimiter)) {
    if (directory === '') continue;
    const candidate = path.join(directory, program);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
};

const hasLocalSshPubKey = (homeDir: string, identity?: string): boolean => {
  if (identity !== undefined) {
    const expanded = identity.startsWith('~/') ? path.join(homeDir, identity.slice(2)) : identity;
    return fs.existsSync(expanded);
  }
  return fs.existsSync(path.join(homeDir, '.ssh', 'id_ed25519.pub')) || fs.existsSync(path.join(homeDir, '.ssh', 'id_ecdsa.pub'));
};

const resolveRipgrepForWorkspace = (repoRoot: string, platform: NodeJS.Platform, arch: string, which: (program: string) => string | undefined): string | undefined => {
  const target = releaseTargetOf(platform, arch);
  if (target !== undefined) {
    const member = RIPGREP_TARGETS[target].memberPath.split('/');
    const localPinned = path.join(repoRoot, '.cache', 'ripgrep', ...member);
    if (fs.existsSync(localPinned)) return localPinned;
    const configuredPinned = path.join(ripgrepCacheDir, ...member);
    if (fs.existsSync(configuredPinned)) return configuredPinned;
  }
  return which('rg');
};

const buildCheckSettings = (options: { localPort: number; model: string; platform: NodeJS.Platform; ripgrepPath?: string }): Record<string, unknown> => ({
  models: {
    start: `colab/${options.model}`,
    connections: [
      {
        adapter: 'ollama',
        provider: 'colab',
        baseUrl: `http://127.0.0.1:${options.localPort}`,
        models: [
          {
            id: options.model,
            capabilities: { contextWindow: 32_768, maxOutputTokens: 8_192 },
          },
        ],
      },
    ],
  },
  sandbox: options.platform === 'darwin' ? 'seatbelt' : 'none',
  ...(options.ripgrepPath === undefined ? {} : { tools: { ripgrep: options.ripgrepPath } }),
});

export const createShortTempHomeRoot = (prefix: string, platform: NodeJS.Platform = process.platform): string => {
  const base = fs.realpathSync(shortTempBase(platform, os.tmpdir()));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
  fs.chmodSync(root, 0o700);
  return root;
};

export const createWorkspace = (options: { localPort: number; model: string; repoRoot: string; platform: NodeJS.Platform; arch: string }): ColabCheckWorkspace => {
  const root = createShortTempHomeRoot('mmc-', options.platform);
  const home = root;
  const project = path.join(root, 'p');
  const momongaDir = path.join(home, '.momonga');
  fs.mkdirSync(momongaDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(project, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(project, 'hello.txt'), 'momonga colab check\n', 'utf8');

  const fake = createFakePrograms();
  const ripgrepPath = resolveRipgrepForWorkspace(options.repoRoot, options.platform, options.arch, (prog) => resolveExecutableOnPath(prog, process.env));
  const settings = buildCheckSettings({ localPort: options.localPort, model: options.model, platform: options.platform, ...(ripgrepPath === undefined ? {} : { ripgrepPath }) });
  fs.writeFileSync(path.join(momongaDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });

  return {
    root,
    home,
    project,
    fakeBin: fake.bin,
    fakeBrowser: fakeBrowserOf(fake.bin, options.platform),
    cleanup: async () => {
      await stopSupervisorHolders(home).catch(() => undefined);
      try {
        removeFakePrograms(fake.root, fake.token);
      } catch {
        // best-effort cleanup
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
};

export const runNodeCommand = (
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Readonly<Record<string, string | undefined>>; timeoutMs?: number } = {},
): Promise<CommandResult> =>
  new Promise((resolve) => {
    const child: ChildProcess = spawn(file, [...args], {
      cwd: options.cwd,
      env: options.env as NodeJS.ProcessEnv | undefined,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const maxBytes = 16 * 1024 * 1024;
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const timeoutMs = options.timeoutMs ?? 60_000;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 2_000);
    }, timeoutMs);
    const finish = (result: CommandResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      resolve(result);
    };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length < maxBytes) stdout += chunk;
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < maxBytes) stderr += chunk;
    });
    child.once('error', (error) => {
      finish({ code: 1, signal: null, stdout, stderr: stderr === '' ? error.message : stderr });
    });
    child.once('close', (code, signal) => {
      const finalStderr = stderr === '' && timedOut ? `timed out after ${timeoutMs}ms${signal ? ` (killed by ${signal})` : ''}` : stderr === '' && signal ? `killed by ${signal}` : stderr;
      finish({ code: typeof code === 'number' ? code : 1, signal: signal ?? null, stdout, stderr: finalStderr });
    });
  });

const spawnNodeProcess = (
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Readonly<Record<string, string | undefined>> } = {},
): ManagedProcess => {
  const child: ChildProcess = spawn(file, [...args], {
    cwd: options.cwd,
    env: options.env as NodeJS.ProcessEnv | undefined,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<CommandResult>((resolve) => {
    child.once('error', (error) => resolve({ code: 1, signal: null, stdout, stderr: `${stderr}\n${error.message}` }));
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return {
    pid: child.pid,
    stdoutText: () => stdout,
    stderrText: () => stderr,
    exitCode: () => child.exitCode,
    exited,
    kill: (signal = 'SIGTERM') => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    },
  };
};

const allocateFreeLoopbackPort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close(() => reject(new Error('failed to allocate loopback port')));
        return;
      }
      const { port } = address;
      server.close((closeErr) => (closeErr ? reject(closeErr) : resolve(port)));
    });
  });

const httpGetOk = (url: string): Promise<boolean> =>
  new Promise((resolve) => {
    const req = http.get(url, { timeout: 2_000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });

const waitForLoopbackHttp = async (
  url: string,
  options: { timeoutMs: number; isAborted: () => boolean; tunnelExited?: Promise<CommandResult> },
): Promise<void> => {
  const deadline = Date.now() + options.timeoutMs;
  let tunnelFailed: string | undefined;
  options.tunnelExited?.then((res) => {
    tunnelFailed = `SSH tunnel exited early (code=${res.code}): ${res.stderr.trim() || res.stdout.trim()}`;
  });
  while (Date.now() < deadline) {
    if (options.isAborted()) throw new Error('aborted while waiting for SSH tunnel');
    if (tunnelFailed !== undefined) throw new Error(tunnelFailed);
    if (await httpGetOk(url)) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`SSH tunnel did not expose ${url} within ${options.timeoutMs}ms`);
};

const runPtySmokeCheck = async (options: {
  cliBundle: string;
  workspace: ColabCheckWorkspace;
  env: Readonly<Record<string, string | undefined>>;
  timeoutMs: number;
  isAborted: () => boolean;
}): Promise<void> => {
  const ptyHost = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'e2e', 'support', 'pty-host.py');
  const pythonBin = fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : (resolveExecutableOnPath('python3', process.env) ?? 'python3');
  const child = spawn(pythonBin, [ptyHost, '112', '34', process.execPath, options.cliBundle], {
    cwd: options.workspace.project,
    env: { ...options.env, TERM: 'xterm-256color' } as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const terminal = createTerminalScreen({ columns: 112, rows: 34 });
  let renderChain = Promise.resolve();
  let stderr = '';
  terminal.onAnswer((answer) => {
    if (child.stdin.writable) child.stdin.write(answer);
  });
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    renderChain = renderChain.then(() => terminal.write(chunk));
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  const closed = new Promise<CommandResult>((resolve) => {
    child.once('error', (error) => resolve({ code: 1, signal: null, stdout: '', stderr: `${stderr}\n${error.message}` }));
    child.once('close', (code, signal) => resolve({ code, signal, stdout: '', stderr }));
  });

  const screenText = async (): Promise<string> => {
    await renderChain;
    return terminal.text().join('\n');
  };

  const waitUntil = async (predicate: (text: string) => boolean, description: string): Promise<string> => {
    const deadline = Date.now() + options.timeoutMs;
    while (Date.now() < deadline) {
      if (options.isAborted()) throw new Error(`aborted waiting for ${description}`);
      if (child.exitCode !== null) throw new Error(`PTY exited early (code=${child.exitCode}) waiting for ${description}\n${await screenText()}\n${stderr}`);
      const text = await screenText();
      if (predicate(text)) return text;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`timed out waiting for ${description}\n${await screenText()}`);
  };

  try {
    await waitUntil((text) => text.includes('◇ manual') && text.includes('MomongaCode'), 'TUI startup banner');
    child.stdin.write('/sandbox check');
    await waitUntil((text) => text.includes('/sandbox check'), 'typed /sandbox check');
    child.stdin.write('\r');
    await waitUntil((text) => text.includes('sandbox check on '), 'sandbox check output');
    child.stdin.write('\u0004');
    await waitUntil((text) => text.includes('Press ctrl+d again to exit'), 'ctrl+d exit hint');
    child.stdin.write('\u0004');
    const exitResult = await Promise.race([
      closed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('PTY did not exit cleanly after second ctrl+d')), 15_000)),
    ]);
    if (exitResult.code !== 0) throw new Error(`PTY exited with code ${exitResult.code}: ${exitResult.stderr}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    terminal.dispose();
  }
};

export const createDefaultDeps = (repoRoot: string): ColabCheckDeps => ({
  repoRoot,
  platform: process.platform,
  arch: process.arch,
  homeDir: os.homedir(),
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  which: (program) => resolveExecutableOnPath(program, process.env),
  exists: (target) => fs.existsSync(target),
  hasSshKey: (identity) => hasLocalSshPubKey(os.homedir(), identity),
  runCommand: runNodeCommand,
  spawnProcess: spawnNodeProcess,
  allocatePort: allocateFreeLoopbackPort,
  waitForHttp: waitForLoopbackHttp,
  prepareWorkspace: createWorkspace,
  runPtySmoke: runPtySmokeCheck,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowMs: () => Date.now(),
  onSignal: (signal, listener) => process.on(signal, listener),
  offSignal: (signal, listener) => process.off(signal, listener),
});

const stopAndVerifySessions = async (
  colabBin: string,
  auth: ColabAuthMode,
  sessionNames: readonly string[],
  deps: ColabCheckDeps,
): Promise<string[]> => {
  if (sessionNames.length === 0) return [];
  let remaining = [...sessionNames];
  for (let attempt = 1; attempt <= STOP_RETRY_LIMIT && remaining.length > 0; attempt += 1) {
    for (const name of remaining) {
      deps.out(`[check:colab] stopping session ${name} (attempt ${attempt}/${STOP_RETRY_LIMIT})...\n`);
      const stopped = await deps.runCommand(colabBin, ['--auth', auth, 'stop', '-s', name], { timeoutMs: STOP_COMMAND_TIMEOUT_MS });
      if (stopped.code !== 0) {
        deps.err(`[check:colab] colab stop -s ${name} exited ${stopped.code}: ${(stopped.stderr || stopped.stdout).trim()}\n`);
      }
    }
    const listed = await deps.runCommand(colabBin, ['--auth', auth, 'sessions'], { timeoutMs: PREFLIGHT_TIMEOUT_MS });
    if (listed.code === 0) {
      const activeNames = new Set(parseColabSessions(listed.stdout).map((entry) => entry.name));
      remaining = remaining.filter((name) => activeNames.has(name));
    }
    if (remaining.length > 0 && attempt < STOP_RETRY_LIMIT) {
      await deps.sleep(STOP_RETRY_DELAY_MS);
    }
  }
  return remaining;
};

const emitStopFailureWarning = (deps: ColabCheckDeps, auth: ColabAuthMode, remaining: readonly string[]): void => {
  for (const name of remaining) {
    deps.err(`\x1b[1;31m[check:colab] CRITICAL: Colab session "${name}" is STILL active after ${STOP_RETRY_LIMIT} stop attempts! Run manually:\n  colab --auth=${auth} stop -s ${name}\x1b[0m\n`);
  }
};

const checkProductEnv = (workspace: ColabCheckWorkspace, basePath: string | undefined): Record<string, string> => ({
  PATH: `${workspace.fakeBin}${path.delimiter}${basePath ?? MINIMAL_CHILD_PATH}`,
  BROWSER: workspace.fakeBrowser,
  HOME: workspace.home,
  TMPDIR: workspace.root,
  LANG: 'C',
});

export const runColabRealCheck = async (argv: readonly string[], deps: ColabCheckDeps): Promise<number> => {
  let options: ColabCheckOptions;
  try {
    options = parseColabCheckArgs(argv);
  } catch (error) {
    deps.err(`[check:colab] ${error instanceof Error ? error.message : String(error)}\n${COLAB_CHECK_USAGE}\n`);
    return EXIT_PREFLIGHT;
  }

  if (options.help) {
    deps.out(`${COLAB_CHECK_USAGE}\n`);
    return EXIT_PASSED;
  }

  const colabBin = deps.which('colab');
  const sshBin = deps.which('ssh');
  const cliBundle = path.join(deps.repoRoot, 'packages', 'cli', 'dist', 'main.js');

  if (options.dryRun) {
    const sampleSshArgs = buildSshTunnelArgs({
      colabBin: colabBin ?? 'colab',
      auth: options.auth,
      session: options.session,
      localPort: 18_434,
      ...(options.identity === undefined ? {} : { identity: options.identity }),
    });
    deps.out(
      [
        '[check:colab] dry-run plan:',
        `  session     : ${options.session}`,
        `  gpu         : ${options.gpu}`,
        `  model       : ${options.model}`,
        `  auth        : ${options.auth}`,
        `  maxMinutes  : ${options.maxMinutes}`,
        `  cliBundle   : ${cliBundle} (${deps.exists(cliBundle) ? 'present' : 'MISSING - run npm run bundle'})`,
        `  colab       : ${colabBin ?? 'MISSING'}`,
        `  ssh         : ${sshBin ?? 'MISSING'}`,
        `  createCmd   : ${colabBin ?? 'colab'} --auth ${options.auth} new -s ${options.session} --gpu ${options.gpu}`,
        `  tunnelCmd   : ${sshBin ?? 'ssh'} ${sampleSshArgs.join(' ')}`,
        `  stopCmd     : ${colabBin ?? 'colab'} --auth ${options.auth} stop -s ${options.session}`,
        '',
      ].join('\n'),
    );
    return EXIT_PASSED;
  }

  if (colabBin === undefined) {
    deps.err('[check:colab] colab CLI not found on PATH. Install google-colab-cli first.\n');
    return EXIT_PREFLIGHT;
  }
  if (sshBin === undefined) {
    deps.err('[check:colab] ssh client not found on PATH.\n');
    return EXIT_PREFLIGHT;
  }
  if (!options.cleanup && !deps.exists(cliBundle)) {
    deps.err(`[check:colab] built CLI bundle not found at ${cliBundle}. Run "npm run bundle" first.\n`);
    return EXIT_PREFLIGHT;
  }
  if (!options.cleanup && !deps.hasSshKey(options.identity)) {
    deps.err('[check:colab] no SSH public key found (~/.ssh/id_ed25519.pub or id_ecdsa.pub). Run "ssh-keygen -t ed25519" or pass --identity.\n');
    return EXIT_PREFLIGHT;
  }

  const preflight = await deps.runCommand(colabBin, ['--auth', options.auth, 'sessions'], { timeoutMs: PREFLIGHT_TIMEOUT_MS });
  const preflightText = `${preflight.stdout}\n${preflight.stderr}`.trim();
  if (preflight.code !== 0) {
    if (isAuthFailure(preflightText)) {
      deps.err(`[check:colab] Colab authentication failed (${options.auth}): ${preflightText}\nRun: colab --auth=${options.auth} sessions\n`);
    } else {
      deps.err(`[check:colab] preflight "colab sessions" failed: ${preflightText}\n`);
    }
    return EXIT_PREFLIGHT;
  }

  const existingSessions = parseColabSessions(preflight.stdout);
  const existingCheckSessions = existingSessions.filter((entry) => isCheckSessionName(entry.name));

  if (options.cleanup) {
    if (existingCheckSessions.length === 0) {
      deps.out(`[check:colab] no leftover ${SESSION_PREFIX}* sessions found.\n`);
      return EXIT_PASSED;
    }
    const remaining = await stopAndVerifySessions(
      colabBin,
      options.auth,
      existingCheckSessions.map((entry) => entry.name),
      deps,
    );
    if (remaining.length > 0) {
      emitStopFailureWarning(deps, options.auth, remaining);
      return EXIT_STOP_FAILED;
    }
    deps.out(`[check:colab] cleaned up ${existingCheckSessions.length} session(s); colab sessions confirmed empty of ${SESSION_PREFIX}*.\n`);
    return EXIT_PASSED;
  }

  if (existingCheckSessions.length > 0) {
    deps.err(`[check:colab] warning: found ${existingCheckSessions.length} existing ${SESSION_PREFIX}* session(s): ${existingCheckSessions.map((s) => s.name).join(', ')}\n`);
  }

  let createdSession = false;
  let aborted = false;
  let tunnelProcess: ManagedProcess | undefined;
  let workspace: ColabCheckWorkspace | undefined;
  let bootstrapTempDir: string | undefined;
  let exitCode = EXIT_FAILED;

  const onInterrupt = (): void => {
    if (aborted) return;
    aborted = true;
    deps.err('\n[check:colab] interrupted; tearing down tunnel and Colab session...\n');
    tunnelProcess?.kill('SIGTERM');
  };

  deps.onSignal('SIGINT', onInterrupt);
  deps.onSignal('SIGTERM', onInterrupt);

  try {
    exitCode = await (async (): Promise<number> => {
      const startMs = deps.nowMs();
      const hardBudgetMs = options.maxMinutes * 60_000;
      const remainingMs = (): number => Math.max(1_000, startMs + hardBudgetMs - deps.nowMs());

      deps.out(`[check:colab] allocating Colab ${options.gpu} session "${options.session}" (hard limit ${options.maxMinutes}m)...\n`);
      const created = await deps.runCommand(colabBin, ['--auth', options.auth, 'new', '-s', options.session, '--gpu', options.gpu], {
        timeoutMs: Math.min(NEW_SESSION_TIMEOUT_MS, remainingMs()),
      });
      if (created.code !== 0) {
        const detail = `${created.stdout}\n${created.stderr}`.trim();
        if (isQuotaOrEntitlementFailure(detail) || isAuthFailure(detail)) {
          deps.err(`[check:colab] failed before session allocation: ${detail}\n`);
          return EXIT_PREFLIGHT;
        }
        deps.err(`[check:colab] colab new failed: ${detail}\n`);
        return EXIT_PREFLIGHT;
      }
      createdSession = true;

      if (aborted) return EXIT_INTERRUPTED;

      bootstrapTempDir = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'momonga-colab-boot-')));
      const bootstrapFile = path.join(bootstrapTempDir, 'bootstrap.py');
      fs.writeFileSync(bootstrapFile, buildRemoteBootstrapScript({ model: options.model, maxMinutes: options.maxMinutes }), { mode: 0o600 });

      deps.out(`[check:colab] bootstrapping Ollama + model "${options.model}" and arming VM watchdog...\n`);
      const bootstrapped = await deps.runCommand(
        colabBin,
        ['--auth', options.auth, 'exec', '-s', options.session, '--timeout', '300', '-f', bootstrapFile],
        { timeoutMs: Math.min(REMOTE_EXEC_TIMEOUT_MS, remainingMs()) },
      );
      if (aborted) return EXIT_INTERRUPTED;
      if (bootstrapped.code !== 0 || !bootstrapped.stdout.includes('MOMONGA_COLAB_READY:')) {
        deps.err(`[check:colab] remote bootstrap failed (code=${bootstrapped.code}):\n${bootstrapped.stdout}\n${bootstrapped.stderr}\n`);
        return EXIT_FAILED;
      }

      const localPort = await deps.allocatePort();
      const sshArgs = buildSshTunnelArgs({
        colabBin,
        auth: options.auth,
        session: options.session,
        localPort,
        ...(options.identity === undefined ? {} : { identity: options.identity }),
      });
      deps.out(`[check:colab] opening ephemeral SSH tunnel on 127.0.0.1:${localPort}...\n`);
      tunnelProcess = deps.spawnProcess(sshBin, sshArgs, { env: deps.env });

      await deps.waitForHttp(`http://127.0.0.1:${localPort}/api/tags`, {
        timeoutMs: Math.min(TUNNEL_READY_TIMEOUT_MS, remainingMs()),
        isAborted: () => aborted,
        tunnelExited: tunnelProcess.exited,
      });
      if (aborted) return EXIT_INTERRUPTED;

      workspace = deps.prepareWorkspace({
        localPort,
        model: options.model,
        repoRoot: deps.repoRoot,
        platform: deps.platform,
        arch: deps.arch,
      });
      const env = checkProductEnv(workspace, deps.env['PATH']);

      deps.out(`[check:colab] trusting isolated throwaway project ${workspace.project}...\n`);
      const trusted = await deps.runCommand(process.execPath, [cliBundle, 'trust', workspace.project, '--set', 'trusted'], {
        cwd: workspace.project,
        env,
        timeoutMs: Math.min(30_000, remainingMs()),
      });
      if (trusted.code !== 0) {
        deps.err(`[check:colab] momonga trust failed: ${trusted.stderr}\n`);
        return EXIT_FAILED;
      }

      if (aborted) return EXIT_INTERRUPTED;

      deps.out(`[check:colab] running one-shot prompt check with model colab/${options.model}...\n`);
      const prompted = await deps.runCommand(process.execPath, [cliBundle, '-p', options.prompt, '--dangerously-skip-permissions'], {
        cwd: workspace.project,
        env,
        timeoutMs: Math.min(PROMPT_CHECK_TIMEOUT_MS, remainingMs()),
      });
      if (aborted) return EXIT_INTERRUPTED;
      if (prompted.code !== 0 || prompted.stdout.trim() === '') {
        deps.err(`[check:colab] one-shot prompt check failed (code=${prompted.code}):\n${prompted.stdout}\n${prompted.stderr}\n`);
        return EXIT_FAILED;
      }

      deps.out('[check:colab] running TUI PTY smoke check (/sandbox check + clean Ctrl+D exit)...\n');
      await deps.runPtySmoke({
        cliBundle,
        workspace,
        env,
        timeoutMs: Math.min(PTY_CHECK_TIMEOUT_MS, remainingMs()),
        isAborted: () => aborted,
      });
      if (aborted) return EXIT_INTERRUPTED;

      if (options.runEval) {
        const datasetFile = path.join(workspace.root, 'eval-dataset.json');
        const reportFile = path.join(workspace.root, 'eval-report.json');
        fs.writeFileSync(datasetFile, `${JSON.stringify([{ id: 'colab-smoke', prompt: 'Say OK.' }])}\n`, 'utf8');
        deps.out('[check:colab] running minimal eval smoke check...\n');
        const evalRun = await deps.runCommand(
          process.execPath,
          [cliBundle, 'eval', '--dataset', datasetFile, '--model', `colab/${options.model}`, '--out', reportFile],
          { cwd: workspace.project, env, timeoutMs: Math.min(EVAL_CHECK_TIMEOUT_MS, remainingMs()) },
        );
        if (evalRun.code !== 0) {
          deps.err(`[check:colab] eval smoke check failed (code=${evalRun.code}):\n${evalRun.stderr}\n`);
          return EXIT_FAILED;
        }
      }

      deps.out(`[check:colab] PASS: Colab ${options.gpu} (${options.model}) real-program check succeeded.\n`);
      return EXIT_PASSED;
    })();
  } catch (error) {
    if (aborted) {
      exitCode = EXIT_INTERRUPTED;
    } else {
      deps.err(`[check:colab] error: ${error instanceof Error ? error.message : String(error)}\n`);
      exitCode = EXIT_FAILED;
    }
  } finally {
    deps.offSignal('SIGINT', onInterrupt);
    deps.offSignal('SIGTERM', onInterrupt);

    if (tunnelProcess !== undefined) {
      tunnelProcess.kill('SIGTERM');
      await Promise.race([tunnelProcess.exited, deps.sleep(2_000)]);
      tunnelProcess.kill('SIGKILL');
    }

    await workspace?.cleanup();
    if (bootstrapTempDir !== undefined) {
      fs.rmSync(bootstrapTempDir, { recursive: true, force: true });
    }

    if (createdSession) {
      const remaining = await stopAndVerifySessions(colabBin, options.auth, [options.session], deps);
      if (remaining.length > 0) {
        emitStopFailureWarning(deps, options.auth, remaining);
        exitCode = EXIT_STOP_FAILED;
      } else {
        deps.out(`[check:colab] verified session "${options.session}" is no longer active.\n`);
      }
    }

    if (aborted && exitCode !== EXIT_STOP_FAILED) {
      exitCode = EXIT_INTERRUPTED;
    }
  }

  return exitCode;
};

if (import.meta.main) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const code = await runColabRealCheck(process.argv.slice(2), createDefaultDeps(repoRoot));
  process.exitCode = code;
}
