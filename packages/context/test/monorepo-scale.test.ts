import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ORACLE_WORKSPACE_MAX_FILES,
  buildHierarchicalCodeGraph,
  detectCodeGraphLanguage,
  inspectSingleFileBlastRadius,
  normalizeGraphPath,
  prioritizeProductionPaths,
} from '../src/index.ts';
import type { CodeGraphSourceFile } from '../src/index.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const collectProductionTsFiles = (): CodeGraphSourceFile[] => {
  const pkgRoot = path.join(REPO_ROOT, 'packages');
  const rawPaths: string[] = [];

  const walk = (absDir: string, relPrefix: string): void => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
      const absChild = path.join(absDir, entry.name);
      const relChild = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(absChild, relChild);
      } else if (entry.isFile() && detectCodeGraphLanguage(relChild) !== undefined) {
        rawPaths.push(normalizeGraphPath(relChild));
      }
    }
  };

  for (const pkg of fs.readdirSync(pkgRoot, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const srcDir = path.join(pkgRoot, pkg.name, 'src');
    if (fs.existsSync(srcDir)) walk(srcDir, `packages/${pkg.name}/src`);
  }

  const prioritized = prioritizeProductionPaths(rawPaths, ORACLE_WORKSPACE_MAX_FILES);
  return prioritized.map((relPath) => ({
    path: relPath,
    content: fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'),
  }));
};

describe('monorepo scale and incremental cache on MomongaCode itself', () => {
  it('indexes >1400 real packages/*/src files without 200-file truncation, resolves @momonga/context barrel callers, and rebuilds quickly from cache', async () => {
    const sourceFiles = collectProductionTsFiles();
    expect(sourceFiles.length).toBeGreaterThan(1400);

    const coldGraph = buildHierarchicalCodeGraph(sourceFiles);
    expect(coldGraph.scannedFilesCount).toBe(sourceFiles.length);

    const warmGraph = buildHierarchicalCodeGraph(sourceFiles);
    expect(warmGraph.graphDigest).toBe(coldGraph.graphDigest);

    const targetRel = 'packages/context/src/codegraph-oracle.ts';
    const targetFile = sourceFiles.find((f) => f.path === targetRel);
    expect(targetFile).toBeDefined();

    const mutatedPost = targetFile!.content.replace(
      'export const inspectSingleFileBlastRadius = async (\n  input: SingleFileBlastRadiusInput,',
      'export const inspectSingleFileBlastRadius = async (\n  input: SingleFileBlastRadiusInput,\n  mode: string,',
    );
    expect(mutatedPost).not.toBe(targetFile!.content);

    const workspaceFiles: Record<string, string> = {};
    for (const file of sourceFiles) {
      workspaceFiles[file.path] = file.content;
    }

    const report = await inspectSingleFileBlastRadius({
      relPath: targetRel,
      preContent: targetFile!.content,
      postContent: mutatedPost,
      loadWorkspaceAndRules: async () => ({ workspaceFiles, activeRules: [] }),
    });

    expect(report).not.toBeNull();
    expect(report?.referencingCallers).toContain('packages/runtime/src/service/workflow-service.ts');
    expect(
      report?.staticViolations.some((v) => v.affectedPaths.includes('packages/runtime/src/service/workflow-service.ts')),
    ).toBe(true);
  }, 30_000);
});
