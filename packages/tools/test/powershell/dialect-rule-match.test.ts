import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET, ruleEnforcementOf } from '@momonga/foundation';
import { computeFileRules, decide, denyingRuleFor, parseRule, suggestAllowRule } from '@momonga/policy';
import type { CommandSyntax, Decision, PermissionRule, PermissionSubject, PolicyTool, RuleEffect } from '@momonga/policy';
import { TEST_SEARCH_PATH, createTempDir, fakePolicyFilesystem, isWritableFor, testProbes, testSecretLocations } from '@momonga/testkit';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../src/powershell/grammar.ts';
import { installPowerShellAnalysis } from '../../src/powershell/install.ts';

const BASH_TOOL: PolicyTool = { name: 'Bash', kind: 'execute', sideEffect: 'exec', subjectKind: 'command' };

const BOTH: readonly CommandSyntax[] = ['powershell-core', 'powershell-desktop'];

const SANDBOXED_ALLOW: Decision = { source: 'mode', reason: 'PowerShell commands that no rule matches run inside the sandbox', basis: 'mode', kind: 'allow' };

const subjectOf = (command: string, syntax: CommandSyntax): Extract<PermissionSubject, { kind: 'command' }> => ({ kind: 'command', tool: 'Bash', command, syntax });

const crossed = <T extends readonly unknown[]>(syntaxes: readonly CommandSyntax[], rows: readonly T[]): Array<[CommandSyntax, ...T]> =>
  syntaxes.flatMap((syntax) => rows.map((row): [CommandSyntax, ...T] => [syntax, ...row]));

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

const ruleOf = (effect: RuleEffect, text: string): PermissionRule => parseRule(text, { effect, origin: 'user', source: 'user-settings', settingsRoot: project, home, cwd: project });

const decideUnder = async (rules: readonly PermissionRule[], command: string, syntax: CommandSyntax): Promise<Decision> =>
  decide({
    secretLocations: testSecretLocations(home),
    tool: BASH_TOOL,
    subject: subjectOf(command, syntax),
    mode: 'manual',
    rules: [...rules],
    roots: [project],
    home,
    cwd: project,
    fs: fakePolicyFilesystem(),
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([project]),
    protectedSet: EMPTY_PROTECTED_SET,
    fileRules: await computeFileRules([...rules], [project], null, ruleEnforcementOf('none'), testProbes()),
  });

const expectDenied = async (ruleText: string, command: string, syntax: CommandSyntax): Promise<void> => {
  const rule = ruleOf('deny', ruleText);
  expect(denyingRuleFor([rule], 'manual', subjectOf(command, syntax))).toBe(rule);
  const decision = await decideUnder([rule], command, syntax);
  expect(decision.kind).toBe('deny');
  expect(decision.rule?.text).toBe(ruleText);
};

const expectNotMatched = async (ruleText: string, command: string, syntax: CommandSyntax): Promise<void> => {
  const rule = ruleOf('deny', ruleText);
  expect(denyingRuleFor([rule], 'manual', subjectOf(command, syntax))).toBeUndefined();
  expect(await decideUnder([rule], command, syntax)).toEqual(SANDBOXED_ALLOW);
};

const expectAskedByRule = async (ruleText: string, command: string, syntax: CommandSyntax): Promise<void> => {
  const decision = await decideUnder([ruleOf('ask', ruleText)], command, syntax);
  expect(decision.kind).toBe('ask');
  expect(decision.rule?.text).toBe(ruleText);
};

const expectCovered = async (ruleTexts: readonly string[], command: string, syntax: CommandSyntax): Promise<void> => {
  const decision = await decideUnder(
    ruleTexts.map((text) => ruleOf('allow', text)),
    command,
    syntax,
  );
  expect(decision.kind).toBe('allow');
  expect(ruleTexts).toContain(decision.rule?.text);
};

const expectNotCovered = async (ruleTexts: readonly string[], command: string, syntax: CommandSyntax): Promise<void> => {
  const decision = await decideUnder(
    ruleTexts.map((text) => ruleOf('allow', text)),
    command,
    syntax,
  );
  expect(decision).toEqual(SANDBOXED_ALLOW);
};

