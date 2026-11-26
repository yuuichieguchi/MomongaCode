import { beforeAll, describe, expect, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import type { PowerShellEdition } from '../../src/powershell/edition.ts';
import { readerOf } from './reading-view.ts';

const EDITIONS: readonly PowerShellEdition[] = ['core', 'desktop'];

const LONG_INPUT_TEST_TIMEOUT_MS = 60_000;

type Found = { readonly redirects: readonly string[]; readonly writes: readonly string[] };

const literalsOf = (targets: readonly unknown[]): string[] => targets.map((target) => (target as { literal: string }).literal);

const foundIn = (reading: CommandReading): Found => {
  expect(reading).toHaveProperty('analysis');
  const { analysis } = reading as Extract<CommandReading, { analysis: unknown }>;
  return { redirects: literalsOf(analysis.redirects), writes: analysis.segments.flatMap((segment) => literalsOf(segment.effects.writes)) };
};

const ROWS: ReadonlyArray<readonly [tag: string, command: string, found: Found]> = [
  ['(R3c ⑮B ㉗A) a moving statement binds its own redirect before it moves', 'cd . > protected.txt', { redirects: ['protected.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) a moving statement binds its own redirect before it moves', 'Set-Location sub > out.txt', { redirects: ['out.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) a script statement binds its own redirect before it runs', '.\\s.ps1 > out.txt', { redirects: ['out.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) an unreadable statement binds its own redirect before it runs', 'iex $x > out.txt', { redirects: ['out.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) an unreadable statement binds its own redirect before it runs', '& $cmd > out.txt', { redirects: ['out.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) the redirect of a script-block call is on the outer statement', '& { Set-Location sub } > out.txt', { redirects: ['out.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) an earlier move still drops a later redirect', 'cd sub; echo x > out.txt', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) the moving statement keeps its redirect, the later one is dropped', 'cd sub > a.txt; echo x > b.txt', { redirects: ['a.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) argument paths of a moving statement stay dropped', 'Set-Location sub | Set-Content out.txt x', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) inside a script block an earlier move still drops the redirect', '& { cd sub; echo x > out.txt }', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) each pipeline of an && chain is its own statement, bound after the earlier one ran', 'cd x && echo y > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) each pipeline of an || chain is its own statement, bound after the earlier one ran', 'cd x || echo y > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) every element of one pipeline is bound before the pipeline runs', 'cd x | echo y > f', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop body writing before its move is bound against the start; later passes are the documented relative-after-move limit', 'foreach ($i in 1,2) { echo a > .env; cd sub }', { redirects: ['.env'], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop body writing after its move drops the redirect', 'foreach ($i in 1,2) { cd sub; echo a > .env }', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a moving statement in a loop body binds its own redirect', 'while ($true) { cd sub > o.txt }', { redirects: ['o.txt'], writes: [] }],
  ['(R3c ⑮B ㉗A) an argument expression that moves runs before the redirect is bound', 'echo (cd x) > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an argument subexpression that moves runs before the redirect is bound', 'echo $(cd x) > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an argument array expression that moves runs before the redirect is bound', 'echo @(cd x) > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an argument expression after the redirect still runs before it is bound', 'echo a > f (cd x)', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an argument expression of an earlier pipeline element runs before every redirect of the pipeline', 'echo (cd x) | echo y > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an expression-first statement that moves is not traced, so its redirect is dropped', '(cd x) > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a move inside an argument expression still counts for later statements', 'echo (cd x); echo y > g', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a moving command binds its redirect before it runs', 'cd x > f', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a script block argument is not evaluated', 'echo { cd x } > f', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) an argument expression without a move keeps the redirect', 'echo (Get-Date) > f', { redirects: ['f'], writes: [] }],
  ['(10c ⑮B ㉗A) a script block is read as deferred, so a move anywhere drops its relative targets', '& { echo x > f; cd sub }', { redirects: [], writes: [] }],
  ['(10c ⑮B ㉗A) a script block is read as deferred, so a move anywhere drops its relative targets', 'Invoke-Command { echo x > f; cd sub }', { redirects: [], writes: [] }],
  ['(10c ⑮B ㉗A) a script block is read as deferred, so a move anywhere drops its relative targets', '% { echo x > f }; cd sub', { redirects: [], writes: [] }],
  ['(10c ⑮B ㉗A) a script block is read as deferred, so a move anywhere drops its relative targets', 'cd sub; % { echo x > f }', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an if body runs once and is read in order', 'if ($a) { echo x > f; cd sub }', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) an if body runs once and is read in order', 'if ($a) { cd sub; echo x > f }', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) an if body runs once and is read in order', 'if ($a) { cd sub }; echo x > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop is read as its first pass', 'while ($true) { echo x > f; cd sub }', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop is read as its first pass', 'do { echo x > f; cd sub } while ($a)', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop is read as its first pass', 'for ($i = 0; $i -lt 2; $i++) { echo x > f; cd sub }', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop is read as its first pass', 'foreach ($i in 1,2) { echo x > f }; cd sub', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a loop is read as its first pass', 'foreach ($i in 1,2) { cd sub }; echo x > f', { redirects: [], writes: [] }],
  ['(10c ⑮B ㉗A) argument paths of a statement that moves anywhere are dropped, also in a loop', 'foreach ($i in 1,2) { Set-Content f x; cd sub }', { redirects: [], writes: [] }],
  ['(10c ⑮B ㉗A) argument paths of a statement that moves anywhere are dropped, also in a loop', 'Set-Content f x; cd sub; Set-Content g y', { redirects: [], writes: ['f'] }],
  ['(10c ⑮B ㉗A) argument paths keep the statement-level rule, so an if body that moves drops them', 'if ($a) { Set-Content f x; cd sub }', { redirects: [], writes: [] }],
  ['(10c ⑮B ㉗A) a script block with no move anywhere keeps its relative targets', '& { echo x > f }', { redirects: ['f'], writes: [] }],
  ['(10c ⑮B ㉗A) a script block with no move anywhere keeps its relative targets', 'Invoke-Command { echo x > f }', { redirects: ['f'], writes: [] }],
  ['(10c ⑮B ㉗A) a script block with no move anywhere keeps its relative targets', '% { echo x > f }', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) every argument is evaluated before the redirect is bound', 'echo @{a = cd x} > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) every argument is evaluated before the redirect is bound', 'echo a > f @{a = cd x}', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) every argument is evaluated before the redirect is bound', '@{a = cd x} > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a script block invoked inside an argument runs before the redirect is bound', 'echo {cd x}.Invoke() > f', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a move inside an argument counts for later statements', 'echo @{a = cd x}; echo y > g', { redirects: [], writes: [] }],
  ['(R3c ⑮B ㉗A) a script block literal that is a whole argument runs only when the command runs', '% { cd x } > f', { redirects: ['f'], writes: [] }],
  ['(R3c ⑮B ㉗A) a script block literal that is a whole argument runs only when the command runs', 'Invoke-Command { cd x } > f', { redirects: ['f'], writes: [] }],
];

describe('(R3c ⑮B ㉗A) every redirection of a statement is bound against the location before that statement', () => {
  const readers = new Map<PowerShellEdition, (command: string) => CommandReading>();

  beforeAll(async () => {
    for (const edition of EDITIONS) readers.set(edition, await readerOf(edition));
  });

  it.each(EDITIONS.flatMap((edition) => ROWS.map(([tag, command, found]) => [tag, edition, command, found] as const)))('%s: under %s %j finds %j', (_tag, edition, command, found) => {
    const read = readers.get(edition) as (command: string) => CommandReading;
    expect(foundIn(read(command))).toEqual(found);
  });

  it.each(EDITIONS)(
    '(R3c ⑮B ㉗A) a command with 200000 location changes is read without throwing, within the long-input bound of 60 s: under %s the move drops the later relative target',
    (edition) => {
      const read = readers.get(edition) as (command: string) => CommandReading;
      expect(foundIn(read(`${'cd x;'.repeat(200000)} echo a > f`))).toEqual({ redirects: [], writes: [] });
    },
    LONG_INPUT_TEST_TIMEOUT_MS,
  );
});
