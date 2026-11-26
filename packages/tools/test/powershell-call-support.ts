import fs from 'node:fs';
import path from 'node:path';
import { createUnsandboxed } from '@momonga/sandbox';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import type { CommandSyntax, PermissionRule } from '@momonga/policy';
import { TEST_CHILD_UNPROTECTED, testPaths } from '@momonga/testkit';
import { nodeFileSystem, syncPaths } from '@momonga/foundation';
import { approvalDescriptionOf, installPowerShellAnalysis, subjectDigestOf } from '@momonga/tools';
import type { AnyTool, CallOutcome, ToolSet } from '@momonga/tools';
import { installedPowerShellGrammarBytes } from '../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../src/powershell/grammar.ts';
import { call, makeHarness } from './harness.ts';
import type { Harness } from './harness.ts';
import { policyFor, ruleFor, sessionTmpDirOf } from './helpers.ts';
import { slotOf } from './powershell-slot-support.ts';

export const installRealPowerShellGrammar = async (): Promise<void> => {
  installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
};

export type Spawn = { readonly by: 'bound' | 'powershell'; readonly cwd: string };

export const spawningSandbox = (kind: Sandbox['kind'], by: Spawn['by'], spawned: Spawn[]): Sandbox => {
  const inner = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  return {
    kind,
    spawn: (command, policy, signal, descriptors) => {
      const argv0 = command.argv[0] ?? '';
      if (!argv0.startsWith('/fake/')) return inner.spawn(command, policy, signal, descriptors);
      spawned.push({ by, cwd: command.cwd });
      return inner.spawn({ ...command, argv: ['/bin/sh', ...command.argv.slice(1)] }, policy, signal, descriptors);
    },
  };
};

export const fakeShellOf = (argv0: string, syntax?: CommandSyntax): CommandShell => ({
  description: argv0,
  argvOf: async (script, _env, positional) => [argv0, '-c', script, ...(positional ?? [])],
  envOf: (env) => ({ ...env }),
  builtins: new Set<string>(),
  ...(syntax === undefined ? {} : { syntax }),
});

export const POWERSHELL_OFFER = { sandbox: 'none', sandboxNetwork: 'ask', shell: { description: '/fake/bound' }, powershell: { sandbox: 'mxc' } } as const;

export const powerShellTool = async (): Promise<AnyTool> => {
  const { powerShellToolFor } = await import('../src/builtins/powershell.ts');
  return powerShellToolFor(POWERSHELL_OFFER);
};

export const BUILTIN_ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C' };

export type Place = { readonly powershellShell: CommandShell; readonly spawned: Spawn[] };

export type PlaceOptions = { readonly syntax?: CommandSyntax | 'absent'; readonly powershellKind?: Sandbox['kind']; readonly boundKind?: Sandbox['kind'] };

export const placeFor = async (harness: Harness, rules: PermissionRule[], options: PlaceOptions = {}) => {
  const tmpDir = sessionTmpDirOf(harness.layout);
  const spawned: Spawn[] = [];
  const syntax = options.syntax === 'absent' ? undefined : (options.syntax ?? 'powershell-core');
  const powershellShell = fakeShellOf('/fake/powershell', syntax);
  const boundShell = fakeShellOf('/fake/bound');
  const slot = slotOf(spawningSandbox(options.powershellKind ?? 'mxc', 'powershell', spawned), powershellShell);
  const extra = {
    env: BUILTIN_ENV,
    tmpDir,
    sandboxPolicy: await policyFor({ layout: harness.layout, rules, tmpDir }),
    sandbox: spawningSandbox(options.boundKind ?? 'none', 'bound', spawned),
    shell: async () => boundShell,
    powershell: slot.slot,
    rules,
  };
  return { extra, spawned, powershellShell };
};

export const rulesOf = (harness: Harness, specs: readonly (readonly ['deny' | 'ask' | 'allow', string])[]): PermissionRule[] => specs.map(([effect, text]) => ruleFor(harness.layout)(effect, text));

export type Verdict = 'allow' | 'ask' | 'deny' | 'failed';

export const verdictOf = (outcome: CallOutcome | undefined, spawnedCount: number): Verdict => {
  if (outcome?.kind === 'needs_approval') return 'ask';
  if (outcome?.kind === 'result' && outcome.result.denial !== undefined) return 'deny';
  if (spawnedCount > 0) return 'allow';
  return 'failed';
};

export const runOne = async (harness: Harness, tools: ToolSet, name: string, args: Record<string, unknown>, extra: Awaited<ReturnType<typeof placeFor>>['extra'] & Record<string, unknown>): Promise<CallOutcome | undefined> => {
  const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call('c1', name, args)], extra as never));
  return outcome;
};

export const expectedDigestAt = async (tool: AnyTool, input: Record<string, unknown>, harness: Harness, shell: CommandShell, folder: string): Promise<string> => {
  const subjectContext = { cwd: harness.session.cwd, workingDirectory: harness.session.workingDirectory, home: harness.layout.home, roots: [harness.layout.project], paths: testPaths() };
  const facts = tool.gateFacts === undefined ? undefined : await tool.gateFacts(input, subjectContext, { signal: new AbortController().signal, env: BUILTIN_ENV, context: { shell: async () => shell } as never });
  const described = await approvalDescriptionOf(tool, input, subjectContext, { ...subjectContext, files: nodeFileSystem, session: harness.session, signal: new AbortController().signal }, facts);
  return subjectDigestOf(tool.subject(input, subjectContext, facts), described, folder, syncPaths.resolveCanonicalPath);
};

export const projectFolder = (harness: Harness, name: string, create = true): string => {
  const folder = path.join(harness.layout.project, name);
  if (create) fs.mkdirSync(folder, { recursive: true });
  return folder;
};

export { makeHarness };
