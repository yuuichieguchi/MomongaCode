import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildContext, createFsInstructionReader, createTokenMeter } from '@momonga/context';
import { BUILTIN_DIALECTS, BUILTIN_DIALECT_IDS } from '@momonga/protocol';
import type { Capabilities } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER, TEST_FENCE, inlinedSubsetRefusalOf, strictClosedRefusalOf, SOURCE_SCAN_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { createBuiltinTools, createComputerUseTools, createDiagnosticsTools, createGovernanceTools, createHistoryTools, createMemoryTools, createSessionMessagingTools, createToolRegistry } from '@momonga/tools';
import type { AnyTool } from '@momonga/tools';
import { createAgentTool } from '../packages/agents/src/tool.ts';
import { SchemaRenderError } from '../packages/gateway/src/dialect/render.ts';
import { renderToolParameters } from '../packages/gateway/src/dialect/tool-render.ts';
import { moduleSpecifiersOf, packageTests } from './support/source-scan.ts';

vi.setConfig({ testTimeout: SOURCE_SCAN_TEST_TIMEOUT_MS });

const root = path.resolve(import.meta.dirname, '..');
const packagesDir = path.join(root, 'packages');

const ALL_PACKAGES = [
  'ata-validator',
  'protocol',
  'foundation',
  'config',
  'store',
  'observability',
  'gateway',
  'policy',
  'sandbox',
  'tools',
  'mcp',
  'context',
  'memory',
  'skills',
  'agents',
  'runtime',
  'supervisor',
  'cli',
  'eval',
  'testkit',
  'verify',
  'reliability',
  'terminal',
] as const;

interface PackageRule {
  static: readonly string[];
  dynamic: readonly string[];
}

const rule = (staticDeps: readonly string[], dynamicDeps: readonly string[] = []): PackageRule => ({
  static: staticDeps,
  dynamic: dynamicDeps,
});

const MATRIX: Record<string, PackageRule> = {
  'ata-validator': rule([]),
  protocol: rule([]),
  foundation: rule(['ata-validator']),
  config: rule(['protocol', 'foundation']),
  store: rule(['protocol', 'foundation']),
  observability: rule(['protocol', 'foundation']),
  gateway: rule(['protocol', 'foundation', 'config', 'context', 'observability', 'sandbox']),
  policy: rule(['protocol', 'foundation', 'config']),
  sandbox: rule(['foundation']),
  tools: rule(['protocol', 'foundation', 'policy', 'sandbox']),
  mcp: rule(['protocol', 'foundation', 'config', 'tools']),
  context: rule(['protocol', 'foundation']),
  memory: rule(['protocol', 'foundation']),
  skills: rule(['protocol', 'foundation', 'config', 'tools']),
  agents: rule(['protocol', 'foundation', 'skills', 'tools']),
  runtime: rule(['protocol', 'foundation', 'config', 'store', 'observability', 'policy', 'sandbox', 'tools', 'mcp', 'context', 'memory', 'skills', 'agents', 'reliability', 'terminal'], ['verify']),
  supervisor: rule(['protocol', 'foundation', 'config']),
  cli: rule(['protocol', 'foundation', 'config', 'eval', 'reliability', 'terminal'], ['runtime', 'gateway', 'supervisor', 'verify', 'tools']),
  eval: rule(['protocol', 'foundation', 'config', 'context', 'memory', 'reliability']),
  testkit: rule(['protocol', 'foundation']),
  verify: rule(['protocol', 'foundation', 'config', 'policy']),
  reliability: rule(['protocol', 'foundation']),
  terminal: rule(['protocol', 'foundation']),
};

export interface ImportSpecifier {
  specifier: string;
  dynamic: boolean;
}

export interface Violation {
  file: string;
  specifier: string;
  reason: string;
}

const STATIC_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
];
const DYNAMIC_PATTERN = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

export const extractImports = (source: string): ImportSpecifier[] => {
  const found: ImportSpecifier[] = [];
  for (const pattern of STATIC_PATTERNS) {
    for (const match of source.matchAll(pattern)) found.push({ specifier: match[1] as string, dynamic: false });
  }
  for (const match of source.matchAll(DYNAMIC_PATTERN)) found.push({ specifier: match[1] as string, dynamic: true });
  return found;
};

const internalPackageOf = (specifier: string): string | undefined => {
  const match = /^@momonga\/([^/]+)/.exec(specifier);
  return match?.[1];
};

export const checkFile = (packageName: string, filePath: string, source: string): Violation[] => {
  const packageRule = MATRIX[packageName];
  if (packageRule === undefined) return [{ file: filePath, specifier: '', reason: `unknown package ${packageName}` }];
  const violations: Violation[] = [];
  const packageRoot = path.join(packagesDir, packageName);
  for (const { specifier, dynamic } of extractImports(source)) {
    if (specifier.startsWith('.')) {
      const resolved = path.resolve(path.dirname(filePath), specifier);
      if (resolved !== packageRoot && !resolved.startsWith(packageRoot + path.sep)) {
        violations.push({ file: filePath, specifier, reason: 'relative import escapes the package' });
      }
      continue;
    }
    const target = internalPackageOf(specifier);
    if (target === undefined || target === packageName) continue;
    if (target === 'testkit') {
      violations.push({ file: filePath, specifier, reason: 'only testkit may import @momonga/testkit' });
      continue;
    }
    const allowed = packageRule.static.includes(target) || (dynamic && packageRule.dynamic.includes(target));
    if (!allowed) {
      violations.push({
        file: filePath,
        specifier,
        reason: `${packageName} may not ${dynamic ? 'dynamically ' : ''}import ${target}`,
      });
    }
  }
  return violations;
};

