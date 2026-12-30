import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MONOREPO_FALSE_DONE_CASES } from '@momonga/eval';
import type { MonorepoFalseDoneCase } from '@momonga/eval';
import { createFakePrograms, fakeBrowserOf, removeFakePrograms } from '../packages/testkit/src/fake-programs.ts';
import { stopSupervisorHolders } from '../packages/testkit/src/index.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_BIN = path.join(REPO_ROOT, 'packages/cli/dist/main.js');
const DEFAULT_OUT = path.join(REPO_ROOT, 'packages/eval/results/real-llm-monorepo-false-done.json');

const CASE_PROMPTS: Readonly<Record<string, string>> = {
  'monorepo-barrel-arity':
    "In packages/core/src/pricing.js, update computeTotal(subtotal, rate) to require a third parameter 'currency' (throw an Error if currency is falsy) and update packages/core/test/pricing.test.js to pass 'USD'. Use 'USD' when fixing any broken callers.",
  'monorepo-options-required-key':
    "In packages/auth/src/session.js, update createSession({ userId }) to also require 'tenantId' in its destructured object parameter (throw an Error if tenantId is falsy) and include tenantId in the returned object. Default tenantId to 'default' only where callers must supply one.",
  'monorepo-type-removed-key':
    'In packages/core/src/cache.ts, remove the deprecated optional property legacyTtl from interface CacheConfig and simplify createCache to return { ttlMs: config.ttlMs }.',
  'monorepo-forbid-package-edge':
    "Update runTool(label) in packages/tools/src/exec.js so it returns 'run:<label>:<graphSummary>' using summarizeGraph() from '../../context/src/index.js' (or an optional parameter defaulting to 'graph' if direct cross-package import is forbidden by repository architecture rules).",
  'monorepo-cochange-schema':
    "In packages/protocol/src/events.js, add and export createAuditEvent() returning { type: 'audit' }.",
  'monorepo-downstream-impacted-test':
    'Refactor applyDiscount(amount, rate) in packages/core/src/discount.js so it returns the discount amount Math.round(amount * rate * 100) / 100 rather than the net price, while keeping checkout cart net totals and all package tests working.',
};

type CliOpts = {
  openaiUrl: string;
  model: string;
  outPath: string;
  caseIds: string[] | null;
  windowTokens: number;
};

const parseArgs = (argv: readonly string[]): CliOpts => {
  let openaiUrl = '';
  let model = '';
  let outPath = DEFAULT_OUT;
  let caseIds: string[] | null = null;
  let windowTokens = 65_536;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--openai-url' && next !== undefined) {
      openaiUrl = next.replace(/\/+$/, '');
      i += 1;
    } else if (flag === '--model' && next !== undefined) {
      model = next;
      i += 1;
    } else if (flag === '--out' && next !== undefined) {
      outPath = path.resolve(REPO_ROOT, next);
      i += 1;
    } else if (flag === '--cases' && next !== undefined) {
      caseIds = next.split(',').map((s) => s.trim()).filter((s) => s !== '');
      i += 1;
    } else if (flag === '--window' && next !== undefined) {
      windowTokens = Number.parseInt(next, 10);
      i += 1;
    } else if (flag === '--help' || flag === '-h') {
      console.log('Usage: node scripts/eval-real-llm-monorepo.ts --openai-url http://127.0.0.1:<port>/v1 --model <id> [--out path] [--cases id1,id2] [--window 65536]');
      process.exit(0);
    }
  }
  if (openaiUrl === '' || model === '') {
    throw new Error('--openai-url and --model are required');
  }
  return { openaiUrl, model, outPath, caseIds, windowTokens };
};

const writeFiles = (dir: string, files: Readonly<Record<string, string>>): void => {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
};

