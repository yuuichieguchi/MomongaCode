import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, ruleEnforcementOf } from '@momonga/foundation';
import type { ProtectedSet } from '@momonga/foundation';
import { computeFileRules, decide, installPowerShellParser, makeAnalysis, makeSegment, makeWord, parseRule } from '@momonga/policy';
import type { Analysis, CommandReading, CoveredProgram, Decision, SupersededForm, PermissionRule, PermissionSubject, PolicyTool, RuleEffect, Segment } from '@momonga/policy';
import type { PermissionMode } from '@momonga/protocol';
import { analyzeCommand } from '../src/shell.ts';
import { TEST_SEARCH_PATH, createTempDir, fakePolicyFilesystem, isWritableFor, protectedSetWith, testProbes, testSecretLocations } from '@momonga/testkit';

const BASH_TOOL: PolicyTool = { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' };

const ASKING_MODES: readonly PermissionMode[] = ['manual', 'acceptEdits', 'plan', 'auto'];

const SANDBOXED = 'PowerShell commands that no rule matches run inside the sandbox';
const BY_USER = '(user: user-settings)';

type Target = Analysis['redirects'][number];

type Picked = { kind: Decision['kind']; source: Decision['source']; reason: string; basis?: Decision['basis']; humanOnly?: true; denial?: string; rule?: string };

type RuleSpec = readonly [RuleEffect, string, 'governing'?];

let root: string;
let project: string;
let home: string;
let outside: string;
let realProject: string;
let readings: Map<string, CommandReading>;

const word = (value: string) => makeWord({ value, literal: true, plain: true });

const segmentOf = (text: string, effects: { writes?: Target[]; reads?: Target[] } = {}, unanalysable = false): Segment => ({
  ...makeSegment({ text, words: text.split(' ').map(word), joint: 'terminator', unanalysable, nameIsStatic: true }),
  effects: { writes: effects.writes ?? [], reads: effects.reads ?? [], opaque: false },
});

const analysisOf = (segments: readonly Segment[], redirects: { writes?: Target[]; reads?: Target[] } = {}): Analysis => ({
  ...makeAnalysis(segments),
  redirects: redirects.writes ?? [],
  redirectAt: (redirects.writes ?? []).map(() => 0),
  reads: redirects.reads ?? [],
  readAt: (redirects.reads ?? []).map(() => 0),
});

const read = (command: string): CommandReading => {
  const reading = readings.get(command);
  if (reading === undefined) throw new Error(`the stub dialect has no reading for ${command}`);
  return reading;
};

beforeAll(() => {
  root = createTempDir();
  project = path.join(root, 'project');
  home = path.join(root, 'home');
  for (const directory of [project, home, path.join(home, '.ssh')]) fs.mkdirSync(directory, { mode: 0o700 });
  realProject = fs.realpathSync(project);
  outside = path.join(root, 'outside.txt');
  readings = new Map();
  installPowerShellParser({ read, commandName: (text) => text, ruleNames: (value) => [value] });
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const stub = (command: string, reading: CommandReading): string => {
  readings.set(command, reading);
  return command;
};

const ruleOf = ([effect, text, governing]: RuleSpec): PermissionRule => {
  const rule = parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });
  return governing === undefined ? rule : { ...rule, layer: 'governance' };
};

const subjectOf = (command: string, powershell: boolean): PermissionSubject => ({ kind: 'command', tool: 'Bash', command, ...(powershell ? { syntax: 'powershell-core' as const } : {}) });

type Extra = { mandate?: true; supersededForms?: readonly SupersededForm[]; coveredPrograms?: readonly CoveredProgram[] };

const decideWith = async (command: string, powershell: boolean, mode: PermissionMode, specs: readonly RuleSpec[], protectedSet: ProtectedSet = EMPTY_PROTECTED_SET, extra: Extra = {}): Promise<Decision> => {
  const rules = specs.map(ruleOf);
  return decide({
    secretLocations: testSecretLocations(home),
    tool: BASH_TOOL,
    subject: subjectOf(command, powershell),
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
    ...extra,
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

const sandboxed: Picked = { kind: 'allow', source: 'mode', basis: 'mode', reason: SANDBOXED };
const allowedBy = (rule: string): Picked => ({ kind: 'allow', source: 'rule', basis: 'rule', reason: `allowed by rule ${rule} ${BY_USER}`, rule });
const askedBy = (rule: string, humanOnly = false): Picked => ({ kind: 'ask', source: 'rule', reason: `approval required by rule ${rule} ${BY_USER}`, rule, ...(humanOnly ? { humanOnly: true as const } : {}) });
const deniedBy = (rule: string): Picked => ({ kind: 'deny', source: 'rule', denial: 'rule', reason: `denied by rule ${rule} ${BY_USER}`, rule });
const askedByMode = (reason: string, humanOnly = false): Picked => ({ kind: 'ask', source: 'mode', reason, ...(humanOnly ? { humanOnly: true as const } : {}) });
const protectedAsk = (): Picked => ({ kind: 'ask', source: 'protected', humanOnly: true, reason: `writing to protected path ${path.join(realProject, 'protected.txt')} requires approval` });
const secretDenied = (access: 'reading' | 'writing to', target: string): Picked => ({ kind: 'deny', source: 'protected', denial: 'mode', reason: `${access} ${target} is denied in every permission mode: it is inside ~/.ssh, a secret location` });

const expectInEveryAskingMode = async (command: string, powershell: boolean, specs: readonly RuleSpec[], expected: Picked | ((mode: PermissionMode) => Picked), protectedSet?: ProtectedSet): Promise<void> => {
  for (const mode of ASKING_MODES) {
    const wanted = typeof expected === 'function' ? expected(mode) : expected;
    expect({ mode, decision: pick(await decideWith(command, powershell, mode, specs, protectedSet)) }).toEqual({ mode, decision: canonical(wanted) });
  }
};

const BYPASS_ALLOW: Picked = { kind: 'allow', source: 'mode', basis: 'mode', reason: 'bypassPermissions mode allows everything not explicitly denied' };

const expectInFiveModes = async (command: string, specs: readonly RuleSpec[], asking: Picked, bypass: Picked | undefined, extra: Extra = {}, protectedSet?: ProtectedSet): Promise<void> => {
  for (const mode of ASKING_MODES) {
    expect({ mode, decision: pick(await decideWith(command, true, mode, specs, protectedSet, extra)) }).toEqual({ mode, decision: canonical(asking) });
  }
  if (bypass !== undefined) expect({ mode: 'bypassPermissions', decision: pick(await decideWith(command, true, 'bypassPermissions', specs, protectedSet, extra)) }).toEqual({ mode: 'bypassPermissions', decision: canonical(bypass) });
};

const unanalysedUnder = (restriction: string): string => `a part of the command could not be analysed (& $x), and ${restriction} for Bash exists, so no rule and no mode decides it`;

const readingBesideUnanalysable = (): string =>
  stub('Get-Content a.txt; & $x', { analysis: analysisOf([segmentOf('Get-Content a.txt', { reads: [{ literal: 'a.txt' }] }), segmentOf('& $x', {}, true)]) });

type Primary = { readonly name: string; readonly rules: readonly RuleSpec[]; readonly decision: () => Picked };

const PRIMARIES: readonly Primary[] = [
  { name: 'no command rule (the PowerShell default)', rules: [], decision: () => sandboxed },
  { name: 'allow Bash(Set-Content:*)', rules: [['allow', 'Bash(Set-Content:*)']], decision: () => allowedBy('Bash(Set-Content:*)') },
];

const writing = (target: Target): string => stub(`Set-Content ${JSON.stringify(target)}`, { analysis: analysisOf([segmentOf('Set-Content x', { writes: [target] })]) });
const redirecting = (target: Target): string => stub(`Set-Content > ${JSON.stringify(target)}`, { analysis: analysisOf([segmentOf('Set-Content x')], { writes: [target] }) });
const reading = (target: Target): string => stub(`Set-Content < ${JSON.stringify(target)}`, { analysis: analysisOf([segmentOf('Set-Content x', { reads: [target] })]) });

describe('a PowerShell path that no file rule, protected path or secret location decides leaves the command decision standing', () => {
  const NO_DECISION: ReadonlyArray<readonly [string, string, () => string]> = [
    ['(㊱a) F1', 'an ordinary write inside the workspace', () => writing({ literal: 'a.txt' })],
    ['(㊱a) F1', 'an ordinary redirect inside the workspace', () => redirecting({ literal: 'out.txt' })],
    ['(㊱a) F2', 'an ordinary write outside the workspace', () => writing({ literal: outside })],
    ['(㊱a) F3', 'an ordinary read inside the workspace', () => reading({ literal: 'a.txt' })],
    ['(㊱a) F4', 'an ordinary read outside the workspace', () => reading({ literal: outside })],
    ['(㉗A) F10', 'a path the reader left out', () => stub('Set-Content', { analysis: analysisOf([segmentOf('Set-Content')]) })],
    ['(㉗A) F10', 'a target that cannot be determined statically', () => writing({ unresolvable: { kind: 'dynamic' } })],
    ['(㉗A) F11', 'a ~ redirect that would need approval in bash', () => redirecting({ literal: '~/x', needsApproval: true })],
    ['(⑥) F12', 'a removal of the workspace', () => writing({ worktree: true, removes: true })],
    ['(㊱a) F12', 'a candidate target', () => writing({ candidate: 'a.txt' })],
  ];

  for (const primary of PRIMARIES) {
    it.each(NO_DECISION)(`%s with ${primary.name}: %s is no path decision in manual, acceptEdits, plan and auto`, async (_tag, _case, command) => {
      await expectInEveryAskingMode(command(), true, primary.rules, primary.decision);
    });
  }

  it('(㊱a) F9 a file allow rule on a PowerShell read outside the workspace has no effect', async () => {
    await expectInEveryAskingMode(reading({ literal: outside }), true, [['allow', `Read(/${outside})`]], sandboxed);
  });
});

describe('the PowerShell default never consults the bash approval tables', () => {
  it('(⑥) an analysed PowerShell command whose analysis carries the bash spec of cat is allowed by the PowerShell default, never as a read-only command', async () => {
    const analysis = analyzeCommand('cat a.txt');
    if (analysis === null) throw new Error('the bash text cat a.txt has no analysis');
    await expectInEveryAskingMode(stub('Get-Content a.txt', { analysis }), true, [], sandboxed);
  });
});

describe('a PowerShell path is decided only by file rules, protected paths and secret locations', () => {
  for (const primary of PRIMARIES) {
    it(`(㊱a) F5 with ${primary.name}: a Read deny rule denies a PowerShell read of .env`, async () => {
      await expectInEveryAskingMode(reading({ literal: '.env' }), true, [...primary.rules, ['deny', 'Read(.env)']], deniedBy('Read(.env)'));
    });

    it(`(㊱a) F5 with ${primary.name}: a Read deny rule denies a PowerShell write of .env`, async () => {
      await expectInEveryAskingMode(writing({ literal: '.env' }), true, [...primary.rules, ['deny', 'Read(.env)']], deniedBy('Read(.env)'));
    });

    it(`(㊱a) F5 with ${primary.name}: an Edit deny rule denies a PowerShell write of .env`, async () => {
      await expectInEveryAskingMode(writing({ literal: '.env' }), true, [...primary.rules, ['deny', 'Edit(.env)']], deniedBy('Edit(.env)'));
    });

    it(`(㊱a) (㊱o) F6 with ${primary.name}: an Edit ask rule asks a person about a PowerShell write of a.txt`, async () => {
      await expectInEveryAskingMode(writing({ literal: 'a.txt' }), true, [...primary.rules, ['ask', 'Edit(a.txt)']], askedBy('Edit(a.txt)'));
    });

    it(`(㊱a) (㊱o) F6 with ${primary.name}: a Read ask rule asks a person about a PowerShell read of b.txt`, async () => {
      await expectInEveryAskingMode(reading({ literal: 'b.txt' }), true, [...primary.rules, ['ask', 'Read(b.txt)']], askedBy('Read(b.txt)'));
    });

    it(`(㊱a) F6g with ${primary.name}: a governing Edit ask rule asks only a person about a PowerShell write of a.txt`, async () => {
      await expectInEveryAskingMode(writing({ literal: 'a.txt' }), true, [...primary.rules, ['ask', 'Edit(a.txt)', 'governing']], askedBy('Edit(a.txt)', true));
    });

    it(`(㊱a) F7 with ${primary.name}: a PowerShell write of a protected file asks only a person`, async () => {
      await expectInEveryAskingMode(writing({ literal: 'protected.txt' }), true, primary.rules, protectedAsk(), protectedSetWith([project], [path.join(project, 'protected.txt')]));
    });

    it(`(㊱a) F8 with ${primary.name}: a PowerShell read inside ~/.ssh is denied`, async () => {
      const secret = path.join(home, '.ssh', 'id_rsa');
      await expectInEveryAskingMode(reading({ literal: secret }), true, primary.rules, secretDenied('reading', secret));
    });
  }

  it('(㊱o) F6 a file ask rule outranks the mode ask of an unanalysable PowerShell command, so a person answers', async () => {
    const command = stub('Get-Content .env; & $x', { analysis: analysisOf([segmentOf('Get-Content .env', { reads: [{ literal: '.env' }] }), segmentOf('& $x', {}, true)]) });
    await expectInEveryAskingMode(command, true, [['ask', 'Read(.env)']], askedBy('Read(.env)'));
  });
});

describe('after TLC: the decision of a PowerShell command is the strictest of its findings, the primary first on a tie', () => {
  it('(㊱o) RuleAskToPerson: U1 + F6 an unanalysable command reading a.txt under a Read ask rule is asked by the rule, not by the classifier ask, and bypass allows it', async () => {
    await expectInFiveModes(readingBesideUnanalysable(), [['ask', 'Read(a.txt)']], askedBy('Read(a.txt)'), BYPASS_ALLOW);
  });

  it('(㊱o) PersonAskTiePrimaryFirst: U2 + F6 an unanalysable command beside a deny rule and under a Read ask rule keeps the person ask of the primary; bypass denies', async () => {
    const asking: Picked = { kind: 'ask', source: 'mode', humanOnly: true, reason: `${unanalysedUnder('a deny rule')}; a person decides` };
    const bypass: Picked = { kind: 'deny', source: 'mode', denial: 'mode', reason: `Not run: ${unanalysedUnder('a deny rule')}, and bypassPermissions mode asks nobody` };
    await expectInFiveModes(readingBesideUnanalysable(), [['deny', 'Bash(rm:*)'], ['ask', 'Read(a.txt)']], asking, bypass);
  });

  it('(㊱o) PersonAskTiePrimaryFirst: U3g + F6 an unanalysable command beside a governing ask rule and under a Read ask rule keeps the person ask of the primary, in bypass too', async () => {
    const asked: Picked = { kind: 'ask', source: 'mode', humanOnly: true, reason: `${unanalysedUnder('a governing ask rule')}; a person decides` };
    await expectInFiveModes(readingBesideUnanalysable(), [['ask', 'Bash(rm:*)', 'governing'], ['ask', 'Read(a.txt)']], asked, asked);
  });
});

describe('after TLC: under a mandate a PowerShell path finding that a person answers is never turned into the mandate deny', () => {
  it('(policy 3) MandateContract RuleAskToPerson: M4 + F6 an unanalysable command reading a.txt under a Read ask rule is asked by the rule; bypass allows it', async () => {
    await expectInFiveModes(readingBesideUnanalysable(), [['ask', 'Read(a.txt)']], askedBy('Read(a.txt)'), BYPASS_ALLOW, { mandate: true });
  });

  it('(policy 3) MandateContract RuleAskToPerson: M1 + F6 an analysed write of a.txt with no command rule under an Edit ask rule is asked by the rule; bypass allows it', async () => {
    await expectInFiveModes(writing({ literal: 'a.txt' }), [['ask', 'Edit(a.txt)']], askedBy('Edit(a.txt)'), BYPASS_ALLOW, { mandate: true });
  });

  it('(policy 3) MandateContract: M1 + F7 an analysed write of a protected file with no command rule asks only a person in manual, acceptEdits, plan and auto', async () => {
    await expectInFiveModes(writing({ literal: 'protected.txt' }), [], protectedAsk(), undefined, { mandate: true }, protectedSetWith([project], [path.join(project, 'protected.txt')]));
  });

  const COVERED: Extra = { mandate: true, supersededForms: [{ operation: 'GitPush', argv: ['git', 'push'] }], coveredPrograms: [{ program: 'git', flagOptions: [], valueOptions: ['-C'] }] };
  const coveredRedirect = (): string => stub('git status > .env', { analysis: analysisOf([segmentOf('git status')], { writes: [{ literal: '.env' }] }) });

  it('(policy 3) DenyWins: M3 a covered "git status > .env" under a mandate with superseded forms is denied by the Edit deny rule before the operation ask, in every mode', async () => {
    await expectInFiveModes(coveredRedirect(), [['deny', 'Edit(.env)']], deniedBy('Edit(.env)'), deniedBy('Edit(.env)'), COVERED);
  });

  it('(policy 3) MandateOperationToPerson: M3 a covered "git status > .env" under a mandate with superseded forms and no deny asks only a person by the operation', async () => {
    const asked: Picked = { kind: 'ask', source: 'operation', humanOnly: true, reason: 'this run has a mandate, and the command could be a form that a dedicated operation replaces (git): the whole command is not one that is known to only read, so a person decides' };
    await expectInFiveModes(coveredRedirect(), [], asked, undefined, COVERED);
  });
});

describe('the loose redirects of unreadable PowerShell text judge only absolute targets', () => {
  const unreadable = (command: string): string => stub(command, { unsupported: command });

  it('(㉗A) F13 a relative loose redirect of unreadable text covered by a blanket Bash allow is no path decision', async () => {
    await expectInEveryAskingMode(unreadable('Write-Host ‘x’ > out.txt'), true, [['allow', 'Bash']], allowedBy('Bash'));
  });

  it('(㉗A) F13 a loose input redirect of unreadable text covered by a blanket Bash allow is no path decision', async () => {
    await expectInEveryAskingMode(unreadable('Write-Host ‘x’ < in.txt'), true, [['allow', 'Bash']], allowedBy('Bash'));
  });

  it('(㊱a) F13 an ordinary absolute loose redirect of unreadable text is no path decision', async () => {
    await expectInEveryAskingMode(unreadable(`Write-Host ‘x’ > ${outside}`), true, [['allow', 'Bash']], allowedBy('Bash'));
  });

  it('(㊱a) F13 an absolute loose redirect of unreadable text is denied by an Edit deny rule', async () => {
    await expectInEveryAskingMode(unreadable(`Write-Host ‘x’ > ${outside}`), true, [['allow', 'Bash'], ['deny', `Edit(/${outside})`]], deniedBy(`Edit(/${outside})`));
  });

  it('(㊱a) F13 an absolute loose redirect of unreadable text to a protected file asks only a person', async () => {
    await expectInEveryAskingMode(unreadable(`Write-Host ‘x’ > ${path.join(project, 'protected.txt')}`), true, [['allow', 'Bash']], protectedAsk(), protectedSetWith([project], [path.join(project, 'protected.txt')]));
  });

  it('(㊱a) F13 an absolute loose redirect of unreadable text into ~/.ssh is denied', async () => {
    const secret = path.join(home, '.ssh', 'x');
    await expectInEveryAskingMode(unreadable(`Write-Host ‘x’ > ${secret}`), true, [['allow', 'Bash']], secretDenied('writing to', secret));
  });

  it('(㉗A) (㊱a) F13 a ~ loose redirect of unreadable text into ~/.ssh under a blanket Bash allow is denied in every mode, bypass too, so ~ targets keep their protection', async () => {
    const denied = secretDenied('writing to', path.join(home, '.ssh', 'x'));
    await expectInFiveModes(unreadable('Write-Host ‘x’ > ~/.ssh/x'), [['allow', 'Bash']], denied, denied);
  });

  it('(㊱a) F13 an absolute loose redirect of unreadable text under a blanket Bash allow and an Edit deny rule is denied in every mode, bypass too', async () => {
    const denied = deniedBy(`Edit(/${outside})`);
    await expectInFiveModes(unreadable(`Write-Host ‘x’ >> ${outside}`), [['allow', 'Bash'], ['deny', `Edit(/${outside})`]], denied, denied);
  });

  it('(㉗A) F13 a relative loose redirect of unreadable text under a blanket Bash allow is no path decision in every mode, bypass too', async () => {
    await expectInFiveModes(unreadable('Write-Host ‘x’ >> out.txt'), [['allow', 'Bash']], allowedBy('Bash'), allowedBy('Bash'));
  });

  it('(㊱a) F13 an ordinary absolute loose redirect of unreadable text under a blanket Bash allow is no path decision in every mode, bypass too', async () => {
    await expectInFiveModes(unreadable(`Write-Host ‘x’ >> ${outside}`), [['allow', 'Bash']], allowedBy('Bash'), allowedBy('Bash'));
  });
});

describe('policy 1: the same path cases of a bash command are decided as today', () => {
  const editsAsk = (mode: PermissionMode): Picked => (mode === 'acceptEdits' ? allowedBy('Bash(echo:*)') : askedByMode('edits require approval'));

  it('F1 bash "echo x > a.txt" allowed by Bash(echo:*) asks for the edit, except in acceptEdits', async () => {
    await expectInEveryAskingMode('echo x > a.txt', false, [['allow', 'Bash(echo:*)']], editsAsk);
  });

  it('F2 bash "echo x > <outside>" allowed by Bash(echo:*) asks for the edit outside the workspace', async () => {
    await expectInEveryAskingMode(`echo x > ${outside}`, false, [['allow', 'Bash(echo:*)']], askedByMode('edit outside the workspace requires approval'));
  });

  it('F3 bash "cat a.txt" allowed by Bash(cat:*) stays allowed', async () => {
    await expectInEveryAskingMode('cat a.txt', false, [['allow', 'Bash(cat:*)']], allowedBy('Bash(cat:*)'));
  });

  it('F4 bash "cat <outside>" allowed by Bash(cat:*) asks for the read outside the workspace', async () => {
    await expectInEveryAskingMode(`cat ${outside}`, false, [['allow', 'Bash(cat:*)']], askedByMode('read outside the workspace requires approval'));
  });

  it('F5 bash "cat .env" is denied by a Read deny rule', async () => {
    await expectInEveryAskingMode('cat .env', false, [['allow', 'Bash(cat:*)'], ['deny', 'Read(.env)']], deniedBy('Read(.env)'));
  });

  it('F5 bash "echo x > .env" is denied by a Read deny rule', async () => {
    await expectInEveryAskingMode('echo x > .env', false, [['allow', 'Bash(echo:*)'], ['deny', 'Read(.env)']], deniedBy('Read(.env)'));
  });

  it('F6 bash "echo x > a.txt" asks a person by an Edit ask rule', async () => {
    await expectInEveryAskingMode('echo x > a.txt', false, [['allow', 'Bash(echo:*)'], ['ask', 'Edit(a.txt)']], askedBy('Edit(a.txt)'));
  });

  it('F6 bash "cat .env; $x" keeps the mode ask of the command before a file ask rule, as today', async () => {
    await expectInEveryAskingMode('cat .env; $x', false, [['ask', 'Read(.env)']], askedByMode('shell commands require approval'));
  });

  it('F6g bash "echo x > a.txt" asks only a person by a governing Edit ask rule', async () => {
    await expectInEveryAskingMode('echo x > a.txt', false, [['allow', 'Bash(echo:*)'], ['ask', 'Edit(a.txt)', 'governing']], askedBy('Edit(a.txt)', true));
  });

  it('F7 bash "echo x > protected.txt" asks only a person', async () => {
    await expectInEveryAskingMode('echo x > protected.txt', false, [['allow', 'Bash(echo:*)']], protectedAsk(), protectedSetWith([project], [path.join(project, 'protected.txt')]));
  });

  it('F8 bash "cat ~/.ssh/id_rsa" is denied', async () => {
    const secret = path.join(home, '.ssh', 'id_rsa');
    await expectInEveryAskingMode(`cat ${secret}`, false, [['allow', 'Bash(cat:*)']], secretDenied('reading', secret));
  });

  it('F9 bash "cat <outside>" allowed by Bash(cat:*) and a Read allow rule stays allowed', async () => {
    await expectInEveryAskingMode(`cat ${outside}`, false, [['allow', 'Bash(cat:*)'], ['allow', `Read(/${outside})`]], allowedBy('Bash(cat:*)'));
  });

  it('F10 bash "cat $x" allowed by Bash(cat:*) asks about the path that cannot be determined', async () => {
    await expectInEveryAskingMode('cat $x', false, [['allow', 'Bash(cat:*)']], askedByMode('the command accesses a path that cannot be determined statically (dynamic)'));
  });

  it('F11 bash "echo x > ~/x" allowed by Bash(echo:*) asks for the edit outside the workspace', async () => {
    await expectInEveryAskingMode('echo x > ~/x', false, [['allow', 'Bash(echo:*)']], askedByMode('edit outside the workspace requires approval'));
  });

  it('F13 bash unreadable "echo x > out.txt )" covered by a blanket Bash allow asks about its loose relative redirect', async () => {
    await expectInEveryAskingMode('echo x > out.txt )', false, [['allow', 'Bash']], askedByMode('the command accesses a path that cannot be determined statically (unanalyzable)'));
  });

  it('F13 bash unreadable "echo x < in.txt )" covered by a blanket Bash allow asks about its loose input redirect', async () => {
    await expectInEveryAskingMode('echo x < in.txt )', false, [['allow', 'Bash']], askedByMode('the command accesses a path that cannot be determined statically (unanalyzable)'));
  });

  it('F13 bash unreadable "echo x > <outside> )" covered by a blanket Bash allow asks for the edit outside the workspace', async () => {
    await expectInEveryAskingMode(`echo x > ${outside} )`, false, [['allow', 'Bash']], askedByMode('edit outside the workspace requires approval'));
  });

  it('F13 bash unreadable "echo x > <outside> )" is denied by an Edit deny rule on the absolute target', async () => {
    await expectInEveryAskingMode(`echo x > ${outside} )`, false, [['allow', 'Bash'], ['deny', `Edit(/${outside})`]], deniedBy(`Edit(/${outside})`));
  });

  it('F12 bash "rm -rf ." allowed by Bash(rm:*) asks only a person about removing the workspace', async () => {
    await expectInEveryAskingMode('rm -rf .', false, [['allow', 'Bash(rm:*)']], askedByMode('the command removes the workspace', true));
  });

  it('(㊱a) bash "echo x > a.txt > ~/.ssh/x" under an Edit ask rule keeps the grouped decision: the Edit ask rule asks', async () => {
    await expectInEveryAskingMode(`echo x > a.txt > ${path.join(home, '.ssh', 'x')}`, false, [['allow', 'Bash(echo:*)'], ['ask', 'Edit(a.txt)']], askedBy('Edit(a.txt)'));
  });

  it('(㊱a) bash "echo x > protected.txt > ~/.ssh/x" keeps the grouped decision: the protected file asks only a person', async () => {
    await expectInEveryAskingMode(`echo x > protected.txt > ${path.join(home, '.ssh', 'x')}`, false, [['allow', 'Bash(echo:*)']], protectedAsk(), protectedSetWith([project], [path.join(project, 'protected.txt')]));
  });
});

describe('after review 2: each path of a PowerShell segment is judged on its own and the strictest finding wins', () => {
  const secret = (): string => path.join(home, '.ssh', 'x');
  const PROTECTED = (): ProtectedSet => protectedSetWith([project], [path.join(project, 'protected.txt')]);
  const writingAll = (targets: readonly Target[]): string =>
    stub(`Set-Content ${JSON.stringify(targets)}`, { analysis: analysisOf([segmentOf('Set-Content x', { writes: targets.slice(0, 1) })], { writes: targets.slice(1) }) });
  const effectsAll = (targets: readonly Target[]): string => stub(`Set-Content ${JSON.stringify(targets)}`, { analysis: analysisOf([segmentOf('Set-Content x', { writes: [...targets] })]) });

  for (const [shape, command] of [['effects', effectsAll], ['an effect and a redirect', writingAll]] as const) {
    it(`(㊱a) DenyWins: a write to a.txt under an Edit ask rule and to ~/.ssh/x (${shape}) is denied by the secret location in every mode, bypass too`, async () => {
      const denied = secretDenied('writing to', secret());
      await expectInFiveModes(command([{ literal: 'a.txt' }, { literal: secret() }]), [['ask', 'Edit(a.txt)']], denied, denied);
    });

    it(`(㊱a) DenyWins: a write to a protected file and to ~/.ssh/x (${shape}) is denied by the secret location in every mode, bypass too`, async () => {
      const denied = secretDenied('writing to', secret());
      await expectInFiveModes(command([{ literal: 'protected.txt' }, { literal: secret() }]), [], denied, denied, {}, PROTECTED());
    });

    it(`(㊱a) DenyWins: a write to a.txt under an Edit deny rule and to a protected file (${shape}) is denied by the rule in every mode, bypass too`, async () => {
      const denied = deniedBy('Edit(a.txt)');
      await expectInFiveModes(command([{ literal: 'protected.txt' }, { literal: 'a.txt' }]), [['deny', 'Edit(a.txt)']], denied, denied, {}, PROTECTED());
    });
  }
});