export const checkManifest = (packageName: string, dependencies: Record<string, string>): string[] => {
  const packageRule = MATRIX[packageName];
  if (packageRule === undefined) return [`unknown package ${packageName}`];
  const allowed = new Set([...packageRule.static, ...packageRule.dynamic]);
  return Object.keys(dependencies)
    .map(internalPackageOf)
    .filter((target): target is string => target !== undefined && target !== packageName && !allowed.has(target))
    .map((target) => `${packageName} must not depend on @momonga/${target}`);
};

const listSourceFiles = (dir: string): string[] => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.generated.ts') ? [full] : [];
  });
};

const packageNames = fs
  .readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

describe('architecture: dependency matrix', () => {
  it('knows every package in the workspace', () => {
    expect(packageNames).toEqual([...ALL_PACKAGES].sort());
  });

  it.each(packageNames)('%s src imports respect the matrix', (packageName) => {
    const violations = listSourceFiles(path.join(packagesDir, packageName, 'src')).flatMap((file) =>
      checkFile(packageName, file, fs.readFileSync(file, 'utf8')),
    );
    expect(violations).toEqual([]);
  });

  it.each(packageNames)('%s package.json internal dependencies respect the matrix', (packageName) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(packagesDir, packageName, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.peerDependencies,
      ...manifest.optionalDependencies,
    };
    expect(checkManifest(packageName, dependencies)).toEqual([]);
  });
});

const TEST_SUPPORT_PACKAGE = 'testkit';

const dependsOn = (from: string, on: string, seen: ReadonlySet<string> = new Set()): boolean => {
  if (from === on || seen.has(from)) return false;
  if (on === TEST_SUPPORT_PACKAGE) return !dependsOn(TEST_SUPPORT_PACKAGE, from);
  const packageRule = MATRIX[from];
  if (packageRule === undefined) return false;
  const next = new Set([...seen, from]);
  return [...packageRule.static, ...packageRule.dynamic].some((target) => target === on || dependsOn(target, on, next));
};

const packageOfSpecifier = (filePath: string, specifier: string): string | undefined => {
  if (!specifier.startsWith('.')) return internalPackageOf(specifier);
  const relative = path.relative(packagesDir, path.resolve(path.dirname(filePath), specifier));
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep)[0];
};

export const checkTestFile = (packageName: string, filePath: string, specifiers: readonly string[]): Violation[] =>
  specifiers.flatMap((specifier) => {
    const target = packageOfSpecifier(filePath, specifier);
    if (target === undefined || target === packageName || target === TEST_SUPPORT_PACKAGE || !dependsOn(target, packageName)) return [];
    return [{ file: path.relative(root, filePath), specifier, reason: `a test of ${packageName} may not import ${target}, which depends on ${packageName}` }];
  });

const PRESENT_TEST_INVERSIONS: Readonly<Record<string, string>> = {
  'packages/foundation/test/outbound-checked-address.test.ts -> ../../cli/test/minted-certificates.ts': 'foundation: the minted certificates belong in testkit',
  'packages/observability/test/run-report-unknown-call.test.ts -> ../../cli/src/commands/report.ts': 'cli-commands: the report case is a cli test',
  'packages/protocol/test/decode-stored-model.test.ts -> ../../context/test/helpers.ts': 'store-protocol: the seeded random belongs in testkit',
  'packages/protocol/test/legacy-cost.test.ts -> @momonga/observability': 'store-protocol: the case of the observability reader is an observability test',
  'packages/protocol/test/model-ref-properties.test.ts -> @momonga/config': 'store-protocol: the case of the settings loader is a config test',
  'packages/protocol/test/model-ref-properties.test.ts -> ../../context/test/helpers.ts': 'store-protocol: the seeded random belongs in testkit',
  'packages/sandbox/test/relay-main.ts -> @momonga/tools/executable-helpers': 'policy-verify-sandbox: the executable helpers belong in testkit',
  'packages/testkit/test/model-settings.test.ts -> @momonga/config': 'tests: the case of the settings loader is a config test',
  'packages/tools/test/operations/delegated-sequence.test.ts -> ../../../cli/test/minted-certificates.ts': 'tools: the minted certificates belong in testkit',
  'packages/tools/test/operations/git-credential.test.ts -> ../../../cli/test/minted-certificates.ts': 'tools: the minted certificates belong in testkit',
  'packages/tools/test/operations/ssh-remote.test.ts -> ../../../cli/test/minted-certificates.ts': 'tools: the minted certificates belong in testkit',
};

