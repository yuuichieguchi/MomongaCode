import { beforeAll, describe, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import { dynamic, expectPaths, host, n, paths, readerOf, seg, w } from './reading-view.ts';
import type { PathSegment } from './reading-view.ts';
import { expectWitnessed } from './witness.ts';

type Row = readonly [tag: string, command: string, expected: readonly PathSegment[]];

const IDENTIFIED: readonly Row[] = [
  ['(W0) (⑭B) (⑬B)', "Microsoft.PowerShell.Utility\\Invoke-Expression 'a'", [host("Microsoft.PowerShell.Utility\\Invoke-Expression 'a'", [w('microsoft.powershell.utility/invoke-expression'), w('a')]), seg('a', [w('a')])]],
  ['(W0) (⑭B) (⑬B)', "C:\\x\\pwsh.exe -c 'a'", [host("C:\\x\\pwsh.exe -c 'a'", [w('c:/x/pwsh'), w('-c'), w('a')]), seg('a', [w('a')])]],
  ['(W0) (⑭B) (⑬B)', "IEX 'a'", [host("IEX 'a'", [w('invoke-expression'), w('a')]), seg('a', [w('a')])]],
  ['(W0) (⑬B) (Q3)', "PWSH -NOLOGO -noprofile -COMMAND 'a'", [host("PWSH -NOLOGO -noprofile -COMMAND 'a'", [w('pwsh'), w('-NOLOGO'), w('-noprofile'), w('-COMMAND'), w('a')]), seg('a', [w('a')])]],
  ['(W0) (⑬B) (Q3)', "pwsh -C 'a'", [host("pwsh -C 'a'", [w('pwsh'), w('-C'), w('a')]), seg('a', [w('a')])]],
  ['(W0) (⑬B)', "iex -COMMAND 'a'", [host("iex -COMMAND 'a'", [w('invoke-expression'), w('-COMMAND'), w('a')]), seg('a', [w('a')])]],
  ['(W0) (⑭B) (⑬B) (Q4)', 'C:\\Windows\\System32\\cmd.exe /c x', [dynamic('C:\\Windows\\System32\\cmd.exe /c x', [w('c:/windows/system32/cmd'), w('/c'), w('x')])]],
  ['(W0) (⑭B) (⑮B)', 'Microsoft.PowerShell.Management\\Get-Content a.txt', [paths(seg('Microsoft.PowerShell.Management\\Get-Content a.txt', [w('microsoft.powershell.management/get-content'), w('a.txt')]), { reads: ['a.txt'] })]],
  ['(W0) (⑭B) (⑮B)', 'Microsoft.PowerShell.Utility\\Out-File a.txt', [paths(seg('Microsoft.PowerShell.Utility\\Out-File a.txt', [w('microsoft.powershell.utility/out-file'), w('a.txt')]), { writes: ['a.txt'] })]],
  ['(W0) (⑮B) (㊱p)', 'GET-CONTENT -PATH a.txt', [paths(seg('GET-CONTENT -PATH a.txt', [w('get-content'), w('-PATH'), w('a.txt')]), { reads: ['a.txt'] })]],
  ['(W0) (⑮B) (㊱p)', 'Set-Content -literalpath a.txt x', [paths(seg('Set-Content -literalpath a.txt x', [w('set-content'), w('-literalpath'), w('a.txt'), w('x')]), { writes: ['a.txt'] })]],
  ['(W0) (⑭B) (⑮B)', 'Microsoft.PowerShell.Utility\\Select-String foo C:\\a', [paths(seg('Microsoft.PowerShell.Utility\\Select-String foo C:\\a', [w('microsoft.powershell.utility/select-string'), w('foo'), w('C:\\a')]), { reads: ['C:\\a'] })]],
  ['(W0) (⑭B) (⑮B)', 'Microsoft.PowerShell.Management\\Set-Content C:\\a x', [paths(seg('Microsoft.PowerShell.Management\\Set-Content C:\\a x', [w('microsoft.powershell.management/set-content'), w('C:\\a'), w('x')]), { writes: ['C:\\a'] })]],
  ['(W0) (⑭B) (⑮B)', 'Microsoft.PowerShell.Management\\Add-Content C:\\a x', [paths(seg('Microsoft.PowerShell.Management\\Add-Content C:\\a x', [w('microsoft.powershell.management/add-content'), w('C:\\a'), w('x')]), { writes: ['C:\\a'] })]],
  ['(W0) (⑭B) (⑮B)', 'Microsoft.PowerShell.Utility\\Tee-Object C:\\a', [paths(seg('Microsoft.PowerShell.Utility\\Tee-Object C:\\a', [w('microsoft.powershell.utility/tee-object'), w('C:\\a')]), { writes: ['C:\\a'] })]],
];

const IDENTIFIED_DESKTOP: readonly Row[] = [
  ['(W0) (⑭B) (⑬B)', 'C:\\x\\powershell.exe -File x.ps1', [host('C:\\x\\powershell.exe -File x.ps1', [w('c:/x/powershell'), w('-File'), w('x.ps1')])]],
];

type ReadableRow = readonly [tag: string, command: string, expected: readonly PathSegment[], redirects?: ReadonlyArray<readonly [string, number]>];

const NO_REDIRECTS: ReadonlyArray<readonly [string, number]> = [];

const READABLE: readonly ReadableRow[] = [
  ['(⑬B) (㊱c)', "Invoke-Expression 'Remove-Item x'", [host("Invoke-Expression 'Remove-Item x'", [w('invoke-expression'), w('Remove-Item x')]), seg('Remove-Item x', [w('remove-item'), w('x')])]],
  ['(⑬B) (㊱c)', "Invoke-Expression -Command 'a'", [host("Invoke-Expression -Command 'a'", [w('invoke-expression'), w('-Command'), w('a')]), seg('a', [w('a')])]],
  ['(⑬B) (㊱c)', "iex -Command:'a'", [host("iex -Command:'a'", [w('invoke-expression'), w('-Command:a')]), seg('a', [w('a')])]],
  ['(⑬B) (㊱c)', "iex 'a; b'", [host("iex 'a; b'", [w('invoke-expression'), w('a; b')]), seg('a', [w('a')]), seg('b', [w('b')])]],
  ['(⑬B) (㊱c) (Q3)', "pwsh -c 'a'", [host("pwsh -c 'a'", [w('pwsh'), w('-c'), w('a')]), seg('a', [w('a')])]],
  ['(⑬B) (㊱c) (Q3)', "pwsh -Command 'a'", [host("pwsh -Command 'a'", [w('pwsh'), w('-Command'), w('a')]), seg('a', [w('a')])]],
  ['(⑬B) (㊱c) (Q3)', "pwsh -NoLogo -NoProfile -c 'a'", [host("pwsh -NoLogo -NoProfile -c 'a'", [w('pwsh'), w('-NoLogo'), w('-NoProfile'), w('-c'), w('a')]), seg('a', [w('a')])]],
  ['(⑬B) (㊱c) (Q3)', "pwsh -NoProfile -NoLogo -Command 'a'", [host("pwsh -NoProfile -NoLogo -Command 'a'", [w('pwsh'), w('-NoProfile'), w('-NoLogo'), w('-Command'), w('a')]), seg('a', [w('a')])]],
  ['(⑬B) (㊱c)', "iex 'pwsh -c ''Remove-Item x'''", [host("iex 'pwsh -c ''Remove-Item x'''", [w('invoke-expression'), w("pwsh -c 'Remove-Item x'")]), host("pwsh -c 'Remove-Item x'", [w('pwsh'), w('-c'), w('Remove-Item x')]), seg('Remove-Item x', [w('remove-item'), w('x')])]],
  ['(⑬B) (⑮B)', "pwsh -c 'a > out.txt'", [host("pwsh -c 'a > out.txt'", [w('pwsh'), w('-c'), w('a > out.txt')]), seg('a > out.txt', [w('a')])], [['out.txt', 1]]],
  ['(⑬B) (⑮B)', "iex 'Get-Content a.txt'", [host("iex 'Get-Content a.txt'", [w('invoke-expression'), w('Get-Content a.txt')]), paths(seg('Get-Content a.txt', [w('get-content'), w('a.txt')]), { reads: ['a.txt'] })]],
];

const UNREADABLE: readonly Row[] = [
  ['(⑬B) (⑮B) (W3)', "iex 'a 2>C:\\f>C:\\g'", [dynamic("iex 'a 2>C:\\f>C:\\g'", [w('invoke-expression'), w('a 2>C:\\f>C:\\g')])]],
  ['(⑬B) (Q5)', 'iex "rm $y"', [dynamic('iex "rm $y"', [w('invoke-expression'), n('"rm $y"')])]],
  ['(⑬B) (Q5)', 'iex $x', [dynamic('iex $x', [w('invoke-expression'), n('$x')])]],
  ['(⑬B) (Q5)', "iex 'a' 'b'", [dynamic("iex 'a' 'b'", [w('invoke-expression'), w('a'), w('b')])]],
  ['(⑬B) (Q5)', "iex -Foo 'a'", [dynamic("iex -Foo 'a'", [w('invoke-expression'), w('-Foo'), w('a')])]],
  ['(⑬B) (Q5)', 'iex', [dynamic('iex', [w('invoke-expression')])]],
  ['(⑬B) (Q5)', 'a | iex', [seg('a', [w('a')], 'pipe'), dynamic('iex', [w('invoke-expression')])]],
  ['(⑬B) (Q5)', 'iex { Remove-Item x }', [dynamic('iex { Remove-Item x }', [w('invoke-expression'), n('{ Remove-Item x }')]), seg('Remove-Item x', [w('remove-item'), w('x')])]],
  ['(⑬B) (Q5)', 'pwsh -c { Remove-Item x }', [dynamic('pwsh -c { Remove-Item x }', [w('pwsh'), w('-c'), n('{ Remove-Item x }')]), seg('Remove-Item x', [w('remove-item'), w('x')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh -NonInteractive -c 'a'", [dynamic("pwsh -NonInteractive -c 'a'", [w('pwsh'), w('-NonInteractive'), w('-c'), w('a')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh -ExecutionPolicy Bypass -c 'a'", [dynamic("pwsh -ExecutionPolicy Bypass -c 'a'", [w('pwsh'), w('-ExecutionPolicy'), w('Bypass'), w('-c'), w('a')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh -WorkingDirectory d -c 'a'", [dynamic("pwsh -WorkingDirectory d -c 'a'", [w('pwsh'), w('-WorkingDirectory'), w('d'), w('-c'), w('a')])]],
  ['(⑬B) (Q2) (Q5)', 'pwsh -EncodedCommand abc', [dynamic('pwsh -EncodedCommand abc', [w('pwsh'), w('-EncodedCommand'), w('abc')])]],
  ['(⑬B) (Q2) (Q5)', 'pwsh -e abc', [dynamic('pwsh -e abc', [w('pwsh'), w('-e'), w('abc')])]],
  ['(⑬B) (Q2) (Q5)', 'pwsh -ec abc', [dynamic('pwsh -ec abc', [w('pwsh'), w('-ec'), w('abc')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh -Comm 'a'", [dynamic("pwsh -Comm 'a'", [w('pwsh'), w('-Comm'), w('a')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh /c 'a'", [dynamic("pwsh /c 'a'", [w('pwsh'), w('/c'), w('a')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh -Command:'a'", [dynamic("pwsh -Command:'a'", [w('pwsh'), w('-Command:a')])]],
  ['(⑬B) (Q3) (Q5)', "pwsh -c 'a' b", [dynamic("pwsh -c 'a' b", [w('pwsh'), w('-c'), w('a'), w('b')])]],
  ['(⑬B) (Q3) (Q5)', 'pwsh -c -', [dynamic('pwsh -c -', [w('pwsh'), w('-c'), w('-')])]],
  ['(⑬B) (Q3) (Q5)', 'pwsh -c', [dynamic('pwsh -c', [w('pwsh'), w('-c')])]],
  ['(⑬B) (Q5)', 'pwsh -c $x', [dynamic('pwsh -c $x', [w('pwsh'), w('-c'), n('$x')])]],
  ['(⑬B) (Q5)', 'pwsh -c "a $x"', [dynamic('pwsh -c "a $x"', [w('pwsh'), w('-c'), n('"a $x"')])]],
  ['(⑬B) (Q5)', 'pwsh -File -', [dynamic('pwsh -File -', [w('pwsh'), w('-File'), w('-')])]],
  ['(⑬B) (Q5)', 'pwsh -File $x', [dynamic('pwsh -File $x', [w('pwsh'), w('-File'), n('$x')])]],
  ['(⑬B) (Q5)', 'pwsh $x y', [dynamic('pwsh $x y', [w('pwsh'), n('$x'), w('y')])]],
  ['(⑬B) (Q5)', 'pwsh', [dynamic('pwsh', [w('pwsh')])]],
  ['(⑬B) (Q3) (Q5) file form only as the very first element', 'pwsh -NoProfile x.ps1', [dynamic('pwsh -NoProfile x.ps1', [w('pwsh'), w('-NoProfile'), w('x.ps1')])]],
  ['(⑬B) (Q5)', 'powershell x.ps1', [dynamic('powershell x.ps1', [w('powershell'), w('x.ps1')])]],
  ['(⑬B) (Q5)', 'powershell -f x.ps1', [dynamic('powershell -f x.ps1', [w('powershell'), w('-f'), w('x.ps1')])]],
  ['(⑬B) (Q5)', 'powershell', [dynamic('powershell', [w('powershell')])]],
  ['(⑬B) (Q4) (Q5)', 'cmd /c "del x"', [dynamic('cmd /c "del x"', [w('cmd'), w('/c'), w('del x')])]],
  ['(⑬B) (Q4) (Q5)', 'cmd /k dir', [dynamic('cmd /k dir', [w('cmd'), w('/k'), w('dir')])]],
  ['(⑬B) (Q4) (Q5)', 'cmd', [dynamic('cmd', [w('cmd')])]],
  ['(⑬B) (Q4) (Q5)', 'cmd.exe /c dir', [dynamic('cmd.exe /c dir', [w('cmd'), w('/c'), w('dir')])]],
  ['(⑬B) (Q5)', "pwsh -c 'if ('", [dynamic("pwsh -c 'if ('", [w('pwsh'), w('-c'), w('if (')])]],
  ['(⑬B) (⑮B) (Q5) (Q7)', "pwsh -c 'a > C:\\x; if ('", [dynamic("pwsh -c 'a > C:\\x; if ('", [w('pwsh'), w('-c'), w('a > C:\\x; if (')])]],
];

const FILE_FORMS: readonly Row[] = [
  ['(⑬B)', 'pwsh -File x.ps1', [host('pwsh -File x.ps1', [w('pwsh'), w('-File'), w('x.ps1')])]],
  ['(⑬B)', 'pwsh -File x.ps1 a -b', [host('pwsh -File x.ps1 a -b', [w('pwsh'), w('-File'), w('x.ps1'), w('a'), w('-b')])]],
  ['(⑬B) (Q3)', 'pwsh -NoProfile -File x.ps1', [host('pwsh -NoProfile -File x.ps1', [w('pwsh'), w('-NoProfile'), w('-File'), w('x.ps1')])]],
  ['(⑬B)', 'pwsh -f x.ps1', [host('pwsh -f x.ps1', [w('pwsh'), w('-f'), w('x.ps1')])]],
  ['(⑬B)', 'pwsh x.ps1', [host('pwsh x.ps1', [w('pwsh'), w('x.ps1')])]],
  ['(⑬B)', 'powershell -File x.ps1', [host('powershell -File x.ps1', [w('powershell'), w('-File'), w('x.ps1')])]],
];

const START_PROCESS: readonly Row[] = [
  ['(㊱c) (G9)', "Start-Process pwsh -ArgumentList '-c','rm x'", [seg("Start-Process pwsh -ArgumentList '-c','rm x'", [w('start-process'), w('pwsh'), w('-ArgumentList'), w('-c'), w('rm x')])]],
];

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

const levels = (count: number): string[] => {
  const texts = ['a'];
  for (let level = 1; level <= count; level += 1) texts.push(`iex ${quoted(texts[level - 1] as string)}`);
  return texts;
};

describe('stage 6: the PowerShell reader reads the literal payload of iex, pwsh and powershell, with the real grammar', () => {
  let core: (command: string) => CommandReading;
  let desktop: (command: string) => CommandReading;

  beforeAll(async () => {
    core = await readerOf('core');
    desktop = await readerOf('desktop');
  });

  it.each(IDENTIFIED)('%s under powershell-core %j: a module-qualified or path-qualified name and a parameter in another letter case are identified by their last component', (_tag, command, expected) => {
    expectPaths(core(command), expected);
  });

  it.each(READABLE.map(([tag, command, expected, redirects]) => [tag, command, expected, redirects ?? NO_REDIRECTS] as const))('%s under powershell-core %j: the host is followed by the segments of its literal payload, read by the same reader', (_tag, command, expected, redirects) => {
    expectPaths(core(command), expected, redirects);
  });

  it.each(IDENTIFIED_DESKTOP)('%s under powershell-desktop %j: a path-qualified host is identified by its last component', (_tag, command, expected) => {
    expectPaths(desktop(command), expected);
  });

  it("(⑬B) (Q5) under powershell-core \"iex 'if ('; b\": an unanalysable host has no payload segments and the next statement is still read", () => {
    expectPaths(core("iex 'if ('; b"), [dynamic("iex 'if ('", [w('invoke-expression'), w('if (')]), seg('b', [w('b')])]);
  });

  it.each(UNREADABLE)('%s under powershell-core %j: the host is unanalysable, named by its own text, and nothing of its payload is read', (_tag, command, expected) => {
    expectPaths(core(command), expected);
  });

  it.each(UNREADABLE)('%s under powershell-desktop %j: the host is unanalysable, named by its own text, and nothing of its payload is read', (_tag, command, expected) => {
    expectPaths(desktop(command), expected);
  });

  it.each(FILE_FORMS)('%s under powershell-core %j: a script-file form is a readable host with nothing to read', (_tag, command, expected) => {
    expectPaths(core(command), expected);
  });

  it.each(FILE_FORMS)('%s under powershell-desktop %j: a script-file form is a readable host with nothing to read', (_tag, command, expected) => {
    expectPaths(desktop(command), expected);
  });

  it.each(START_PROCESS)('%s %j: Start-Process is read by its outer name only, under both editions', (_tag, command, expected) => {
    expectWitnessed(core, command, expected);
    expectWitnessed(desktop, command, expected);
  });

  it("(⑬B) (Q4) under powershell-desktop \"powershell -Command 'Get-Item x'\" reads its payload", () => {
    expectPaths(desktop("powershell -Command 'Get-Item x'"), [host("powershell -Command 'Get-Item x'", [w('powershell'), w('-Command'), w('Get-Item x')]), seg('Get-Item x', [w('get-item'), w('x')])]);
  });

  it("(⑬B) (Q4) (Q5) under powershell-core \"powershell -Command 'Get-Item x'\" is unanalysable: the payload of the other edition is not read", () => {
    expectPaths(core("powershell -Command 'Get-Item x'"), [dynamic("powershell -Command 'Get-Item x'", [w('powershell'), w('-Command'), w('Get-Item x')])]);
  });

  it("(⑬B) (Q4) (Q5) under powershell-desktop \"pwsh -c 'Get-Item x'\" is unanalysable: the payload of the other edition is not read", () => {
    expectPaths(desktop("pwsh -c 'Get-Item x'"), [dynamic("pwsh -c 'Get-Item x'", [w('pwsh'), w('-c'), w('Get-Item x')])]);
  });

  it("(⑬B) under powershell-desktop iex reads its payload with the desktop aliases: \"iex 'sc a.txt x'\" writes a.txt", () => {
    expectPaths(desktop("iex 'sc a.txt x'"), [host("iex 'sc a.txt x'", [w('invoke-expression'), w('sc a.txt x')]), paths(seg('sc a.txt x', [w('set-content'), w('a.txt'), w('x')]), { writes: ['a.txt'] })]);
  });

  it('(⑬B) eight nested iex payloads are all read down to the innermost command', () => {
    const texts = levels(8);
    const hosts = texts.slice(1).reverse().map((text, index) => host(text, [w('invoke-expression'), w(texts[7 - index] as string)]));
    expectPaths(core(texts[8] as string), [...hosts, seg('a', [w('a')])]);
  });

  it('(⑬B) (Q5) a ninth nested iex payload is beyond the depth bound: its host is unanalysable and the outer eight hosts stay read', () => {
    const texts = levels(9);
    const readable = texts.slice(2).reverse().map((text, index) => host(text, [w('invoke-expression'), w(texts[8 - index] as string)]));
    expectPaths(core(texts[9] as string), [...readable, dynamic(texts[1] as string, [w('invoke-expression'), w('a')])]);
  });
});
