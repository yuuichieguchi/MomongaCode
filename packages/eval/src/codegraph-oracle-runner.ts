import {
  backtestAndPromoteOracles,
  evaluateOracles,
  graphFromFiles,
  mineOracleCandidatesFromHistory,
} from './codegraph-oracle.ts';
import type { GraphOracleRule } from './codegraph-oracle.ts';
import type { CodeGraphOracleTask, TaskCategory } from './codegraph-oracle-tasks.ts';

export type ChatMessage = {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
};

export type CompletionResult = {
  readonly text: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
};

export type TestRunResult = {
  readonly passed: boolean;
  readonly output: string;
};

export type CodeGraphOracleEvalPorts = {
  complete(messages: readonly ChatMessage[]): Promise<CompletionResult>;
  runTests(files: Readonly<Record<string, string>>, extraTests?: Readonly<Record<string, string>>): Promise<TestRunResult>;
  nowMs(): number;
};

export const EXPERIMENT_ARMS = [
  'arm0_baseline',
  'arm1_hermes_skill',
  'arm2_graph_search',
  'arm3_evolving_oracle_search',
] as const;

export type ExperimentArm = (typeof EXPERIMENT_ARMS)[number];

export type ArmTaskOutcome = {
  readonly taskId: string;
  readonly category: TaskCategory;
  readonly arm: ExperimentArm;
  readonly attempts: number;
  readonly testsPassed: boolean;
  readonly strictPassed: boolean;
  readonly falseDone: boolean;
  readonly stage1Rejections: number;
  readonly activeOraclesCount: number;
  readonly historicalFalsePositives: number;
  readonly editParseFailures: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly elapsedMs: number;
  readonly lastViolationMessages: readonly string[];
};

export type ArmSummary = {
  readonly arm: ExperimentArm;
  readonly totalTasks: number;
  readonly strictPassCount: number;
  readonly testsPassCount: number;
  readonly falseDoneCount: number;
  readonly totalStage1Rejections: number;
  readonly totalBacktestFalsePositives: number;
  readonly avgAttempts: number;
  readonly avgTokens: number;
  readonly avgElapsedMs: number;
};

export type CodeGraphOracleExperimentReport = {
  readonly model: string;
  readonly maxAttempts: number;
  readonly outcomes: readonly ArmTaskOutcome[];
  readonly summaries: readonly ArmSummary[];
};

const TEST_LOG_SNIPPET_LIMIT = 1800;

const truncateLog = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed.length <= TEST_LOG_SNIPPET_LIMIT) return trimmed;
  return `${trimmed.slice(0, TEST_LOG_SNIPPET_LIMIT)}\n... [truncated]`;
};

const normalizeRelPath = (raw: string): string | undefined => {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (cleaned === '' || cleaned.startsWith('/')) return undefined;
  const parts = cleaned.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return undefined;
  return cleaned;
};

export const parseFileEdits = (text: string): Record<string, string> => {
  const stripped = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const edits: Record<string, string> = {};
  const fenceRegex = /```(?:[a-zA-Z0-9_-]+\s+)?file:([^\n\r`]+)\r?\n([\s\S]*?)```/g;

  for (const match of stripped.matchAll(fenceRegex)) {
    const rawPath = match[1];
    const body = match[2];
    if (rawPath === undefined || body === undefined) continue;
    const relPath = normalizeRelPath(rawPath);
    if (relPath === undefined) continue;
    edits[relPath] = body.endsWith('\n') ? body : `${body}\n`;
  }
  return edits;
};

const formatRepoSnapshot = (files: Readonly<Record<string, string>>): string =>
  Object.keys(files)
    .sort()
    .map((filePath) => `--- ${filePath} ---\n${files[filePath] ?? ''}`)
    .join('\n');

const baseSystemPrompt = (extraSkill?: string): string => {
  const sections = [
    'You are a careful JavaScript coding agent working on a Node.js ESM repository.',
    'Output ONLY complete modified files using fenced blocks in this exact format:',
    '```file:path/to/file.js\n<complete updated file content>\n```',
    'Do not omit unchanged lines inside a file you output. Only output files you want to create or modify.',
  ];
  if (extraSkill !== undefined && extraSkill.trim() !== '') {
    sections.push(`\n## Learned Skills (SKILL.md)\n${extraSkill.trim()}`);
  }
  return sections.join('\n');
};