describe('architecture: the tests of a package import no package that depends on it', () => {
  it('refuses a protocol test that imports config, a testkit test that imports config and a relative import into the tests of a dependent package', () => {
    const protocolTest = path.join(packagesDir, 'protocol', 'test', 'planted.test.ts');
    expect(checkTestFile('protocol', protocolTest, ['@momonga/config']).map(({ reason }) => reason)).toEqual(['a test of protocol may not import config, which depends on protocol']);
    expect(checkTestFile('testkit', path.join(packagesDir, 'testkit', 'test', 'planted.test.ts'), ['@momonga/config'])).toHaveLength(1);
    expect(checkTestFile('protocol', protocolTest, ['../../context/test/helpers.ts'])).toHaveLength(1);
    expect(checkTestFile('testkit', path.join(packagesDir, 'testkit', 'test', 'planted.test.ts'), ['@momonga/foundation', '@momonga/protocol'])).toEqual([]);
    expect(checkTestFile('foundation', path.join(packagesDir, 'foundation', 'test', 'planted.test.ts'), ['@momonga/testkit'])).toEqual([]);
    expect(checkTestFile('runtime', path.join(packagesDir, 'runtime', 'test', 'planted.test.ts'), ['@momonga/store', '../../store/test/helpers.ts', '@momonga/testkit', '../../../test/support/source-scan.ts'])).toEqual([]);
  });

  const inversionsOf = (packageName: string): string[] =>
    packageTests(packageName).flatMap((file) => checkTestFile(packageName, file, moduleSpecifiersOf(file)).map(({ file: where, specifier }) => `${where} -> ${specifier}`));

  it.each(packageNames)('the tests of %s import no package that depends on it, beyond the present inversions their owners move', (packageName) => {
    expect(inversionsOf(packageName).filter((line) => !(line in PRESENT_TEST_INVERSIONS))).toEqual([]);
  });

  it('lists only present inversions, each with its owner', () => {
    const present = new Set(packageNames.flatMap(inversionsOf));
    expect(Object.keys(PRESENT_TEST_INVERSIONS).filter((line) => !present.has(line))).toEqual([]);
    expect(Object.values(PRESENT_TEST_INVERSIONS).filter((owner) => owner === '')).toEqual([]);
  });
});

describe('architecture: memory package', () => {
  const memoryDir = path.join(packagesDir, 'memory');

  it('has an index that is the package entry point', () => {
    expect(fs.existsSync(path.join(memoryDir, 'src', 'index.ts'))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(memoryDir, 'package.json'), 'utf8')) as {
      name: string;
      exports: Record<string, string>;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe('@momonga/memory');
    expect(manifest.exports).toEqual({ '.': './src/index.ts' });
    expect(manifest.dependencies).toEqual({ '@momonga/foundation': '*', '@momonga/protocol': '*' });
  });

  it('is imported by no context source and is no dependency of context', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(packagesDir, 'context', 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
    expect(Object.keys(manifest.dependencies)).not.toContain('@momonga/memory');
    const importers = listSourceFiles(path.join(packagesDir, 'context', 'src')).filter((file) =>
      extractImports(fs.readFileSync(file, 'utf8')).some(({ specifier }) => specifier.startsWith('@momonga/memory')),
    );
    expect(importers).toEqual([]);
  });

  it('flags context importing memory, and memory importing store', () => {
    const contextFile = path.join(packagesDir, 'context', 'src', 'index.ts');
    expect(checkFile('context', contextFile, "import { a } from '@momonga/memory';").map(({ reason }) => reason)).toEqual(['context may not import memory']);
    expect(checkManifest('context', { '@momonga/memory': '*' })).toEqual(['context must not depend on @momonga/memory']);
    expect(checkFile('memory', path.join(memoryDir, 'src', 'index.ts'), "import { s } from '@momonga/store';").map(({ reason }) => reason)).toEqual(['memory may not import store']);
  });
});

describe('architecture: reliability package', () => {
  const reliabilityDir = path.join(packagesDir, 'reliability');
  const fileIn = (packageName: string): string => path.join(packagesDir, packageName, 'src', 'index.ts');

  it('exists with an index that is the package entry point, imported by runtime, eval and cli, never by store, and importing protocol and foundation only', () => {
    for (const importer of ['runtime', 'eval', 'cli']) {
      expect(checkFile(importer, fileIn(importer), "import { foldFacts } from '@momonga/reliability';")).toEqual([]);
    }
    expect(checkFile('store', fileIn('store'), "import { foldFacts } from '@momonga/reliability';")).toHaveLength(1);
    expect(checkManifest('store', { '@momonga/reliability': '*' })).toEqual(['store must not depend on @momonga/reliability']);
    expect(checkFile('reliability', fileIn('reliability'), "import { a } from '@momonga/protocol';\nimport { b } from '@momonga/foundation';")).toEqual([]);
    for (const forbidden of ['store', 'observability', 'eval', 'runtime', 'config']) {
      expect(checkFile('reliability', fileIn('reliability'), `import { x } from '@momonga/${forbidden}';`)).toHaveLength(1);
    }
    expect(fs.existsSync(path.join(reliabilityDir, 'src', 'index.ts'))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(reliabilityDir, 'package.json'), 'utf8')) as {
      name: string;
      exports: Record<string, string>;
      dependencies: Record<string, string>;
    };
    expect(manifest.name).toBe('@momonga/reliability');
    expect(manifest.exports).toEqual({ '.': './src/index.ts' });
    expect(manifest.dependencies).toEqual({ '@momonga/foundation': '*', '@momonga/protocol': '*' });
  });
});

