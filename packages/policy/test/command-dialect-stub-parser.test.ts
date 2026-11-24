import { testSecretLocations } from '@momonga/testkit';
import { beforeEach, describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET } from '@momonga/foundation';
import { commandSpecsFor, decide } from '@momonga/policy';
import type { Analysis, CommandReading, Decision, PermissionSubject, RuleEffect } from '@momonga/policy';
import { analyzeSource, installPowerShellParser, readPathsOfSource, unanalysedPartOfSource } from '../src/command-dialect.ts';
import { analyzeCommand } from '../src/shell.ts';
import { BASH } from './decision-rows.ts';
import { TEST_SEARCH_PATH, fakeFs, fileRulesFor, isWritableFor, makeLayout, ruleIn } from './helpers.ts';

const bashAnalysis = (text: string): Analysis => {
  const analysis = analyzeCommand(text);
  if (analysis === null) throw new Error(`the bash text ${text} has no analysis`);
  return analysis;
};

const PUSH_TEXT = 'git.exe push origin main';
const UNANALYSABLE_TEXT = 'python -c x';
const UNSUPPORTED_TEXT = 'Invoke-Expression $x';
const READ_TEXT = 'Get-Content README.md';

const TABLE: Readonly<Record<string, CommandReading>> = {
  [PUSH_TEXT]: { analysis: bashAnalysis('git push origin main') },
  [UNANALYSABLE_TEXT]: { analysis: bashAnalysis("python3 -c 'x'") },
  [UNSUPPORTED_TEXT]: { unsupported: 'some reason' },
  [READ_TEXT]: { analysis: bashAnalysis('cat README.md') },
};

let calls: unknown[][] = [];

const installTable = (table: Readonly<Record<string, CommandReading>>): void => {
  installPowerShellParser({
    read: (...args: unknown[]) => {
      calls.push(args);
      const reading = table[args[0] as string];
      if (reading === undefined) throw new Error(`the stub has no reading for ${String(args[0])}`);
      return reading;
    },
    commandName: (text) => text,
    ruleNames: (word) => [word],
  });
};

beforeEach(() => {
  calls = [];
  installTable(TABLE);
});

const powershell = (command: string): PermissionSubject => ({ kind: 'command', tool: 'Bash', command, syntax: 'powershell-core' });

const decideFor = async (subject: PermissionSubject, rules: ReadonlyArray<readonly [RuleEffect, string]>): Promise<Decision> => {
  const layout = makeLayout();
  const make = ruleIn(layout);
  const made = rules.map(([effect, text]) => make(effect, text));
  return decide({
    secretLocations: testSecretLocations(layout.home),
    tool: BASH,
    subject,
    mode: 'manual',
    rules: made,
    roots: [layout.project],
    home: layout.home,
    cwd: layout.project,
    fs: fakeFs(),
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([layout.project]),
    protectedSet: EMPTY_PROTECTED_SET,
    fileRules: await fileRulesFor(made, [layout.project]),
  });
};

describe('a PowerShell source is read by the installed PowerShell parser', () => {
  it('(⑥) returns the analysis of the parser, asking it once with the command text and the syntax', () => {
    expect(analyzeSource({ command: PUSH_TEXT, syntax: 'powershell-core' })).toBe((TABLE[PUSH_TEXT] as { analysis: Analysis }).analysis);
    expect(calls).toEqual([[PUSH_TEXT, 'powershell-core']]);
  });

  it('(⑥) asks the parser with the command text and the syntax even when specs are given', () => {
    expect(analyzeSource({ command: PUSH_TEXT, syntax: 'powershell-core' }, commandSpecsFor('linux'))).toBe((TABLE[PUSH_TEXT] as { analysis: Analysis }).analysis);
    expect(calls).toEqual([[PUSH_TEXT, 'powershell-core']]);
  });

  it('(㊱d) asks the parser with the desktop syntax when the source names the desktop edition', () => {
    expect(analyzeSource({ command: PUSH_TEXT, syntax: 'powershell-desktop' })).toBe((TABLE[PUSH_TEXT] as { analysis: Analysis }).analysis);
    expect(calls).toEqual([[PUSH_TEXT, 'powershell-desktop']]);
  });

  it('(⑥) reads the paths of the analysis of the parser', () => {
    expect(readPathsOfSource({ command: READ_TEXT, syntax: 'powershell-core' }, commandSpecsFor('darwin'))).toEqual(['README.md']);
  });

  it('(⑥) a Bash(git push:*) deny rule denies a PowerShell command whose analysis is git push, though its text differs', async () => {
    const decision = await decideFor(powershell(PUSH_TEXT), [['deny', 'Bash(git push:*)']]);

    expect(decision.kind).toBe('deny');
    expect(decision.rule?.text).toBe('Bash(git push:*)');
  });

  it('(⑥) a Bash(git push:*) ask rule asks by that rule for the same PowerShell command', async () => {
    const decision = await decideFor(powershell(PUSH_TEXT), [['ask', 'Bash(git push:*)']]);

    expect(decision.kind).toBe('ask');
    expect(decision.rule?.text).toBe('Bash(git push:*)');
  });

  it('(⑥) the same PowerShell text read as git status is not denied by the git push rule', async () => {
    installTable({ [PUSH_TEXT]: { analysis: bashAnalysis('git status') } });
    const decision = await decideFor(powershell(PUSH_TEXT), [['deny', 'Bash(git push:*)']]);

    expect(decision.kind).not.toBe('deny');
    expect(decision.rule?.text).not.toBe('Bash(git push:*)');
  });

  it('(⑫B) an unsupported reading names its reason as the part that could not be analysed', () => {
    expect(analyzeSource({ command: UNSUPPORTED_TEXT, syntax: 'powershell-core' })).toBeNull();
    expect(unanalysedPartOfSource({ command: UNSUPPORTED_TEXT, syntax: 'powershell-core' })).toBe('some reason');
  });

  it('(⑫B) an unsupported reading under a Bash deny rule is a decision for a person told that part', async () => {
    const decision = await decideFor(powershell(UNSUPPORTED_TEXT), [['deny', 'Bash(x)']]);

    expect(decision).toMatchObject({ kind: 'ask', humanOnly: true });
    expect(decision.reason).toBe('a part of the command could not be analysed (some reason), and a deny rule for Bash exists, so no rule and no mode decides it; a person decides');
  });

  it('(⑫B) an analysis with an unanalysable segment names that segment', () => {
    expect(unanalysedPartOfSource({ command: UNANALYSABLE_TEXT, syntax: 'powershell-core' })).toBe("python3 -c 'x'");
  });

  it('a second parser replaces the first and is the one asked afterwards', () => {
    const second: string[] = [];
    expect(() =>
      installPowerShellParser({
        read: (command) => {
          second.push(command);
          return { unsupported: 'second parser' };
        },
        commandName: (text) => text,
        ruleNames: (word) => [word],
      }),
    ).not.toThrow();
    expect(unanalysedPartOfSource({ command: PUSH_TEXT, syntax: 'powershell-core' })).toBe('second parser');
    expect(second).toEqual([PUSH_TEXT]);
    expect(calls).toEqual([]);
  });

  it('a bash source in the same process is still read by bash and never reaches the parser', () => {
    expect(analyzeSource({ command: 'git push origin main' })).toEqual(analyzeCommand('git push origin main'));
    expect(unanalysedPartOfSource({ command: "python3 -c 'x'" })).toBe("python3 -c 'x'");
    expect(calls).toEqual([]);
  });
});
