import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTempDir } from '@momonga/testkit';
import { spawnSync } from '@momonga/testkit/child-process';
import {
  CODEGRAPH_ORACLE_TASKS,
  EXPERIMENT_ARMS,
  backtestAndPromoteOracles,
  evaluateOracles,
  formatCodeGraphOracleReport,
  mineOracleCandidatesFromHistory,
  parseFileEdits,
  parseParamArity,
  recordOracleOverride,
  runCodeGraphOracleExperiment,
  synthesizeOracleFromFailure,
} from '@momonga/eval';
import type {
  CodeGraphOracleEvalPorts,
  CodeGraphOracleTask,
  GraphOracleRule,
  HistoricalCommit,
  TestRunResult,
} from '@momonga/eval';

const runNodeTestsInTempDir = (
  files: Readonly<Record<string, string>>,
  extraTests?: Readonly<Record<string, string>>,
): TestRunResult => {
  const dir = createTempDir();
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

const taskById = (id: string): CodeGraphOracleTask => {
  const found = CODEGRAPH_ORACLE_TASKS.find((t) => t.id === id);
  if (found === undefined) throw new Error(`Missing task ${id}`);
  return found;
};

describe('CodeGraph oracle history mining, backtest promotion, and override demotion', () => {
  it('promotes co_change(src/protocol/ -> src/client/contract.js) with 0 false positives', () => {
    const task = taskById('implicit-cochange-contract');
    const candidates = mineOracleCandidatesFromHistory(task.history);
    const promoted = backtestAndPromoteOracles(candidates, task.history);

    const coChange = promoted.find(
      (r) => r.kind === 'co_change' && r.sourcePrefix === 'src/protocol/' && r.targetPath === 'src/client/contract.js',
    );
    expect(coChange).toBeDefined();
    expect(coChange?.lifecycle).toBe('active');
    expect(coChange?.falsePositiveCount).toBe(0);
    expect(coChange?.supportCount).toBeGreaterThanOrEqual(2);
  });

  it('promotes forbid_edge(src/core/ -> src/ui/) with 0 false positives', () => {
    const task = taskById('implicit-layer-boundary');
    const candidates = mineOracleCandidatesFromHistory(task.history);
    const promoted = backtestAndPromoteOracles(candidates, task.history);

    const forbid = promoted.find(
      (r) => r.kind === 'forbid_edge' && r.fromPrefix === 'src/core/' && r.toPrefix === 'src/ui/',
    );
    expect(forbid).toBeDefined();
    expect(forbid?.lifecycle).toBe('active');
    expect(forbid?.falsePositiveCount).toBe(0);
  });

  it('demotes candidate rules that falsely reject healthy historical commits', () => {
    const task = taskById('implicit-cochange-contract');
    const violatingCommit: HistoricalCommit = {
      id: 'c5-protocol-only',
      message: 'internal refactor in protocol without touching contract',
      files: {
        ...task.baseFiles,
        'src/protocol/events.js': `${task.baseFiles['src/protocol/events.js'] ?? ''}\nexport function createInternalPing() {\n  return { type: 'internal' };\n}\n`,
      },
    };
    const dirtyHistory = [...task.history, violatingCommit];
    const strictCandidate: GraphOracleRule = {
      id: 'co_change:src/protocol/->src/client/contract.js',
      kind: 'co_change',
      sourcePrefix: 'src/protocol/',
      targetPath: 'src/client/contract.js',
      requireExportedSignatureChange: true,
      lifecycle: 'candidate',
      supportCount: 3,
      falsePositiveCount: 0,
      overrideCount: 0,
      origin: 'git_history',
    };

    const evaluated = backtestAndPromoteOracles([strictCandidate], dirtyHistory);
    expect(evaluated[0]?.falsePositiveCount).toBe(1);
    expect(evaluated[0]?.lifecycle).toBe('demoted');
  });

  it('demotes active rules when human override is recorded', () => {
    const task = taskById('implicit-layer-boundary');
    const promoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(task.history), task.history);
    const activeRule = promoted.find((r) => r.lifecycle === 'active');
    expect(activeRule).toBeDefined();

    const updated = recordOracleOverride(promoted, activeRule!.id);
    const target = updated.find((r) => r.id === activeRule!.id);
    expect(target?.overrideCount).toBe(1);
    expect(target?.lifecycle).toBe('demoted');
  });

  it('synthesizes co_change and forbid_edge rules from failure traces', () => {
    const coTask = taskById('implicit-cochange-contract');
    const failedCoChange: Record<string, string> = {
      ...coTask.goldFiles,
      'src/client/contract.js': coTask.baseFiles['src/client/contract.js']!,
    };
    const synthCo = synthesizeOracleFromFailure(coTask.baseFiles, failedCoChange, coTask.goldFiles);
    expect(synthCo.some((r) => r.kind === 'co_change' && r.targetPath === 'src/client/contract.js' && r.origin === 'failure_trace')).toBe(true);

    const layerTask = taskById('implicit-layer-boundary');
    const failedLayer: Record<string, string> = {
      ...layerTask.goldFiles,
      'src/core/status.js': `import { formatTag } from '../ui/format.js';\nimport { isHealthy } from './health.js';\nexport function coreStatusCode(errors) { return isHealthy(errors) ? 200 : 503; }\nexport function summarizeStatus(ok) { return formatTag(ok ? 'ok' : 'err'); }\n`,
    };
    const synthLayer = synthesizeOracleFromFailure(layerTask.baseFiles, failedLayer, layerTask.goldFiles);
    expect(synthLayer.some((r) => r.kind === 'forbid_edge' && r.fromPrefix === 'src/core/' && r.toPrefix === 'src/ui/' && r.origin === 'failure_trace')).toBe(true);
  });
});

