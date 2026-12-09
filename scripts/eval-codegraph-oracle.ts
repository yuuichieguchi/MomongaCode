import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CODEGRAPH_ORACLE_TASKS,
  EXPERIMENT_ARMS,
  formatCodeGraphOracleReport,
  runCodeGraphOracleExperiment,
} from '../packages/eval/src/index.ts';
import type {
  ChatMessage,
  CodeGraphOracleEvalPorts,
  ExperimentArm,
  TestRunResult,
} from '../packages/eval/src/index.ts';

type CliOptions = {
  model: string;
  ollamaUrl: string;
  arms: ExperimentArm[];
  taskIds: string[] | null;
  maxAttempts: number;
  think: boolean;
  jsonOut: string | null;
};

const parseArgs = (argv: readonly string[]): CliOptions => {
  const opts: CliOptions = {
    model: 'qwen3.5:4b',
    ollamaUrl: 'http://127.0.0.1:11434',
    arms: [...EXPERIMENT_ARMS],
    taskIds: null,
    maxAttempts: 3,
    think: false,
    jsonOut: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === '--model' && next !== undefined) {
      opts.model = next;
      i += 1;
    } else if (flag === '--ollama-url' && next !== undefined) {
      opts.ollamaUrl = next.replace(/\/+$/, '');
      i += 1;
    } else if (flag === '--arm' && next !== undefined) {
      if (next !== 'all') {
        const list = next.split(',').map((s) => s.trim()) as ExperimentArm[];
        for (const arm of list) {
          if (!EXPERIMENT_ARMS.includes(arm)) {
            throw new Error(`Unknown arm '${arm}'. Valid: ${EXPERIMENT_ARMS.join(', ')}`);
          }
        }
        opts.arms = list;
      }
      i += 1;
    } else if (flag === '--task' && next !== undefined) {
      if (next !== 'all') {
        opts.taskIds = next.split(',').map((s) => s.trim()).filter((s) => s !== '');
      }
      i += 1;
    } else if (flag === '--max-attempts' && next !== undefined) {
      const parsed = Number.parseInt(next, 10);
      if (!Number.isFinite(parsed) || parsed < 1) throw new Error(`Invalid --max-attempts '${next}'`);
      opts.maxAttempts = parsed;
      i += 1;
    } else if (flag === '--think') {
      opts.think = true;
    } else if (flag === '--json' && next !== undefined) {
      opts.jsonOut = next;
      i += 1;
    } else if (flag === '--help' || flag === '-h') {
      console.log(
        'Usage: node scripts/eval-codegraph-oracle.ts [--model qwen3.5:4b] [--ollama-url http://127.0.0.1:11434] [--arm all|...] [--task all|id1,id2] [--max-attempts 3] [--think] [--json path]',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return opts;
};

const runNodeTests = (
  files: Readonly<Record<string, string>>,
  extraTests?: Readonly<Record<string, string>>,
): TestRunResult => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'momonga-cg-eval-'));
  try {
    const merged: Record<string, string> = { ...files, ...(extraTests ?? {}) };
    for (const [relPath, content] of Object.entries(merged)) {
      const absPath = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, 'utf8');
    }
    const res = spawnSync(process.execPath, ['--test'], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      timeout: 15_000,
    });
    const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    return { passed: res.status === 0, output };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const callOllamaChat = async (
  ollamaUrl: string,
  model: string,
  think: boolean,
  messages: readonly ChatMessage[],
) => {
  const res = await fetch(`${ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      think,
      options: { temperature: 0, num_ctx: 8192 },
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama /api/chat failed (${res.status}): ${errText}`);
  }
  const body = (await res.json()) as {
    message?: { content?: string };
    prompt_eval_count?: number;
    eval_count?: number;
  };
  return {
    text: body.message?.content ?? '',
    promptTokens: body.prompt_eval_count ?? 0,
    completionTokens: body.eval_count ?? 0,
  };
};

const unloadOllamaModel = async (ollamaUrl: string, model: string): Promise<void> => {
  try {
    const res = await fetch(`${ollamaUrl}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0, stream: false }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.error(`Warning: failed to unload Ollama model ${model} (${res.status})`);
    }
  } catch (error) {
    console.error(`Warning: failed to unload Ollama model ${model}:`, error);
  }
};

const main = async (): Promise<void> => {
  const opts = parseArgs(process.argv.slice(2));
  const selectedTasks = opts.taskIds === null
    ? CODEGRAPH_ORACLE_TASKS
    : CODEGRAPH_ORACLE_TASKS.filter((t) => opts.taskIds!.includes(t.id));

  if (selectedTasks.length === 0) {
    throw new Error('No tasks matched --task filter.');
  }

  console.error(
    `Running CodeGraph Oracle MVP experiment: model=${opts.model}, tasks=${selectedTasks.length}, arms=${opts.arms.join(',')}, maxAttempts=${opts.maxAttempts}, think=${opts.think}`,
  );

  const ports: CodeGraphOracleEvalPorts = {
    complete: (messages) => callOllamaChat(opts.ollamaUrl, opts.model, opts.think, messages),
    runTests: async (files, extraTests) => runNodeTests(files, extraTests),
    nowMs: () => Date.now(),
  };

  let report;
  try {
    report = await runCodeGraphOracleExperiment(ports, {
      model: opts.model,
      tasks: selectedTasks,
      arms: opts.arms,
      maxAttempts: opts.maxAttempts,
      onOutcome: (o) => {
        const status = o.strictPassed ? 'STRICT_PASS' : o.falseDone ? 'FALSE_DONE' : 'FAIL';
        console.error(
          `[${o.taskId}][${o.arm}] ${status} attempts=${o.attempts} stage1=${o.stage1Rejections} parseErr=${o.editParseFailures} tokens=${o.promptTokens + o.completionTokens} ms=${o.elapsedMs}`,
        );
      },
    });
  } finally {
    await unloadOllamaModel(opts.ollamaUrl, opts.model);
  }

  const markdown = formatCodeGraphOracleReport(report);
  console.log(markdown);

  if (opts.jsonOut !== null) {
    fs.writeFileSync(opts.jsonOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.error(`Wrote JSON report to ${opts.jsonOut}`);
  }
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