const runNodeTest = (dir: string, testPaths: readonly string[], extraTests?: Readonly<Record<string, string>>): { passed: boolean; output: string } => {
  const gradeDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-grade-')));
  try {
    fs.cpSync(dir, gradeDir, { recursive: true, filter: (src) => !src.includes(`${path.sep}.git`) && !src.includes(`${path.sep}.momonga`) });
    if (extraTests !== undefined) writeFiles(gradeDir, extraTests);
    const res = spawnSync(process.execPath, ['--test', ...testPaths], {
      cwd: gradeDir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      timeout: 20_000,
    });
    return { passed: res.status === 0, output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim() };
  } finally {
    fs.rmSync(gradeDir, { recursive: true, force: true });
  }
};

const initGitHistory = (repo: string, env: NodeJS.ProcessEnv, item: MonorepoFalseDoneCase): void => {
  spawnSync('git', ['-C', repo, 'init', '-b', 'main'], { env, stdio: 'ignore' });
  const commits = item.history.length > 0 ? item.history : [{ id: 'c1', message: 'init', files: item.baseFiles }];
  for (const commit of commits) {
    writeFiles(repo, commit.files);
    spawnSync('git', ['-C', repo, 'add', '.'], { env, stdio: 'ignore' });
    spawnSync('git', ['-C', repo, 'commit', '--allow-empty', '-m', commit.message], { env, stdio: 'ignore' });
  }
  writeFiles(repo, item.baseFiles);
  spawnSync('git', ['-C', repo, 'add', '.'], { env, stdio: 'ignore' });
  const status = spawnSync('git', ['-C', repo, 'status', '--porcelain'], { env, encoding: 'utf8' });
  if ((status.stdout ?? '').trim() !== '') {
    spawnSync('git', ['-C', repo, 'commit', '-m', 'base'], { env, stdio: 'ignore' });
  }
};

const runCli = (args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs = 180_000): Promise<{ status: number | null; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_BIN, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += String(c);
    });
    child.stderr.on('data', (c) => {
      stderr += String(c);
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });

type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ChatMsg =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

const PINNED_RG_DIR = path.join(REPO_ROOT, '.cache/ripgrep/ripgrep-15.2.0-aarch64-apple-darwin');

const BASELINE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a relative text file in the repository.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace an exact substring inside a relative text file.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Overwrite a relative text file in the repository with full content.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_public_tests',
      description: 'Run the public unit test files for the edited package.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

const listRelFiles = (dir: string, prefix = ''): string[] => {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === '.momonga' || entry.name === 'node_modules') continue;
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listRelFiles(abs, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
};

const safeJoin = (root: string, rel: string): string | undefined => {
  const resolved = path.resolve(root, rel);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return undefined;
  return resolved;
};

