import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, ruleEnforcementOf } from '@momonga/foundation';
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

const ASKING_MODES: readonly PermissionMode[] = ['manual', 'acceptEdits', 'plan', 'auto'];

const BY_USER = '(user: user-settings)';

type Picked = { kind: Decision['kind']; source: Decision['source']; reason: string; basis?: Decision['basis']; humanOnly?: true; denial?: string; rule?: string };

type RuleSpec = readonly [RuleEffect, string];

let root: string;
let project: string;
let realProject: string;
let home: string;

beforeAll(async () => {
  installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
  root = createTempDir();
  project = path.join(root, 'project');
  home = path.join(root, 'home');
  for (const directory of [project, home, path.join(home, '.ssh')]) fs.mkdirSync(directory, { mode: 0o700 });
  realProject = fs.realpathSync(project);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const ruleOf = ([effect, text]: RuleSpec): PermissionRule => parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });

const decideWith = async (command: string, syntax: CommandSyntax, mode: PermissionMode, specs: readonly RuleSpec[], protectedSet: ProtectedSet): Promise<Decision> => {
  const rules = specs.map(ruleOf);
  return decide({
    secretLocations: testSecretLocations(home),
    tool: BASH_TOOL,
    subject: { kind: 'command', tool: 'Bash', command, syntax },
    mode,
    rules,
    roots: [project],
    home,
    cwd: project,
    fs: fakePolicyFilesystem(),
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([project]),
    protectedSet,
    fileRules: await computeFileRules(rules, [project], null, ruleEnforcementOf('none'), testProbes()),
  });
};

const canonical = (picked: Picked): Picked => Object.fromEntries(Object.entries(picked).sort(([left], [right]) => left.localeCompare(right))) as Picked;

const pick = (decision: Decision): Picked =>
  canonical({
    kind: decision.kind,
    source: decision.source,
    reason: decision.reason,
    ...(decision.basis === undefined ? {} : { basis: decision.basis }),
    ...(decision.humanOnly === undefined ? {} : { humanOnly: decision.humanOnly }),
    ...(decision.kind === 'deny' ? { denial: decision.denial } : {}),
    ...(decision.rule === undefined ? {} : { rule: decision.rule.text }),
  });

const expectInEveryAskingMode = async (command: string, syntax: CommandSyntax, specs: readonly RuleSpec[], expected: () => Picked, protectedSet: ProtectedSet = EMPTY_PROTECTED_SET): Promise<void> => {
  for (const mode of ASKING_MODES) {
    expect({ mode, decision: pick(await decideWith(command, syntax, mode, specs, protectedSet)) }).toEqual({ mode, decision: canonical(expected()) });
  }
};

const sandboxed = (): Picked => ({ kind: 'allow', source: 'mode', basis: 'mode', reason: 'PowerShell commands that no rule matches run inside the sandbox' });
const approvalAsk = (): Picked => ({ kind: 'ask', source: 'mode', reason: 'shell commands require approval' });
const allowedBy = (rule: string) => (): Picked => ({ kind: 'allow', source: 'rule', basis: 'rule', reason: `allowed by rule ${rule} ${BY_USER}`, rule });
const askedBy = (rule: string) => (): Picked => ({ kind: 'ask', source: 'rule', reason: `approval required by rule ${rule} ${BY_USER}`, rule });
const deniedBy = (rule: string) => (): Picked => ({ kind: 'deny', source: 'rule', denial: 'rule', reason: `denied by rule ${rule} ${BY_USER}`, rule });
const personAsked = (part: string) => (): Picked => ({
  kind: 'ask',
  source: 'mode',
  humanOnly: true,
  reason: `a part of the command could not be analysed (${part}), and a deny rule for Bash exists, so no rule and no mode decides it; a person decides`,
});
const protectedAsk = (): Picked => ({ kind: 'ask', source: 'protected', humanOnly: true, reason: `writing to protected path ${path.join(realProject, 'protected.txt')} requires approval` });
const secretDenied = (): Picked => {
  const secret = path.join(home, '.ssh', 'id_rsa');
  return { kind: 'deny', source: 'protected', denial: 'mode', reason: `reading ${secret} is denied in every permission mode: it is inside ~/.ssh, a secret location` };
};

