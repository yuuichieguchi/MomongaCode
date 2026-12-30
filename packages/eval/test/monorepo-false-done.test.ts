import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTempDir } from '@momonga/testkit';
import { spawnSync } from '@momonga/testkit/child-process';
import { MONOREPO_FALSE_DONE_CASES, runMonorepoFalseDoneComparison } from '@momonga/eval';
import type { MonorepoTestRunner } from '@momonga/eval';

const runNodeTests: MonorepoTestRunner = async (files, testPaths, extraTests) => {
  const dir = createTempDir();
  try {
    const merged: Record<string, string> = { ...files, ...(extraTests ?? {}) };
    for (const [relPath, content] of Object.entries(merged)) {
      const absPath = path.join(dir, relPath);
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, content, 'utf8');
    }
    const res = spawnSync(process.execPath, ['--test', ...testPaths], {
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

describe('multi-package monorepo false-done comparison suite', () => {
  it('catches 6/6 cross-package false-done traps with 0 backtest false positives while standard public-test loops miss 6/6', async () => {
    const report = await runMonorepoFalseDoneComparison(runNodeTests, MONOREPO_FALSE_DONE_CASES);

    expect(report.totalCases).toBe(6);
    expect(report.totalBacktestFalsePositives).toBe(0);
    expect(report.standardFalseDoneCount).toBe(6);
    expect(report.standardStrictPassCount).toBe(0);
    expect(report.momongaStrictPassCount).toBe(6);
    expect(report.momongaFalseDoneCount).toBe(0);

    for (const entry of report.cases) {
      expect(entry.standardPublicTestPassed, `${entry.id}: public test should pass`).toBe(true);
      expect(entry.standardFalseDone, `${entry.id}: standard loop should be false-done`).toBe(true);
      expect(entry.momongaCaughtStage1, `${entry.id}: Stage 1 should catch`).toBe(true);
      expect(entry.momongaStrictPassed, `${entry.id}: repaired state should strict pass`).toBe(true);
      expect(entry.momongaFalseDone, `${entry.id}: momonga must not be false-done`).toBe(false);
    }
  }, 60_000);
});