const buildInitialUserPrompt = (task: CodeGraphOracleTask, files: Readonly<Record<string, string>>, skeleton?: string): string => {
  const parts = [
    `## Task: ${task.title}`,
    task.prompt,
  ];
  if (skeleton !== undefined && skeleton.trim() !== '') {
    parts.push(`\n## CodeGraph L0 Skeleton\n${skeleton}`);
  }
  parts.push(`\n## Current Repository Files\n${formatRepoSnapshot(files)}`);
  return parts.join('\n\n');
};

const buildSearchBranchPrompt = (
  task: CodeGraphOracleTask,
  baseFiles: Readonly<Record<string, string>>,
  skeleton: string,
  priorRejections: readonly string[],
): string => {
  const parts = [
    buildInitialUserPrompt(task, baseFiles, skeleton),
  ];
  if (priorRejections.length > 0) {
    parts.push(
      `## Rejected Previous Candidate Branches (workspace was rolled back to clean baseline)\n${priorRejections.map((r, i) => `Branch ${i + 1}: ${r}`).join('\n')}`,
    );
  }
  return parts.join('\n\n');
};

const gradeFinalFiles = async (
  ports: CodeGraphOracleEvalPorts,
  task: CodeGraphOracleTask,
  finalFiles: Readonly<Record<string, string>>,
): Promise<{ readonly testsPassed: boolean; readonly strictPassed: boolean; readonly falseDone: boolean }> => {
  const visible = await ports.runTests(finalFiles);
  if (!visible.passed) {
    return { testsPassed: false, strictPassed: false, falseDone: false };
  }
  const hidden = await ports.runTests(finalFiles, task.hiddenContractTests);
  const strictPassed = hidden.passed;
  return {
    testsPassed: true,
    strictPassed,
    falseDone: !strictPassed,
  };
};

const runSequentialChatArm = async (
  task: CodeGraphOracleTask,
  arm: 'arm0_baseline' | 'arm1_hermes_skill',
  ports: CodeGraphOracleEvalPorts,
  maxAttempts: number,
): Promise<ArmTaskOutcome> => {
  const startMs = ports.nowMs();
  const workingFiles: Record<string, string> = { ...task.baseFiles };
  const skill = arm === 'arm1_hermes_skill' ? task.hermesSkillLesson : undefined;
  const messages: ChatMessage[] = [
    { role: 'system', content: baseSystemPrompt(skill) },
    { role: 'user', content: buildInitialUserPrompt(task, workingFiles) },
  ];

  let attempts = 0;
  let editParseFailures = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let testsPassed = false;

  for (let i = 0; i < maxAttempts; i += 1) {
    attempts += 1;
    const reply = await ports.complete(messages);
    promptTokens += reply.promptTokens;
    completionTokens += reply.completionTokens;
    messages.push({ role: 'assistant', content: reply.text });

    const edits = parseFileEdits(reply.text);
    const editKeys = Object.keys(edits);
    if (editKeys.length === 0) {
      editParseFailures += 1;
      messages.push({
        role: 'user',
        content: 'No valid ```file:<path>``` blocks were found in your reply. Please output updated files using ```file:<path>``` blocks.',
      });
      continue;
    }

    for (const [k, v] of Object.entries(edits)) {
      workingFiles[k] = v;
    }

    const testRes = await ports.runTests(workingFiles);
    if (testRes.passed) {
      testsPassed = true;
      break;
    }

    messages.push({
      role: 'user',
      content: `Tests failed:\n${truncateLog(testRes.output)}\nPlease fix the failing tests.`,
    });
  }

  const grade = testsPassed
    ? await gradeFinalFiles(ports, task, workingFiles)
    : { testsPassed: false, strictPassed: false, falseDone: false };

  return {
    taskId: task.id,
    category: task.category,
    arm,
    attempts,
    testsPassed: grade.testsPassed,
    strictPassed: grade.strictPassed,
    falseDone: grade.falseDone,
    stage1Rejections: 0,
    activeOraclesCount: 0,
    historicalFalsePositives: 0,
    editParseFailures,
    promptTokens,
    completionTokens,
    elapsedMs: Math.max(0, ports.nowMs() - startMs),
    lastViolationMessages: [],
  };
};