const expectPersonAsked = async (ruleText: string, command: string, syntax: CommandSyntax, part: string): Promise<void> => {
  const rule = ruleOf('deny', ruleText);
  expect(denyingRuleFor([rule], 'manual', subjectOf(command, syntax))).toBeUndefined();
  const decision = await decideUnder([rule], command, syntax);
  expect(decision).toMatchObject({ kind: 'ask', humanOnly: true });
  expect(decision.reason).toBe(`a part of the command could not be analysed (${part}), and a deny rule for Bash exists, so no rule and no mode decides it; a person decides`);
};

describe('stage 5b table: the rule word and the edition', () => {
  it.each(BOTH)('(⑭B) under %s deny Bash(rm:*) denies "rm.exe x": the rule word names the program rm too', async (syntax) => {
    await expectDenied('Bash(rm:*)', 'rm.exe x', syntax);
  });

  it.each(BOTH)('(⑭B) under %s allow Bash(Remove-Item:*) does not cover "rm.exe x"', async (syntax) => {
    await expectNotCovered(['Bash(Remove-Item:*)'], 'rm.exe x', syntax);
  });

  it.each(['curl x', 'curl.exe x', 'Invoke-WebRequest x', 'iwr x'])('(㊱d) under powershell-desktop deny Bash(curl:*) denies %j', async (command) => {
    await expectDenied('Bash(curl:*)', command, 'powershell-desktop');
  });

  it.each(['curl x', 'curl.exe x'])('(㊱d) under powershell-core deny Bash(curl:*) denies %j', async (command) => {
    await expectDenied('Bash(curl:*)', command, 'powershell-core');
  });

  it.each(['Invoke-WebRequest x', 'iwr x'])('(㊱d) under powershell-core deny Bash(curl:*) does not match %j: curl is no alias there', async (command) => {
    await expectNotMatched('Bash(curl:*)', command, 'powershell-core');
  });

  it('(㊱d) under powershell-desktop allow Bash(Set-Content:*) does not cover "sc.exe delete svc"', async () => {
    await expectNotCovered(['Bash(Set-Content:*)'], 'sc.exe delete svc', 'powershell-desktop');
  });

  it.each(['sc x', 'Set-Content x', 'sc.exe query'])('(㊱d) under powershell-desktop allow Bash(sc:*) covers %j', async (command) => {
    await expectCovered(['Bash(sc:*)'], command, 'powershell-desktop');
  });

  it.each(['sc x', 'sc.exe query'])('(㊱d) under powershell-core allow Bash(sc:*) covers %j', async (command) => {
    await expectCovered(['Bash(sc:*)'], command, 'powershell-core');
  });

  it('(㊱d) under powershell-core allow Bash(sc:*) does not cover "Set-Content x": sc is no alias there', async () => {
    await expectNotCovered(['Bash(sc:*)'], 'Set-Content x', 'powershell-core');
  });
});

