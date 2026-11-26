import { beforeEach, describe, expect, it } from 'vitest';
import type { CommandReading, CommandSyntax, RuleEffect } from '@momonga/policy';
import { commandCoveredByAllowRules, commandMatchStrength, matchesCommand } from '../src/command-match.ts';
import type { CommandSource } from '../src/command-dialect.ts';
import { installPowerShellParser, makeAnalysis, makeSegment, makeWord } from '../src/command-dialect.ts';
import { makeLayout, ruleIn } from './helpers.ts';

const ALIASES: Readonly<Record<string, string>> = { rm: 'remove-item', ls: 'get-childitem' };

const segmentOf = (text: string, words: readonly string[]) =>
  makeSegment({
    text,
    words: words.map((value) => makeWord({ value, literal: true, plain: true })),
    joint: 'terminator',
    unanalysable: false,
    nameIsStatic: true,
  });

const UNSUPPORTED: CommandReading = { unsupported: 'stub cannot read it' };

const READINGS: Readonly<Record<string, CommandReading>> = {
  'Remove-Item x': { analysis: makeAnalysis([segmentOf('Remove-Item x', ['remove-item', 'x'])]) },
  'Remove-Item xy': { analysis: makeAnalysis([segmentOf('Remove-Item xy', ['remove-item', 'xy'])]) },
  'Remove-Item x; LS': { analysis: makeAnalysis([segmentOf('Remove-Item x', ['remove-item', 'x']), segmentOf('LS', ['get-childitem'])]) },
  'LS; Remove-Item xy': { analysis: makeAnalysis([segmentOf('LS', ['get-childitem']), segmentOf('Remove-Item xy', ['remove-item', 'xy'])]) },
  'foo rm; Remove-Item x': { analysis: makeAnalysis([segmentOf('foo rm', ['foo', 'rm']), segmentOf('Remove-Item x', ['remove-item', 'x'])]) },
  'foo rm': { analysis: makeAnalysis([segmentOf('foo rm', ['foo', 'rm'])]) },
  'rm x; foo remove-item': { analysis: makeAnalysis([segmentOf('rm x', ['rm', 'x']), segmentOf('foo remove-item', ['foo', 'remove-item'])]) },
  'git PUSH': { analysis: makeAnalysis([segmentOf('git PUSH', ['git', 'PUSH'])]) },
};

type Call = readonly [string, string, CommandSyntax];

let calls: Call[] = [];

beforeEach(() => {
  calls = [];
  installPowerShellParser({
    read: (command, syntax) => {
      calls.push(['read', command, syntax]);
      return READINGS[command] ?? UNSUPPORTED;
    },
    commandName: (text, syntax) => {
      calls.push(['commandName', text, syntax]);
      const lower = text.toLowerCase();
      return ALIASES[lower] ?? lower;
    },
    ruleNames: (word, syntax) => {
      calls.push(['ruleNames', word, syntax]);
      const lower = word.toLowerCase();
      const target = ALIASES[lower];
      return target === undefined ? [lower] : [lower, target];
    },
  });
});

const core = (command: string): CommandSource => ({ command, syntax: 'powershell-core' });

const rule = (effect: RuleEffect, text: string) => ruleIn(makeLayout())(effect, text);

describe('prefix rules: the first rule word names the program and what the alias runs', () => {
  it.each(['deny', 'ask'] as const)('(⑭B) %s Bash(rm:*) matches "Remove-Item x" by position through the alias target of rm', (effect) => {
    expect(commandMatchStrength(rule(effect, 'Bash(rm:*)'), core('Remove-Item x'))).toBe('position');
  });

  it('(⑭B) allow Bash(rm:*) covers "Remove-Item x"', () => {
    const allow = rule('allow', 'Bash(rm:*)');
    expect(matchesCommand(allow, core('Remove-Item x'))).toBe(true);
    expect(commandCoveredByAllowRules([allow], core('Remove-Item x'))).toBe(allow);
  });

  it('(⑭B) allow Bash(rm:*) and Bash(ls:*) cover "Remove-Item x; LS" segment by segment', () => {
    const allowRm = rule('allow', 'Bash(rm:*)');
    const allowLs = rule('allow', 'Bash(ls:*)');
    expect(commandCoveredByAllowRules([allowRm, allowLs], core('Remove-Item x; LS'))).toBe(allowRm);
  });

  it('(㊱p) deny Bash(git push:*) does not match "git PUSH": only the first word is normalised', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(git push:*)'), core('git PUSH'))).toBeNull();
  });

  it('(⑭B) the strongest strength among the rule names wins: rm alone is incidental in "foo rm"; position comes from the last rule name in "foo rm; Remove-Item x" and from the first in "rm x; foo remove-item"', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm:*)'), core('foo rm'))).toBe('incidental');
    expect(commandMatchStrength(rule('deny', 'Bash(rm:*)'), core('foo rm; Remove-Item x'))).toBe('position');
    expect(commandMatchStrength(rule('deny', 'Bash(rm:*)'), core('rm x; foo remove-item'))).toBe('position');
  });
});

