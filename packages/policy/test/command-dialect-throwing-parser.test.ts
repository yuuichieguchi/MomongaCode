import { describe, expect, it } from 'vitest';
import { testProbes } from '@momonga/testkit';
import { commandCoveredByAllowRules, commandMatchStrength, matchesCommand } from '../src/command-match.ts';
import { installPowerShellParser } from '../src/command-dialect.ts';
import { prepareGlobs } from '../src/glob-preparation.ts';
import { supersededVerdictOf } from '../src/superseded.ts';
import { suggestAllowRule } from '../src/suggest-allow-rule.ts';
import { ALL_ROWS, BASH, cellAt, columnModes, kindIn } from './decision-rows.ts';
import { makeLayout, ruleIn } from './helpers.ts';

const parserCalls: string[] = [];

installPowerShellParser({
  read: (command) => {
    parserCalls.push(command);
    throw new Error(`the PowerShell parser was asked about ${command}`);
  },
  commandName: (text) => {
    parserCalls.push(text);
    throw new Error(`the PowerShell command name was asked about ${text}`);
  },
  ruleNames: (word) => {
    parserCalls.push(word);
    throw new Error(`the PowerShell rule names were asked about ${word}`);
  },
});

describe('a bash subject never reaches the installed PowerShell parser', () => {
  it.each(ALL_ROWS.map((row) => [row.id, row] as const))('row %s decides as its table says', async (_id, row) => {
    for (const mode of columnModes(row)) expect(await kindIn(row, mode), mode).toBe(cellAt(row, mode));
    expect(parserCalls).toEqual([]);
  });

  it('matches, covers and finds superseded forms of a bash source without the parser', () => {
    const layout = makeLayout();
    const make = ruleIn(layout);
    const deny = make('deny', 'Bash(rm:*)');
    const allow = make('allow', 'Bash(ls:*)');
    const source = { command: 'ls src && rm x' };
    expect(commandMatchStrength(deny, source)).toBe('position');
    expect(matchesCommand(allow, { command: 'ls src' })).toBe(true);
    expect(commandCoveredByAllowRules([allow], { command: 'ls src' })).toBe(allow);
    expect(supersededVerdictOf(source, [])).toBeUndefined();
    expect(parserCalls).toEqual([]);
  });

  it('prepares globs and suggests an allow rule for a bash subject without the parser', async () => {
    const layout = makeLayout();
    const patterns: string[] = [];
    await prepareGlobs({
      expand: async (pattern) => {
        patterns.push(pattern);
        return { matches: [] };
      },
      platform: 'darwin',
      subject: { kind: 'command', tool: 'Bash', command: 'cat *.ts' },
      cwd: layout.project,
      home: layout.home,
      deadline: { remainingMs: () => 1_000 },
      signal: new AbortController().signal,
    });
    expect(patterns).toHaveLength(1);
    expect(await suggestAllowRule(BASH, { kind: 'command', tool: 'Bash', command: 'npm run build' }, layout.project, testProbes().canonicalise)).toBe('Bash(npm run build)');
    expect(parserCalls).toEqual([]);
  });
});
