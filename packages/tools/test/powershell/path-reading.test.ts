import { beforeAll, describe, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import { expectPaths, expectUnsupported, n, paths, readerOf, seg, w, wordless } from './reading-view.ts';
import { expectWitnessed } from './witness.ts';
import type { ExpectedWord, PathSegment } from './reading-view.ts';

type ClassRow = readonly [tag: string, form: string, emitted: string | null, outFileEmitted: string | null];

const CLASSES: readonly ClassRow[] = [
  ['(⑮B) (W5 absolute)', 'C:\\x\\a.txt', 'C:\\x\\a.txt', 'C:\\x\\a.txt'],
  ['(⑮B) (W5 absolute)', 'C:/x/a.txt', 'C:/x/a.txt', 'C:/x/a.txt'],
  ['(⑮B) (W5 unc)', '\\\\srv\\s\\f', '\\\\srv\\s\\f', '\\\\srv\\s\\f'],
  ['(R-L2 ⑮B) (W5 unc)', '\\\\server\\share\\x', '\\\\server\\share\\x', '\\\\server\\share\\x'],
  ['(R-L2 ⑮B) (W5 unc)', '//server/share/x', '\\\\server/share/x', '\\\\server/share/x'],
  ['(⑮B) (W5 homeBackslash)', '~', '~', '~'],
  ['(⑮B) (W5 homeBackslash)', '~\\x', '~/x', '~/x'],
  ['(⑮B) (W5 homeSlash)', '~/x', '~/x', '~/x'],
  ['(⑮B) (W5 tildeOther)', '~user', null, null],
  ['(⑮B) (W5 tildeOther)', '~x', null, null],
  ['(⑮B) (㉗A) (W5 relative)', 'a.txt', 'a.txt', 'a.txt'],
  ['(⑮B) (㉗A) (W5 relative)', '.\\a', '.\\a', '.\\a'],
  ['(⑮B) (㉗A) (W5 relative)', '..\\a', '..\\a', '..\\a'],
  ['(⑮B) (㉗A) (W5 relative)', 'sub\\a', 'sub\\a', 'sub\\a'],
  ['(⑮B) (W5 rootRelative)', '\\x', null, null],
  ['(⑮B) (W5 rootRelative)', '/x', null, null],
  ['(⑮B) (W5 driveRelative)', 'C:x', null, null],
  ['(⑮B) (W5 driveRelative)', 'C:', null, null],
  ['(⑮B) (W5 provider)', 'Env:X', null, null],
  ['(⑮B) (W5 provider)', 'HKCU:\\x', null, null],
  ['(⑮B) (W5 provider)', 'FileSystem::C:\\x', null, null],
  ['(⑮B) (W5 provider)', 'a.txt:s', null, null],
  ['(⑮B) (W5 device)', 'NUL', null, null],
  ['(⑮B) (W5 device)', 'nul.txt', null, null],
  ['(⑮B) (W5 device)', 'NUL.tar.gz', null, null],
  ['(⑮B) (W5 device)', 'COM¹', null, null],
  ['(⑮B) (W5 device)', 'LPT3', null, null],
  ['(⑮B) (W5 device)', 'sub\\con', null, null],
  ['(⑮B) (W5 device)', '\\\\?\\C:\\x', null, null],
  ['(⑮B) (W5 device)', '\\\\.\\CON', null, null],
  ['(R-L2 ⑮B) (W5 device)', '\\\\.\\PhysicalDrive0', null, null],
  ['(R-L2 ⑮B) (W5 device)', '//./PhysicalDrive0', null, null],
  ['(R-L2 ⑮B) (W5 device)', '\\/.\\PhysicalDrive0', null, null],
  ['(R-L2 ⑮B) (W5 device)', '//.\\PhysicalDrive0', null, null],
  ['(R-L2 ⑮B) (W5 device)', '\\\\./PhysicalDrive0', null, null],
  ['(R-L2 ⑮B) (W5 device)', '\\\\./pipe/x', null, null],
  ['(R-L2 ⑮B) (W5 device)', '//?/C:/x', null, null],
  ['(R-L2 ⑮B) (W5 device)', '\\\\?/C:/x', null, null],
  ['(⑮B) (W5 wildcard)', 'a*.txt', null, 'a*.txt'],
  ['(⑮B) (W5 wildcard)', 'a?.txt', null, 'a?.txt'],
];

const found = (emitted: string | null): string[] => (emitted === null ? [] : [emitted]);

type Binding = readonly [tag: string, command: string, words: readonly ExpectedWord[], reads: readonly string[], writes: readonly string[]];

const BINDINGS: readonly Binding[] = [
  ['(⑮B) (㉗A) (㊱p) named', 'Get-Content -Path a.txt', [w('get-content'), w('-Path'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) (㊱p) colon', 'Get-Content -Path:a.txt', [w('get-content'), w('-Path:a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) (㊱p) letter case', 'Get-Content -path a.txt', [w('get-content'), w('-path'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) (㊱p) alias', 'Get-Content -PSPath a.txt', [w('get-content'), w('-PSPath'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) Position 0', 'Set-Content a.txt -Value x', [w('set-content'), w('a.txt'), w('-Value'), w('x')], [], ['a.txt']],
  ['(⑮B) (㉗A) Position 0 after a named Position 1', 'Set-Content -Value x a.txt', [w('set-content'), w('-Value'), w('x'), w('a.txt')], [], ['a.txt']],
  ['(⑮B) (㉗A) Positions 0 and 1', 'Set-Content a.txt x', [w('set-content'), w('a.txt'), w('x')], [], ['a.txt']],
  ['(⑮B) (㉗A) Positions 0 and 1', 'Add-Content a.txt x', [w('add-content'), w('a.txt'), w('x')], [], ['a.txt']],
  ['(⑮B) (㉗A) Position 1', 'Select-String foo a.txt', [w('select-string'), w('foo'), w('a.txt')], ['a.txt'], []],
  ['(R3b ⑮B) (㉗A) Position 0 named, the next positional is Path', 'Select-String -Pattern foo a.txt', [w('select-string'), w('-Pattern'), w('foo'), w('a.txt')], ['a.txt'], []],
  ['(R3b ⑮B) (㉗A) Position 0 named after the positional', 'Select-String a.txt -Pattern foo', [w('select-string'), w('a.txt'), w('-Pattern'), w('foo')], ['a.txt'], []],
  ['(R3b ⑮B) (㉗A) Position 0 named by colon', 'Select-String -Pattern:foo a.txt', [w('select-string'), w('-Pattern:foo'), w('a.txt')], ['a.txt'], []],
  ['(R3b ⑮B) (㉗A) Position 0 named, two positionals left', 'Set-Content -Path a.txt x', [w('set-content'), w('-Path'), w('a.txt'), w('x')], [], ['a.txt']],
  ['(R3b ⑮B) (㉗A) Position 1 named before Position 0', 'Add-Content -Value x a.txt', [w('add-content'), w('-Value'), w('x'), w('a.txt')], [], ['a.txt']],
  ['(⑮B) (㉗A) named', 'Select-String -Path a.txt foo', [w('select-string'), w('-Path'), w('a.txt'), w('foo')], ['a.txt'], []],
  ['(⑮B) (㉗A) value parameter of Position 1', 'Out-File -Encoding utf8 a.txt', [w('out-file'), w('-Encoding'), w('utf8'), w('a.txt')], [], ['a.txt']],
  ['(⑮B) (㉗A) switch', 'Out-File -Append a.txt', [w('out-file'), w('-Append'), w('a.txt')], [], ['a.txt']],
  ['(⑮B) (㉗A) value parameter', 'Get-Content -Tail 5 a.txt', [w('get-content'), w('-Tail'), w('5'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) common parameter', 'Get-Content a.txt -ErrorAction Stop', [w('get-content'), w('a.txt'), w('-ErrorAction'), w('Stop')], ['a.txt'], []],
  ['(⑮B) (㉗A) common parameter alias', 'Get-Content -ea Stop a.txt', [w('get-content'), w('-ea'), w('Stop'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) common switch', 'Get-Content -Verbose a.txt', [w('get-content'), w('-Verbose'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) WhatIf', 'Set-Content -WhatIf a.txt x', [w('set-content'), w('-WhatIf'), w('a.txt'), w('x')], [], ['a.txt']],
  ['(⑮B) (㉗A) (㊱p) unknown parameter', 'Get-Content -Foo b.txt a.txt', [w('get-content'), w('-Foo'), w('b.txt'), w('a.txt')], [], []],
  ['(⑮B) (㉗A) (㊱p) unknown parameter, named kept', 'Get-Content -Foo -Path a.txt', [w('get-content'), w('-Foo'), w('-Path'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) (㊱p) abbreviation', 'Get-Content -Pa a.txt', [w('get-content'), w('-Pa'), w('a.txt')], [], []],
  ['(⑮B) (㉗A) (㊱p) abbreviation, named kept', 'Get-Content -Pa x -LiteralPath a.txt', [w('get-content'), w('-Pa'), w('x'), w('-LiteralPath'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) (㉗A) end of parameters', 'Get-Content -- -Path', [w('get-content'), w('--'), w('-Path')], ['-Path'], []],
  ['(⑮B) (W4) end of parameters, quoted', "Get-Content -- '-x.txt'", [w('get-content'), w('--'), w('-x.txt')], ['-x.txt'], []],
  ['(⑮B) (P10) array', 'Get-Content a,b', [w('get-content'), w('a'), w('b')], ['a', 'b'], []],
  ['(⑮B) (P10) array', 'Get-Content a, b', [w('get-content'), w('a'), w('b')], ['a', 'b'], []],
  ['(⑮B) (P10) array', 'Get-Content a ,b', [w('get-content'), w('a'), w(',b')], ['a', 'b'], []],
  ['(⑮B) (P10) (W4) quoted element starting with a comma', "Get-Content a, ',b'", [w('get-content'), w('a'), w(',b')], ['a', ',b'], []],
  ['(⑮B) (P10) (W4) quoted element starting with a comma', 'Get-Content a, ",b"', [w('get-content'), w('a'), w(',b')], ['a', ',b'], []],
  ['(⑮B) (P10) (W4) quoted element starting with a comma, named', "Get-Content -Path a, ',b'", [w('get-content'), w('-Path'), w('a'), w(',b')], ['a', ',b'], []],
  ['(⑮B) (P10) (W4) quoted element starting with a comma, colon', "Get-Content -Path:a, ',b'", [w('get-content'), w('-Path:a'), w(',b')], ['a', ',b'], []],
  ['(⑮B) (P10) array with a non-literal element', 'Get-Content a,$x', [w('get-content'), w('a'), n('$x')], ['a'], []],
  ['(⑮B) (P10) array named', 'Set-Content -Path a,b x', [w('set-content'), w('-Path'), w('a'), w('b'), w('x')], [], ['a', 'b']],
  ['(⑮B) non-literal', 'Get-Content $x', [w('get-content'), n('$x')], [], []],
  ['(⑮B) empty', "Get-Content ''", [w('get-content'), w('')], [], []],
  ['(⑮B) empty', "Select-String foo ''", [w('select-string'), w('foo'), w('')], [], []],
  ['(⑮B) empty', "Set-Content '' x", [w('set-content'), w(''), w('x')], [], []],
  ['(⑮B) empty', "Add-Content '' x", [w('add-content'), w(''), w('x')], [], []],
  ['(⑮B) empty', "Out-File ''", [w('out-file'), w('')], [], []],
  ['(⑮B) empty', "Tee-Object ''", [w('tee-object'), w('')], [], []],
  ['(⑮B) (W5 wildcard)', 'Get-Content -Path a[1].txt', [w('get-content'), w('-Path'), w('a[1].txt')], [], []],
  ['(⑮B) (W5 literalWithWildcardChars)', 'Get-Content -LiteralPath a[1].txt', [w('get-content'), w('-LiteralPath'), w('a[1].txt')], ['a[1].txt'], []],
  ['(⑮B) (W5 literalWithWildcardChars)', 'Out-File a[1].txt', [w('out-file'), w('a[1].txt')], [], ['a[1].txt']],
  ['(⑮B) (W5 wildcard)', 'Tee-Object a[1].txt', [w('tee-object'), w('a[1].txt')], [], []],
  ['(⑮B) (W5 wildcard)', 'Tee-Object -FilePath a*.txt', [w('tee-object'), w('-FilePath'), w('a*.txt')], [], []],
  ['(⑮B) (W5 wildcard)', "Get-Content -Path 'a`b.txt'", [w('get-content'), w('-Path'), w('a`b.txt')], [], []],
  ['(⑮B) (W5 literalWithWildcardChars)', "Get-Content -LiteralPath 'a`b.txt'", [w('get-content'), w('-LiteralPath'), w('a`b.txt')], ['a`b.txt'], []],
  ['(⑮B) (W5 literalWithWildcardChars)', 'Out-File -LiteralPath a*.txt', [w('out-file'), w('-LiteralPath'), w('a*.txt')], [], ['a*.txt']],
  ['(⑮B) Tee-Object -Variable', 'Tee-Object -Variable v', [w('tee-object'), w('-Variable'), w('v')], [], []],
  ['(⑮B) Tee-Object', 'Tee-Object a.txt', [w('tee-object'), w('a.txt')], [], ['a.txt']],
  ['(⑮B) Add-Content named', 'Add-Content -LiteralPath a.txt -Value x', [w('add-content'), w('-LiteralPath'), w('a.txt'), w('-Value'), w('x')], [], ['a.txt']],
  ['(⑮B) (㉗A) (W4) Set-Content -LiteralPath and a Value', 'Set-Content -LiteralPath a.txt x', [w('set-content'), w('-LiteralPath'), w('a.txt'), w('x')], [], ['a.txt']],
  ['(⑮B) (㉗A) (W4 (3)) no parameter set takes a positional path beside -LiteralPath', 'Get-Content -LiteralPath a b', [w('get-content'), w('-LiteralPath'), w('a'), w('b')], ['a'], []],
  ['(⑮B) (㉗A) (W4 (3)) Out-File -LiteralPath and a positional Encoding', 'Out-File -LiteralPath a utf8', [w('out-file'), w('-LiteralPath'), w('a'), w('utf8')], [], ['a']],
  ['(⑮B) (㉗A) (W4) a switch of some parameter sets', 'Select-String -Quiet foo a.txt', [w('select-string'), w('-Quiet'), w('foo'), w('a.txt')], ['a.txt'], []],
  ['(⑮B) a command that is none of the six', 'Remove-Item a.txt', [w('remove-item'), w('a.txt')], [], []],
  ['(10c ⑮B) the paths of other commands are not read', 'Copy-Item a .git/config', [w('copy-item'), w('a'), w('.git/config')], [], []],
  ['(10c ⑮B) the paths of other commands are not read', 'Move-Item a .git/config', [w('move-item'), w('a'), w('.git/config')], [], []],
  ['(10c ⑮B) the paths of other commands are not read', 'Remove-Item .git/config', [w('remove-item'), w('.git/config')], [], []],
  ['(10c ⑮B) the paths of other commands are not read', 'New-Item .git/config', [w('new-item'), w('.git/config')], [], []],
];

type EditionBinding = readonly [tag: string, command: string, words: readonly ExpectedWord[], core: { reads?: string[]; writes?: string[] }, desktop: { reads?: string[]; writes?: string[] }];

const EDITION_BINDINGS: readonly EditionBinding[] = [
  ['(⑮B) (㊱p) -LP is 7.5 only', 'Get-Content -LP a.txt', [w('get-content'), w('-LP'), w('a.txt')], { reads: ['a.txt'] }, {}],
  ['(⑮B) (㊱p) Out-File -Path is 7.5 only', 'Out-File -Path a.txt', [w('out-file'), w('-Path'), w('a.txt')], { writes: ['a.txt'] }, {}],
  ['(⑮B) (㊱p) Tee-Object -Encoding is 7.5 only', 'Tee-Object -Encoding utf8 a.txt', [w('tee-object'), w('-Encoding'), w('utf8'), w('a.txt')], { writes: ['a.txt'] }, {}],
  ['(⑮B) (㊱p) -UseTransaction is 5.1 only', 'Get-Content -UseTransaction a.txt', [w('get-content'), w('-UseTransaction'), w('a.txt')], {}, { reads: ['a.txt'] }],
];

describe('stage 6: the PowerShell reader reads the file paths of six cmdlets and of redirections, with the real grammar', () => {
  let core: (command: string) => CommandReading;
  let desktop: (command: string) => CommandReading;

  beforeAll(async () => {
    core = await readerOf('core');
    desktop = await readerOf('desktop');
  });

  it.each(CLASSES)('%s "Get-Content %s" reads exactly %j', (_tag, form, emitted) => {
    const command = `Get-Content ${form}`;
    expectWitnessed(core, command, [paths(seg(command, [w('get-content'), w(form)]), { reads: found(emitted) })]);
  });

  it.each(CLASSES)('%s "Select-String foo %s" reads exactly %j', (_tag, form, emitted) => {
    const command = `Select-String foo ${form}`;
    expectWitnessed(core, command, [paths(seg(command, [w('select-string'), w('foo'), w(form)]), { reads: found(emitted) })]);
  });

  it.each(CLASSES)('%s "Set-Content %s x" writes exactly %j', (_tag, form, emitted) => {
    const command = `Set-Content ${form} x`;
    expectWitnessed(core, command, [paths(seg(command, [w('set-content'), w(form), w('x')]), { writes: found(emitted) })]);
  });

  it.each(CLASSES)('%s "Add-Content %s x" writes exactly %j', (_tag, form, emitted) => {
    const command = `Add-Content ${form} x`;
    expectWitnessed(core, command, [paths(seg(command, [w('add-content'), w(form), w('x')]), { writes: found(emitted) })]);
  });

  it.each(CLASSES)('%s "Out-File %s" writes exactly %j', (_tag, form, _emitted, outFileEmitted) => {
    const command = `Out-File ${form}`;
    expectWitnessed(core, command, [paths(seg(command, [w('out-file'), w(form)]), { writes: found(outFileEmitted) })]);
  });

  it.each(CLASSES)('%s "Tee-Object %s" writes exactly %j', (_tag, form, emitted) => {
    const command = `Tee-Object ${form}`;
    expectWitnessed(core, command, [paths(seg(command, [w('tee-object'), w(form)]), { writes: found(emitted) })]);
  });

  it.each(CLASSES)('%s "a > %s" redirects exactly %j', (_tag, form, emitted) => {
    const command = `a > ${form}`;
    expectWitnessed(core, command, [seg(command, [w('a')])], emitted === null ? [] : [[emitted, 0]]);
  });

  it.each(BINDINGS)('%s under powershell-core %j', (_tag, command, words, reads, writes) => {
    expectWitnessed(core, command, [paths(seg(command, words), { reads, writes })]);
  });

  it.each(BINDINGS)('%s under powershell-desktop %j', (_tag, command, words, reads, writes) => {
    expectWitnessed(desktop, command, [paths(seg(command, words), { reads, writes })]);
  });

  it.each(EDITION_BINDINGS)('%s: %j under each edition', (_tag, command, words, coreFound, desktopFound) => {
    expectWitnessed(core, command, [paths(seg(command, words), coreFound)]);
    expectWitnessed(desktop, command, [paths(seg(command, words), desktopFound)]);
  });

  it('(⑮B) (㊱d) "sc a.txt x" writes a.txt under powershell-desktop, where sc is Set-Content, and nothing under powershell-core', () => {
    expectWitnessed(desktop, 'sc a.txt x', [paths(seg('sc a.txt x', [w('set-content'), w('a.txt'), w('x')]), { writes: ['a.txt'] })]);
    expectWitnessed(core, 'sc a.txt x', [seg('sc a.txt x', [w('sc'), w('a.txt'), w('x')])]);
  });

  it('(⑮B) (W5) the home forms of Get-Content are the policy home form', () => {
    expectWitnessed(core, 'Get-Content ~\\.env', [paths(seg('Get-Content ~\\.env', [w('get-content'), w('~\\.env')]), { reads: ['~/.env'] })]);
  });
});

type RedirectRow = readonly [tag: string, command: string, segments: readonly PathSegment[], redirects: ReadonlyArray<readonly [string, number]>];

const REDIRECTS: readonly RedirectRow[] = [
  ['(⑮B)', 'a > out.txt', [seg('a > out.txt', [w('a')])], [['out.txt', 0]]],
  ['(⑮B)', 'a >> log.txt', [seg('a >> log.txt', [w('a')])], [['log.txt', 0]]],
  ['(⑮B)', 'a >out.txt', [seg('a >out.txt', [w('a')])], [['out.txt', 0]]],
  ['(⑮B)', 'a 2>out.txt', [seg('a 2>out.txt', [w('a')])], [['out.txt', 0]]],
  ['(⑮B)', 'a 3>> f.txt', [seg('a 3>> f.txt', [w('a')])], [['f.txt', 0]]],
  ['(⑮B)', 'a *>> f.txt', [seg('a *>> f.txt', [w('a')])], [['f.txt', 0]]],
  ['(⑮B)', 'a 2>&1', [seg('a 2>&1', [w('a')])], []],
  ['(⑮B)', 'a 2> $null', [seg('a 2> $null', [w('a')])], []],
  ['(⑮B)', 'a > "$x.txt"', [seg('a > "$x.txt"', [w('a')])], []],
  ['(⑮B)', "a > ''", [seg("a > ''", [w('a')])], []],
  ['(⑮B)', 'b; a > out.txt', [seg('b', [w('b')]), seg('a > out.txt', [w('a')])], [['out.txt', 1]]],
  ['(⑮B)', 'Get-Content a > out.txt', [paths(seg('Get-Content a > out.txt', [w('get-content'), w('a')]), { reads: ['a'] })], [['out.txt', 0]]],
  ['(⑮B) (P11) (G17)', "'x' > out.txt", [wordless("'x' > out.txt")], [['out.txt', 0]]],
  ['(⑮B) (P11) (G17)', '$x >> g.txt', [wordless('$x >> g.txt')], [['g.txt', 0]]],
  ['(⑮B) (P11) (G17)', "b; 'x' > f.txt", [seg('b', [w('b')]), wordless("'x' > f.txt")], [['f.txt', 1]]],
  ['(⑮B) (P11) (G17)', "'x' > a*.txt", [wordless("'x' > a*.txt")], []],
  ['(㊱b)', "'x'", [], []],
  ['(⑮B) (P11) (G17) (W2)', "& { 'x' } > .env", [wordless("& { 'x' } > .env")], [['.env', 0]]],
  ['(⑮B) (P11) (G17) (W2)', ". { 'x' } > .env", [wordless(". { 'x' } > .env")], [['.env', 0]]],
  ['(⑮B) (P11) (G17) (W2)', "'a' <# c #> > f", [wordless("'a' <# c #> > f")], [['f', 0]]],
  ['(⑮B) (P11) (G17) (W2)', "<# c #> 'a' > f", [wordless("'a' > f")], [['f', 0]]],
  ['(⑮B) (P11) (G17) (W2)', "& { 'x' } <# c #> > f", [wordless("& { 'x' } <# c #> > f")], [['f', 0]]],
  ['(⑮B) (W3)', "a >'out.txt'", [seg("a >'out.txt'", [w('a')])], [['out.txt', 0]]],
  ['(⑮B) (W3)', 'a 2>".env"', [seg('a 2>".env"', [w('a')])], [['.env', 0]]],
  ['(⑮B) (W3)', "a *>>'it''s.txt'", [seg("a *>>'it''s.txt'", [w('a')])], [["it's.txt", 0]]],
  ['(⑮B) (W3)', 'a >"$x"', [seg('a >"$x"', [w('a')])], []],
  ['(R3a ⑫B ⑮B) (W3)', 'a >"a`tb"', [seg('a >"a`tb"', [w('a')])], [['a\tb', 0]]],
  ['(⑮B) (W3) (P10)', 'a >x,y', [seg('a >x,y', [w('a')])], []],
  ['(⑮B) (W3) (P10)', 'a > x,y', [seg('a > x,y', [w('a')])], []],
  ['(⑮B) (W3) (P10)', 'Get-Content a.txt >C:\\o,C:\\secret', [paths(seg('Get-Content a.txt >C:\\o,C:\\secret', [w('get-content'), w('a.txt')]), { reads: ['a.txt'] })], []],
  ['(⑮B) (W3) (P10)', 'Get-Content a.txt > C:\\o,C:\\secret', [paths(seg('Get-Content a.txt > C:\\o,C:\\secret', [w('get-content'), w('a.txt')]), { reads: ['a.txt'] })], []],
  ['(⑮B) (W3) (P10)', 'Set-Content a.txt >o,b x', [paths(seg('Set-Content a.txt >o,b x', [w('set-content'), w('a.txt'), w('x')]), { writes: ['a.txt'] })], []],
];

const UNSUPPORTED_REDIRECTS: ReadonlyArray<readonly [tag: string, command: string]> = [
  ['(⑮B) (W3)', 'a 2>C:\\f>C:\\g'],
  ['(⑮B) (W3)', 'a >C:\\f2>C:\\g'],
  ['(⑮B) (W3)', 'a 2>C:\\f>>C:\\g'],
  ['(⑮B) (W3)', 'Out-File C:\\o 2>C:\\f>C:\\g'],
  ['(⑮B) (W3)', 'a 2>C:\\f<C:\\g'],
  ['(⑮B) (W3)', 'a >C:\\f<C:\\g'],
  ['(⑫B) (W4)', 'Get-Content -- -x.txt'],
  ['(⑫B) (W4)', 'Get-Content -x.txt'],
];

const QUOTED_THEN_GLUED_REDIRECTS: readonly string[] = ["a >'a'b", 'a >"a"b'];

describe('stage 6: redirection targets, with the real grammar', () => {
  let core: (command: string) => CommandReading;

  beforeAll(async () => {
    core = await readerOf('core');
  });

  it.each(REDIRECTS)('%s %j', (_tag, command, segments, redirects) => {
    expectWitnessed(core, command, segments, redirects);
  });

  it.each(UNSUPPORTED_REDIRECTS)('%s %j: a compact redirect whose target holds > or < makes the whole statement unsupported', (_tag, command) => {
    expectUnsupported(core(command), command);
  });

  it.each(QUOTED_THEN_GLUED_REDIRECTS)('(⑫B unsupported) %j: a redirect target that starts with a quoted string and continues without whitespace makes the whole statement unsupported', (command) => {
    expectUnsupported(core(command), command);
  });
});