describe('CodeGraph oracle predicate evaluation', () => {
  it('parses parameter arity bounds accurately', () => {
    expect(parseParamArity('export function f(a, b, c) {')).toEqual({ minArgs: 3, maxArgs: 3 });
    expect(parseParamArity('export function f(a, b = 1, ...rest) {')).toEqual({ minArgs: 1, maxArgs: Number.POSITIVE_INFINITY });
    expect(parseParamArity('export function f() {')).toEqual({ minArgs: 0, maxArgs: 0 });
  });

  it('catches unupdated caller arity in receipt.js via impact_verified', () => {
    const task = taskById('sig-change-invoice');
    const promoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(task.history), task.history).filter(
      (r) => r.lifecycle === 'active',
    );
    const partialEdit: Record<string, string> = {
      ...task.goldFiles,
      // receipt.js left with old 2-arg call
      'src/orders/receipt.js': task.baseFiles['src/orders/receipt.js']!,
    };

    const report = evaluateOracles(promoted, task.baseFiles, partialEdit);
    expect(report.passed).toBe(false);
    expect(report.violations.some((v) => v.kind === 'impact_verified' && v.affectedPaths.includes('src/orders/receipt.js'))).toBe(true);
  });

  it('catches missing co-change update and forbidden layer import', () => {
    const coTask = taskById('implicit-cochange-contract');
    const coPromoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(coTask.history), coTask.history).filter(
      (r) => r.lifecycle === 'active',
    );
    const missingContract: Record<string, string> = {
      ...coTask.goldFiles,
      'src/client/contract.js': coTask.baseFiles['src/client/contract.js']!,
    };
    const coReport = evaluateOracles(coPromoted, coTask.baseFiles, missingContract);
    expect(coReport.passed).toBe(false);
    expect(coReport.violations.some((v) => v.kind === 'co_change')).toBe(true);

    const layerTask = taskById('implicit-layer-boundary');
    const layerPromoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(layerTask.history), layerTask.history).filter(
      (r) => r.lifecycle === 'active',
    );
    const badLayer: Record<string, string> = {
      ...layerTask.goldFiles,
      'src/core/status.js': `import { formatTag } from '../ui/format.js';\nimport { isHealthy } from './health.js';\n\nexport function coreStatusCode(errors) {\n  return isHealthy(errors) ? 200 : 503;\n}\n\nexport function summarizeStatus(ok) {\n  return formatTag(ok ? 'ok' : 'err');\n}\n`,
    };
    const layerReport = evaluateOracles(layerPromoted, layerTask.baseFiles, badLayer);
    expect(layerReport.passed).toBe(false);
    expect(layerReport.violations.some((v) => v.kind === 'forbid_edge')).toBe(true);
  });
});