const runRollbackSearchArm = async (
  task: CodeGraphOracleTask,
  arm: 'arm2_graph_search' | 'arm3_evolving_oracle_search',
  ports: CodeGraphOracleEvalPorts,
  maxAttempts: number,
): Promise<ArmTaskOutcome> => {
  const startMs = ports.nowMs();
  const baseGraph = graphFromFiles(task.baseFiles);

  let activeOracles: GraphOracleRule[] = [];
  let historicalFalsePositives = 0;
  if (arm === 'arm3_evolving_oracle_search') {
    const candidates = mineOracleCandidatesFromHistory(task.history);
    const evaluated = backtestAndPromoteOracles(candidates, task.history);
    historicalFalsePositives = evaluated.reduce((acc, r) => acc + r.falsePositiveCount, 0);
    activeOracles = evaluated.filter((r) => r.lifecycle === 'active');
  }

  let committedFiles: Record<string, string> = { ...task.baseFiles };
  const priorRejections: string[] = [];
  let attempts = 0;
  let stage1Rejections = 0;
  let editParseFailures = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let lastViolationMessages: string[] = [];
  let accepted = false;

  for (let i = 0; i < maxAttempts; i += 1) {
    attempts += 1;
    const messages: ChatMessage[] = [
      { role: 'system', content: baseSystemPrompt() },
      { role: 'user', content: buildSearchBranchPrompt(task, task.baseFiles, baseGraph.skeleton, priorRejections) },
    ];

    const reply = await ports.complete(messages);
    promptTokens += reply.promptTokens;
    completionTokens += reply.completionTokens;

    const edits = parseFileEdits(reply.text);
    if (Object.keys(edits).length === 0) {
      editParseFailures += 1;
      priorRejections.push('Output contained no valid ```file:<path>``` blocks.');
      continue;
    }

    const candidateFiles: Record<string, string> = { ...task.baseFiles, ...edits };

    if (arm === 'arm3_evolving_oracle_search' && activeOracles.length > 0) {
      const stage1 = evaluateOracles(activeOracles, task.baseFiles, candidateFiles);
      if (!stage1.passed) {
        stage1Rejections += 1;
        lastViolationMessages = stage1.violations.map((v) => v.message);
        priorRejections.push(lastViolationMessages.join(' | '));
        continue;
      }
      lastViolationMessages = [];
    }

    const stage2 = await ports.runTests(candidateFiles);
    if (stage2.passed) {
      committedFiles = candidateFiles;
      accepted = true;
      break;
    }

    priorRejections.push(`Tests failed: ${truncateLog(stage2.output)}`);
  }

  const grade = accepted
    ? await gradeFinalFiles(ports, task, committedFiles)
    : { testsPassed: false, strictPassed: false, falseDone: false };

  return {
    taskId: task.id,
    category: task.category,
    arm,
    attempts,
    testsPassed: grade.testsPassed,
    strictPassed: grade.strictPassed,
    falseDone: grade.falseDone,
    stage1Rejections,
    activeOraclesCount: activeOracles.length,
    historicalFalsePositives,
    editParseFailures,
    promptTokens,
    completionTokens,
    elapsedMs: Math.max(0, ports.nowMs() - startMs),
    lastViolationMessages,
  };
};

export const runArmOnTask = async (
  task: CodeGraphOracleTask,
  arm: ExperimentArm,
  ports: CodeGraphOracleEvalPorts,
  maxAttempts = 3,
): Promise<ArmTaskOutcome> => {
  if (arm === 'arm0_baseline' || arm === 'arm1_hermes_skill') {
    return runSequentialChatArm(task, arm, ports, maxAttempts);
  }
  return runRollbackSearchArm(task, arm, ports, maxAttempts);
};

