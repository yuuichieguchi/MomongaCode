import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, ruleEnforcementOf } from '@momonga/foundation';
import type { NetworkRequest, SandboxNetworkSetting } from '@momonga/foundation';
import { computeFileRules, decide, parseRule } from '@momonga/policy';
import type { CommandSyntax, CoveredProgram, Decision, PermissionRule, PermissionSubject, PolicyTool, RuleEffect, SupersededForm } from '@momonga/policy';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_SEARCH_PATH, createTempDir, fakePolicyFilesystem, isWritableFor, testProbes, testSecretLocations } from '@momonga/testkit';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { installPowerShellAnalysis } from '../../src/powershell/install.ts';

const BASH_TOOL: PolicyTool = { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' };

const BOTH: readonly CommandSyntax[] = ['powershell-core', 'powershell-desktop'];

const ASKING_MODES: readonly PermissionMode[] = ['manual', 'acceptEdits', 'plan', 'auto'];

const SANDBOXED = 'PowerShell commands that no rule matches run inside the sandbox';
const APPROVAL = 'shell commands require approval';
const BYPASS = 'bypassPermissions mode allows everything not explicitly denied';
const BY_USER = '(user: user-settings)';

const FORMS: readonly SupersededForm[] = [{ operation: 'GitPush', argv: ['git', 'push'] }];
const COVERED_GIT: readonly CoveredProgram[] = [{ program: 'git', flagOptions: [], valueOptions: ['-C'] }];

type Picked = {
  kind: Decision['kind'];
  source: Decision['source'];
  reason: string;
  basis?: Decision['basis'];
  humanOnly?: true;
  denial?: string;
  rule?: string;
  network?: true;
};

type Expected = { readonly asking: Picked; readonly bypass: Picked };

type RuleSpec = readonly [RuleEffect, string, 'governing'?];

type Extra = { sandboxNetwork?: SandboxNetworkSetting; network?: NetworkRequest; mandate?: true; supersededForms?: readonly SupersededForm[]; coveredPrograms?: readonly CoveredProgram[] };

let root: string;
let project: string;
let home: string;

beforeAll(async () => {
  installPowerShellAnalysis(await loadPowerShellGrammar(installedPowerShellGrammarBytes()));
  root = createTempDir();
  project = path.join(root, 'project');
  home = path.join(root, 'home');
  for (const directory of [project, home]) fs.mkdirSync(directory, { mode: 0o700 });
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const ruleOf = ([effect, text, governing]: RuleSpec): PermissionRule => {
  const rule = parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });
  return governing === undefined ? rule : { ...rule, layer: 'governance' };
};

const subjectOf = (command: string, syntax: CommandSyntax | undefined, network?: NetworkRequest): Extract<PermissionSubject, { kind: 'command' }> => ({
  kind: 'command',
  tool: 'Bash',
  command,
  ...(syntax === undefined ? {} : { syntax }),
  ...(network === undefined ? {} : { network }),
});

const decideWith = async (command: string, syntax: CommandSyntax | undefined, mode: PermissionMode, specs: readonly RuleSpec[], extra: Extra = {}, filesystem = fakePolicyFilesystem()): Promise<Decision> => {
  const rules = specs.map(ruleOf);
  const { network, ...settings } = extra;
  return decide({
    secretLocations: testSecretLocations(home),
    tool: BASH_TOOL,
    subject: subjectOf(command, syntax, network),
    mode,
    rules,
    roots: [project],
    home,
    cwd: project,
    fs: filesystem,
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([project]),
    protectedSet: EMPTY_PROTECTED_SET,
    fileRules: await computeFileRules(rules, [project], null, ruleEnforcementOf('none'), testProbes()),
    ...settings,
  });
};

const canonical = (picked: Picked): Picked => Object.fromEntries(Object.entries(picked).sort(([left], [right]) => left.localeCompare(right))) as Picked;

const pickUnsorted = (decision: Decision): Picked => ({
  kind: decision.kind,
  source: decision.source,
  reason: decision.reason,
  ...(decision.basis === undefined ? {} : { basis: decision.basis }),
  ...(decision.humanOnly === undefined ? {} : { humanOnly: decision.humanOnly }),
  ...(decision.kind === 'deny' ? { denial: decision.denial } : {}),
  ...(decision.rule === undefined ? {} : { rule: decision.rule.text }),
  ...(decision.network === undefined ? {} : { network: decision.network }),
});

const pick = (decision: Decision): Picked => canonical(pickUnsorted(decision));

const sandboxed: Picked = { kind: 'allow', source: 'mode', basis: 'mode', reason: SANDBOXED };
const bypassAllow: Picked = { kind: 'allow', source: 'mode', basis: 'mode', reason: BYPASS };
const approvalAsk: Picked = { kind: 'ask', source: 'mode', reason: APPROVAL };
const allowedBy = (rule: string): Picked => ({ kind: 'allow', source: 'rule', basis: 'rule', reason: `allowed by rule ${rule} ${BY_USER}`, rule });
const askedBy = (rule: string, humanOnly = false): Picked => ({ kind: 'ask', source: 'rule', reason: `approval required by rule ${rule} ${BY_USER}`, rule, ...(humanOnly ? { humanOnly: true as const } : {}) });
const deniedBy = (rule: string): Picked => ({ kind: 'deny', source: 'rule', denial: 'rule', reason: `denied by rule ${rule} ${BY_USER}`, rule });
const overridden = (rule: string): Picked => ({ kind: 'allow', source: 'mode', basis: 'mode', reason: `bypassPermissions mode overrides ask rule ${rule} ${BY_USER}` });
const unanalysedUnder = (part: string, restriction: string): string => `a part of the command could not be analysed (${part}), and ${restriction} for Bash exists, so no rule and no mode decides it`;
const personAsked = (part: string): Picked => ({ kind: 'ask', source: 'mode', humanOnly: true, reason: `${unanalysedUnder(part, 'a deny rule')}; a person decides` });
const deniedUnanalysed = (part: string): Picked => ({ kind: 'deny', source: 'mode', denial: 'mode', reason: `Not run: ${unanalysedUnder(part, 'a deny rule')}, and bypassPermissions mode asks nobody` });

const expectRow = async (command: string, syntax: CommandSyntax, specs: readonly RuleSpec[], expected: Expected, extra: Extra = {}): Promise<void> => {
  for (const mode of ASKING_MODES) {
    expect({ mode, decision: pick(await decideWith(command, syntax, mode, specs, extra)) }).toEqual({ mode, decision: canonical(expected.asking) });
  }
  expect(pick(await decideWith(command, syntax, 'bypassPermissions', specs, extra))).toEqual(canonical(expected.bypass));
};

const crossed = <T extends readonly unknown[]>(rows: readonly T[]): Array<[CommandSyntax, ...T]> => BOTH.flatMap((syntax) => rows.map((row): [CommandSyntax, ...T] => [syntax, ...row]));

describe('K1: an analysed PowerShell command that no rule decides runs inside the sandbox', () => {
  const ANALYSED = [['Get-ChildItem'], ['Remove-Item x'], ['$x = 1'], ["[System.IO.File]::Delete('x')"]] as const;

  it.each(crossed(ANALYSED))('(⑥) (㊱b) (㉘A) under %s %j is allowed by the PowerShell default in manual, acceptEdits, plan and auto, and by the bypass text in bypassPermissions', async (syntax, command) => {
    await expectRow(command, syntax, [], { asking: sandboxed, bypass: bypassAllow });
  });

  it.each(crossed(ANALYSED))('(⑥) under %s %j stays allowed by the PowerShell default beside a rule that does not match it', async (syntax, command) => {
    await expectRow(command, syntax, [['deny', 'Bash(git push:*)'], ['ask', 'Bash(npm:*)'], ['allow', 'Bash(curl:*)']], { asking: sandboxed, bypass: bypassAllow });
  });

  it.each(BOTH)('(⑥) under %s the default never resolves a program, so no read-only table can apply', async (syntax) => {
    const powershellFilesystem = fakePolicyFilesystem();
    expect(pick(await decideWith('git status', syntax, 'manual', [], {}, powershellFilesystem))).toEqual(canonical(sandboxed));
    expect(powershellFilesystem.resolveCalls).toEqual([]);
    const bashFilesystem = fakePolicyFilesystem();
    await decideWith('git status', undefined, 'manual', [], {}, bashFilesystem);
    expect(bashFilesystem.resolveCalls.length).toBeGreaterThan(0);
  });
});

describe('K2-K7: a rule decides a PowerShell command as it does today', () => {
  it.each(BOTH)('(⑥) K2 under %s allow Bash(rm:*) allows "Remove-Item x" by that rule in every mode', async (syntax) => {
    await expectRow('Remove-Item x', syntax, [['allow', 'Bash(rm:*)']], { asking: allowedBy('Bash(rm:*)'), bypass: allowedBy('Bash(rm:*)') });
  });

  it.each(BOTH)('(⑥) (㊱o) K3 under %s ask Bash(rm:*) asks a person about "Remove-Item x" by that rule; bypass overrides it', async (syntax) => {
    await expectRow('Remove-Item x', syntax, [['ask', 'Bash(rm:*)']], { asking: askedBy('Bash(rm:*)'), bypass: overridden('Bash(rm:*)') });
  });

  it.each(BOTH)('(⑥) (㊱o) K3g under %s a governing ask Bash(rm:*) asks only a person about "Remove-Item x", in bypass too', async (syntax) => {
    await expectRow('Remove-Item x', syntax, [['ask', 'Bash(rm:*)', 'governing']], { asking: askedBy('Bash(rm:*)', true), bypass: askedBy('Bash(rm:*)', true) });
  });

  it.each(BOTH)('(⑥) (㊱o) K4 under %s ask Bash(Remove-Item:*) asks by that rule about "foo Remove-Item", where the words are an argument', async (syntax) => {
    await expectRow('foo Remove-Item', syntax, [['ask', 'Bash(Remove-Item:*)']], { asking: askedBy('Bash(Remove-Item:*)'), bypass: overridden('Bash(Remove-Item:*)') });
  });

  it.each(BOTH)('(⑥) K5 under %s deny Bash(rm:*) denies "Remove-Item x" in every mode', async (syntax) => {
    await expectRow('Remove-Item x', syntax, [['deny', 'Bash(rm:*)']], { asking: deniedBy('Bash(rm:*)'), bypass: deniedBy('Bash(rm:*)') });
  });

  it.each(BOTH)('(⑥) (㊱o) K6 under %s deny Bash(Remove-Item:*) asks a person about "foo Remove-Item" and denies it in bypass', async (syntax) => {
    const incidental: Picked = { kind: 'ask', source: 'rule', reason: `approval required (the rule words appear as an argument) by rule Bash(Remove-Item:*) ${BY_USER}`, rule: 'Bash(Remove-Item:*)' };
    await expectRow('foo Remove-Item', syntax, [['deny', 'Bash(Remove-Item:*)']], { asking: incidental, bypass: deniedBy('Bash(Remove-Item:*)') });
  });

  it.each(BOTH)('(⑥) K6g under %s a governing deny Bash(Remove-Item:*) asks only a person about "foo Remove-Item"', async (syntax) => {
    const incidental: Picked = { kind: 'ask', source: 'rule', humanOnly: true, reason: `approval required (the rule words appear as an argument) by rule Bash(Remove-Item:*) ${BY_USER}`, rule: 'Bash(Remove-Item:*)' };
    for (const mode of ASKING_MODES) expect(pick(await decideWith('foo Remove-Item', syntax, mode, [['deny', 'Bash(Remove-Item:*)', 'governing']]))).toEqual(canonical(incidental));
  });

  it.each(BOTH)('(⑥) K7 under %s a blanket Bash deny denies "Get-ChildItem" in every mode', async (syntax) => {
    await expectRow('Get-ChildItem', syntax, [['deny', 'Bash']], { asking: deniedBy('Bash'), bypass: deniedBy('Bash') });
  });

  it.each(BOTH)('(⑥) (㊱o) K7 under %s a blanket Bash ask asks a person about "Get-ChildItem"; bypass overrides it', async (syntax) => {
    await expectRow('Get-ChildItem', syntax, [['ask', 'Bash']], { asking: askedBy('Bash'), bypass: overridden('Bash') });
  });
});

describe('U1-U5d: an unanalysable PowerShell command is decided as today', () => {
  const UNANALYSABLE = [['& $cmd', '& $cmd'], ['Write-Host ‘x’', 'non-ASCII character']] as const;

  it.each(crossed([['& $cmd'], ['if ('], ['Write-Host ‘x’']] as const))('(⑫B) (㊱o) U1 under %s %j with no rule is asked with the mode ask the classifier may answer', async (syntax, command) => {
    await expectRow(command, syntax, [], { asking: approvalAsk, bypass: bypassAllow });
  });

  it.each(crossed(UNANALYSABLE))('(⑫B) (㊱o) U2 under %s %j beside a deny rule asks only a person, naming the part; bypass denies', async (syntax, command, part) => {
    await expectRow(command, syntax, [['deny', 'Bash(rm:*)']], { asking: personAsked(part), bypass: deniedUnanalysed(part) });
  });

  it.each(crossed(UNANALYSABLE))('(⑫B) (㊱o) U3 under %s %j beside an ask rule that it may hide is the mode ask the classifier may answer', async (syntax, command, part) => {
    const asked: Picked = { kind: 'ask', source: 'mode', reason: `${unanalysedUnder(part, 'an ask rule')}; approval required` };
    await expectRow(command, syntax, [['ask', 'Bash(rm:*)']], { asking: asked, bypass: bypassAllow });
  });

  it.each(crossed(UNANALYSABLE))('(⑫B) (㊱o) U3g under %s %j beside a governing ask rule asks only a person, in bypass too', async (syntax, command, part) => {
    const asked: Picked = { kind: 'ask', source: 'mode', humanOnly: true, reason: `${unanalysedUnder(part, 'a governing ask rule')}; a person decides` };
    await expectRow(command, syntax, [['ask', 'Bash(rm:*)', 'governing']], { asking: asked, bypass: asked });
  });

  it.each(crossed([['& $cmd', 'Bash(rm:*)'], ['& $cmd', 'Bash(& *)'], ['git status; & $cmd', 'Bash(git status:*)']] as const))('(⑫B) (㊱o) U4 under %s %j with allow %s that does not cover it is the mode ask the classifier may answer', async (syntax, command, rule) => {
    await expectRow(command, syntax, [['allow', rule]], { asking: approvalAsk, bypass: bypassAllow });
  });

  it.each(crossed([['& $cmd', 'Bash'], ['& $cmd', 'Bash(& $cmd)'], ['Write-Host ‘x’', 'Bash'], ['Write-Host ‘x’', 'Bash(Write-Host ‘x’)']] as const))('(⑥) U5 under %s %j is allowed by the allow rule %s that covers its whole text', async (syntax, command, rule) => {
    await expectRow(command, syntax, [['allow', rule]], { asking: allowedBy(rule), bypass: allowedBy(rule) });
  });

  it.each(crossed(UNANALYSABLE))('(⑫B) (㊱o) U5d under %s %j covered by a blanket Bash allow but beside a deny rule asks only a person; bypass denies', async (syntax, command, part) => {
    await expectRow(command, syntax, [['allow', 'Bash'], ['deny', 'Bash(rm:*)']], { asking: personAsked(part), bypass: deniedUnanalysed(part) });
  });
});

describe('N1-N5: the network request of an analysed PowerShell command is decided as for a bash command with an allowed primary', () => {
  const OPEN = 'the command requests unrestricted network access';

  it.each(BOTH)('(⑥) (㊱o) N1 under %s "Get-ChildItem" asking for open network with sandboxNetwork ask is the network mode ask alone', async (syntax) => {
    const asked: Picked = { kind: 'ask', source: 'mode', reason: OPEN, network: true };
    await expectRow('Get-ChildItem', syntax, [], { asking: asked, bypass: bypassAllow }, { network: 'open', sandboxNetwork: 'ask' });
  });

  it.each(BOTH)('(⑥) N1 under %s the network ask of "Get-ChildItem" equals the one of the bash command "ls" with an allowed primary', async (syntax) => {
    const bash = pick(await decideWith('ls', undefined, 'manual', [['allow', 'Bash(ls:*)']], { network: 'open', sandboxNetwork: 'ask' }));
    expect(pick(await decideWith('Get-ChildItem', syntax, 'manual', [], { network: 'open', sandboxNetwork: 'ask' }))).toEqual(canonical(bash));
  });

  it.each(BOTH)('(⑥) N2 under %s "Get-ChildItem" asking for open network with sandboxNetwork allow keeps the sandboxed allow', async (syntax) => {
    await expectRow('Get-ChildItem', syntax, [], { asking: sandboxed, bypass: bypassAllow }, { network: 'open', sandboxNetwork: 'allow' });
  });

  it.each(BOTH)('(⑥) N3 under %s "Get-ChildItem" asking for open network with sandboxNetwork deny is denied by the setting', async (syntax) => {
    const denied: Picked = { kind: 'deny', source: 'mode', denial: 'setting', reason: `${OPEN}, and the setting sandboxNetwork is deny`, network: true };
    await expectRow('Get-ChildItem', syntax, [], { asking: denied, bypass: denied }, { network: 'open', sandboxNetwork: 'deny' });
  });

  it.each(BOTH)('(⑥) N4 under %s "Invoke-WebRequest x" asking for named hosts is asked exactly as the bash command "ls" with an allowed primary', async (syntax) => {
    const extra: Extra = { network: { hosts: ['example.com'] }, sandboxNetwork: 'ask' };
    const bash = pick(await decideWith('ls', undefined, 'manual', [['allow', 'Bash(ls:*)']], extra));
    expect(bash).toMatchObject({ kind: 'ask', source: 'mode', network: true });
    for (const mode of ASKING_MODES) expect(pick(await decideWith('Invoke-WebRequest x', syntax, mode, [], extra))).toEqual(canonical(bash));
  });

  it.each(BOTH)('(⑥) N5 under %s bypassPermissions allows "Get-ChildItem" asking for open network', async (syntax) => {
    expect(pick(await decideWith('Get-ChildItem', syntax, 'bypassPermissions', [], { network: 'open', sandboxNetwork: 'ask' }))).toEqual(canonical(bypassAllow));
  });
});

describe('M1-M4: under a mandate a PowerShell command is decided as today', () => {
  const outside = (suggestion: string | undefined): Picked => ({
    kind: 'deny',
    source: 'mode',
    denial: 'mandate',
    reason: `Not run: outside the declared mandate (${APPROVAL}).${suggestion === undefined ? '' : ` To allow it in a run under this mandate, add the rule ${suggestion} to the allow list of the mandate.`} Continue with work inside it or report.`,
  });

  it.each(crossed([['Get-ChildItem', 'Bash(Get-ChildItem)'], ['git status', 'Bash(git status)'], ['$x = 1', undefined]] as const))('(policy 3) M1 under %s the analysed %j with no rule is outside the mandate and denied, suggesting %s', async (syntax, command, suggestion) => {
    await expectRow(command, syntax, [], { asking: outside(suggestion), bypass: bypassAllow }, { mandate: true });
  });

  it.each(BOTH)('(policy 3) M2 under %s "git push" under a mandate is replaced by the GitPush operation', async (syntax) => {
    const superseded: Picked = { kind: 'deny', source: 'mode', denial: 'superseded', reason: 'Not run: this run has a mandate, and git push is replaced by a dedicated operation; use GitPush' };
    for (const mode of [...ASKING_MODES, 'bypassPermissions'] as const) {
      expect(pick(await decideWith('git push', syntax, mode, [], { mandate: true, supersededForms: FORMS }))).toMatchObject({ kind: 'deny', denial: 'superseded', reason: superseded.reason });
    }
  });

  it.each(crossed([['& $cmd', undefined], ['git status', COVERED_GIT]] as const))('(policy 3) M3 under %s %j under a mandate with superseded forms asks only a person', async (syntax, command, coveredPrograms) => {
    const asked: Picked = { kind: 'ask', source: 'operation', humanOnly: true, reason: 'this run has a mandate, and the command could be a form that a dedicated operation replaces (git): the whole command is not one that is known to only read, so a person decides' };
    for (const mode of ASKING_MODES) {
      expect(pick(await decideWith(command, syntax, mode, [], { mandate: true, supersededForms: FORMS, ...(coveredPrograms === undefined ? {} : { coveredPrograms }) }))).toEqual(canonical(asked));
    }
  });

  it.each(crossed([['& $cmd'], ['Write-Host ‘x’']] as const))('(policy 3) M4 under %s the unanalysable %j under a mandate without forms is outside the mandate and denied', async (syntax, command) => {
    await expectRow(command, syntax, [], { asking: outside(undefined), bypass: bypassAllow }, { mandate: true });
  });

  it.each(crossed([['iex $x'], ['cmd /c "git push"'], ['pwsh -EncodedCommand AAAA']] as const))('(4) M4 under %s %j with no rule under a mandate is outside the mandate and denied', async (syntax, command) => {
    await expectRow(command, syntax, [], { asking: outside(undefined), bypass: bypassAllow }, { mandate: true });
  });

  it.each(crossed([['iex $x'], ['cmd /c "git push"'], ['pwsh -EncodedCommand AAAA']] as const))('(4) M3 under %s %j with no rule under a mandate with superseded forms and covered programs is outside the mandate and denied', async (syntax, command) => {
    await expectRow(command, syntax, [], { asking: outside(undefined), bypass: bypassAllow }, { mandate: true, supersededForms: FORMS, coveredPrograms: COVERED_GIT });
  });

  it.each(BOTH)('(4) M3 under %s "echo (", whose syntax cannot be read, under a mandate with superseded forms asks only a person', async (syntax) => {
    const asked: Picked = { kind: 'ask', source: 'operation', humanOnly: true, reason: 'this run has a mandate, and the command could be a form that a dedicated operation replaces (git): the whole command is not one that is known to only read, so a person decides' };
    for (const mode of ASKING_MODES) {
      expect(pick(await decideWith('echo (', syntax, mode, [], { mandate: true, supersededForms: FORMS }))).toEqual(canonical(asked));
    }
  });

  it.each(BOTH)('(policy 3) MandateContract: under %s the network open ask of the analysed "Get-ChildItem" with no rule under a mandate is the mandate deny; bypass allows it', async (syntax) => {
    const extra: Extra = { mandate: true, network: 'open', sandboxNetwork: 'ask' };
    for (const mode of ASKING_MODES) {
      const decision = pick(await decideWith('Get-ChildItem', syntax, mode, [], extra));
      expect({ mode, decision: { kind: decision.kind, source: decision.source, denial: decision.denial, outside: decision.reason.startsWith('Not run: outside the declared mandate ('), network: decision.reason.includes('the command requests unrestricted network access') } }).toEqual({ mode, decision: { kind: 'deny', source: 'mode', denial: 'mandate', outside: true, network: true } });
    }
    expect(pick(await decideWith('Get-ChildItem', syntax, 'bypassPermissions', [], extra))).toEqual(canonical(bypassAllow));
  });

  it.each(BOTH)('(policy 3) MandateContract outside bypass: under %s bypassPermissions allows the analysed "Get-ChildItem" with no rule under a mandate', async (syntax) => {
    expect(pick(await decideWith('Get-ChildItem', syntax, 'bypassPermissions', [], { mandate: true }))).toEqual(canonical(bypassAllow));
  });
});

describe('P: plan mode decides every PowerShell command row as manual mode does', () => {
  const ROWS: ReadonlyArray<readonly [string, readonly RuleSpec[]]> = [
    ['Get-ChildItem', []],
    ['Remove-Item x', [['allow', 'Bash(rm:*)']]],
    ['Remove-Item x', [['ask', 'Bash(rm:*)']]],
    ['Remove-Item x', [['deny', 'Bash(rm:*)']]],
    ['foo Remove-Item', [['deny', 'Bash(Remove-Item:*)']]],
    ['& $cmd', []],
    ['& $cmd', [['deny', 'Bash(rm:*)']]],
    ['& $cmd', [['ask', 'Bash(rm:*)']]],
    ['& $cmd', [['allow', 'Bash']]],
  ];

  it.each(crossed(ROWS))('(㉘A) under %s plan mode decides %j as manual mode does', async (syntax, command, specs) => {
    expect(pick(await decideWith(command, syntax, 'plan', specs))).toEqual(pick(await decideWith(command, syntax, 'manual', specs)));
  });
});
