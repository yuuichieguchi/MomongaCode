import { beforeAll, describe, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import type { PowerShellEdition } from '../../src/powershell/edition.ts';
import { coreReaderOf, dynamic, expectPaths, expectReading, expectUnsupported, host, n, paths, readerOf, seg, w } from './reading-view.ts';
import type { ExpectedSegment, ExpectedWord, PathSegment } from './reading-view.ts';

type Row = readonly [tag: string, command: string, expected: readonly ExpectedSegment[]];

const ARGUMENTS: readonly Row[] = [
  ['(⑫B)', 'git push "origin" \'main\'', [seg('git push "origin" \'main\'', [w('git'), w('push'), w('origin'), w('main')])]],
  ['(⑫B)', "Write-Host 'it''s'", [seg("Write-Host 'it''s'", [w('write-host'), w("it's")])]],
  ['(⑫B)', 'git "a""b"', [seg('git "a""b"', [w('git'), w('a"b')])]],
  ['(⑫B)', "git ''", [seg("git ''", [w('git'), w('')])]],
  ['(⑫B)', 'foo @args', [seg('foo @args', [w('foo'), n('@args')])]],
  ['(⑫B)', 'Remove-Item $f', [seg('Remove-Item $f', [w('remove-item'), n('$f')])]],
  ['(㊱p)', 'Remove-Item -Path:"a"', [seg('Remove-Item -Path:"a"', [w('remove-item'), w('-Path:a')])]],
  ['(㊱p)', 'Get-ChildItem -Recurse:$false', [seg('Get-ChildItem -Recurse:$false', [w('get-childitem'), n('-Recurse:$false')])]],
  ['(㊱p)', 'git -x:a', [seg('git -x:a', [w('git'), w('-x:a')])]],
  ['(⑫B)', 'git --long=val', [seg('git --long=val', [w('git'), w('--long=val')])]],
  ['(⑫B)', 'git a,b c', [seg('git a,b c', [w('git'), w('a'), w('b'), w('c')])]],
  ['(⑫B)', 'git a, b', [seg('git a, b', [w('git'), w('a'), w('b')])]],
  ['(R3a ⑫B)', 'git a"b"c', [seg('git a"b"c', [w('git'), w('abc')])]],
  ['(R3a ⑫B)', "git ab'c'", [seg("git ab'c'", [w('git'), w('abc')])]],
  ['(R3a ⑫B)', 'git --message="x y"', [seg('git --message="x y"', [w('git'), w('--message=x y')])]],
  ['(⑫B)', 'git --m="$x"', [seg('git --m="$x"', [w('git'), n('--m="$x"')])]],
  ['(⑫B)', 'git x$y', [seg('git x$y', [w('git'), n('x$y')])]],
  ['(R3a ⑫B)', 'git pu`sh', [seg('git pu`sh', [w('git'), w('push')])]],
];

const NUMBER_ARGUMENTS: readonly Row[] = [
  ['(⑫B)', 'git -1', [seg('git -1', [w('git'), w('-1')])]],
  ['(⑫B)', 'git +1', [seg('git +1', [w('git'), w('+1')])]],
  ['(⑫B)', 'git -a:-1', [seg('git -a:-1', [w('git'), w('-a:-1')])]],
];

const ARRAY_ELEMENTS: readonly Row[] = [
  ['(⑫B)', "git 'a','b'", [seg("git 'a','b'", [w('git'), w('a'), w('b')])]],
  ['(⑫B)', 'git 1,2', [seg('git 1,2', [w('git'), w('1'), w('2')])]],
];

const SINGLE_QUOTED: readonly Row[] = [
  ['(⑫B)', "Write-Host 'a\u3000b'", [seg("Write-Host 'a\u3000b'", [w('write-host'), w('a\u3000b')])]],
];

const MORE_ARGUMENTS: readonly Row[] = [
  ['(⑫B)', "Write-Output @'\nhello\n'@", [seg("Write-Output @'\nhello\n'@", [w('write-output'), w('hello')])]],
  ['(⑫B)', 'Write-Output @"\nplain\n"@', [seg('Write-Output @"\nplain\n"@', [w('write-output'), w('plain')])]],
  ['(⑫B)', 'Write-Output @"\nv $x\n"@', [seg('Write-Output @"\nv $x\n"@', [w('write-output'), n('@"\nv $x\n"@')])]],
  [
    '(⑫B)',
    'Write-Output @"\nv $(Remove-Item y)\n"@',
    [seg('Write-Output @"\nv $(Remove-Item y)\n"@', [w('write-output'), n('@"\nv $(Remove-Item y)\n"@')]), seg('Remove-Item y', [w('remove-item'), w('y')])],
  ],
  ['(⑫B)', 'Write-Host "a $x b"', [seg('Write-Host "a $x b"', [w('write-host'), n('"a $x b"')])]],
  ['(R3a ⑫B)', 'Write-Host "a `t b"', [seg('Write-Host "a `t b"', [w('write-host'), w('a \t b')])]],
  ['(⑫B)', 'Get-Content "$env:USERPROFILE\\a.txt"', [seg('Get-Content "$env:USERPROFILE\\a.txt"', [w('get-content'), n('"$env:USERPROFILE\\a.txt"')])]],
  ['(⑫B)', 'git commit -m "x y"', [seg('git commit -m "x y"', [w('git'), w('commit'), w('-m'), w('x y')])]],
  ['(⑫B)', 'npm run build -- --watch', [seg('npm run build -- --watch', [w('npm'), w('run'), w('build'), w('--'), w('--watch')])]],
  ['(⑥) (⑬B)', "Invoke-Expression 'Remove-Item x'", [host("Invoke-Expression 'Remove-Item x'", [w('invoke-expression'), w('Remove-Item x')]), seg('Remove-Item x', [w('remove-item'), w('x')])]],
  ['(⑥) (⑬B) (Q5)', 'iex "rm $y"', [dynamic('iex "rm $y"', [w('invoke-expression'), n('"rm $y"')])]],
  ['(⑥) (⑬B) (Q4) (Q5)', 'powershell -Command "Get-Item x"', [dynamic('powershell -Command "Get-Item x"', [w('powershell'), w('-Command'), w('Get-Item x')])]],
  ['(⑥) (⑬B)', "pwsh -c 'a'", [host("pwsh -c 'a'", [w('pwsh'), w('-c'), w('a')]), seg('a', [w('a')])]],
  ['(⑥) (⑬B) (Q4) (Q5)', 'cmd /c "del x"', [dynamic('cmd /c "del x"', [w('cmd'), w('/c'), w('del x')])]],
  ['(⑥)', "Start-Process git -ArgumentList 'push'", [seg("Start-Process git -ArgumentList 'push'", [w('start-process'), w('git'), w('-ArgumentList'), w('push')])]],
];

const HERE_STRINGS: readonly Row[] = [
  ['(⑫B)', "git commit -m @'\nline one\nline two\n'@", [seg("git commit -m @'\nline one\nline two\n'@", [w('git'), w('commit'), w('-m'), w('line one\nline two')])]],
  ['(⑫B)', 'git commit -m @"\nline one\nline two\n"@', [seg('git commit -m @"\nline one\nline two\n"@', [w('git'), w('commit'), w('-m'), w('line one\nline two')])]],
  ['(⑫B)', "git commit -m @'\na`b\n'@", [seg("git commit -m @'\na`b\n'@", [w('git'), w('commit'), w('-m'), w('a`b')])]],
];

const ESCAPED_STRINGS: readonly Row[] = [
  ['(R3a ⑫B)', 'git commit -m "a`nb"', [seg('git commit -m "a`nb"', [w('git'), w('commit'), w('-m'), w('a\nb')])]],
  ['(R3a ⑫B)', 'git commit -m "say `"hi`""', [seg('git commit -m "say `"hi`""', [w('git'), w('commit'), w('-m'), w('say "hi"')])]],
  ['(R3a ⑫B)', 'git commit -m @"\na`nb\n"@', [seg('git commit -m @"\na`nb\n"@', [w('git'), w('commit'), w('-m'), w('a\nb')])]],
];

const BRACED_VARIABLES: readonly Row[] = [
  ['(⑫B)', 'git ${name}', [seg('git ${name}', [w('git'), n('${name}')])]],
  ['(⑫B)', 'git ${a b}', [seg('git ${a b}', [w('git'), n('${a b}')])]],
];

type RedirectionRow = readonly [tag: string, command: string, expected: readonly PathSegment[], redirects: ReadonlyArray<readonly [string, number]>];

const REDIRECTIONS: readonly RedirectionRow[] = [
  ['(⑫B) (⑮B)', 'Get-Content a > out.txt', [paths(seg('Get-Content a > out.txt', [w('get-content'), w('a')]), { reads: ['a'] })], [['out.txt', 0]]],
  ['(⑫B) (⑮B)', 'a >> log.txt', [seg('a >> log.txt', [w('a')])], [['log.txt', 0]]],
  ['(⑫B) (⑮B)', 'a >out.txt', [seg('a >out.txt', [w('a')])], [['out.txt', 0]]],
  ['(⑫B) (⑮B)', 'a 2>out.txt', [seg('a 2>out.txt', [w('a')])], [['out.txt', 0]]],
  ['(⑫B)', 'a 2>&1', [seg('a 2>&1', [w('a')])], []],
  ['(⑫B)', 'a 2> $null', [seg('a 2> $null', [w('a')])], []],
  ['(⑫B)', 'a 2>$null', [seg('a 2>$null', [w('a')])], []],
  ['(⑫B)', 'a >$null', [seg('a >$null', [w('a')])], []],
  ['(⑫B)', 'npm test 2>$null', [seg('npm test 2>$null', [w('npm'), w('test')])], []],
];

describe('the PowerShell reader: arguments and redirections, with the real grammar', () => {
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    ({ read } = await coreReaderOf());
  });

  it.each([...ARGUMENTS, ...MORE_ARGUMENTS])('%s %j', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(NUMBER_ARGUMENTS)('%s %j: a number argument is a literal word of its source slice (the element table)', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(ARRAY_ELEMENTS)('%s %j: each element of a multi-element array literal is its own literal word (the element table)', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(SINGLE_QUOTED)('%s %j: a single-quoted string is a literal word, whatever its characters (Overrides: the element table)', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(HERE_STRINGS)('%s %j: a verbatim here-string, or an expandable one without $ or a backtick, is a literal word (Overrides: the element table)', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(ESCAPED_STRINGS)('%s %j: (R3a ⑫B) an expandable string with an escape and without $ is the literal word of its escaped value', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(BRACED_VARIABLES)('%s %j: a braced variable is a non-literal word', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it('(⑫B) (⑮B) "Get-Content C:\\ユーザー\\資料.txt" reads that absolute path', () => {
    expectPaths(read('Get-Content C:\\ユーザー\\資料.txt'), [paths(seg('Get-Content C:\\ユーザー\\資料.txt', [w('get-content'), w('C:\\ユーザー\\資料.txt')]), { reads: ['C:\\ユーザー\\資料.txt'] })]);
  });

  it.each(REDIRECTIONS)('%s %j: a redirection is no word; its file target is recorded as a write of its segment, a merge or $null records nothing', (_tag, command, expected, redirects) => {
    expectPaths(read(command), expected, redirects);
  });
});

const BAREWORD_VALUES: readonly Row[] = [
  ['(R3a ⑫B)', 'git p"u"sh', [seg('git p"u"sh', [w('git'), w('push')])]],
  ['(R3a ⑫B)', "git p'u'sh", [seg("git p'u'sh", [w('git'), w('push')])]],
  ['(R3a ⑫B)', "git x'it''s'", [seg("git x'it''s'", [w('git'), w("xit's")])]],
  ['(R3a ⑫B)', 'git x"a""b"', [seg('git x"a""b"', [w('git'), w('xa"b')])]],
  ['(R3a ⑫B)', 'git x"a`tb"', [seg('git x"a`tb"', [w('git'), w('xa\tb')])]],
  ['(R3a ⑫B)', 'git a``b', [seg('git a``b', [w('git'), w('a`b')])]],
  ['(R3a ⑫B)', 'git a`0b', [seg('git a`0b', [w('git'), w('a\0b')])]],
  ['(R3a ⑫B)', 'git a`ab', [seg('git a`ab', [w('git'), w('a\x07b')])]],
  ['(R3a ⑫B)', 'git a`bb', [seg('git a`bb', [w('git'), w('a\bb')])]],
  ['(R3a ⑫B)', 'git a`fb', [seg('git a`fb', [w('git'), w('a\fb')])]],
  ['(R3a ⑫B)', 'git a`nb', [seg('git a`nb', [w('git'), w('a\nb')])]],
  ['(R3a ⑫B)', 'git a`rb', [seg('git a`rb', [w('git'), w('a\rb')])]],
  ['(R3a ⑫B)', 'git a`tb', [seg('git a`tb', [w('git'), w('a\tb')])]],
  ['(R3a ⑫B)', 'git a`vb', [seg('git a`vb', [w('git'), w('a\vb')])]],
  ['(R3a ⑫B)', 'git x`$y', [seg('git x`$y', [w('git'), w('x$y')])]],
  ['(R3a ⑫B)', 'git "a`$b"', [seg('git "a`$b"', [w('git'), w('a$b')])]],
  ['(R3a ⑫B)', 'git p"$x"sh', [seg('git p"$x"sh', [w('git'), n('p"$x"sh')])]],
  ['(R3a ⑫B)', 'git p"u"$x', [seg('git p"u"$x', [w('git'), n('p"u"$x')])]],
  ['(R3a ⑫B) $ inside single quotes stays literal', "git 'a$b'", [seg("git 'a$b'", [w('git'), w('a$b')])]],
  ['(R3a ⑫B) $ inside single quotes stays literal', "git x'$y'", [seg("git x'$y'", [w('git'), w('x$y')])]],
  ['(R3a ⑫B) a backtick before an ordinary letter is dropped', 'git a`qb', [seg('git a`qb', [w('git'), w('aqb')])]],
  ['(R3a ⑫B) a trailing backtick ends the line and is dropped', 'git a`', [seg('git a`', [w('git'), w('a')])]],
];

const DESKTOP_NON_ESCAPES: readonly Row[] = [
  ['(R3a ⑫B)', 'git a`eb', [seg('git a`eb', [w('git'), w('aeb')])]],
  ['(R3a ⑫B)', 'git "a`u{41}"', [seg('git "a`u{41}"', [w('git'), w('au{41}')])]],
];

const QUOTED_THEN_GLUED: readonly string[] = ["Copy-Item '.env'C:\\tmp\\out", 'git "a"b'];

const CORE_ESCAPES: readonly Row[] = [
  ['(R3a ⑫B)', 'git a`eb', [seg('git a`eb', [w('git'), w('a\x1bb')])]],
  ['(R3a ⑫B)', 'git "a`u{263A}"', [seg('git "a`u{263A}"', [w('git'), w('a☺')])]],
];

const ESCAPED_PATHS: readonly (readonly [tag: string, command: string, words: readonly ExpectedWord[], writes: readonly string[]])[] = [
  ['(R3a ⑫B ⑮B)', 'Set-Content -`Path .git/config x', [w('set-content'), w('-Path'), w('.git/config'), w('x')], ['.git/config']],
  ['(R3a ⑫B ⑮B)', 'Set-Content .git/"config" x', [w('set-content'), w('.git/config'), w('x')], ['.git/config']],
  ['(R3a ⑫B ⑮B)', "Set-Content .git/'config' x", [w('set-content'), w('.git/config'), w('x')], ['.git/config']],
  ['(R3a ⑫B ⑮B)', 'Set-Content .g`it/config x', [w('set-content'), w('.git/config'), w('x')], ['.git/config']],
];

describe('(R3a ⑫B) the PowerShell reader reads a bareword as the value PowerShell gives it', () => {
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    ({ read } = await coreReaderOf());
  });

  it.each(BAREWORD_VALUES)('%s %j: backticks, quoted parts and concatenation give one word; only a remaining $ keeps it non-literal', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it.each(CORE_ESCAPES)('%s %j under powershell-core: the escapes `e and `u{..} give their characters', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });

  it("(R3a ⑫B) \"a >'$x'\" redirects to the literal target $x", () => {
    expectPaths(read("a >'$x'"), [seg("a >'$x'", [w('a')])], [['$x', 0]]);
  });

  it.each(ESCAPED_PATHS)('%s %j writes exactly %j', (_tag, command, words, writes) => {
    expectPaths(read(command), [paths(seg(command, words), { writes })]);
  });
});

describe('(R3a ⑫B) under powershell-desktop `e and `u{..} are no escapes: the character after the backtick is kept', () => {
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    read = await readerOf('desktop');
  });

  it.each(DESKTOP_NON_ESCAPES)('%s %j', (_tag, command, expected) => {
    expectReading(read(command), expected);
  });
});

describe('(⑫B unsupported) a group that starts with a quoted string and continues without whitespace is unreadable', () => {
  const readers = new Map<PowerShellEdition, (command: string) => CommandReading>();

  beforeAll(async () => {
    for (const edition of ['core', 'desktop'] as const) readers.set(edition, await readerOf(edition));
  });

  it.each((['core', 'desktop'] as const).flatMap((edition) => QUOTED_THEN_GLUED.map((command) => [edition, command] as const)))('(⑫B unsupported) under %s %j is unsupported as a whole', (edition, command) => {
    expectUnsupported((readers.get(edition) as (command: string) => CommandReading)(command), command);
  });

  it.each(['core', 'desktop'] as const)("(⑫B ㉗A) a member access on a quoted string is a run-time value: under %s \"Set-Content 'x'.txt y\" reads 'x'.txt as a non-literal word with no write target", (edition) => {
    const command = "Set-Content 'x'.txt y";
    expectPaths((readers.get(edition) as (command: string) => CommandReading)(command), [seg(command, [w('set-content'), n("'x'.txt"), w('y')])]);
  });
});