describe('architecture: checker self-test', () => {
  const fileIn = (packageName: string): string => path.join(packagesDir, packageName, 'src', 'index.ts');

  it('extracts static, type-only, side-effect, re-export and dynamic specifiers', () => {
    const source = [
      "import { a } from '@momonga/a';",
      "import type { B } from '@momonga/b';",
      "import '@momonga/c';",
      "export * from '@momonga/d';",
      "export { e } from '@momonga/e';",
      "const f = await import('@momonga/f');",
      'import {\n  g,\n  h,\n} from "@momonga/g";',
    ].join('\n');
    expect(extractImports(source)).toEqual(
      expect.arrayContaining([
        { specifier: '@momonga/a', dynamic: false },
        { specifier: '@momonga/b', dynamic: false },
        { specifier: '@momonga/c', dynamic: false },
        { specifier: '@momonga/d', dynamic: false },
        { specifier: '@momonga/e', dynamic: false },
        { specifier: '@momonga/f', dynamic: true },
        { specifier: '@momonga/g', dynamic: false },
      ]),
    );
  });

  it('flags a leaf package importing another package', () => {
    expect(checkFile('protocol', fileIn('protocol'), "import { x } from '@momonga/foundation';")).toHaveLength(1);
  });

  it('flags gateway importing store', () => {
    expect(checkFile('gateway', fileIn('gateway'), "import { s } from '@momonga/store';")).toHaveLength(1);
  });

  it('flags type-only and re-export violations', () => {
    expect(checkFile('foundation', fileIn('foundation'), "import type { T } from '@momonga/protocol';")).toHaveLength(1);
    expect(checkFile('policy', fileIn('policy'), "export * from '@momonga/tools';")).toHaveLength(1);
  });

  it('flags runtime importing gateway', () => {
    expect(checkFile('runtime', fileIn('runtime'), "import { createGateway } from '@momonga/gateway';")).toHaveLength(1);
    expect(checkManifest('runtime', { '@momonga/gateway': '*' })).toEqual(['runtime must not depend on @momonga/gateway']);
  });

  it('allows supervisor to import protocol, foundation and config only', () => {
    expect(
      checkFile(
        'supervisor',
        fileIn('supervisor'),
        "import { a } from '@momonga/protocol';\nimport { b } from '@momonga/foundation';\nimport { c } from '@momonga/config';",
      ),
    ).toEqual([]);
    expect(checkFile('supervisor', fileIn('supervisor'), "import { r } from '@momonga/runtime';")).toHaveLength(1);
    expect(checkFile('supervisor', fileIn('supervisor'), "const g = await import('@momonga/gateway');")).toHaveLength(1);
    expect(checkFile('supervisor', fileIn('supervisor'), "import { o } from '@momonga/observability';")).toHaveLength(1);
    expect(checkFile('supervisor', fileIn('supervisor'), "import { t, NEVER_CANCELLED } from '@momonga/testkit';")).toHaveLength(1);
    expect(checkManifest('supervisor', { '@momonga/runtime': '*' })).toEqual(['supervisor must not depend on @momonga/runtime']);
    expect(checkManifest('supervisor', { '@momonga/protocol': '*', '@momonga/foundation': '*', '@momonga/config': '*' })).toEqual([]);
  });

  it('flags runtime and gateway importing supervisor', () => {
    expect(checkFile('runtime', fileIn('runtime'), "import { s } from '@momonga/supervisor';")).toHaveLength(1);
    expect(checkFile('gateway', fileIn('gateway'), "const s = await import('@momonga/supervisor');")).toHaveLength(1);
  });

  it('flags runtime importing cli', () => {
    expect(checkFile('runtime', fileIn('runtime'), "import '@momonga/cli';")).toHaveLength(1);
  });

  it('allows cli to import runtime, gateway and supervisor only dynamically', () => {
    expect(checkFile('cli', fileIn('cli'), "const r = await import('@momonga/runtime');")).toEqual([]);
    expect(checkFile('cli', fileIn('cli'), "const g = await import('@momonga/gateway');")).toEqual([]);
    expect(checkFile('cli', fileIn('cli'), "const s = await import('@momonga/supervisor');")).toEqual([]);
    expect(checkFile('cli', fileIn('cli'), "import { run } from '@momonga/runtime';")).toHaveLength(1);
    expect(checkFile('cli', fileIn('cli'), "import { g } from '@momonga/gateway';")).toHaveLength(1);
    expect(checkFile('cli', fileIn('cli'), "import { startSupervisor } from '@momonga/supervisor';")).toHaveLength(1);
    expect(checkFile('cli', fileIn('cli'), "const s = await import('@momonga/store');")).toHaveLength(1);
    expect(checkFile('cli', fileIn('cli'), "import { c } from '@momonga/config';")).toEqual([]);
    expect(checkFile('cli', fileIn('cli'), "import { runDataset } from '@momonga/eval';")).toEqual([]);
    expect(checkFile('cli', fileIn('cli'), "import { openInBrowser } from '@momonga/mcp';")).toHaveLength(1);
    expect(checkFile('cli', fileIn('cli'), "import { buildCostReport } from '@momonga/observability';")).toHaveLength(1);
  });

  it('allows eval to import protocol, foundation, config, context and memory only and only cli and no runtime-side package may import it', () => {
    expect(checkFile('eval', fileIn('eval'), "import { a } from '@momonga/protocol';\nimport { b } from '@momonga/foundation';\nimport { c } from '@momonga/config';\nimport { g } from '@momonga/context';\nimport { m } from '@momonga/memory';")).toEqual([]);
    expect(checkManifest('eval', { '@momonga/config': '*' })).toEqual([]);
    for (const forbidden of ['runtime', 'gateway', 'store', 'observability', 'supervisor', 'testkit']) {
      expect(checkFile('eval', fileIn('eval'), `import { x } from '@momonga/${forbidden}';`)).toHaveLength(1);
    }
    expect(checkFile('eval', fileIn('eval'), "const r = await import('@momonga/runtime');")).toHaveLength(1);
    expect(checkManifest('eval', { '@momonga/runtime': '*' })).toEqual(['eval must not depend on @momonga/runtime']);
    expect(checkFile('runtime', fileIn('runtime'), "import { e } from '@momonga/eval';")).toHaveLength(1);
    expect(checkFile('gateway', fileIn('gateway'), "import { e } from '@momonga/eval';")).toHaveLength(1);
  });

  it('allows cli and runtime to import verify only dynamically, and verify to import protocol, foundation, config and policy only', () => {
    expect(checkFile('cli', fileIn('cli'), "const v = await import('@momonga/verify');")).toEqual([]);
    expect(checkFile('cli', fileIn('cli'), "import { verifyPermissions } from '@momonga/verify';")).toHaveLength(1);
    expect(checkFile('runtime', fileIn('runtime'), "const v = await import('@momonga/verify');")).toEqual([]);
    expect(checkFile('runtime', fileIn('runtime'), "import { verifyPermissions } from '@momonga/verify';")).toHaveLength(1);
    expect(
      checkFile(
        'verify',
        fileIn('verify'),
        "import { a } from '@momonga/protocol';\nimport { b } from '@momonga/foundation';\nimport { c } from '@momonga/config';\nimport { d } from '@momonga/policy';",
      ),
    ).toEqual([]);
    for (const forbidden of ['tools', 'sandbox', 'runtime', 'store', 'gateway', 'cli', 'testkit']) {
      expect(checkFile('verify', fileIn('verify'), `import { x } from '@momonga/${forbidden}';`)).toHaveLength(1);
    }
    expect(checkManifest('verify', { '@momonga/tools': '*' })).toEqual(['verify must not depend on @momonga/tools']);
    expect(checkManifest('policy', { '@momonga/verify': '*' })).toEqual(['policy must not depend on @momonga/verify']);
  });

  it('forbids @momonga/testkit everywhere except testkit', () => {
    expect(checkFile('runtime', fileIn('runtime'), "import { f } from '@momonga/testkit';")).toHaveLength(1);
    expect(checkFile('cli', fileIn('cli'), "const t = await import('@momonga/testkit');")).toHaveLength(1);
    expect(checkFile('testkit', fileIn('testkit'), "import { f } from '@momonga/testkit';")).toEqual([]);
  });

  it('flags relative imports that escape the package', () => {
    expect(checkFile('gateway', fileIn('gateway'), "import { s } from '../../store/src/index.ts';")).toHaveLength(1);
    expect(checkFile('gateway', fileIn('gateway'), "import { s } from './probe.ts';")).toEqual([]);
    expect(checkFile('cli', path.join(packagesDir, 'cli', 'src', 'main.ts'), "import p from '../package.json';")).toEqual([]);
  });

  it('allows permitted imports and external packages', () => {
    expect(
      checkFile('gateway', fileIn('gateway'), "import { a } from '@momonga/foundation';\nimport { Agent } from 'undici';"),
    ).toEqual([]);
  });

  it('flags manifest dependencies outside the matrix', () => {
    expect(checkManifest('gateway', { '@momonga/store': '*', undici: '1' })).toEqual([
      'gateway must not depend on @momonga/store',
    ]);
    expect(checkManifest('cli', { '@momonga/runtime': '*', '@momonga/gateway': '*', '@momonga/supervisor': '*' })).toEqual([]);
    expect(checkManifest('tools', { '@momonga/testkit': '*' })).toHaveLength(1);
  });
});