type DecisionRow = readonly [tag: string, syntax: CommandSyntax, command: string, rules: readonly RuleSpec[], expected: () => Picked];

const both = (tag: string, command: string, rules: readonly RuleSpec[], expected: () => Picked): DecisionRow[] => BOTH.map((syntax) => [tag, syntax, command, rules, expected] as const);

const PAYLOAD_DECISIONS: readonly DecisionRow[] = [
  ['(⑬B) (Q1)', 'powershell-core', "pwsh -c 'git status'", [['allow', 'Bash(pwsh:*)'], ['allow', 'Bash(git status)']], sandboxed],
  ['(⑬B) (Q1)', 'powershell-desktop', "powershell -c 'git status'", [['allow', 'Bash(powershell:*)'], ['allow', 'Bash(git status)']], sandboxed],
  ...both('(⑬B) (Q1)', "iex 'git status'", [['allow', 'Bash(iex:*)'], ['allow', 'Bash(git status)']], sandboxed),
  ...both('(⑬B) (Q1)', "Invoke-Expression 'git status'", [['allow', 'Bash(Invoke-Expression:*)'], ['allow', 'Bash(git status)']], sandboxed),
  ['(⑬B) (Q1)', 'powershell-core', 'pwsh -c $x', [['allow', 'Bash(pwsh:*)']], approvalAsk],
  ...both('(⑬B) (Q1)', 'iex $x', [['allow', 'Bash(iex:*)']], approvalAsk),
  ...both('(⑬B) (Q1) (Q4)', 'cmd /c dir', [['allow', 'Bash(cmd:*)']], approvalAsk),
  ['(⑬B) (㊱c)', 'powershell-core', "pwsh -c 'Remove-Item x'", [['deny', 'Bash(rm:*)']], deniedBy('Bash(rm:*)')],
  ['(⑬B) (㊱c)', 'powershell-desktop', "powershell -Command 'Remove-Item x'", [['deny', 'Bash(rm:*)']], deniedBy('Bash(rm:*)')],
  ...both('(⑬B) (㊱c)', "iex 'rm x'", [['deny', 'Bash(rm:*)']], deniedBy('Bash(rm:*)')),
  ...both('(⑬B) (㊱c)', "iex 'git status; rm x'", [['deny', 'Bash(rm:*)']], deniedBy('Bash(rm:*)')),
  ['(⑬B) (㊱c)', 'powershell-core', "pwsh -c 'x'", [['deny', 'Bash(pwsh:*)']], deniedBy('Bash(pwsh:*)')],
  ['(⑬B) (Q5) (Q6)', 'powershell-core', 'pwsh -e abc', [['deny', 'Bash(rm:*)']], personAsked('pwsh -e abc')],
  ['(⑬B) (Q4) (Q5) (Q6)', 'powershell-desktop', "pwsh -c 'Remove-Item x'", [['deny', 'Bash(git:*)']], personAsked("pwsh -c 'Remove-Item x'")],
  ...both('(⑬B) (Q5) (Q6)', 'iex $x', [['deny', 'Bash(rm:*)']], personAsked('iex $x')),
  ...both('(⑬B) (Q4) (Q5) (Q6)', 'cmd /c del x', [['deny', 'Bash(rm:*)']], personAsked('cmd /c del x')),
  ['(⑬B) (Q5) (Q6) command line, a double quote', 'powershell-core', "pwsh -c 'Remove-Item \"C:\\x\"'", [['deny', 'Bash(Remove-Item:*)']], personAsked("pwsh -c 'Remove-Item \"C:\\x\"'")],
  ['(⑬B) (㊱c) command line, no double quote', 'powershell-core', "pwsh -c 'Remove-Item C:\\x'", [['deny', 'Bash(Remove-Item:*)']], deniedBy('Bash(Remove-Item:*)')],
  ...both('(⑬B) (Q5) (Q6)', "git status; iex 'if ('", [['deny', 'Bash(rm:*)']], personAsked("iex 'if ('")),
];

