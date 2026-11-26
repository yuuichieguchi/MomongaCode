import { beforeAll, describe, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import { dynamic, host, n, paths, readerOf, seg, w, wordless } from './reading-view.ts';
import type { PathSegment } from './reading-view.ts';
import { expectWitnessed } from './witness.ts';

type Row = readonly [tag: string, command: string, segments: readonly PathSegment[], redirects?: ReadonlyArray<readonly [string, number]>];

const NO_REDIRECTS: ReadonlyArray<readonly [string, number]> = [];

const gc = (text: string, file: string, joint: PathSegment['joint'] = 'terminator', found: readonly string[] = []): PathSegment => paths(seg(text, [w('get-content'), w(file)], joint), { reads: found });
const cd = (text: string, name = 'set-location', joint: PathSegment['joint'] = 'terminator'): PathSegment => seg(text, [w(name), w('x')], joint);

const LOCATION: readonly Row[] = [
  ['(㉗A) (W6) no move', 'gc a.txt', [gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (W6) an earlier statement moved', 'gc a.txt; cd x; gc b.txt', [gc('gc a.txt', 'a.txt', 'terminator', ['a.txt']), cd('cd x'), gc('gc b.txt', 'b.txt')]],
  ['(㉗A) (W6) a move before', 'cd x; gc a.txt', [cd('cd x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) a compound statement that moves after', 'gc a.txt && cd x', [gc('gc a.txt', 'a.txt', 'and-or'), cd('cd x')]],
  ['(㉗A) (W6) a compound statement that moves before', 'cd x && gc a.txt', [cd('cd x', 'set-location', 'and-or'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) a loop body that moves', 'foreach ($i in 1) { gc a.txt; cd x }', [gc('gc a.txt', 'a.txt'), cd('cd x')]],
  ['(㉗A) (W6) a loop body that moved earlier', 'foreach ($i in 1) { cd x }; gc a.txt', [cd('cd x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) absolute ignores the location', 'cd x; gc C:\\a.txt', [cd('cd x'), gc('gc C:\\a.txt', 'C:\\a.txt', 'terminator', ['C:\\a.txt'])]],
  ['(㉗A) (W6) home ignores the location', 'cd x; gc ~\\a.txt', [cd('cd x'), gc('gc ~\\a.txt', '~\\a.txt', 'terminator', ['~/a.txt'])]],
  ['(㉗A) (W6) a relative redirect after a move', "cd x; 'y' > out.txt", [cd('cd x'), wordless("'y' > out.txt")]],
  ['(㉗A) (W6) a relative redirect before a move', "'y' > out.txt; cd x", [wordless("'y' > out.txt"), cd('cd x')], [['out.txt', 0]]],
  ['(㉗A) (W6) chdir', 'chdir x; gc a.txt', [cd('chdir x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) sl', 'sl x; gc a.txt', [cd('sl x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) pushd', 'pushd x; gc a.txt', [cd('pushd x', 'push-location'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) popd', 'popd; gc a.txt', [seg('popd', [w('pop-location')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W0) (W6) module-qualified Set-Location', 'Microsoft.PowerShell.Management\\Set-Location x; gc a.txt', [cd('Microsoft.PowerShell.Management\\Set-Location x', 'microsoft.powershell.management/set-location'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W0) (W6) module-qualified Push-Location', 'Microsoft.PowerShell.Management\\Push-Location x; gc a.txt', [cd('Microsoft.PowerShell.Management\\Push-Location x', 'microsoft.powershell.management/push-location'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W0) (W6) module-qualified Pop-Location', 'Microsoft.PowerShell.Management\\Pop-Location; gc a.txt', [seg('Microsoft.PowerShell.Management\\Pop-Location', [w('microsoft.powershell.management/pop-location')]), gc('gc a.txt', 'a.txt')]],
  ['(R10a ⑭B) (㉗A) (W6) dot-source of a script', '. .\\x.ps1; gc a.txt', [seg('.\\x.ps1', [w('./x.ps1')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) dot-source of a block', '. { cd x }; gc a.txt', [cd('cd x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) dot-source of a variable', '. $x; gc a.txt', [dynamic('. $x', [n('$x')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) a dynamic name', '& $cmd; gc a.txt', [dynamic('& $cmd', [n('$cmd')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) a script run by path', '.\\x.ps1; gc a.txt', [seg('.\\x.ps1', [w('./x.ps1')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) an unreadable iex', 'iex $x; gc a.txt', [dynamic('iex $x', [w('invoke-expression'), n('$x')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (⑬B) (W6) a readable iex payload that moves', "iex 'cd x'; gc a.txt", [host("iex 'cd x'", [w('invoke-expression'), w('cd x')]), cd('cd x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (⑬B) (W6) an iex payload whose later statement moves the host statement', "iex 'gc a.txt; cd x'", [host("iex 'gc a.txt; cd x'", [w('invoke-expression'), w('gc a.txt; cd x')]), gc('gc a.txt', 'a.txt'), cd('cd x')]],
  ['(㉗A) (⑬B) (W6) an iex payload read before a move', "iex 'gc a.txt'; cd x", [host("iex 'gc a.txt'", [w('invoke-expression'), w('gc a.txt')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt']), cd('cd x')]],
  ['(㉗A) (⑬B) (W6) a pwsh payload that moves does not move the outer statement', "pwsh -c 'cd x'; gc a.txt", [host("pwsh -c 'cd x'", [w('pwsh'), w('-c'), w('cd x')]), cd('cd x'), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (⑬B) (W6) a relative path inside a pwsh payload after an inner move', "pwsh -c 'cd x; gc a.txt'", [host("pwsh -c 'cd x; gc a.txt'", [w('pwsh'), w('-c'), w('cd x; gc a.txt')]), cd('cd x'), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (⑬B) (W6) a relative path inside a pwsh payload before an inner move', "pwsh -c 'gc a.txt; cd x'", [host("pwsh -c 'gc a.txt; cd x'", [w('pwsh'), w('-c'), w('gc a.txt; cd x')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt']), cd('cd x')]],
  ['(㉗A) (⑬B) (W6) a pwsh host after an outer move', "cd x; pwsh -c 'gc a.txt'", [cd('cd x'), host("pwsh -c 'gc a.txt'", [w('pwsh'), w('-c'), w('gc a.txt')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (⑬B) (W6) pwsh -File does not move', 'pwsh -File x.ps1; gc a.txt', [host('pwsh -File x.ps1', [w('pwsh'), w('-File'), w('x.ps1')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (㊱c) (W6) Start-Process does not move', 'Start-Process pwsh; gc a.txt', [seg('Start-Process pwsh', [w('start-process'), w('pwsh')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (Q4) (W6) cmd does not move', 'cmd /c cd x; gc a.txt', [dynamic('cmd /c cd x', [w('cmd'), w('/c'), w('cd'), w('x')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (W6) a function body with a later move', 'function f { gc a.txt }; cd x; f', [gc('gc a.txt', 'a.txt'), cd('cd x'), seg('f', [w('f')])]],
  ['(㉗A) (W6) a function body with no move', 'function f { gc a.txt }; f', [gc('gc a.txt', 'a.txt', 'terminator', ['a.txt']), seg('f', [w('f')])]],
  ['(㉗A) (W6) a script block with a later move', '$b = { gc a.txt }; cd x', [gc('gc a.txt', 'a.txt'), cd('cd x')]],
  ['(㉗A) (W6) a script block with no move', '$b = { gc a.txt }', [gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (W6) a trap body with a later move', 'trap { gc a.txt }; cd x', [gc('gc a.txt', 'a.txt'), cd('cd x')]],
  [
    '(㉗A) (W6) a ForEach-Object block with no move',
    '1..3 | % { Add-Content a.txt $_ }',
    [seg('1..3', [w('1..3')], 'pipe'), seg('% { Add-Content a.txt $_ }', [w('foreach-object'), n('{ Add-Content a.txt $_ }')]), paths(seg('Add-Content a.txt $_', [w('add-content'), w('a.txt'), n('$_')]), { writes: ['a.txt'] })],
  ],
  [
    '(㉗A) (W6) a ForEach-Object block with a later move',
    '1..3 | % { Add-Content a.txt $_ }; cd x',
    [seg('1..3', [w('1..3')], 'pipe'), seg('% { Add-Content a.txt $_ }', [w('foreach-object'), n('{ Add-Content a.txt $_ }')]), seg('Add-Content a.txt $_', [w('add-content'), w('a.txt'), n('$_')]), cd('cd x')],
  ],
  ['(㉗A) (W5 literalWithWildcardChars) (W6) a relative wildcard-literal path after a move', 'cd x; Out-File a[1].txt', [cd('cd x'), seg('Out-File a[1].txt', [w('out-file'), w('a[1].txt')])]],
  ['(㉗A) (W5 literalWithWildcardChars) (W6) an absolute wildcard-literal path after a move', 'cd x; Out-File C:\\a[1].txt', [cd('cd x'), paths(seg('Out-File C:\\a[1].txt', [w('out-file'), w('C:\\a[1].txt')]), { writes: ['C:\\a[1].txt'] })]],
  ['(㉗A) (W5 literalWithWildcardChars) (W6) a deferred relative wildcard-literal path with a later move', 'function f { Out-File a[1].txt }; cd x', [seg('Out-File a[1].txt', [w('out-file'), w('a[1].txt')]), cd('cd x')]],
  ['(㉗A) (⑬B) (W6) TESTS 4 a deferred body in an iex payload with a later move', "iex 'function f { gc a.txt }'; cd x", [host("iex 'function f { gc a.txt }'", [w('invoke-expression'), w('function f { gc a.txt }')]), gc('gc a.txt', 'a.txt'), cd('cd x')]],
  ['(㉗A) (⑬B) (W6) TESTS 4 a deferred body in an iex payload with no move', "iex 'function f { gc a.txt }'", [host("iex 'function f { gc a.txt }'", [w('invoke-expression'), w('function f { gc a.txt }')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(㉗A) (⑬B) (W6) TESTS 4 a deferred pwsh host with a later move', "function f { pwsh -c 'gc a.txt' }; cd x", [host("pwsh -c 'gc a.txt'", [w('pwsh'), w('-c'), w('gc a.txt')]), gc('gc a.txt', 'a.txt'), cd('cd x')]],
  ['(㉗A) (⑬B) (W6) TESTS 4 a deferred pwsh host with no move', "function f { pwsh -c 'gc a.txt' }", [host("pwsh -c 'gc a.txt'", [w('pwsh'), w('-c'), w('gc a.txt')]), gc('gc a.txt', 'a.txt', 'terminator', ['a.txt'])]],
  ['(R10a ⑭B) (㉗A) (W6) TESTS 4 dot-source of a static name moves', '. x; gc a.txt', [seg('x', [w('x')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) the cd.. function', 'cd..; gc a.txt', [seg('cd..', [w('cd..')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) the cd.. function in capitals', 'CD..; gc a.txt', [seg('CD..', [w('cd..')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) the cd\\ function', 'cd\\; gc a.txt', [seg('cd\\', [w('cd/')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) the cd~ function', 'cd~; gc a.txt', [seg('cd~', [w('cd~')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) a drive function', 'D:; gc a.txt', [seg('D:', [w('d:')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) a lower-case drive function', 'z:; gc a.txt', [seg('z:', [w('z:')]), gc('gc a.txt', 'a.txt')]],
  ['(㉗A) (W6) the cd.. function after a read', 'gc a.txt; cd..', [gc('gc a.txt', 'a.txt', 'terminator', ['a.txt']), seg('cd..', [w('cd..')])]],
  ['(㉗A) (W6) TESTS 4 a dot-sourced block that does not move', '. { gc a.txt }; gc b.txt', [gc('gc a.txt', 'a.txt', 'terminator', ['a.txt']), gc('gc b.txt', 'b.txt', 'terminator', ['b.txt'])]],
];

describe('stage 6: a relative path is emitted only where the location is known, with the real grammar', () => {
  let core: (command: string) => CommandReading;

  beforeAll(async () => {
    core = await readerOf('core');
  });

  it.each(LOCATION.map(([tag, command, segments, redirects]) => [tag, command, segments, redirects ?? NO_REDIRECTS] as const))('%s %j', (_tag, command, segments, redirects) => {
    expectWitnessed(core, command, segments, redirects);
  });
});