const Z3_VALUE_IMPORT = /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*['"]z3-solver['"]|\bimport\s*\(\s*['"]z3-solver['"]\s*\)|\bimport\s+['"]z3-solver['"]/m;

export const importsZ3AsValue = (source: string): boolean => Z3_VALUE_IMPORT.test(source);

describe('architecture: the Z3 solver is loaded only through the verify engine', () => {
  it('no package imports z3-solver as a value; the engine requires the entry it is given', () => {
    const offenders = packageNames
      .flatMap((name) => listSourceFiles(path.join(packagesDir, name, 'src')))
      .filter((file) => importsZ3AsValue(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file));
    expect(offenders).toEqual([]);
  });

  it('the matcher separates value imports from type imports', () => {
    expect(importsZ3AsValue("import { init } from 'z3-solver';")).toBe(true);
    expect(importsZ3AsValue("const z = await import('z3-solver');")).toBe(true);
    expect(importsZ3AsValue("import 'z3-solver';")).toBe(true);
    expect(importsZ3AsValue("import type { Context } from 'z3-solver';")).toBe(false);
    expect(importsZ3AsValue("import { openZ3 } from './engine.ts';")).toBe(false);
  });

  it('only the policy verify command, the rule verifier of the runtime and its thread reach the verify package', () => {
    const importers = packageNames
      .flatMap((name) => listSourceFiles(path.join(packagesDir, name, 'src')))
      .filter((file) => /\bimport\s*\(\s*['"]@momonga\/verify['"]\s*\)/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file));
    expect(importers).toEqual(['packages/cli/src/verify/host.ts', 'packages/runtime/src/process/rule-verifier-thread.ts', 'packages/runtime/src/process/rule-verifier.ts']);
  });
});

const POWERSHELL_PARSER_MODULE = /^(?:web-tree-sitter|tree-sitter-powershell)(?:\/|$)/;

const importsPowerShellParser = (file: string): boolean => moduleSpecifiersOf(file).some((specifier) => POWERSHELL_PARSER_MODULE.test(specifier));

const scriptSourceFiles = (): string[] => listSourceFiles(path.join(root, 'scripts')).filter((file) => !file.endsWith('.test.ts'));

describe('architecture: the PowerShell parser is loaded only through the grammar module of the tools package', () => {
  it('only packages/tools/src/powershell/grammar.ts imports web-tree-sitter or tree-sitter-powershell', () => {
    const importers = [...packageNames.flatMap((name) => listSourceFiles(path.join(packagesDir, name, 'src'))), ...scriptSourceFiles()]
      .filter(importsPowerShellParser)
      .map((file) => path.relative(root, file))
      .sort();
    expect(importers).toEqual(['packages/tools/src/powershell/grammar.ts']);
  });

  it('(⑦) the grammar module imports only web-tree-sitter and the foundation package: no node: module, so it reads nothing from disk', () => {
    const specifiers = [...new Set(moduleSpecifiersOf(path.join(packagesDir, 'tools', 'src', 'powershell', 'grammar.ts')))].sort();
    expect(specifiers).toEqual(['@momonga/foundation', 'web-tree-sitter']);
  });

  it('the matcher finds static, dynamic and subpath imports of either package and nothing else', () => {
    expect(POWERSHELL_PARSER_MODULE.test('web-tree-sitter')).toBe(true);
    expect(POWERSHELL_PARSER_MODULE.test('web-tree-sitter/web-tree-sitter.wasm')).toBe(true);
    expect(POWERSHELL_PARSER_MODULE.test('tree-sitter-powershell')).toBe(true);
    expect(POWERSHELL_PARSER_MODULE.test('tree-sitter')).toBe(false);
    expect(POWERSHELL_PARSER_MODULE.test('web-tree-sitter-extra')).toBe(false);
    expect(POWERSHELL_PARSER_MODULE.test('./powershell/grammar.ts')).toBe(false);
  });
});

const UNKNOWN_WRITER_CALL =/\b(markUnknown|markUnknownIfPending)\s*\((?![^()]*\)\s*[:{])/g;
const UNKNOWN_WRITER_ALLOWLIST = ['packages/tools/src/executor.ts'];

export const unknownWriterCalls = (source: string): string[] => [...source.matchAll(UNKNOWN_WRITER_CALL)].map((match) => match[1] as string);

const srcFilesOf = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'test' ? [] : srcFilesOf(full);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.generated.ts') ? [full] : [];
  });

const unknownWritersByFile = (): Record<string, string[]> =>
  Object.fromEntries(
    fs
      .readdirSync(packagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(packagesDir, entry.name, 'src')))
      .flatMap((entry) => srcFilesOf(path.join(packagesDir, entry.name, 'src')))
      .map((file) => [path.relative(root, file), unknownWriterCalls(fs.readFileSync(file, 'utf8'))] as const)
      .filter(([, calls]) => calls.length > 0),
  );

describe('architecture: UNKNOWN has one writer', () => {
  it('markUnknownIfPending and markUnknown are called only from the executor abandon', () => {
    const writers = unknownWritersByFile();

    expect(Object.keys(writers).filter((file) => !UNKNOWN_WRITER_ALLOWLIST.includes(file))).toEqual([]);
    expect(Object.keys(writers)).toEqual(['packages/tools/src/executor.ts']);
    const executorCalls = writers['packages/tools/src/executor.ts'] ?? [];
    expect(executorCalls.length).toBeGreaterThanOrEqual(1);
    expect(executorCalls.every((name) => name === 'markUnknownIfPending')).toBe(true);
  });

  it('the matcher finds identifier calls but not declarations, definitions or prepared statements', () => {
    expect(unknownWriterCalls('idempotency.markUnknownIfPending(target.idemKey);')).toEqual(['markUnknownIfPending']);
    expect(unknownWriterCalls('const { markUnknown } = port;\nmarkUnknown(key);')).toEqual(['markUnknown']);
    expect(unknownWriterCalls('markUnknownIfPending(key: string): boolean;\nmarkUnknown(key: string): void;')).toEqual([]);
    expect(unknownWriterCalls('markUnknownIfPending: (key) => Number(markUnknown.run({ key }).changes) === 1,')).toEqual([]);
    expect(unknownWriterCalls('markUnknownIfPending(key) {\n  return true;\n}')).toEqual([]);
    expect(unknownWriterCalls('if (!idempotency.markUnknownIfPending(key)) return;')).toEqual(['markUnknownIfPending']);
    expect(unknownWriterCalls("const markUnknown = db.prepare(\"UPDATE idempotency SET state = 'UNKNOWN'\");")).toEqual([]);
  });
});

const RUN_PROBE_MODULE = path.join(packagesDir, 'gateway', 'src', 'probe', 'run-probe.ts');
const GATEWAY_BARREL = path.join(packagesDir, 'gateway', 'src', 'index.ts');

const runProbeImporters = (): string[] =>
  packageNames
    .flatMap((name) => listSourceFiles(path.join(packagesDir, name, 'src')))
    .filter((file) => file !== RUN_PROBE_MODULE && file !== GATEWAY_BARREL)
    .filter((file) => {
      const source = fs.readFileSync(file, 'utf8');
      const named = [...source.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)].some(
        ([, names, specifier]) => /\brunProbe\b/.test(names ?? '') && (specifier === '@momonga/gateway' || /run-probe(\.ts)?$/.test(specifier ?? '')),
      );
      const dynamic = /\bimport\(\s*['"](?:@momonga\/gateway|[^'"]*run-probe(?:\.ts)?)['"]\s*\)[\s\S]{0,200}?\brunProbe\b/.test(source);
      const namespace = /\bimport\s+\*\s+as\s+(\w+)\s+from\s*['"]@momonga\/gateway['"]/.exec(source);
      const viaNamespace = namespace !== null && new RegExp(`\\b${namespace[1]}\\.runProbe\\b`).test(source);
      return named || dynamic || viaNamespace;
    })
    .map((file) => path.relative(root, file));

describe('architecture: the probe runs only on request', () => {
  it('runProbe is imported only by the explicit probe command of the gateway package', () => {
    expect(runProbeImporters()).toEqual(['packages/gateway/src/probe/probe-endpoint.ts', 'packages/gateway/src/probe/probe-managed.ts']);
  });
});

const LARGE_WINDOW_TARGET: Capabilities = {
  contextWindow: 200_000,
  maxOutputTokens: 8_192,
  toolCalling: 'native',
  structuredOutput: 'json_schema',
  streaming: true,
  stopSequences: true,
  imageInput: true,
  imageTokens: { pixelsPerToken: 750, maxTokens: 1600, minTokens: 1 },
  parallelToolCalls: true,
  schemaDialect: 'json-schema-2020-12',
  tokenCounting: 'exact',
  usageReported: true,
  maxConcurrency: 8,
  source: 'declared',
};

describe('architecture: a large-window target gets the whole tool set', () => {
  it('offers every default tool with its full description', async () => {
    const unusedPort = {
      save: (): never => {
        throw new Error('the memory port is not used while listing tools');
      },
      search: (): never => {
        throw new Error('the memory port is not used while listing tools');
      },
    };
    const registry = createToolRegistry();
    const registered = [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER), ...createMemoryTools({ port: unusedPort, trusted: true })];
    for (const tool of registered) registry.register(tool);
    const visible = (await registry.snapshot()).forModel({ mode: 'manual', rules: [] });
    const meter = createTokenMeter({
      model: 'large',
      capabilities: LARGE_WINDOW_TARGET,
      counter: {
        count: async (request) => ({ input_tokens: Math.ceil(JSON.stringify(request).length / 4), method: 'exact', error_bound: 0, error_shape: { ratio: 0, minimum: 0 } }),
      },
    });
    const blobs = {
      handleFor: (): never => {
        throw new Error('blobs are not used while listing tools');
      },
      put: (): never => {
        throw new Error('blobs are not used while listing tools');
      },
    };
    const built = await buildContext(
      { reasoningRoom: 0,
        capabilities: LARGE_WINDOW_TARGET,
        model: 'large',
        sources: {
          systemPrompt: 'You are an assistant.',
          tools: visible,
          task: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'List the files' }] },
          taskSeq: 1,
          activatedSkills: [],
          history: [],
          readers: {},
        },
        evicted: new Set(),
        recordedReferences: new Set(),
        touchedPaths: [],
        trusted: false,
        projectRoot: root,
        home: root,
        fence: TEST_FENCE,
},
      { meter, blobs, instructions: createFsInstructionReader(new AbortController().signal, process.platform) },
    );
    expect(built.tools.map((tool) => tool.name).sort()).toEqual(registered.map((tool) => tool.name).sort());
    for (const tool of registered) expect(built.tools.find((entry) => entry.name === tool.name)?.description).toBe(tool.description);
    expect(built.tools.find((tool) => tool.name === 'Bash')?.description).toContain('a job ends with its command, with KillBash, at its time limit, or when MomongaCode stops');
    expect(built.notices.map((notice) => notice.code)).not.toContain('tools_dropped');
  });
});

