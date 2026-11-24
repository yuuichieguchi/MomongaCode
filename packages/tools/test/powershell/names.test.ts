import { describe, expect, it } from 'vitest';
import { commandNameOf, ruleNamesOf } from '../../src/powershell/names.ts';
import type { PowerShellEdition } from '../../src/powershell/edition.ts';

const EDITIONS: readonly PowerShellEdition[] = ['desktop', 'core'];

const BOTH_EDITIONS: ReadonlyArray<readonly [string, string, string]> = [
  ['(⑭B)', 'GIT', 'git'],
  ['(⑭B)', 'git.exe', 'git'],
  ['(⑭B)', 'git.EXE', 'git'],
  ['(⑭B)', 'rm', 'remove-item'],
  ['(⑭B)', 'RM', 'remove-item'],
  ['(⑭B)', 'del', 'remove-item'],
  ['(⑭B)', 'ri', 'remove-item'],
  ['(⑭B)', 'Remove-Item', 'remove-item'],
  ['(⑭B)', 'REMOVE-ITEM', 'remove-item'],
  ['(⑭B)', 'rm.exe', 'rm'],
  ['(⑭B)', 'curl.exe', 'curl'],
  ['(㊱d)', 'sc.exe', 'sc'],
  ['(㊱p)', 'npm.cmd', 'npm.cmd'],
  ['(㊱p)', 'NPM.CMD', 'npm.cmd'],
  ['(㊱p)', 'build.ps1', 'build.ps1'],
  ['(㊱p)', 'x.bat', 'x.bat'],
  ['(⑭B)', 'C:\\Program Files\\Git\\bin\\git.exe', 'c:/program files/git/bin/git'],
  ['(⑭B)', '.\\git.exe', './git'],
  ['(⑭B)', 'bin/git', 'bin/git'],
  ['(㊱p)', '.\\build.ps1', './build.ps1'],
  ['(⑭B)', 'Microsoft.PowerShell.Management\\Remove-Item', 'microsoft.powershell.management/remove-item'],
  ['(⑭B)', '%', 'foreach-object'],
  ['(⑭B)', '?', 'where-object'],
  ['(⑭B)', '', ''],
];

const BY_EDITION: ReadonlyArray<readonly [string, PowerShellEdition, string, string]> = [
  ['(㊱d)', 'desktop', 'curl', 'invoke-webrequest'],
  ['(㊱d)', 'core', 'curl', 'curl'],
  ['(㊱d)', 'desktop', 'sc', 'set-content'],
  ['(㊱d)', 'core', 'sc', 'sc'],
  ['(㊱d)', 'desktop', 'CURL', 'invoke-webrequest'],
  ['(㊱d)', 'core', 'gerr', 'get-error'],
  ['(㊱d)', 'desktop', 'gerr', 'gerr'],
];

describe('commandNameOf: the canonical form of an analysed PowerShell command name', () => {
  for (const edition of EDITIONS) {
    it.each(BOTH_EDITIONS)(`%s in ${edition}: %j is %j`, (_tag, text, expected) => {
      expect(commandNameOf(edition)(text)).toBe(expected);
    });
  }

  it.each(BY_EDITION)('%s in %s: %j is %j', (_tag, edition, text, expected) => {
    expect(commandNameOf(edition)(text)).toBe(expected);
  });

  it('(⑭B) a path-qualified alias name is not looked up as an alias', () => {
    expect(commandNameOf('core')('bin/rm')).toBe('bin/rm');
    expect(commandNameOf('core')('.\\rm')).toBe('./rm');
  });
});

const RULE_BOTH: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['(⑭B)', 'rm', ['rm', 'remove-item']],
  ['(⑭B)', 'RM', ['rm', 'remove-item']],
  ['(⑭B)', 'Remove-Item', ['remove-item']],
  ['(⑭B)', 'rm.exe', ['rm']],
  ['(⑭B)', 'C:\\Tools\\Git.EXE', ['c:/tools/git']],
  ['(⑭B)', 'git', ['git']],
  ['(⑭B)', 'GIT.exe', ['git']],
  ['(⑭B)', '%', ['%', 'foreach-object']],
  ['(⑭B)', 'Microsoft.PowerShell.Management\\Remove-Item', ['microsoft.powershell.management/remove-item']],
  ['(㊱p)', 'npm.cmd', ['npm.cmd']],
];

const RULE_BY_EDITION: ReadonlyArray<readonly [string, PowerShellEdition, string, readonly string[]]> = [
  ['(㊱d)', 'desktop', 'curl', ['curl', 'invoke-webrequest']],
  ['(㊱d)', 'core', 'curl', ['curl']],
  ['(㊱d)', 'desktop', 'sc', ['sc', 'set-content']],
  ['(㊱d)', 'core', 'sc', ['sc']],
  ['(㊱d)', 'desktop', 'curl.exe', ['curl']],
  ['(㊱d)', 'desktop', 'sc.exe', ['sc']],
];

describe('ruleNamesOf: the names the first word of a rule stands for', () => {
  for (const edition of EDITIONS) {
    it.each(RULE_BOTH)(`%s in ${edition}: %j stands for %j`, (_tag, word, expected) => {
      expect(ruleNamesOf(edition)(word)).toEqual(expected);
    });
  }

  it.each(RULE_BY_EDITION)('%s in %s: %j stands for %j', (_tag, edition, word, expected) => {
    expect(ruleNamesOf(edition)(word)).toEqual(expected);
  });
});
