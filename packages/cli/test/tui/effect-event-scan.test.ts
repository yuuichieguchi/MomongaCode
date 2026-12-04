import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, calleeName, childOf, childrenOf, identifierName, isNode, lineOf, parseSource, relativeOf, sourcesUnder, unwrapped } from '../../../../test/support/source-scan.ts';
import type { ParsedSource, SourceNode } from '../../../../test/support/source-scan.ts';

const TUI_DIR = path.join(ROOT, 'packages/cli/src/tui');
const HOOKS_WITH_DEPS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useMemo', 'useCallback']);
const UNSTABLE_TIMER_DEPS = new Set(['onTick', 'now']);

const effectEventLocalsOf = (source: ParsedSource): Set<string> => {
  const names = new Set<string>();
  for (const { node } of source.nodes) {
    if (node.type !== 'VariableDeclarator') continue;
    const init = unwrapped(childOf(node, 'init'));
    if (init?.type !== 'CallExpression' || calleeName(init) !== 'useEffectEvent') continue;
    const name = identifierName(childOf(node, 'id'));
    if (name !== undefined) names.add(name);
  }
  return names;
};

const containsEveryCall = (node: SourceNode | undefined): boolean => {
  if (node === undefined) return false;
  if (node.type === 'CallExpression' && calleeName(node) === 'every') return true;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      if (value.some((item) => isNode(item) && containsEveryCall(item))) return true;
    } else if (isNode(value) && containsEveryCall(value)) {
      return true;
    }
  }
  return false;
};

const dependencyNamesOf = (deps: SourceNode | undefined): { readonly name: string; readonly node: SourceNode }[] => {
  const plain = unwrapped(deps);
  if (plain?.type !== 'ArrayExpression') return [];
  const names: { readonly name: string; readonly node: SourceNode }[] = [];
  for (const element of childrenOf(plain, 'elements')) {
    const id = unwrapped(element);
    const name = identifierName(id);
    if (id !== undefined && name !== undefined) names.push({ name, node: id });
  }
  return names;
};

const scanFile = (file: string): string[] => {
  const source = parseSource(file);
  const effectEvents = effectEventLocalsOf(source);
  const rel = relativeOf(file);
  const issues: string[] = [];

  for (const { node } of source.nodes) {
    if (node.type === 'JSXAttribute') {
      const value = childOf(node, 'value');
      if (value?.type !== 'JSXExpressionContainer') continue;
      const expr = unwrapped(childOf(value, 'expression'));
      const name = identifierName(expr);
      if (expr !== undefined && name !== undefined && effectEvents.has(name)) {
        issues.push(`${rel}:${lineOf(source, expr)} passes useEffectEvent "${name}" as a JSX prop`);
      }
      continue;
    }

    if (node.type !== 'CallExpression') continue;
    const callee = calleeName(node);
    if (callee === undefined || !HOOKS_WITH_DEPS.has(callee)) continue;
    const args = childrenOf(node, 'arguments');
    const deps = dependencyNamesOf(args[1]);
    for (const dep of deps) {
      if (effectEvents.has(dep.name)) {
        issues.push(`${rel}:${lineOf(source, dep.node)} puts useEffectEvent "${dep.name}" in ${callee} dependencies`);
      }
    }
    if (callee === 'useEffect' && containsEveryCall(args[0])) {
      for (const dep of deps) {
        if (UNSTABLE_TIMER_DEPS.has(dep.name)) {
          issues.push(`${rel}:${lineOf(source, dep.node)} restarts every(...) timer on "${dep.name}"`);
        }
      }
    }
  }
  return issues;
};

describe('useEffectEvent and timer effect stability across the TUI', () => {
  it('never passes useEffectEvent values as JSX props or dependency entries, and never restarts every(...) timers on onTick or now', () => {
    const issues = sourcesUnder(TUI_DIR).flatMap(scanFile);
    expect(issues).toEqual([]);
  });
});