const unusedPort = <Port extends object>(): Port =>
  new Proxy<Port>(Object.create(null), {
    get: (_target, key) => {
      throw new Error(`the port is not used while rendering tool schemas (read ${String(key)})`);
    },
  });

const registryTools = (): AnyTool[] => [
  ...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
  ...createMemoryTools({ port: unusedPort(), trusted: true }),
  ...createHistoryTools({ port: unusedPort(), trusted: true, project: '/project' }),
  ...createGovernanceTools({ port: unusedPort(), trusted: true }),
  ...createComputerUseTools(),
  ...createDiagnosticsTools({ port: unusedPort() }),
  ...createSessionMessagingTools({ port: unusedPort() }),
  createAgentTool([], unusedPort()),
];

const CHECKED_DIALECTS = { 'strict-closed': strictClosedRefusalOf, 'inlined-subset': inlinedSubsetRefusalOf } as const;

const dialectRefusalOf = (tool: Pick<AnyTool, 'name' | 'inputSchema'>, id: keyof typeof CHECKED_DIALECTS): string | undefined => {
  try {
    const rendered = renderToolParameters({ name: tool.name, parameters: tool.inputSchema }, { id, definition: BUILTIN_DIALECTS[id] });
    const refusal = CHECKED_DIALECTS[id](rendered.schema);
    return refusal === undefined ? undefined : `${tool.name} in ${id}: ${refusal}`;
  } catch (error) {
    if (error instanceof SchemaRenderError) return `${tool.name} in ${id}: ${error.message}`;
    throw error;
  }
};