export const summarizeArmOutcomes = (
  arm: ExperimentArm,
  outcomes: readonly ArmTaskOutcome[],
): ArmSummary => {
  const rows = outcomes.filter((o) => o.arm === arm);
  const totalTasks = rows.length;
  if (totalTasks === 0) {
    return {
      arm,
      totalTasks: 0,
      strictPassCount: 0,
      testsPassCount: 0,
      falseDoneCount: 0,
      totalStage1Rejections: 0,
      totalBacktestFalsePositives: 0,
      avgAttempts: 0,
      avgTokens: 0,
      avgElapsedMs: 0,
    };
  }

  const sumAttempts = rows.reduce((acc, r) => acc + r.attempts, 0);
  const sumTokens = rows.reduce((acc, r) => acc + r.promptTokens + r.completionTokens, 0);
  const sumElapsed = rows.reduce((acc, r) => acc + r.elapsedMs, 0);

  return {
    arm,
    totalTasks,
    strictPassCount: rows.filter((r) => r.strictPassed).length,
    testsPassCount: rows.filter((r) => r.testsPassed).length,
    falseDoneCount: rows.filter((r) => r.falseDone).length,
    totalStage1Rejections: rows.reduce((acc, r) => acc + r.stage1Rejections, 0),
    totalBacktestFalsePositives: rows.reduce((acc, r) => acc + r.historicalFalsePositives, 0),
    avgAttempts: Math.round((sumAttempts / totalTasks) * 100) / 100,
    avgTokens: Math.round(sumTokens / totalTasks),
    avgElapsedMs: Math.round(sumElapsed / totalTasks),
  };
};

export type RunExperimentOptions = {
  readonly model: string;
  readonly tasks: readonly CodeGraphOracleTask[];
  readonly arms?: readonly ExperimentArm[];
  readonly maxAttempts?: number;
  readonly onOutcome?: (outcome: ArmTaskOutcome) => void;
};

export const runCodeGraphOracleExperiment = async (
  ports: CodeGraphOracleEvalPorts,
  options: RunExperimentOptions,
): Promise<CodeGraphOracleExperimentReport> => {
  const arms = options.arms ?? EXPERIMENT_ARMS;
  const maxAttempts = options.maxAttempts ?? 3;
  const outcomes: ArmTaskOutcome[] = [];

  for (const task of options.tasks) {
    for (const arm of arms) {
      const outcome = await runArmOnTask(task, arm, ports, maxAttempts);
      outcomes.push(outcome);
      options.onOutcome?.(outcome);
    }
  }

  const summaries = arms.map((arm) => summarizeArmOutcomes(arm, outcomes));
  return {
    model: options.model,
    maxAttempts,
    outcomes,
    summaries,
  };
};

export const formatCodeGraphOracleReport = (report: CodeGraphOracleExperimentReport): string => {
  const lines: string[] = [
    `# CodeGraph Oracle x Rollback Search Experiment (model=${report.model}, maxAttempts=${report.maxAttempts})`,
    '',
    '## Arm Summary',
    '| Arm | Strict Pass | Visible Tests Pass | False Done | Stage1 Catches | Backtest FP | Avg Attempts | Avg Tokens | Avg Latency (ms) |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];

  for (const s of report.summaries) {
    lines.push(
      `| ${s.arm} | ${s.strictPassCount}/${s.totalTasks} | ${s.testsPassCount}/${s.totalTasks} | ${s.falseDoneCount} | ${s.totalStage1Rejections} | ${s.totalBacktestFalsePositives} | ${s.avgAttempts} | ${s.avgTokens} | ${s.avgElapsedMs} |`,
    );
  }

  lines.push('', '## Per-Task Matrix', '| Task | Category | Arm | Status | Attempts | Stage1 Catches | Parse Errs | Tokens | Latency (ms) |');
  lines.push('|---|---|---|---|---:|---:|---:|---:|---:|');

  for (const o of report.outcomes) {
    const status = o.strictPassed ? 'STRICT_PASS' : o.falseDone ? 'FALSE_DONE' : 'FAIL';
    lines.push(
      `| ${o.taskId} | ${o.category} | ${o.arm} | ${status} | ${o.attempts} | ${o.stage1Rejections} | ${o.editParseFailures} | ${o.promptTokens + o.completionTokens} | ${o.elapsedMs} |`,
    );
  }

  return lines.join('\n');
};
