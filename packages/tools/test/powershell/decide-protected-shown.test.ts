import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ruleEnforcementOf } from '@momonga/foundation';
import type { ProtectedSet } from '@momonga/foundation';
import { computeFileRules, decide, parseRule } from '@momonga/policy';
import type { CommandSyntax, Decision, PermissionRule, PolicyTool, RuleEffect } from '@momonga/policy';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_SEARCH_PATH, createTempDir, fakePolicyFilesystem, isWritableFor, protectedSetWith, testProbes, testSecretLocations } from '@momonga/testkit';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { installPowerShellAnalysis } from '../../src/powershell/install.ts';

const BASH_TOOL: PolicyTool = { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' };

const BOTH: readonly CommandSyntax[] = ['powershell-core', 'powershell-desktop'];

const MODES: readonly PermissionMode[] = ['manual', 'acceptEdits', 'auto'];

const BY_USER = '(user: user-settings)';

type Picked = { kind: Decision['kind']; source: Decision['source']; reason: string; humanOnly?: true; denial?: string; rule?: string };

type RuleSpec = readonly [RuleEffect, string, 'governing'?];

let root: string;
let project: string;
let realProject: string;
let home: string;
let guarded: ProtectedSet;

beforeAll(async () => {
  installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
  root = createTempDir();
  project = path.join(root, 'project');
  home = path.join(root, 'home');
  for (const directory of [project, home, path.join(home, '.ssh')]) fs.mkdirSync(directory, { mode: 0o700 });
  realProject = fs.realpathSync(project);
  guarded = protectedSetWith([project], [path.join(project, 'protected.txt')]);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const ruleOf = ([effect, text, governing]: RuleSpec): PermissionRule => {
  const rule = parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });
  return governing === undefined ? rule : { ...rule, layer: 'governance' };
};

const decideWith = async (command: string, syntax: CommandSyntax | undefined, mode: PermissionMode, specs: readonly RuleSpec[], mandate: boolean): Promise<Decision> => {
  const rules = specs.map(ruleOf);
  return decide({
    secretLocations: testSecretLocations(home),
    tool: BASH_TOOL,
    subject: { kind: 'command', tool: 'Bash', command, ...(syntax === undefined ? {} : { syntax }) },
    mode,
    rules,
    roots: [project],
    home,
    cwd: project,
    fs: fakePolicyFilesystem(),
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([project]),
    protectedSet: guarded,
    fileRules: await computeFileRules(rules, [project], null, ruleEnforcementOf('none'), testProbes()),
    ...(mandate ? { mandate: true as const } : {}),
  });
};

const canonical = (picked: Picked): Picked => Object.fromEntries(Object.entries(picked).sort(([left], [right]) => left.localeCompare(right))) as Picked;

const pick = (decision: Decision): Picked =>
  canonical({
    kind: decision.kind,
    source: decision.source,
    reason: decision.reason,
    ...(decision.humanOnly === undefined ? {} : { humanOnly: decision.humanOnly }),
    ...(decision.kind === 'deny' ? { denial: decision.denial } : {}),
    ...(decision.rule === undefined ? {} : { rule: decision.rule.text }),
  });

const protectedAsk = (): Picked => ({ kind: 'ask', source: 'protected', humanOnly: true, reason: `writing to protected path ${path.join(realProject, 'protected.txt')} requires approval` });
const askedBy = (rule: string) => (): Picked => ({ kind: 'ask', source: 'rule', reason: `approval required by rule ${rule} ${BY_USER}`, rule });
const deniedBy = (rule: string) => (): Picked => ({ kind: 'deny', source: 'rule', denial: 'rule', reason: `denied by rule ${rule} ${BY_USER}`, rule });
const secretDenied = (): Picked => ({
  kind: 'deny',
  source: 'protected',
  denial: 'mode',
  reason: `writing to ${path.join(home, '.ssh', 'id_rsa')} is denied in every permission mode: it is inside ~/.ssh, a secret location`,
});

type Row = readonly [tag: string, syntax: CommandSyntax | undefined, command: string, rules: readonly RuleSpec[], mandate: boolean, expected: () => Picked];

const both = (tag: string, command: string, rules: readonly RuleSpec[], mandate: boolean, expected: () => Picked): Row[] => BOTH.map((syntax) => [tag, syntax, command, rules, mandate, expected] as const);

const PROTECTED_SHOWN: readonly Row[] = [
  ...both('ProtectedShown: an ask rule and a protected Set-Content', 'Set-Content protected.txt x', [['ask', 'Bash(Set-Content:*)']], false, protectedAsk),
  ...both('ProtectedShown: an ask rule and a protected redirection', 'Write-Output x > protected.txt', [['ask', 'Bash(Write-Output:*)']], false, protectedAsk),
  ...both('ProtectedShown: a governance ask rule and a protected Set-Content', 'Set-Content protected.txt x', [['ask', 'Bash(Set-Content:*)', 'governing']], false, protectedAsk),
  ...both('ProtectedShown: a governance ask rule and a protected redirection', 'Write-Output x > protected.txt', [['ask', 'Bash(Write-Output:*)', 'governing']], false, protectedAsk),
  ...both('ProtectedShown: an ask rule and a protected Set-Content under a mandate', 'Set-Content protected.txt x', [['ask', 'Bash(Set-Content:*)']], true, protectedAsk),
];

const CONTROLS: readonly Row[] = [
  ...both('control: a deny rule still denies a protected write', 'Set-Content protected.txt x', [['deny', 'Bash(Set-Content:*)']], false, deniedBy('Bash(Set-Content:*)')),
  ...both('control: a secret path still denies under an ask rule', 'Set-Content ~/.ssh/id_rsa x', [['ask', 'Bash(Set-Content:*)']], false, secretDenied),
  ...both('control: the rule ask alone stays the rule ask', 'Set-Content plain.txt x', [['ask', 'Bash(Set-Content:*)']], false, askedBy('Bash(Set-Content:*)')),
  ...both('control: a protected write with no rule is the protected ask', 'Set-Content protected.txt x', [], false, protectedAsk),
  ['control: Bash with an ask rule and a protected redirection', undefined, 'echo x > protected.txt', [['ask', 'Bash(echo:*)']], false, protectedAsk],
  ['control: Bash with a deny rule and a protected redirection', undefined, 'echo x > protected.txt', [['deny', 'Bash(echo:*)']], false, deniedBy('Bash(echo:*)')],
  ['control: Bash with an ask rule alone', undefined, 'echo x > plain.txt', [['ask', 'Bash(echo:*)']], false, askedBy('Bash(echo:*)')],
  ['control: Bash with a protected redirection and no rule', undefined, 'echo x > protected.txt', [], false, protectedAsk],
];

describe('ProtectedShown: a protected write of a PowerShell command is shown as the person-only protected ask', () => {
  it.each(PROTECTED_SHOWN)('%s under %s %j with %j (mandate %s)', async (_tag, syntax, command, rules, mandate, expected) => {
    for (const mode of MODES) {
      expect({ mode, decision: pick(await decideWith(command, syntax, mode, rules, mandate)) }).toEqual({ mode, decision: canonical(expected()) });
    }
  });
});

describe('ProtectedShown controls: decisions that stay as they are', () => {
  it.each(CONTROLS)('%s under %s %j with %j (mandate %s)', async (_tag, syntax, command, rules, mandate, expected) => {
    for (const mode of MODES) {
      expect({ mode, decision: pick(await decideWith(command, syntax, mode, rules, mandate)) }).toEqual({ mode, decision: canonical(expected()) });
    }
  });
});