const gatewaySources = (): Array<{ file: string; source: string }> =>
  sourceFilesUnder(path.join(packagesDir, 'gateway', 'src')).map((file) => ({ file: path.relative(path.join(packagesDir, 'gateway', 'src'), file).split(path.sep).join('/'), source: fs.readFileSync(file, 'utf8') }));

const sourceFilesUnder = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFilesUnder(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });

const WRAP_INVERSE_READERS: Readonly<Record<string, string>> = {
  'adapters/shared/response-emitter.ts': 'the reply stage, the one inverse the design names',
  'probe/run-probe.ts': 'the probe inverts a candidate reply to judge it; it never changes the arguments the runtime receives',
  'probe/select-dialect.ts': 'the dialect selection inverts a candidate reply to judge it; it never changes the arguments the runtime receives',
};

const wrapInverseReadersOutside = (sources: ReadonlyArray<{ file: string; source: string }>): string[] =>
  sources.filter(({ file, source }) => !file.startsWith('dialect/') && WRAP_INVERSE_READERS[file] === undefined && /\binvertReply\b|dialect\/unwrap(\.ts)?['"]/.test(source)).map(({ file }) => file);

const RAW_SCHEMA_COPY = /\b(response_format|input_schema|parameters|format|json_schema)\s*:\s*[\w?]+(?:\.[\w?]+)*\.(parameters|inputSchema|input_schema)\b(?!\s*\()/;

const RAW_SCHEMA_HOLDERS: Readonly<Record<string, string>> = {
  'adapters/chat-completions/constrained-request.ts': 'the prose listing of the envelope, the one allowance the design names',
  'core/chat-content.ts': 'the gen_ai trace record of the offered tools, never sent to a model',
  'core/resource.ts': 'the response resource echoes the client request back to the client',
  'managed/target.ts': 'the canonical key of a request, hashed and never sent',
};

const rawSchemaCopiesOutsideRenderer = (sources: ReadonlyArray<{ file: string; source: string }>): string[] =>
  sources.filter(({ file, source }) => !file.startsWith('dialect/') && RAW_SCHEMA_HOLDERS[file] === undefined && RAW_SCHEMA_COPY.test(source)).map(({ file }) => file);

const builtinDialectIdHolders = (sources: ReadonlyArray<{ file: string; source: string }>): string[] =>
  sources.filter(({ file, source }) => file !== 'protocol/src/dialect-builtins.ts' && BUILTIN_DIALECT_IDS.some((id) => source.includes(`'${id}'`) || source.includes(`"${id}"`))).map(({ file }) => file);

const productSourcesOutsideTestSupport = (): Array<{ file: string; source: string }> =>
  fs
    .readdirSync(packagesDir)
    .filter((name) => name !== 'testkit' && fs.existsSync(path.join(packagesDir, name, 'src')))
    .flatMap((name) =>
      sourceFilesUnder(path.join(packagesDir, name, 'src')).map((file) => ({ file: path.relative(packagesDir, file).split(path.sep).join('/'), source: fs.readFileSync(file, 'utf8') })),
    );

describe('architecture: the invariants of the schema dialects (design-schema-dialect, "Invariants and how each is verified")', () => {
  it.each(Object.keys(CHECKED_DIALECTS) as Array<keyof typeof CHECKED_DIALECTS>)('server acceptance: every registry tool renders in %s and passes its checker', (id) => {
    expect(registryTools().flatMap((tool) => dialectRefusalOf(tool, id) ?? [])).toEqual([]);
  });

  it('server acceptance: a planted tool with an optional property below a union is refused in strict-closed', () => {
    const planted = { name: 'Planted', inputSchema: { type: 'object', properties: { choice: { anyOf: [{ type: 'object', properties: { a: { type: 'string' } } }, { type: 'string' }] } }, required: ['choice'] } };
    expect(dialectRefusalOf(planted, 'strict-closed')).toMatch(/^Planted in strict-closed: /);
  });

  it('one inverse: no gateway source outside the dialect folder and the named readers inverts a wrap record', () => {
    expect(wrapInverseReadersOutside(gatewaySources())).toEqual([]);
    expect(wrapInverseReadersOutside([{ file: 'adapters/ollama/stream.ts', source: "import { invertReply } from '../../dialect/unwrap.ts';" }])).toEqual(['adapters/ollama/stream.ts']);
  });

  it('one renderer: no gateway source copies a raw schema into a wire property outside the renderer and the named holders', () => {
    expect(rawSchemaCopiesOutsideRenderer(gatewaySources())).toEqual([]);
    expect(Object.keys(RAW_SCHEMA_HOLDERS).filter((file) => !gatewaySources().some((entry) => entry.file === file && RAW_SCHEMA_COPY.test(entry.source)))).toEqual([]);
    expect(rawSchemaCopiesOutsideRenderer([{ file: 'adapters/planted.ts', source: 'const body = { input_schema: tool.inputSchema };' }])).toEqual(['adapters/planted.ts']);
  });

  it('no selection by name: the built-in dialect ids are written only in protocol/src/dialect-builtins.ts', () => {
    expect(builtinDialectIdHolders(productSourcesOutsideTestSupport())).toEqual([]);
    expect(builtinDialectIdHolders([{ file: 'gateway/src/planted.ts', source: "if (target.name === 'fm') return 'explicit-keys';" }])).toEqual(['gateway/src/planted.ts']);
  });
});
