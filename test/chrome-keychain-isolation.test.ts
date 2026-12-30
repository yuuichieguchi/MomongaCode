import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCANNED_ROOTS = ['packages', 'scripts', 'e2e', 'webui'] as const;
const SKIPPED_DIRS = new Set(['node_modules', 'dist', '.git', '.worktrees']);
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_FILE_RE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const HEADLESS_LAUNCH_RE = /['"`]--headless|['"`]--remote-debugging-port/;

const REQUIRED_ISOLATION_FLAGS = [
  '--use-mock-keychain',
  '--password-store=basic',
  '--user-data-dir=',
] as const;

const collectSourceFiles = (dir: string, out: string[] = []): string[] => {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      collectSourceFiles(path.join(dir, entry.name), out);
    } else if (entry.isFile() && SOURCE_FILE_RE.test(entry.name) && !TEST_FILE_RE.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
};

describe('headless Chrome keychain isolation invariant', () => {
  it('requires --use-mock-keychain, --password-store=basic, and --user-data-dir= in every headless Chrome launcher', () => {
    const files = SCANNED_ROOTS.flatMap((rel) => collectSourceFiles(path.join(ROOT, rel)));
    const launchers = files.filter((file) => HEADLESS_LAUNCH_RE.test(fs.readFileSync(file, 'utf8')));

    expect(launchers.length).toBeGreaterThanOrEqual(3);

    const violations: string[] = [];
    for (const file of launchers) {
      const text = fs.readFileSync(file, 'utf8');
      const missing = REQUIRED_ISOLATION_FLAGS.filter((flag) => !text.includes(flag));
      if (missing.length > 0) {
        violations.push(`${path.relative(ROOT, file)} is missing: ${missing.join(', ')}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
