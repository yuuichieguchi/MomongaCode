import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  ORACLE_WORKSPACE_MAX_FILES,
  buildHierarchicalCodeGraph,
  detectCodeGraphLanguage,
  inspectSingleFileBlastRadius,
  normalizeGraphPath,
  prioritizeProductionPaths,
} from '@momonga/context';
import type { CodeGraphSourceFile } from '@momonga/context';
import { MONOREPO_FALSE_DONE_CASES, runMonorepoFalseDoneComparison } from '@momonga/eval';
import type { MonorepoTestRunner } from '@momonga/eval';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_PATH = path.join(REPO_ROOT, 'packages/eval/results/monorepo-false-done-proof.json');

const runNodeTests: MonorepoTestRunner = async (files, testPaths, extraTests) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-mono-eval-'));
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
    return {
      passed: res.status === 0,
      output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim(),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const collectRealRepoFiles = (): CodeGraphSourceFile[] => {
  const pkgRoot = path.join(REPO_ROOT, 'packages');
  const rawPaths: string[] = [];
  const walk = (absDir: string, relPrefix: string): void => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      const absChild = path.join(absDir, entry.name);
      const relChild = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) walk(absChild, relChild);
      else if (entry.isFile() && detectCodeGraphLanguage(relChild) !== undefined) {
        rawPaths.push(normalizeGraphPath(relChild));
      }
    }
  };
  for (const pkg of fs.readdirSync(pkgRoot, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const srcDir = path.join(pkgRoot, pkg.name, 'src');
    if (fs.existsSync(srcDir)) walk(srcDir, `packages/${pkg.name}/src`);
  }
  return prioritizeProductionPaths(rawPaths, ORACLE_WORKSPACE_MAX_FILES).map((relPath) => ({
    path: relPath,
    content: fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'),
  }));
};

const main = async (): Promise<void> => {
  const comparison = await runMonorepoFalseDoneComparison(runNodeTests, MONOREPO_FALSE_DONE_CASES);

  const sourceFiles = collectRealRepoFiles();
  const coldStart = performance.now();
  const coldGraph = buildHierarchicalCodeGraph(sourceFiles);
  const coldMs = Math.round((performance.now() - coldStart) * 10) / 10;

  const warmStart = performance.now();
  const warmGraph = buildHierarchicalCodeGraph(sourceFiles);
  const warmMs = Math.round((performance.now() - warmStart) * 10) / 10;

  const targetRel = 'packages/context/src/codegraph-oracle.ts';
  const targetFile = sourceFiles.find((f) => f.path === targetRel);
  if (targetFile === undefined) throw new Error(`Missing ${targetRel}`);
  const mutatedPost = targetFile.content.replace(
    'export const inspectSingleFileBlastRadius = async (\n  input: SingleFileBlastRadiusInput,',
    'export const inspectSingleFileBlastRadius = async (\n  input: SingleFileBlastRadiusInput,\n  mode: string,',
  );
  const workspaceFiles: Record<string, string> = {};
  for (const file of sourceFiles) workspaceFiles[file.path] = file.content;

  const blastStart = performance.now();
  const blast = await inspectSingleFileBlastRadius({
    relPath: targetRel,
    preContent: targetFile.content,
    postContent: mutatedPost,
    loadWorkspaceAndRules: async () => ({ workspaceFiles, activeRules: [] }),
  });
  const blastMs = Math.round((performance.now() - blastStart) * 10) / 10;

  const payload = {
    generatedAt: new Date().toISOString(),
    comparison,
    selfMonorepoScale: {
      scannedFilesCount: coldGraph.scannedFilesCount,
      totalSymbolsCount: coldGraph.totalSymbolsCount,
      exportedSymbolsCount: coldGraph.exportedSymbolsCount,
      edgesCount: coldGraph.edgesCount,
      coldBuildMs: coldMs,
      warmBuildMs: warmMs,
      digestMatches: coldGraph.graphDigest === warmGraph.graphDigest,
      barrelBlastProbe: {
        editedFile: targetRel,
        foundRuntimeCaller: blast?.referencingCallers.includes('packages/runtime/src/service/workflow-service.ts') ?? false,
        referencingCallersCount: blast?.referencingCallers.length ?? 0,
        staticViolationsCount: blast?.staticViolations.length ?? 0,
        elapsedMs: blastMs,
      },
    },
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify(payload, null, 2));
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