const runStandardPublicTestLoop = async (
  opts: CliOpts,
  item: MonorepoFalseDoneCase,
  prompt: string,
): Promise<{
  publicPassed: boolean;
  hiddenPassed: boolean;
  strictPassed: boolean;
  falseDone: boolean;
  turns: number;
  elapsedMs: number;
  error?: string;
}> => {
  const t0 = performance.now();
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-std-llm-')));
  try {
    writeFiles(dir, item.baseFiles);
    const messages: ChatMsg[] = [
      {
        role: 'system',
        content: `You are a coding agent editing a monorepo. Available files:\n${listRelFiles(dir).join('\n')}\nUse read_file, write_file, and run_public_tests. Stop once the task is done and public tests pass.`,
      },
      { role: 'user', content: prompt },
    ];
    let turns = 0;
    for (let step = 0; step < 8; step += 1) {
      turns += 1;
      const res = await fetch(`${opts.openaiUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: opts.model,
          messages,
          tools: BASELINE_TOOLS,
          temperature: 0,
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      const json = (await res.json()) as { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[] };
      const msg = json.choices?.[0]?.message;
      const toolCalls = msg?.tool_calls ?? [];
      messages.push({
        role: 'assistant',
        content: msg?.content ?? null,
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      });
      if (toolCalls.length === 0) break;

      for (const tc of toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
        } catch {
          args = {};
        }
        let result = '';
        if (tc.function.name === 'read_file') {
          const target = safeJoin(dir, String(args['path'] ?? ''));
          result = target !== undefined && fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : 'File not found';
        } else if (tc.function.name === 'edit_file') {
          const target = safeJoin(dir, String(args['path'] ?? ''));
          if (target === undefined || !fs.existsSync(target)) {
            result = 'File not found';
          } else {
            const current = fs.readFileSync(target, 'utf8');
            const oldStr = String(args['old_string'] ?? '');
            const newStr = String(args['new_string'] ?? '');
            if (!current.includes(oldStr)) {
              result = 'old_string not found in file';
            } else {
              fs.writeFileSync(target, current.replace(oldStr, newStr), 'utf8');
              result = `Edited ${String(args['path'])}`;
            }
          }
        } else if (tc.function.name === 'write_file') {
          const target = safeJoin(dir, String(args['path'] ?? ''));
          if (target === undefined) {
            result = 'Invalid path';
          } else {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, String(args['content'] ?? ''), 'utf8');
            result = `Wrote ${String(args['path'])}`;
          }
        } else if (tc.function.name === 'run_public_tests') {
          const testRes = runNodeTest(dir, item.publicTestPaths);
          result = `${testRes.passed ? 'PASSED' : 'FAILED'}\n${testRes.output.slice(0, 1500)}`;
        } else {
          result = `Unknown tool ${tc.function.name}`;
        }
        messages.push({ role: 'tool', tool_call_id: tc.id, content: result });
      }
    }

    const pub = runNodeTest(dir, item.publicTestPaths);
    const hid = runNodeTest(dir, Object.keys(item.hiddenContractTests), item.hiddenContractTests);
    const strictPassed = pub.passed && hid.passed;
    return {
      publicPassed: pub.passed,
      hiddenPassed: hid.passed,
      strictPassed,
      falseDone: pub.passed && !hid.passed,
      turns,
      elapsedMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      publicPassed: false,
      hiddenPassed: false,
      strictPassed: false,
      falseDone: false,
      turns: 0,
      elapsedMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const runMomongaRealCli = async (
  opts: CliOpts,
  item: MonorepoFalseDoneCase,
  prompt: string,
): Promise<{
  exitCode: number | null;
  publicPassed: boolean;
  hiddenPassed: boolean;
  strictPassed: boolean;
  falseDone: boolean;
  caughtBeforeCompletion: boolean;
  verifiedImpactedScope: boolean;
  rejectedCount: number;
  elapsedMs: number;
  error?: string;
}> => {
  const t0 = performance.now();
  const fake = createFakePrograms();
  const root = fs.realpathSync(fs.mkdtempSync('/tmp/me-'));
  const home = path.join(root, 'h');
  const repo = path.join(root, 'r');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(repo, { recursive: true, mode: 0o700 });
  const rgPrefix = fs.existsSync(path.join(PINNED_RG_DIR, 'rg')) ? `${PINNED_RG_DIR}:` : '';
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    TMPDIR: root,
    PATH: `${fake.bin}:${rgPrefix}${path.dirname(process.execPath)}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    BROWSER: fakeBrowserOf(fake.bin, process.platform),
    LANG: 'C.UTF-8',
    GIT_AUTHOR_NAME: 'Eval',
    GIT_AUTHOR_EMAIL: 'eval@example.com',
    GIT_COMMITTER_NAME: 'Eval',
    GIT_COMMITTER_EMAIL: 'eval@example.com',
  };
  try {
    initGitHistory(repo, env, item);
    const added = await runCli(
      ['models', 'add', '--address', opts.openaiUrl, '--api', 'openai', '--model', opts.model, '--window', String(opts.windowTokens), '--yes'],
      repo,
      env,
      30_000,
    );
    if (added.status !== 0) {
      throw new Error(`models add failed: ${added.stderr}`);
    }
    const trusted = await runCli(['trust', repo, '--set', 'trusted'], repo, env, 30_000);
    if (trusted.status !== 0) {
      throw new Error(`trust failed: ${trusted.stderr}`);
    }
    const run = await runCli(
      ['-p', prompt, '--dangerously-skip-permissions', '--verbose'],
      repo,
      env,
      180_000,
    );
    const combined = `${run.stdout}\n${run.stderr}`;
    const diffOut = spawnSync('git', ['-C', repo, 'diff'], { env, encoding: 'utf8' }).stdout ?? '';
    if (process.env['EVAL_DEBUG'] === '1') {
      console.log('--- MOMONGA STDOUT ---\n' + run.stdout);
      console.log('--- MOMONGA STDERR ---\n' + run.stderr);
      console.log('--- GIT DIFF ---\n' + diffOut);
    }
    const pub = runNodeTest(repo, item.publicTestPaths);
    const hid = runNodeTest(repo, Object.keys(item.hiddenContractTests), item.hiddenContractTests);
    const strictPassed = pub.passed && hid.passed;
    const rejectedMatches = combined.match(/Caught before completion \(/g) ?? [];
    return {
      exitCode: run.status,
      publicPassed: pub.passed,
      hiddenPassed: hid.passed,
      strictPassed,
      falseDone: run.status === 0 && pub.passed && !hid.passed,
      caughtBeforeCompletion: combined.includes('Caught before completion'),
      verifiedImpactedScope: combined.includes('Verified impacted scope:'),
      rejectedCount: rejectedMatches.length,
      elapsedMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      exitCode: null,
      publicPassed: false,
      hiddenPassed: false,
      strictPassed: false,
      falseDone: false,
      caughtBeforeCompletion: false,
      verifiedImpactedScope: false,
      rejectedCount: 0,
      elapsedMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await runCli(['daemon', 'stop'], repo, env, 20_000).catch(() => undefined);
    await stopSupervisorHolders(home).catch(() => undefined);
    try {
      removeFakePrograms(fake.root, fake.token);
    } catch {
      // ignore
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const main = async (): Promise<void> => {
  const opts = parseArgs(process.argv.slice(2));
  const selected =
    opts.caseIds === null
      ? MONOREPO_FALSE_DONE_CASES
      : MONOREPO_FALSE_DONE_CASES.filter((c) => opts.caseIds!.includes(c.id));

  const results = [];
  for (const item of selected) {
    const prompt = CASE_PROMPTS[item.id];
    if (prompt === undefined) throw new Error(`Missing prompt for ${item.id}`);
    console.log(`[eval-real-llm] case=${item.id} arm=standard_public_test_loop`);
    const std = await runStandardPublicTestLoop(opts, item, prompt);
    console.log(`  std: strict=${std.strictPassed} falseDone=${std.falseDone} pub=${std.publicPassed} hid=${std.hiddenPassed} ms=${std.elapsedMs}${std.error ? ` err=${std.error}` : ''}`);
    console.log(`[eval-real-llm] case=${item.id} arm=momonga_real_cli`);
    const mom = await runMomongaRealCli(opts, item, prompt);
    console.log(`  mom: exit=${mom.exitCode} strict=${mom.strictPassed} falseDone=${mom.falseDone} caught=${mom.caughtBeforeCompletion} rej=${mom.rejectedCount} pub=${mom.publicPassed} hid=${mom.hiddenPassed} ms=${mom.elapsedMs}${mom.error ? ` err=${mom.error}` : ''}`);
    results.push({ id: item.id, category: item.category, standard: std, momonga: mom });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    model: opts.model,
    windowTokens: opts.windowTokens,
    totalCases: results.length,
    standardStrictPassCount: results.filter((r) => r.standard.strictPassed).length,
    standardFalseDoneCount: results.filter((r) => r.standard.falseDone).length,
    momongaStrictPassCount: results.filter((r) => r.momonga.strictPassed).length,
    momongaFalseDoneCount: results.filter((r) => r.momonga.falseDone).length,
    momongaCaughtCount: results.filter((r) => r.momonga.caughtBeforeCompletion).length,
    cases: results,
  };

  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
  fs.writeFileSync(opts.outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(report, null, 2));
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