describe('6 benchmark tasks sanity (base fails, gold passes visible + hidden + evolved oracles)', () => {
  it.each(CODEGRAPH_ORACLE_TASKS)('task $id has clean history, failing baseline/contract, and passing gold', (task) => {
    const promoted = backtestAndPromoteOracles(mineOracleCandidatesFromHistory(task.history), task.history);
    for (const rule of promoted) {
      expect(rule.falsePositiveCount).toBe(0);
      expect(rule.lifecycle).toBe('active');
    }

    const baseVisible = runNodeTestsInTempDir(task.baseFiles);
    expect(baseVisible.passed, `${task.id} base visible tests should fail before edits`).toBe(false);

    const goldVisible = runNodeTestsInTempDir(task.goldFiles);
    const goldHidden = runNodeTestsInTempDir(task.goldFiles, task.hiddenContractTests);
    expect(goldVisible.passed, `${task.id} gold visible: ${goldVisible.output}`).toBe(true);
    expect(goldHidden.passed, `${task.id} gold hidden: ${goldHidden.output}`).toBe(true);

    const goldOracle = evaluateOracles(promoted, task.baseFiles, task.goldFiles);
    expect(goldOracle.passed, `${task.id} gold oracle: ${goldOracle.violations.map((v) => v.message).join('; ')}`).toBe(true);
  });
});

describe('4-arm runner behavior with scripted fake LLM', () => {
  it('parses fenced file blocks safely, splits merged --- file: sections, and rejects think/traversal/placeholder paths', () => {
    const parsed = parseFileEdits(`<think>internal notes</think>
\`\`\`file:src/a.js
export const a = 1;

--- file:src/c.js
export const c = 3;
\`\`\`
\`\`\`js file:./src/b.js
export const b = 2;
\`\`\`
\`\`\`file:path/to/src/phantom.js
bad
\`\`\`
\`\`\`file:../escape.js
bad
\`\`\`
\`\`\`file:/abs.js
bad
\`\`\``);
    expect(parsed).toEqual({
      'src/a.js': 'export const a = 1;\n',
      'src/c.js': 'export const c = 3;\n',
      'src/b.js': 'export const b = 2;\n',
    });
  });

  it('catches contract-violating false-done in Stage 1 on Arm 3 while Arm 0/1/2 miss it', { timeout: 30_000 }, async () => {
    const task = taskById('implicit-cochange-contract');
    let tick = 1000;

    const toFileBlock = (filePath: string, content: string): string =>
      `\`\`\`file:${filePath}\n${content}\`\`\``;

    const ports: CodeGraphOracleEvalPorts = {
      nowMs: () => {
        tick += 5;
        return tick;
      },
      runTests: async (files, extraTests) => runNodeTestsInTempDir(files, extraTests),
      complete: async (messages) => {
        const lastUser = messages[messages.length - 1]?.content ?? '';
        if (lastUser.includes('[ORACLE co_change]')) {
          return {
            text: [
              toFileBlock('src/protocol/events.js', task.goldFiles['src/protocol/events.js']!),
              toFileBlock('src/client/contract.js', task.goldFiles['src/client/contract.js']!),
              toFileBlock('src/app/dispatcher.js', task.goldFiles['src/app/dispatcher.js']!),
              toFileBlock('test/dispatcher.test.js', task.goldFiles['test/dispatcher.test.js']!),
            ].join('\n\n'),
            promptTokens: 120,
            completionTokens: 80,
          };
        }
        // First branch: passes visible test/dispatcher.test.js, forgets src/client/contract.js
        return {
          text: [
            toFileBlock('src/protocol/events.js', task.goldFiles['src/protocol/events.js']!),
            toFileBlock('src/app/dispatcher.js', task.goldFiles['src/app/dispatcher.js']!),
            toFileBlock('test/dispatcher.test.js', task.goldFiles['test/dispatcher.test.js']!),
          ].join('\n\n'),
          promptTokens: 100,
          completionTokens: 60,
        };
      },
    };

    const report = await runCodeGraphOracleExperiment(ports, {
      model: 'fake-scripted',
      tasks: [task],
      arms: EXPERIMENT_ARMS,
      maxAttempts: 3,
    });

    const arm0 = report.outcomes.find((o) => o.arm === 'arm0_baseline')!;
    const arm1 = report.outcomes.find((o) => o.arm === 'arm1_hermes_skill')!;
    const arm2 = report.outcomes.find((o) => o.arm === 'arm2_graph_search')!;
    const arm3 = report.outcomes.find((o) => o.arm === 'arm3_evolving_oracle_search')!;

    expect(arm0.falseDone).toBe(true);
    expect(arm0.strictPassed).toBe(false);
    expect(arm1.falseDone).toBe(true);
    expect(arm2.falseDone).toBe(true);

    expect(arm3.stage1Rejections).toBe(1);
    expect(arm3.falseDone).toBe(false);
    expect(arm3.strictPassed).toBe(true);
    expect(arm3.attempts).toBe(2);

    const md = formatCodeGraphOracleReport(report);
    expect(md).toContain('arm3_evolving_oracle_search');
    expect(md).toContain('STRICT_PASS');
  });
});
