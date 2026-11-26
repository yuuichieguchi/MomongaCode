import { beforeAll, describe, expect, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import { coreReaderOf, expectUnsupported } from './reading-view.ts';

type Row = readonly [tag: string, command: string, part: string];

const NON_ASCII = 'non-ASCII character';

const UNREADABLE: readonly Row[] = [
  ['(⑫B)', 'a < in.txt', 'a < in.txt'],
  ['(⑫B)', '> out.txt', '> out.txt'],
  ['(⑫B)', '# only comment', '# only comment'],
  ['(⑫B)', 'git --% push $x | y', 'git --% push $x | y'],
  ['(⑫B)', 'x | git --% push', 'x | git --% push'],
  ['(⑫B)', 'a; b < in.txt; c', 'b < in.txt'],
  ['(⑫B)', 'Get-ChildItem | git --m="$(Remove-Item y)"', 'Get-ChildItem | git --m="$(Remove-Item y)"'],
  ['(⑫B)', 'if ($a) { git --m="$(Remove-Item y)" }', 'if ($a) { git --m="$(Remove-Item y)" }'],
  ['(⑫B)', 'switch ($a) { 1 { x } default { z } }', 'switch ($a) { 1 { x } default { z } }'],
  ['(⑫B)', "switch -File a.txt { 'x' { y } }", "switch -File a.txt { 'x' { y } }"],
  ['(⑫B)', 'a -b : c', 'a -b : c'],
  ['(⑫B)', 'a -b: c', 'a -b: c'],
  ['(⑫B)', 'git a"b c"d', 'git a"b c"d'],
  ['(⑫B)', 'git a{b', 'git a{b'],
  ['(⑫B)', 'git status a{b', 'git status a{b'],
  ['(⑫B)', 'git a>b', 'git a>b'],
  ['(⑫B)', 'msbuild /p:X="a b"', 'msbuild /p:X="a b"'],
  ['(⑫B)', 'git --m="$(Remove-Item y)"', 'git --m="$(Remove-Item y)"'],
  ['(⑫B)', 'git push; git --m="$(Remove-Item y)"', 'git --m="$(Remove-Item y)"'],
  ['(㊱e)', 'Write-Host ‘x’', NON_ASCII],
  ['(㊱e)', 'Write-Host “x”', NON_ASCII],
  ['(㊱e)', 'Get-ChildItem –Recurse', NON_ASCII],
  ['(㊱e)', "Write-Host 'it’s'", NON_ASCII],
  ['(㊱e)', 'git push —force', NON_ASCII],
  ['(㊱e)', 'git push ―force', NON_ASCII],
  ['(㊱e)', 'Write-Host ‚x‛', NON_ASCII],
  ['(㊱e)', 'Write-Host „x', NON_ASCII],
  ['(⑫B)', 'if (', 'if ('],
  ['(⑫B)', 'Get-ChildItem |', 'Get-ChildItem |'],
  ['(⑫B)', 'Write-Host "abc', 'Write-Host "abc'],
  ['(⑫B)', 'if ($a) { ', 'if ($a) {'],
  ['(⑫B)', 'git push; if (', 'git push; if ('],
  ['(⑫B)', 'git push; Get-Content $env:USERPROFILE\\a.txt', 'Get-Content $env:USERPROFILE\\a.txt'],
  ['(⑫B)', 'Get-Content $env:USERPROFILE\\a.txt', 'Get-Content $env:USERPROFILE\\a.txt'],
  ['(⑫B)', 'cd $HOME/x', 'cd $HOME/x'],
  ['(⑫B)', 'Get-ChildItem $dir\\*.ts', 'Get-ChildItem $dir\\*.ts'],
  ['(⑫B)', './x.ps1 a', './x.ps1 a'],
  ['(⑫B)', './build.ps1 -Fast', './build.ps1 -Fast'],
  ['(⑫B)', 'git -m"x y"', 'git -m"x y"'],
  ['(⑫B)', 'git commit -m"x y"', 'git commit -m"x y"'],
  ['(⑫B)', '$files.ForEach({ $_.Name })', '$files.ForEach({ $_.Name })'],
  ['(⑫B)', 'git -a:', 'git -a:'],
  ['(⑫B)', 'git -a: ;b', 'git -a:'],
  ['(⑫B)', 'git -a:|b', 'git -a:|b'],
  ['(⑫B)', 'git -a:\nb', 'git -a:'],
  ['(⑫B)', '"git" push', '"git" push'],
  ['(⑫B)', '-x a', '-x a'],
  ['(⑫B)', '123 a', '123 a'],
  ['(⑫B)', 'class C { }', 'class C { }'],
  ['(⑫B)', "data { 'a' }", "data { 'a' }"],
  ['(⑫B)', 'workflow w { x }', 'workflow w { x }'],
];

const around = (levels: number, inner: string): string => `${'('.repeat(levels)}${inner}${')'.repeat(levels)}`;

const seededPrintable = (length: number, seed: number): string => {
  let state = seed;
  let text = '';
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    text += String.fromCharCode(0x20 + (state % 95));
  }
  return text;
};

describe('the PowerShell reader: what it cannot analyse, with the real grammar', () => {
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    ({ read } = await coreReaderOf());
  });

  it.each(UNREADABLE)('%s %j is not analysable, naming %j', (_tag, command, part) => {
    expectUnsupported(read(command), part);
  });

  it('(⑫B) 100 nested parentheses are not analysable as nesting too deep', () => {
    expectUnsupported(read(around(100, '1')), 'nesting too deep');
  });

  it('(⑫B) reading the same text twice gives equal readings', () => {
    for (const command of ['git push origin main', 'Write-Output (Get-Content a)', '& $cmd arg', 'if (']) {
      expect(read(command)).toEqual(read(command));
    }
  });

  it('(⑫B) 5,000 printable characters give a reading, never a throw', () => {
    for (const seed of [1, 2, 3]) {
      const reading = read(seededPrintable(5_000, seed));
      expect('analysis' in reading || ('unsupported' in reading && typeof reading.unsupported === 'string' && reading.unsupported !== '')).toBe(true);
    }
  });
});