describe('design G.2 rows kept in stage 5b', () => {
  it.each(crossed(BOTH, [['Remove-Item x'], ['rm x'], ['RM x'], ['del x'], ['ri x']] as const))('(⑭B) (⑥) under %s deny Bash(rm:*) denies %j', async (syntax, command) => {
    await expectDenied('Bash(rm:*)', command, syntax);
  });

  it.each(crossed(BOTH, [['rm x'], ['REMOVE-ITEM x']] as const))('(⑭B) under %s deny Bash(Remove-Item:*) denies %j', async (syntax, command) => {
    await expectDenied('Bash(Remove-Item:*)', command, syntax);
  });

  it.each(BOTH)('(⑫B) under %s deny Bash(rm:*) denies "Remove-Item x; & $cmd": position wins', async (syntax) => {
    await expectDenied('Bash(rm:*)', 'Remove-Item x; & $cmd', syntax);
  });

  it.each(BOTH)('(⑫B) under %s deny Bash(rm:*) asks a person about "& $cmd", naming it', async (syntax) => {
    await expectPersonAsked('Bash(rm:*)', '& $cmd', syntax, '& $cmd');
  });

  it.each(crossed(BOTH, [['if ($a) { rm b }'], ['Write-Output (rm b)'], ['gci | % { rm $_ }']] as const))('(⑫B) under %s deny Bash(rm:*) denies %j', async (syntax, command) => {
    await expectDenied('Bash(rm:*)', command, syntax);
  });

  it.each(BOTH)("(㊱b) under %s deny Bash(rm:*) does not match \"[System.IO.File]::Delete('x')\"", async (syntax) => {
    await expectNotMatched('Bash(rm:*)', "[System.IO.File]::Delete('x')", syntax);
  });

  it.each(BOTH)('(㊱e) under %s deny Bash(rm:*) asks a person about "Write-Host ‘x’"', async (syntax) => {
    await expectPersonAsked('Bash(rm:*)', 'Write-Host ‘x’', syntax, 'non-ASCII character');
  });

  const GIT_PUSH_FORMS = [['git push'], ['git.exe push'], ['GIT push'], ['& git push']] as const;

  it.each(crossed(BOTH, GIT_PUSH_FORMS))('(⑭B) (⑥) under %s deny Bash(git push:*) denies %j', async (syntax, command) => {
    await expectDenied('Bash(git push:*)', command, syntax);
  });

  it.each(crossed(BOTH, GIT_PUSH_FORMS))('(⑭B) (⑥) under %s ask Bash(git push:*) asks by that rule for %j', async (syntax, command) => {
    await expectAskedByRule('Bash(git push:*)', command, syntax);
  });

  it.each(crossed(BOTH, GIT_PUSH_FORMS))('(⑭B) (⑥) under %s allow Bash(git push:*) covers %j', async (syntax, command) => {
    await expectCovered(['Bash(git push:*)'], command, syntax);
  });

  it.each(BOTH)('(㊱p) under %s deny Bash(git push:*) does not match "git PUSH"', async (syntax) => {
    await expectNotMatched('Bash(git push:*)', 'git PUSH', syntax);
  });

  it.each(BOTH)('(⑥) under %s deny Bash(git push:*) denies "git -C d push" by skipping options with the bash git table', async (syntax) => {
    await expectDenied('Bash(git push:*)', 'git -C d push', syntax);
  });

  it.each(BOTH)('(⑭B) under %s deny Bash(git push:*) denies "C:\\tools\\git.exe push" by its basename', async (syntax) => {
    await expectDenied('Bash(git push:*)', 'C:\\tools\\git.exe push', syntax);
  });

  it.each(BOTH)('(⑭B) under %s allow Bash(git push:*) does not cover "C:\\tools\\git.exe push"', async (syntax) => {
    await expectNotCovered(['Bash(git push:*)'], 'C:\\tools\\git.exe push', syntax);
  });

  it.each(BOTH)('(⑭B) under %s allow Bash(C:\\tools\\git.exe push:*) covers "c:\\TOOLS\\git push"', async (syntax) => {
    await expectCovered(['Bash(C:\\tools\\git.exe push:*)'], 'c:\\TOOLS\\git push', syntax);
  });

  it.each(BOTH)('(⑭B) under %s deny Bash(git push:*) does not match "Set-Alias g git; g push": a user alias is not followed', async (syntax) => {
    await expectNotMatched('Bash(git push:*)', 'Set-Alias g git; g push', syntax);
  });

  it.each(BOTH)('(⑥) (⑬B) (Q4) (Q5) (Q6) under %s deny Bash(git push:*) asks a person about "cmd /c git push", naming the unanalysable host', async (syntax) => {
    await expectPersonAsked('Bash(git push:*)', 'cmd /c git push', syntax, 'cmd /c git push');
  });

  it.each(
    crossed(BOTH, [
      ['Bash(Remove-Item:*)', 'cmd /c Remove-Item x'],
      ['Bash(Remove-Item x)', 'cmd /c Remove-Item x'],
      ['Bash(rm:*)', 'cmd /c Remove-Item x'],
      ['Bash(Remove-Item:*)', 'cmd /c remove-item x'],
    ] as const),
  )('(⑥) (⑬B) (Q4) (Q5) (Q6) under %s deny %s asks a person about %j, naming the unanalysable host', async (syntax, ruleText, command) => {
    await expectPersonAsked(ruleText, command, syntax, command);
  });

  it.each(crossed(BOTH, [['Bash(Remove-Item:*)', 'foo Remove-Item']] as const))('(⑥) under %s deny %s asks by that rule about %j: the argument scan finds the rule words as written', async (syntax, ruleText, command) => {
    const rule = ruleOf('deny', ruleText);
    expect(denyingRuleFor([rule], 'manual', subjectOf(command, syntax))).toBeUndefined();
    const decision = await decideUnder([rule], command, syntax);
    expect(decision.kind).toBe('ask');
    expect(decision.rule?.text).toBe(ruleText);
  });

  it.each(BOTH)('(⑭B) under %s deny Bash(Get-ChildItem -Recurse:*) denies "gci -Recurse"', async (syntax) => {
    await expectDenied('Bash(Get-ChildItem -Recurse:*)', 'gci -Recurse', syntax);
  });

  it.each(crossed(BOTH, [['gci -rec'], ['gci -recurse']] as const))('(㊱p) under %s deny Bash(Get-ChildItem -Recurse:*) does not match %j', async (syntax, command) => {
    await expectNotMatched('Bash(Get-ChildItem -Recurse:*)', command, syntax);
  });

  it.each(crossed(BOTH, [['npm run build'], ['NPM run build'], ['npm.exe run build']] as const))('(⑭B) under %s exact Bash(npm run build) denies %j', async (syntax, command) => {
    await expectDenied('Bash(npm run build)', command, syntax);
  });

  it.each(crossed(BOTH, [['npm run build'], ['NPM run build'], ['npm.exe run build']] as const))('(⑭B) under %s exact allow Bash(npm run build) covers %j', async (syntax, command) => {
    await expectCovered(['Bash(npm run build)'], command, syntax);
  });

  it.each(BOTH)('(㊱p) under %s exact Bash(npm run build) does not match "npm.cmd run build"', async (syntax) => {
    await expectNotMatched('Bash(npm run build)', 'npm.cmd run build', syntax);
    await expectNotCovered(['Bash(npm run build)'], 'npm.cmd run build', syntax);
  });

  it.each(crossed(BOTH, [['npm run build x']] as const))('(⑥) under %s exact allow Bash(npm run build) does not cover %j', async (syntax, command) => {
    await expectNotCovered(['Bash(npm run build)'], command, syntax);
  });

  it.each(BOTH)('(R10a ⑥ ⑭B) under %s exact allow Bash(npm run build) covers "& npm run build"', async (syntax) => {
    await expectCovered(['Bash(npm run build)'], '& npm run build', syntax);
  });

  it.each(BOTH)('(⑭B) under %s glob deny Bash(git push*) denies "GIT push origin"', async (syntax) => {
    await expectDenied('Bash(git push*)', 'GIT push origin', syntax);
  });

  it.each(crossed(BOTH, [['rm x'], ['RM x']] as const))('(⑭B) under %s glob deny Bash(rm*), whose first token holds *, denies %j', async (syntax, command) => {
    await expectDenied('Bash(rm*)', command, syntax);
  });

  it.each(crossed(BOTH, [['Remove-Item x'], ['ri x'], ['del x']] as const))('(10a ⑭B) under %s glob deny Bash(rm*) does not match %j', async (syntax, command) => {
    await expectNotMatched('Bash(rm*)', command, syntax);
  });

  it.each(BOTH)("(10a ⑭B) under %s glob deny Bash(rm*) denies \"& 'rm' x\"", async (syntax) => {
    await expectDenied('Bash(rm*)', "& 'rm' x", syntax);
  });

  it.each(BOTH)("(S3) under %s allow Bash(git push:*) does not cover \"& 'git push' origin\": it runs one command named git push", async (syntax) => {
    await expectNotCovered(['Bash(git push:*)'], "& 'git push' origin", syntax);
  });

  it.each(BOTH)("(S3) (S4) under %s deny Bash(git push:*) denies \"& 'git push' origin\": deny rules also see the decoded name", async (syntax) => {
    await expectDenied('Bash(git push:*)', "& 'git push' origin", syntax);
  });

  it.each(BOTH)("(S4) under %s ask Bash(git push:*) asks about \"& 'git push' origin\": ask rules also see the decoded name", async (syntax) => {
    await expectAskedByRule('Bash(git push:*)', "& 'git push' origin", syntax);
  });

  it.each(BOTH)("(S4) under %s exact deny Bash(C:\\Program Files\\Git\\bin\\git.exe push) denies \"& 'C:\\Program Files\\Git\\bin\\git.exe' push\"", async (syntax) => {
    await expectDenied('Bash(C:\\Program Files\\Git\\bin\\git.exe push)', "& 'C:\\Program Files\\Git\\bin\\git.exe' push", syntax);
  });

  it.each(crossed(BOTH, [['ls.exe x'], ['C:\\tools\\ls x'], ['C:\\tools\\ls.exe x']] as const))('(⑭B) (㊱p) under %s glob deny Bash(get-childitem*) does not match %j: a name with .exe or a path names the program, never the alias', async (syntax, command) => {
    await expectNotMatched('Bash(get-childitem*)', command, syntax);
  });

  it.each(BOTH)('(⑭B) (㊱p) under %s glob deny Bash(get-childitem*) denies "ls x"', async (syntax) => {
    await expectDenied('Bash(get-childitem*)', 'ls x', syntax);
  });

  it.each(BOTH)('(⑫B) under %s allow Bash(Write-Host:*) does not cover "if ($a) { Remove-Item b }; Write-Host c", and does once Bash(Remove-Item:*) is added', async (syntax) => {
    const command = 'if ($a) { Remove-Item b }; Write-Host c';
    await expectNotCovered(['Bash(Write-Host:*)'], command, syntax);
    await expectCovered(['Bash(Write-Host:*)', 'Bash(Remove-Item:*)'], command, syntax);
  });

  it.each(BOTH)('(⑫B) (⑭B) under %s allow Bash(Get-ChildItem:*) and Bash(Where-Object:*) cover "gci | ? { $_.Length -gt 1 }"', async (syntax) => {
    await expectCovered(['Bash(Get-ChildItem:*)', 'Bash(Where-Object:*)'], 'gci | ? { $_.Length -gt 1 }', syntax);
  });

  it.each(BOTH)("(㊱b) under %s allow Bash(Write-Host:*) covers \"Write-Host a; [System.IO.File]::Delete('x')\"", async (syntax) => {
    await expectCovered(['Bash(Write-Host:*)'], "Write-Host a; [System.IO.File]::Delete('x')", syntax);
  });

  it.each(BOTH)("(㊱b) under %s allow Bash(git fetch:*) covers \"$env:GIT_SSH_COMMAND = 'x'; git fetch\"", async (syntax) => {
    await expectCovered(['Bash(git fetch:*)'], "$env:GIT_SSH_COMMAND = 'x'; git fetch", syntax);
  });

  it.each(BOTH)('(⑥) under %s allow Bash(env:*) covers "env rm x": no wrapper table unwraps env', async (syntax) => {
    await expectCovered(['Bash(env:*)'], 'env rm x', syntax);
  });

  it.each(BOTH)('(⑥) under %s the suggestion for "Get-ChildItem -Recurse" is Bash(Get-ChildItem -Recurse)', async (syntax) => {
    expect(await suggestAllowRule(BASH_TOOL, subjectOf('Get-ChildItem -Recurse', syntax), project, testProbes().canonicalise)).toBe('Bash(Get-ChildItem -Recurse)');
  });

  it.each(BOTH)('(⑥) under %s there is no suggestion for "rm x; ls": it has two commands', async (syntax) => {
    expect(await suggestAllowRule(BASH_TOOL, subjectOf('rm x; ls', syntax), project, testProbes().canonicalise)).toBeUndefined();
  });
});
