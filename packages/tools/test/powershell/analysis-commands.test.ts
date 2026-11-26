import { beforeAll, describe, expect, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import { createPowerShellReader } from '../../src/powershell/analysis.ts';
import type { PowerShellGrammar } from '../../src/powershell/grammar.ts';
import { commandNameOf } from '../../src/powershell/names.ts';
import { coreReaderOf, dynamic, expectPaths, expectReading, n, paths, seg, viewOf, w, wordless } from './reading-view.ts';
import type { ExpectedSegment } from './reading-view.ts';

type Row = readonly [tag: string, command: string, expected: readonly ExpectedSegment[]];

const NAMES: readonly Row[] = [
  ['(⑫B) (⑭B)', 'Get-ChildItem -Path C:\\a -Recurse', [seg('Get-ChildItem -Path C:\\a -Recurse', [w('get-childitem'), w('-Path'), w('C:\\a'), w('-Recurse')])]],
  ['(⑥)', 'git push origin main', [seg('git push origin main', [w('git'), w('push'), w('origin'), w('main')])]],
  ['(⑭B)', 'git.exe push', [seg('git.exe push', [w('git'), w('push')])]],
  ['(⑭B)', 'GIT push', [seg('GIT push', [w('git'), w('push')])]],
  ['(⑭B)', 'git.EXE push', [seg('git.EXE push', [w('git'), w('push')])]],
  ['(R10a ⑭B)', '& git push', [seg('git push', [w('git'), w('push')])]],
  ['(R10a ⑭B)', '&git push', [seg('git push', [w('git'), w('push')])]],
  ['(R10a ⑭B)', "&'git' push", [seg('git push', [w('git'), w('push')])]],
  ['(R10a ⑭B)', '& "git" push', [seg('git push', [w('git'), w('push')])]],
  ['(R10a ⑭B) (S3)', "& 'C:\\Program Files\\Git\\bin\\git.exe' push", [seg("& 'C:\\Program Files\\Git\\bin\\git.exe' push", [w('c:/program files/git/bin/git'), w('push')])]],
  ['(⑭B) (㊱p)', '.\\build.ps1 -Fast', [seg('.\\build.ps1 -Fast', [w('./build.ps1'), w('-Fast')])]],
  ['(⑭B)', 'C:\\tools\\x.exe a', [seg('C:\\tools\\x.exe a', [w('c:/tools/x'), w('a')])]],
  ['(R10a ⑭B) (㊱p)', '. .\\script.ps1', [seg('.\\script.ps1', [w('./script.ps1')])]],
  ['(⑭B)', 'node ./scripts/build.js', [seg('node ./scripts/build.js', [w('node'), w('./scripts/build.js')])]],
  ['(⑭B)', 'rm x', [seg('rm x', [w('remove-item'), w('x')])]],
  ['(⑭B) (㊱d)', 'curl x', [seg('curl x', [w('curl'), w('x')])]],
  ['(⑫B)', '& $cmd arg', [dynamic('& $cmd arg', [n('$cmd'), w('arg')])]],
  ['(⑫B)', '. $profile', [dynamic('. $profile', [n('$profile')])]],
  ['(⑫B)', '& "$x" push', [dynamic('& "$x" push', [n('"$x"'), w('push')])]],
  ['(⑫B)', 'git$x push', [dynamic('git$x push', [n('git$x'), w('push')])]],
  ['(⑫B)', "& 'git'.exe", [dynamic("& 'git'.exe", [n("'git'.exe")])]],
  ['(⑫B)', '& "$env:ProgramFiles\\Git\\bin\\git.exe" status', [dynamic('& "$env:ProgramFiles\\Git\\bin\\git.exe" status', [n('"$env:ProgramFiles\\Git\\bin\\git.exe"'), w('status')])]],
  [
    '(⑫B)',
    '& (Get-Command git) push',
    [dynamic('& (Get-Command git) push', [n('(Get-Command git)'), w('push')], 'pipe'), seg('Get-Command git', [w('get-command'), w('git')])],
  ],
  ['(⑫B)', 'Remove-Item x; & $cmd arg', [seg('Remove-Item x', [w('remove-item'), w('x')]), dynamic('& $cmd arg', [n('$cmd'), w('arg')])]],
];

const STATEMENTS: readonly Row[] = [
  ['(⑫B)', '& { Remove-Item x }', [seg('Remove-Item x', [w('remove-item'), w('x')])]],
  [
    '(⑫B)',
    'Get-ChildItem | Where-Object { $_.Length -gt 1 } | Select-Object Name',
    [
      seg('Get-ChildItem', [w('get-childitem')], 'pipe'),
      seg('Where-Object { $_.Length -gt 1 }', [w('where-object'), n('{ $_.Length -gt 1 }')], 'pipe'),
      seg('Select-Object Name', [w('select-object'), w('Name')]),
    ],
  ],
  ['(⑫B)', 'a; b', [seg('a', [w('a')]), seg('b', [w('b')])]],
  ['(⑫B)', 'a\nb', [seg('a', [w('a')]), seg('b', [w('b')])]],
  ['(⑫B)', 'a\r\nb', [seg('a', [w('a')]), seg('b', [w('b')])]],
  ['(⑫B)', 'a && b', [seg('a', [w('a')], 'and-or'), seg('b', [w('b')])]],
  ['(⑫B)', 'a || b', [seg('a', [w('a')], 'and-or'), seg('b', [w('b')])]],
  ['(⑫B)', '(a) <# c #> && b', [seg('a', [w('a')], 'and-or'), seg('b', [w('b')])]],
  ['(⑫B)', '(a) <# c #> || b', [seg('a', [w('a')], 'and-or'), seg('b', [w('b')])]],
  ['(⑫B)', 'a && b || c | d', [seg('a', [w('a')], 'and-or'), seg('b', [w('b')], 'and-or'), seg('c', [w('c')], 'pipe'), seg('d', [w('d')])]],
  ['(⑫B)', 'a &', [seg('a', [w('a')], 'background')]],
  ['(⑫B)', 'a ; b & ; c', [seg('a', [w('a')]), seg('b', [w('b')], 'background'), seg('c', [w('c')])]],
  ['(⑫B)', 'a | b &', [seg('a', [w('a')], 'pipe'), seg('b', [w('b')], 'background')]],
  ['(⑫B)', 'a && b &', [seg('a', [w('a')], 'and-or'), seg('b', [w('b')], 'background')]],
  ['(⑫B) (㊱b)', '$x = a &', [seg('a', [w('a')], 'background')]],
  ['(⑫B) (㊱b)', '$x = a | b &', [seg('a', [w('a')], 'pipe'), seg('b', [w('b')], 'background')]],
  ['(⑫B)', 'a & b', [seg('a', [w('a')], 'background'), seg('b', [w('b')])]],
  [
    '(⑫B) (㊱b)',
    'Write-Output ($x = a &) | b',
    [seg('Write-Output ($x = a &)', [w('write-output'), n('($x = a &)')], 'pipe'), seg('a', [w('a')], 'pipe'), seg('b', [w('b')])],
  ],
  [
    '(⑫B) (㊱b)',
    'Write-Output ($x = a &); c',
    [seg('Write-Output ($x = a &)', [w('write-output'), n('($x = a &)')], 'pipe'), seg('a', [w('a')]), seg('c', [w('c')])],
  ],
  ['(⑫B) (㊱b)', 'Get-Item ($x = a &)', [seg('Get-Item ($x = a &)', [w('get-item'), n('($x = a &)')], 'pipe'), seg('a', [w('a')])]],
  ['(㊱b)', "$env:FOO = 'bar'; npm test", [seg('npm test', [w('npm'), w('test')])]],
  ['(㊱b) (⑫B)', '(Get-Item a).Delete()', [seg('Get-Item a', [w('get-item'), w('a')])]],
  ['(㊱b) (⑫B)', '"text $(Get-Date)"', [seg('Get-Date', [w('get-date')])]],
  ['(㊱b) (⑫B)', '$(Get-Date)', [seg('Get-Date', [w('get-date')])]],
  ['(㊱b) (⑫B)', '@(Get-ChildItem)', [seg('Get-ChildItem', [w('get-childitem')])]],
  ['(⑫B)', 'for ($i=0; $i -lt 3; $i++) { x }', [seg('x', [w('x')])]],
  ['(⑫B)', 'while ($true) { x }', [seg('x', [w('x')])]],
  ['(⑫B)', 'do { x } while ($a)', [seg('x', [w('x')])]],
  ['(⑫B)', 'trap { x }', [seg('x', [w('x')])]],
  ['(⑫B)', 'function f { Remove-Item x }; f', [seg('Remove-Item x', [w('remove-item'), w('x')]), seg('f', [w('f')])]],
  ['(⑫B) (⑭B)', 'Set-Alias g git; g push', [seg('Set-Alias g git', [w('set-alias'), w('g'), w('git')]), seg('g push', [w('g'), w('push')])]],
  ['(⑫B)', 'git push # c', [seg('git push', [w('git'), w('push')])]],
  ['(⑫B)', '# c\ngit push', [seg('git push', [w('git'), w('push')])]],
  ['(⑫B)', 'git push `\norigin', [seg('git push `\norigin', [w('git'), w('push'), w('origin')])]],
];

const STATUS = seg('git status', [w('git'), w('status')]);
const LS = seg('ls', [w('get-childitem')]);

const COMMENTS: readonly Row[] = [
  ['(⑫B)', 'git status\t# note', [STATUS]],
  ['(⑫B)', 'git status\n# note\nls', [STATUS, LS]],
  ['(⑫B)', 'git status <# note #>', [STATUS]],
  ['(⑫B)', 'git status # a `b', [STATUS]],
  ['(⑫B)', 'git status <# a `b #>', [STATUS]],
];

const COMMENTS_INSIDE_A_COMMAND: readonly Row[] = [
  ['(⑫B)', 'git <# c #> push', [seg('git <# c #> push', [w('git'), w('push')])]],
];

const CONTINUATIONS: readonly Row[] = [
  ['(⑫B)', 'git status\t`\n -s', [seg('git status\t`\n -s', [w('git'), w('status'), w('-s')])]],
  ['(⑫B)', 'git status `\r\n -s', [seg('git status `\r\n -s', [w('git'), w('status'), w('-s')])]],
  [
    '(⑫B)',
    'git status "$(git status `\n -s)"',
    [seg('git status "$(git status `\n -s)"', [w('git'), w('status'), n('"$(git status `\n -s)"')]), seg('git status `\n -s', [w('git'), w('status'), w('-s')])],
  ],
];

const CONTROL_FLOW: readonly Row[] = [
  ['(⑫B)', 'if ($a) { Remove-Item b } else { Write-Host c }', [seg('Remove-Item b', [w('remove-item'), w('b')]), seg('Write-Host c', [w('write-host'), w('c')])]],
  [
    '(⑫B)',
    'if (Test-Path a) { Remove-Item b } else { Write-Host c }',
    [seg('Test-Path a', [w('test-path'), w('a')]), seg('Remove-Item b', [w('remove-item'), w('b')]), seg('Write-Host c', [w('write-host'), w('c')])],
  ],
  ['(⑫B)', 'foreach ($f in Get-ChildItem) { Remove-Item $f }', [seg('Get-ChildItem', [w('get-childitem')]), seg('Remove-Item $f', [w('remove-item'), n('$f')])]],
  ['(⑫B)', 'try { a } catch { b } finally { c }', [seg('a', [w('a')]), seg('b', [w('b')]), seg('c', [w('c')])]],
  ['(⑫B)', 'try { a } catch [T], [U] { b } finally { c }', [seg('a', [w('a')]), seg('b', [w('b')]), seg('c', [w('c')])]],
  ['(⑫B)', 'switch ($a) { 1 { x } }', [seg('x', [w('x')])]],
  [
    '(⑫B) (⑭B)',
    'a | % { b } | c',
    [seg('a', [w('a')], 'pipe'), seg('% { b }', [w('foreach-object'), n('{ b }')], 'pipe'), seg('b', [w('b')]), seg('c', [w('c')])],
  ],
  ['(⑫B)', '& { a; b }', [seg('a', [w('a')]), seg('b', [w('b')])]],
  ['(⑫B) (㊱b)', '$(a; b)', [seg('a', [w('a')]), seg('b', [w('b')])]],
  [
    '(⑫B)',
    'git --m=$(Remove-Item y)',
    [seg('git --m=$(Remove-Item y)', [w('git'), n('--m=$(Remove-Item y)')], 'pipe'), seg('Remove-Item y', [w('remove-item'), w('y')])],
  ],
];

const NOTHING_TO_MATCH: ReadonlyArray<readonly [string, string]> = [
  ['(㊱b)', '$x = 1'],
  ['(㊱b)', '1 + 2'],
  ['(㊱b)', "'git'"],
  ['(㊱b)', '123'],
  ['(㊱b)', "[System.IO.File]::ReadAllText('a')"],
  ['(㊱b)', '$obj.Method()'],
  ['(㊱b)', 'enum E { A }'],
  ['(⑫B) (㊱b)', "$x = @'\na\n'@"],
  ['(㊱b)', ''],
  ['(㊱b)', '   '],
  ['(㊱b)', '\n\n'],
];

const pipeline = (stages: number): string => Array.from({ length: stages }, (_, index) => `cmd${index}`).join(' | ');

describe('the PowerShell reader: command names and segments, with the real grammar', () => {
  let read: (command: string) => CommandReading;
  let grammar: PowerShellGrammar;

  beforeAll(async () => {
    ({ grammar, read } = await coreReaderOf());
  });

  it.each(NAMES)('%s %j', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(STATEMENTS)('%s %j', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(COMMENTS)('%s %j: a comment between or after statements produces no segment', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(COMMENTS_INSIDE_A_COMMAND)('%s %j: a comment inside a command is no word (R3)', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(CONTINUATIONS)('%s %j: a line continuation joins the lines of one command', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(NOTHING_TO_MATCH)('%s %j is analysed and has no segment', (_tag, command) => {
    expectReading(read(command), []);
  });

  it.each([
    ['(⑫B) (㊱b) (⑮B)', '$x = Get-Content a.txt', [paths(seg('Get-Content a.txt', [w('get-content'), w('a.txt')]), { reads: ['a.txt'] })]],
    ['(⑫B) (⑮B)', 'Write-Output (Get-Content a)', [seg('Write-Output (Get-Content a)', [w('write-output'), n('(Get-Content a)')], 'pipe'), paths(seg('Get-Content a', [w('get-content'), w('a')]), { reads: ['a'] })]],
  ] as const)('%s %j', (_tag, command, expected) => {
    expectPaths(read(command), expected);
  });

  it("(㊱b) (⑮B) (P11) \"'x' > out.txt\" is one wordless segment that writes out.txt", () => {
    expectPaths(read("'x' > out.txt"), [wordless("'x' > out.txt")], [['out.txt', 0]]);
  });

  it('(⑫B) a 60-stage pipeline is 60 segments, 59 of them joined by a pipe', () => {
    const expected = Array.from({ length: 60 }, (_, index) => seg(`cmd${index}`, [w(`cmd${index}`)], index === 59 ? 'terminator' : 'pipe'));
    expectReading(read(pipeline(60)), expected);
  });

  it('(R10a ⑭B) the command name goes through the injected function, the text starts at the name as written without & and quotes', () => {
    const marked = createPowerShellReader({ grammar, commandName: (text) => `<${text}>`, edition: 'core' });
    expectReading(marked('GIT push'), [seg('GIT push', [w('<GIT>'), w('push')])]);
    expectReading(marked('& "x.EXE" a'), [seg('x.EXE a', [w('<x.EXE>'), w('a')])]);
  });

  it('(㊱d) the alias table is the one of the edition given to the reader', () => {
    const desktop = createPowerShellReader({ grammar, commandName: commandNameOf('desktop'), edition: 'desktop' });
    const core = createPowerShellReader({ grammar, commandName: commandNameOf('core'), edition: 'core' });
    expectReading(desktop('curl x'), [seg('curl x', [w('invoke-webrequest'), w('x')])]);
    expectReading(core('curl x'), [seg('curl x', [w('curl'), w('x')])]);
    expectPaths(desktop('sc a b'), [paths(seg('sc a b', [w('set-content'), w('a'), w('b')]), { writes: ['a'] })]);
    expectReading(core('sc a b'), [seg('sc a b', [w('sc'), w('a'), w('b')])]);
  });

  it.each(CONTROL_FLOW)('%s %j: every command of a condition, a body, a block or a subexpression is a segment of the one analysis, with its joint', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });
});

describe('(R3a ⑫B) a command name with quoted parts or backticks is the static name PowerShell runs', () => {
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    ({ read } = await coreReaderOf());
  });

  it.each(['g"i"t push', "g'i't push", 'g`it push'])('(R3a ⑫B) %j is the analysable command git with the argument push', (command) => {
    const view = viewOf(read(command));
    expect(view.map(({ words, unanalyzable, prefixEligible, joint }) => ({ words, unanalyzable, prefixEligible, joint }))).toEqual([{ words: [w('git'), w('push')], unanalyzable: false, prefixEligible: true, joint: 'terminator' }]);
  });
});
