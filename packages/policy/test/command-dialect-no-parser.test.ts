import { testSecretLocations } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { EMPTY_PROTECTED_SET } from '@momonga/foundation';
import { commandSpecsFor, decide } from '@momonga/policy';
import type { Decision, PermissionSubject } from '@momonga/policy';
import { analyzeSource, readPathsOfSource, unanalysedPartOfSource } from '../src/command-dialect.ts';
import { BASH } from './decision-rows.ts';
import { TEST_SEARCH_PATH, fakeFs, fileRulesFor, isWritableFor, makeLayout, ruleIn } from './helpers.ts';

const POWERSHELL_TEXT = '  Get-ChildItem -Path src  ';

const TRIMMED = 'Get-ChildItem -Path src';

const powershellSubject = { kind: 'command', tool: 'Bash', command: POWERSHELL_TEXT, syntax: 'powershell-core' } as const satisfies PermissionSubject;

const decideFor = async (subject: PermissionSubject, deny: readonly string[]): Promise<Decision> => {
  const layout = makeLayout();
  const make = ruleIn(layout);
  const rules = deny.map((text) => make('deny', text));
  return decide({
    secretLocations: testSecretLocations(layout.home),
    tool: BASH,
    subject,
    mode: 'manual',
    rules,
    roots: [layout.project],
    home: layout.home,
    cwd: layout.project,
    fs: fakeFs(),
    searchPath: TEST_SEARCH_PATH,
    isWritable: isWritableFor([layout.project]),
    protectedSet: EMPTY_PROTECTED_SET,
    fileRules: await fileRulesFor(rules, [layout.project]),
  });
};

describe('a PowerShell source with no PowerShell parser installed', () => {
  it('has no analysis', () => {
    expect(analyzeSource({ command: POWERSHELL_TEXT, syntax: 'powershell-core' })).toBeNull();
    expect(analyzeSource({ command: POWERSHELL_TEXT, syntax: 'powershell-core' }, commandSpecsFor('darwin'))).toBeNull();
  });

  it('names the whole trimmed command as the part that could not be analysed', () => {
    expect(unanalysedPartOfSource({ command: POWERSHELL_TEXT, syntax: 'powershell-core' })).toBe(TRIMMED);
  });

  it('reads no paths', () => {
    expect(readPathsOfSource({ command: 'Get-Content README.md', syntax: 'powershell-core' }, commandSpecsFor('darwin'))).toEqual([]);
  });

  it('(⑫B) under a Bash deny rule with a specifier is a decision for a person, worded as for an unanalysable bash command', async () => {
    const decision = await decideFor(powershellSubject, ['Bash(x)']);

    expect(decision).toMatchObject({ kind: 'ask', humanOnly: true });
    expect(decision.reason).toBe(`a part of the command could not be analysed (${TRIMMED}), and a deny rule for Bash exists, so no rule and no mode decides it; a person decides`);
    expect(decision.rule).toBeUndefined();
  });

  it('(⑫B) under the same rule words the bash ask by the same template', async () => {
    const decision = await decideFor({ kind: 'command', tool: 'Bash', command: 'echo "unterminated' }, ['Bash(x)']);

    expect(decision).toMatchObject({ kind: 'ask', humanOnly: true });
    expect(decision.reason).toMatch(/^a part of the command could not be analysed \(.+\), and a deny rule for Bash exists, so no rule and no mode decides it; a person decides$/);
  });

  it('(⑫B) with no rules gets the ask an unanalysable bash command gets in the default mode', async () => {
    const powershell = await decideFor(powershellSubject, []);
    const bash = await decideFor({ kind: 'command', tool: 'Bash', command: 'echo "unterminated' }, []);

    expect(bash.kind).toBe('ask');
    expect({ kind: powershell.kind, source: powershell.source, reason: powershell.reason, humanOnly: powershell.humanOnly, rule: powershell.rule }).toEqual({
      kind: bash.kind,
      source: bash.source,
      reason: bash.reason,
      humanOnly: bash.humanOnly,
      rule: bash.rule,
    });
  });
});