describe('exact rules compare text in name-canonical form', () => {
  it.each(['deny', 'ask'] as const)('(⑭B) %s Bash(rm x) matches the raw text "RM x" by position before analysis, though its reading is unsupported', (effect) => {
    expect(commandMatchStrength(rule(effect, 'Bash(rm x)'), core('RM x'))).toBe('position');
  });

  it('(⑭B) allow Bash(rm x) covers the raw text "RM x" whose reading is unsupported', () => {
    expect(matchesCommand(rule('allow', 'Bash(rm x)'), core('RM x'))).toBe(true);
  });

  it('(⑭B) deny Bash(rm x) matches the segment "Remove-Item x" of "Remove-Item x; LS" by position', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm x)'), core('Remove-Item x; LS'))).toBe('position');
  });

  it('(⑭B) allow Bash(rm x) and Bash(ls) cover "Remove-Item x; LS" segment by segment', () => {
    const allowRm = rule('allow', 'Bash(rm x)');
    const allowLs = rule('allow', 'Bash(ls)');
    expect(commandCoveredByAllowRules([allowRm, allowLs], core('Remove-Item x; LS'))).toBe(allowRm);
  });

  it('(㊱p) Bash(rm X) does not match "rm x": the rest of the text is untouched', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm X)'), core('rm x'))).toBe('unanalysable');
    expect(matchesCommand(rule('allow', 'Bash(rm X)'), core('rm x'))).toBe(false);
  });

  it('(⑭B) a text starting with & has its first token replaced like any other: deny Bash(&rm x) matches "&RM x"', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(&rm x)'), core('&RM x'))).toBe('position');
    expect(calls).toContainEqual(['commandName', '&RM', 'powershell-core']);
    expect(calls).toContainEqual(['ruleNames', '&rm', 'powershell-core']);
  });
});

describe('glob rules compare text in name-canonical form', () => {
  it.each(['deny', 'ask'] as const)('(⑭B) %s Bash(rm x*) matches the raw text "REMOVE-ITEM xy" by position before analysis, though its reading is unsupported', (effect) => {
    expect(commandMatchStrength(rule(effect, 'Bash(rm x*)'), core('REMOVE-ITEM xy'))).toBe('position');
  });

  it('(⑭B) allow Bash(rm x*) is not tried on the raw text, so the unsupported "REMOVE-ITEM xy" is not covered', () => {
    expect(matchesCommand(rule('allow', 'Bash(rm x*)'), core('REMOVE-ITEM xy'))).toBe(false);
  });

  it('(⑭B) deny Bash(rm x*) matches the second segment "Remove-Item xy" of "LS; Remove-Item xy" by position', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm x*)'), core('LS; Remove-Item xy'))).toBe('position');
  });

  it('(⑭B) allow Bash(rm x*) covers "Remove-Item xy" through its segment text', () => {
    expect(matchesCommand(rule('allow', 'Bash(rm x*)'), core('Remove-Item xy'))).toBe(true);
  });

  it('(㊱p) deny Bash(rm X*) does not match "LS; Remove-Item xy": the rest of the text is untouched', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm X*)'), core('LS; Remove-Item xy'))).toBeNull();
  });
});

describe('glob rules whose first token holds *', () => {
  it.each(['deny', 'ask'] as const)('(⑭B) %s Bash(rm*) matches the raw text "RM x" by position through the command text with its first token lower-cased', (effect) => {
    expect(commandMatchStrength(rule(effect, 'Bash(rm*)'), core('RM x'))).toBe('position');
  });

  it('(⑭B) deny Bash(get-*) matches the raw text "LS x" through its name-canonical form get-childitem x', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(get-*)'), core('LS x'))).toBe('position');
  });

  it('(⑭B) deny Bash(LS*) is lower-cased and matches the raw text "Ls x"', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(LS*)'), core('Ls x'))).toBe('position');
  });

  it('(⑭B) deny Bash(rm*) does not look rm* up as an alias, so "Remove-Item q" is not matched by position', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm*)'), core('Remove-Item q'))).toBe('unanalysable');
    expect(calls.filter(([kind, word]) => kind === 'ruleNames' && word.includes('*'))).toEqual([]);
  });

  it('(⑭B) allow Bash(REMOVE-*) covers "Remove-Item x" through its segment text', () => {
    expect(matchesCommand(rule('allow', 'Bash(REMOVE-*)'), core('Remove-Item x'))).toBe(true);
  });
});

describe('the syntax travels to the dialect', () => {
  it.each(['powershell-core', 'powershell-desktop'] as const)('(㊱d) read, commandName and ruleNames are each asked with %s', (syntax) => {
    const source: CommandSource = { command: 'Remove-Item x; LS', syntax };
    commandMatchStrength(rule('deny', 'Bash(rm x)'), source);
    commandMatchStrength(rule('deny', 'Bash(rm:*)'), source);
    expect([...new Set(calls.map(([kind]) => kind))].sort()).toEqual(['commandName', 'read', 'ruleNames']);
    expect(calls.filter(([, , called]) => called !== syntax)).toEqual([]);
  });

  it('(⑥) a bash source never asks the dialect and matches as before', () => {
    expect(commandMatchStrength(rule('deny', 'Bash(rm:*)'), { command: 'Remove-Item x' })).toBeNull();
    expect(commandMatchStrength(rule('deny', 'Bash(rm x)'), { command: 'RM x' })).toBeNull();
    expect(commandMatchStrength(rule('deny', 'Bash(rm*)'), { command: 'RM x' })).toBeNull();
    expect(commandMatchStrength(rule('deny', 'Bash(rm:*)'), { command: 'rm x' })).toBe('position');
    expect(matchesCommand(rule('allow', 'Bash(rm x*)'), { command: 'rm xy' })).toBe(true);
    expect(calls).toEqual([]);
  });
});