const PATH_DECISIONS: readonly DecisionRow[] = [
  ...both('(⑮B) (㊱a)', 'Set-Content .env x', [['deny', 'Read(.env)']], deniedBy('Read(.env)')),
  ...both('(⑮B) (㊱a)', 'Set-Content -Path .env -Value x', [['deny', 'Edit(.env)']], deniedBy('Edit(.env)')),
  ...both('(⑮B) (㊱a) (P10)', "Set-Content -Path a.txt, ',.env' x", [['deny', 'Edit(.env)']], sandboxed),
  ...both('(⑮B) (㊱a) (P10)', 'Get-Content a.txt >out,.env', [['deny', 'Read(.env)']], sandboxed),
  ...both('(⑮B) (㊱a) (P11)', "'x' > .env", [['deny', 'Read(.env)']], deniedBy('Read(.env)')),
  ...both('(⑮B) (㊱a) (W2)', "& { 'x' } > .env", [['deny', 'Edit(.env)']], deniedBy('Edit(.env)')),
  ...both('(⑮B) (㊱a)', 'git status > .env', [['deny', 'Edit(.env)']], deniedBy('Edit(.env)')),
  ...both('(⑮B) (㊱a) (W3)', "git status >'.env'", [['deny', 'Edit(.env)']], deniedBy('Edit(.env)')),
  ...both('(⑮B) (㊱a) (W3)', 'git status >".env"', [['deny', 'Edit(.env)']], deniedBy('Edit(.env)')),
  ...both('(⑮B) (㊱a) (W5)', 'Get-Content ~\\.env', [['deny', 'Read(~/.env)']], deniedBy('Read(~/.env)')),
  ...both('(⑮B) (㊱a) (W5)', 'Get-Content ~/.env', [['deny', 'Read(~/.env)']], deniedBy('Read(~/.env)')),
  ...both('(⑮B) (⑬B) (㊱a)', "iex 'Get-Content .env'", [['deny', 'Read(.env)']], deniedBy('Read(.env)')),
  ['(⑮B) (⑬B) (㊱a)', 'powershell-core', "pwsh -c 'Get-Content .env'", [['deny', 'Read(.env)']], deniedBy('Read(.env)')],
  ...both('(⑮B) (㊱a) (㊱o)', 'Get-Content b.txt', [['ask', 'Read(b.txt)']], askedBy('Read(b.txt)')),
  ...both('(⑮B) (㊱a) (㊱o)', 'Out-File a.txt', [['ask', 'Edit(a.txt)']], askedBy('Edit(a.txt)')),
  ...both('(⑮B) (㊱a)', 'Get-Content ~/.ssh/id_rsa', [], secretDenied),
  ...both('(⑮B) (㊱a)', 'Set-Content a.txt x', [], sandboxed),
  ...both('(⑮B) (㊱a)', "'x' > out.txt", [], sandboxed),
  ...both('(⑮B) (㊱a)', 'Get-Content README.md', [], sandboxed),
];

describe('stage 6: a PowerShell payload host is decided through decide with the real dialect', () => {
  it.each(PAYLOAD_DECISIONS)('%s under %s %j with %j', async (_tag, syntax, command, rules, expected) => {
    await expectInEveryAskingMode(command, syntax, rules, expected);
  });

  it.each(BOTH)('(⑬B) (Q1) under %s an exact allow rule naming the whole text covers the unreadable "iex $x"', async (syntax) => {
    await expectInEveryAskingMode('iex $x', syntax, [['allow', 'Bash(iex $x)'], ['allow', 'Bash(iex:*)']], allowedBy('Bash(iex $x)'));
  });
});

describe('stage 6: a PowerShell path read by the reader is decided by file rules, protected paths and secret locations', () => {
  it.each(PATH_DECISIONS)('%s under %s %j with %j', async (_tag, syntax, command, rules, expected) => {
    await expectInEveryAskingMode(command, syntax, rules, expected);
  });

  it.each(BOTH)('(⑮B) (㊱a) under %s a write of a protected file asks only a person', async (syntax) => {
    await expectInEveryAskingMode('Set-Content protected.txt x', syntax, [], protectedAsk, protectedSetWith([project], [path.join(project, 'protected.txt')]));
  });

  it.each(BOTH)('(⑮B) (㉗A) under %s a relative path after a move is left out, so the Read deny rule does not decide "cd x; Set-Content .env y", while the home write beside it is still read', async (syntax) => {
    await expectInEveryAskingMode('cd x; Set-Content .env y; Set-Content ~/.env z', syntax, [['deny', 'Read(.env)'], ['ask', 'Edit(~/.env)']], askedBy('Edit(~/.env)'));
  });
});
