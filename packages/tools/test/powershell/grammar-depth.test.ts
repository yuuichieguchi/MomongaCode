import { beforeAll, describe, expect, it } from 'vitest';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { POWERSHELL_TREE_DEPTH_LIMIT, PowerShellGrammarError, loadPowerShellGrammar, parsePowerShellGrammarManifest } from '../../src/powershell/grammar.ts';
import type { PowerShellGrammar } from '../../src/powershell/grammar.ts';
import { PIPELINE, commandNamesOf, depthOf, nodesOf } from './plain-tree.ts';

const around = (levels: number, inner: string): string => `${'('.repeat(levels)}${inner}${')'.repeat(levels)}`;

const LEVELS_PER_PARENTHESIS = 12;
const DEPTH_OF_NUMBER = 15;
const DEPTH_OF_VARIABLE = 14;
const LEVELS_PER_NEGATION = 2;
const PARENTHESES_AT_THE_LIMIT = 82;
const AT_THE_LIMIT = around(PARENTHESES_AT_THE_LIMIT, '-$a');
const ONE_ABOVE_THE_LIMIT = around(PARENTHESES_AT_THE_LIMIT, '-1');
const WIDE_COMMANDS = 10_000;
const WIDE_DEPTH_BOUND = 16;
const VITEST_DEFAULT_TEST_TIMEOUT_MS = 5_000;
const WIDE_TREE_TEST_TIMEOUT_MS = 12 * VITEST_DEFAULT_TEST_TIMEOUT_MS;
const CALLER_FRAMES = 5_000;

const fromDeepStack = <T>(frames: number, call: () => T): T => (frames === 0 ? call() : fromDeepStack(frames - 1, call));

const failureOf = (call: () => unknown): unknown => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
};

const expectNestingTooDeep = (error: unknown): void => {
  expect(error).not.toBeInstanceOf(RangeError);
  expect(error).toBeInstanceOf(PowerShellGrammarError);
  expect((error as Error).message).toBe('nesting too deep');
};

describe('the depth of a parsed PowerShell tree', () => {
  let grammar: PowerShellGrammar;

  beforeAll(async () => {
    grammar = await loadPowerShellGrammar(installedPowerShellGrammarBytes());
  });

  const depthOfText = (text: string): number => {
    const tree = grammar.parse(text);
    expect(tree.hasError).toBe(false);
    return depthOf(tree.root);
  };

  it('(⑦) is limited to 1000 levels of the plain tree', () => {
    expect(POWERSHELL_TREE_DEPTH_LIMIT).toBe(1000);
  });

  it('(⑦) grows by 12 levels per parenthesis and by 2 per negation, from 15 for a number and 14 for a variable, root counted as level 1', () => {
    for (const levels of [0, 1, 2, 3, 10]) {
      expect(depthOfText(around(levels, '1'))).toBe(DEPTH_OF_NUMBER + LEVELS_PER_PARENTHESIS * levels);
      expect(depthOfText(around(levels, '$a'))).toBe(DEPTH_OF_VARIABLE + LEVELS_PER_PARENTHESIS * levels);
      expect(depthOfText(around(levels, '-1'))).toBe(DEPTH_OF_NUMBER + LEVELS_PER_NEGATION + LEVELS_PER_PARENTHESIS * levels);
      expect(depthOfText(around(levels, '-$a'))).toBe(DEPTH_OF_VARIABLE + LEVELS_PER_NEGATION + LEVELS_PER_PARENTHESIS * levels);
    }
    expect(DEPTH_OF_VARIABLE + LEVELS_PER_NEGATION + LEVELS_PER_PARENTHESIS * PARENTHESES_AT_THE_LIMIT).toBe(POWERSHELL_TREE_DEPTH_LIMIT);
    expect(DEPTH_OF_NUMBER + LEVELS_PER_NEGATION + LEVELS_PER_PARENTHESIS * PARENTHESES_AT_THE_LIMIT).toBe(POWERSHELL_TREE_DEPTH_LIMIT + 1);
  });

  it('(⑦) a tree of exactly 1000 levels parses', () => {
    expect(depthOfText(AT_THE_LIMIT)).toBe(POWERSHELL_TREE_DEPTH_LIMIT);
  });

  it('(⑦) a tree of 1001 levels is refused as nesting too deep', () => {
    expectNestingTooDeep(failureOf(() => grammar.parse(ONE_ABOVE_THE_LIMIT)));
  });

  it('(⑦) 400 nested parentheses, 4815 levels, are refused as nesting too deep', () => {
    expect(DEPTH_OF_NUMBER + LEVELS_PER_PARENTHESIS * 400).toBe(4815);
    expectNestingTooDeep(failureOf(() => grammar.parse(around(400, '1'))));
  });

  it('(⑦) 10,000 nested parentheses are refused as nesting too deep, never with a RangeError', () => {
    expectNestingTooDeep(failureOf(() => grammar.parse(around(10_000, '1'))));
  });

  it('(⑦) 10,000 nested parentheses are refused the same way from a caller deep in its own stack', () => {
    expectNestingTooDeep(fromDeepStack(CALLER_FRAMES, () => failureOf(() => grammar.parse(around(10_000, '1')))));
  });

  it('(⑦) a tree within the limit parses, and no returned tree is deeper than the limit', () => {
    for (const text of [PIPELINE, around(20, '1'), 'Get-Item x', AT_THE_LIMIT]) expect(depthOfText(text)).toBeLessThanOrEqual(POWERSHELL_TREE_DEPTH_LIMIT);
  });

  it('(⑦) a wide tree of 10,000 commands parses, shallow, with every command in it', () => {
    const text = Array.from({ length: WIDE_COMMANDS }, () => 'Get-Item x').join('\n');
    const tree = grammar.parse(text);
    expect(tree.hasError).toBe(false);
    expect(depthOf(tree.root)).toBeLessThanOrEqual(WIDE_DEPTH_BOUND);
    expect(nodesOf(tree.root).filter((node) => node.type === 'command')).toHaveLength(WIDE_COMMANDS);
    expect(new Set(commandNamesOf(text, tree.root))).toEqual(new Set(['Get-Item']));
  }, WIDE_TREE_TEST_TIMEOUT_MS);

  it('(⑫B) the nesting too deep refusal carries the machine-readable reason nesting-too-deep', () => {
    const error = failureOf(() => grammar.parse(ONE_ABOVE_THE_LIMIT));
    expectNestingTooDeep(error);
    expect((error as { reason?: unknown }).reason).toBe('nesting-too-deep');
    const other = failureOf(() => parsePowerShellGrammarManifest('{"runtime":'));
    expect(other).toBeInstanceOf(PowerShellGrammarError);
    expect((other as { reason?: unknown }).reason).not.toBe('nesting-too-deep');
  });

  it('(⑦) the grammar still parses after a nesting too deep refusal', () => {
    expectNestingTooDeep(failureOf(() => grammar.parse(around(10_000, '1'))));
    const text = 'Get-Item x';
    const tree = grammar.parse(text);
    expect(tree.hasError).toBe(false);
    expect(commandNamesOf(text, tree.root)).toEqual(['Get-Item']);
  });
});
