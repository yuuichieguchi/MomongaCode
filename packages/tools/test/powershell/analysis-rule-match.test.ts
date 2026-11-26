import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, ruleEnforcementOf } from '@momonga/foundation';
import { computeFileRules, decide, denyingRuleFor, installPowerShellParser, parseRule } from '@momonga/policy';
import type { Decision, PermissionRule, PermissionSubject } from '@momonga/policy';
import { TEST_SEARCH_PATH, createTempDir, fakePolicyFilesystem, isWritableFor, testProbes, testSecretLocations } from '@momonga/testkit';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { createPowerShellReader } from '../../src/powershell/analysis.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { commandNameOf } from '../../src/powershell/names.ts';

const RULE_TEXT = 'Bash(git push:*)';

const powershell = (command: string): Extract<PermissionSubject, { kind: 'command' }> => ({ kind: 'command', tool: 'Bash', command, syntax: 'powershell-core' });

const POSITION: ReadonlyArray<readonly [string, string]> = [
  ['(⑥)', 'git push origin main'],
  ['(⑥)', 'git.exe push'],
  ['(⑥)', 'GIT push'],
  ['(⑥)', '& git push'],
  ['(⑫B)', 'if ($a) { git push }'],
  ['(⑫B)', 'Write-Output (git push)'],
];

const NO_MATCH: ReadonlyArray<readonly [string, string]> = [
  ['(⑥)', 'git PUSH'],
  ['(㊱b)', "[System.IO.File]::Delete('x')"],
];

const UNANALYSABLE: ReadonlyArray<readonly [string, string, string]> = [
  ['(⑫B)', '& $cmd', '& $cmd'],
  ['(㊱e)', 'Write-Host ‘x’', 'non-ASCII character'],
];

const ALLOW_TEXT = 'Bash(git status:*)';
const ECHO_ALLOW_TEXT = 'Bash(write-output:*)';

const HIDDEN_TAIL: ReadonlyArray<readonly [string, string]> = [
  ['(⑫B) (R9)', 'git status -a:|Remove-Item x'],
  ['(⑫B) bare-token `$(` and bracket branches together', 'git status --m="$(Remove-Item -Recurse y)"'],
  ['(⑫B) bare-token stray `<`/`>` branch', 'git status a>b'],
  ['(⑫B) bare-token unclosed quote branch', 'git status a"b c"d'],
  ['(⑫B) bare-token grouping branch', 'git status a{b'],
];

describe('the existing rule matcher reads the PowerShell reader output', () => {
  let root: string;
  let project: string;
  let home: string;
  let rule: PermissionRule;

  beforeAll(async () => {
    const grammar = await loadPowerShellGrammar(installedPowerShellGrammarBytes());
    installPowerShellParser({
      read: createPowerShellReader({ grammar, commandName: commandNameOf('core'), edition: 'core' }),
      commandName: commandNameOf('core'),
      ruleNames: (word) => [word],
    });
    root = createTempDir();
    project = path.join(root, 'project');
    home = path.join(root, 'home');
    for (const directory of [project, home]) fs.mkdirSync(directory, { mode: 0o700 });
    rule = parseRule(RULE_TEXT, { effect: 'deny', origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const decideUnder = async (command: string): Promise<Decision> =>
    decide({
      secretLocations: testSecretLocations(home),
      tool: { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' },
      subject: powershell(command),
      mode: 'manual',
      rules: [rule],
      roots: [project],
      home,
      cwd: project,
      fs: fakePolicyFilesystem(),
      searchPath: TEST_SEARCH_PATH,
      isWritable: isWritableFor([project]),
      protectedSet: EMPTY_PROTECTED_SET,
      fileRules: await computeFileRules([rule], [project], null, ruleEnforcementOf('none'), testProbes()),
    });

  const decideUnderAllow = async (command: string, allowTexts: readonly string[] = [ALLOW_TEXT]): Promise<Decision> => {
    const allow = allowTexts.map((text) => parseRule(text, { effect: 'allow', origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project }));
    return decide({
      secretLocations: testSecretLocations(home),
      tool: { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' },
      subject: powershell(command),
      mode: 'manual',
      rules: allow,
      roots: [project],
      home,
      cwd: project,
      fs: fakePolicyFilesystem(),
      searchPath: TEST_SEARCH_PATH,
      isWritable: isWritableFor([project]),
      protectedSet: EMPTY_PROTECTED_SET,
      fileRules: await computeFileRules(allow, [project], null, ruleEnforcementOf('none'), testProbes()),
    });
  };

  it(`(⑥) allow ${ALLOW_TEXT} covers "git status"`, async () => {
    expect((await decideUnderAllow('git status')).kind).toBe('allow');
  });

  it.each(HIDDEN_TAIL)(`%s allow ${ALLOW_TEXT} does not cover %j, whose text runs more than git status, so it is asked`, async (_tag, command) => {
    expect((await decideUnderAllow(command)).kind).toBe('ask');
  });

  it(`(⑥) allow ${ALLOW_TEXT} and ${ECHO_ALLOW_TEXT} cover "git status a ; echo \"x\""`, async () => {
    expect((await decideUnderAllow('git status a ; echo "x"', [ALLOW_TEXT, ECHO_ALLOW_TEXT])).kind).toBe('allow');
  });

  it.each(POSITION)(`%s deny ${RULE_TEXT} matches %j by position`, async (_tag, command) => {
    expect(denyingRuleFor([rule], 'manual', powershell(command))).toBe(rule);
    const decision = await decideUnder(command);
    expect(decision.kind).toBe('deny');
    expect(decision.rule?.text).toBe(RULE_TEXT);
  });

  it.each(NO_MATCH)(`%s deny ${RULE_TEXT} does not match %j, so neither denied nor allowed by that rule it runs inside the sandbox by the PowerShell default`, async (_tag, command) => {
    expect(denyingRuleFor([rule], 'manual', powershell(command))).toBeUndefined();
    expect(await decideUnder(command)).toEqual({ source: 'mode', reason: 'PowerShell commands that no rule matches run inside the sandbox', basis: 'mode', kind: 'allow' });
  });

  it.each(UNANALYSABLE)(`%s deny ${RULE_TEXT} finds %j not analysable and a person decides, told %j`, async (_tag, command, part) => {
    expect(denyingRuleFor([rule], 'manual', powershell(command))).toBeUndefined();
    const decision = await decideUnder(command);
    expect(decision).toMatchObject({ kind: 'ask', humanOnly: true });
    expect(decision.reason).toBe(`a part of the command could not be analysed (${part}), and a deny rule for Bash exists, so no rule and no mode decides it; a person decides`);
  });
});
