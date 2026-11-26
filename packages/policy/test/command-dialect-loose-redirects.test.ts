import { describe, expect, it } from 'vitest';
import type { CommandSyntax } from '@momonga/policy';
import { looseRedirectsOf } from '../src/command-dialect.ts';

const POWERSHELL: readonly CommandSyntax[] = ['powershell-core', 'powershell-desktop'];

const POWERSHELL_ROWS: ReadonlyArray<readonly [command: string, targets: readonly string[]]> = [
  ['echo hi --% > C:\\Users\\me\\.ssh\\authorized_keys', ['C:\\Users\\me\\.ssh\\authorized_keys']],
  ['echo hi --% > "C:\\Users\\me\\.ssh\\authorized_keys"', ['C:\\Users\\me\\.ssh\\authorized_keys']],
  ["echo hi --% > 'C:\\Users\\me\\.ssh\\authorized_keys'", ['C:\\Users\\me\\.ssh\\authorized_keys']],
  ['echo hi --% > "C:\\a b\\x"', ['C:\\a b\\x']],
  ["echo hi --% > 'C:\\a b\\x'", ['C:\\a b\\x']],
  ['echo hi --% >> ~\\.ssh\\config', ['~\\.ssh\\config']],
  ["echo hi --% > 'it''s.txt'", ["it's.txt"]],
  ['echo hi --% 2> C:\\x\\err.txt', ['C:\\x\\err.txt']],
  ['echo hi --% *> C:\\x\\all.txt', ['C:\\x\\all.txt']],
];

const DECODED_ROWS: ReadonlyArray<readonly [command: string, targets: readonly string[]]> = [
  ['echo hi --% > "`.env"', ['.env']],
  ['echo hi --% > "a""b"', ['a"b']],
  ['echo hi --% > .e"n"v', ['.env']],
  ['echo hi --% > .e`nv', ['.e\nv']],
  ['echo hi --% > C:\\x\\.e"n"v', ['C:\\x\\.env']],
  ['echo hi --% > "a$b"', []],
];

const COMMA_ROWS: ReadonlyArray<readonly [command: string, targets: readonly string[]]> = [
  ['echo hi --% > C:\\Users\\me\\.ssh\\authorized_keys,x', []],
  ['echo hi --% > a,b', []],
  ['echo hi --% >a,b', []],
  ['echo hi --% > "a,b"', ['a,b']],
  ["echo hi --% > 'C:\\x\\a,b'", ['C:\\x\\a,b']],
];

const GLUED_AFTER_QUOTE_ROWS: ReadonlyArray<readonly [tag: string, command: string, targets: readonly string[]]> = [
  ['(S1)', "x > '.git/config'y", ['.git/config', '.git/configy']],
  ['(S1)', 'x > ".env"z', ['.env', '.envz']],
  ['(R3e ⑮B ㊱a) (S1)', "echo hi --% > 'a'b", ['a', 'ab']],
];

const TYPOGRAPHIC_QUOTE_ROWS: ReadonlyArray<readonly [command: string, targets: readonly string[]]> = [
  ['x > “.git/config”', ['.git/config']],
  ['x > ‘.env’', ['.env']],
  ['x > ‘it’’s’', ["it's"]],
];

const BASH_ROWS: ReadonlyArray<readonly [command: string, targets: readonly string[]]> = [
  ['echo hi > out.txt', ['out.txt']],
  ['a >> log; b &> all', ['log', 'all']],
  ['echo hi >| f', ['f']],
  ['echo > "q"', []],
  ['echo > "q r"', []],
];

describe('(R3e ⑮B ㊱a) the redirect targets of a command that cannot be read', () => {
  it.each(POWERSHELL.flatMap((syntax) => POWERSHELL_ROWS.map(([command, targets]) => [syntax, command, targets] as const)))(
    '(R3e ⑮B ㊱a) under %s %j are %j: a backslash is a path separator and quotes delimit the target',
    (syntax, command, targets) => {
      expect(looseRedirectsOf({ command, syntax }).targets).toEqual(targets);
    },
  );

  it.each(POWERSHELL.flatMap((syntax) => DECODED_ROWS.map(([command, targets]) => [syntax, command, targets] as const)))(
    '(R3e ⑮B ㊱a) under %s %j are %j: the target is the value the PowerShell decoder gives it',
    (syntax, command, targets) => {
      expect(looseRedirectsOf({ command, syntax }).targets).toEqual(targets);
    },
  );

  it.each(POWERSHELL.flatMap((syntax) => COMMA_ROWS.map(([command, targets]) => [syntax, command, targets] as const)))(
    '(R3e ⑮B ㊱a) a redirect target with an unquoted comma is an array, as the reader reads it: no target; under %s %j are %j',
    (syntax, command, targets) => {
      expect(looseRedirectsOf({ command, syntax }).targets).toEqual(targets);
    },
  );

  it.each(POWERSHELL.flatMap((syntax) => GLUED_AFTER_QUOTE_ROWS.map(([tag, command, targets]) => [tag, syntax, command, targets] as const)))(
    '%s under %s %j are candidates %j: PowerShell ends an argument that starts with a quote at its closing quote, so both the leading quoted part and the whole word are targets',
    (_tag, syntax, command, targets) => {
      expect(looseRedirectsOf({ command, syntax }).targets).toEqual(expect.arrayContaining([...targets]));
    },
  );

  it.each(POWERSHELL.flatMap((syntax) => TYPOGRAPHIC_QUOTE_ROWS.map(([command, targets]) => [syntax, command, targets] as const)))(
    '(S2) under %s %j are %j: PowerShell reads typographic quotes as quotes',
    (syntax, command, targets) => {
      expect(looseRedirectsOf({ command, syntax }).targets).toEqual(targets);
    },
  );

  it.each(BASH_ROWS)('(R3e ⑮B ㊱a) under bash %j stay %j', (command, targets) => {
    expect(looseRedirectsOf({ command }).targets).toEqual(targets);
  });
});
