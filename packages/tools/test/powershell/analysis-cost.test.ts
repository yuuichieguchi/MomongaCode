import { beforeAll, describe, expect, it } from 'vitest';
import type { CommandReading } from '@momonga/policy';
import { createPowerShellReader } from '../../src/powershell/analysis.ts';
import type { PowerShellGrammar, PowerShellNode } from '../../src/powershell/grammar.ts';
import { commandNameOf } from '../../src/powershell/names.ts';
import { coreReaderOf } from './reading-view.ts';

const READS_PER_NODE = 8;
const CASE_TIMEOUT_MS = 120_000;
const INDEX = /^\d+$/;

type Count = { reads: number; nodes: number };

const countingGrammarOf = (grammar: PowerShellGrammar, count: Count): PowerShellGrammar => {
  const countedChildrenOf = (children: PowerShellNode[]): readonly PowerShellNode[] =>
    new Proxy(children, {
      get: (target, key, receiver) => {
        if (typeof key === 'string' && INDEX.test(key)) count.reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
  const counted = (root: PowerShellNode): PowerShellNode => {
    const done: PowerShellNode[] = [];
    const pending: Array<{ node: PowerShellNode; expanded: boolean }> = [{ node: root, expanded: false }];
    for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
      const { node, expanded } = entry;
      if (!expanded) {
        pending.push({ node, expanded: true });
        for (let index = node.children.length - 1; index >= 0; index -= 1) pending.push({ node: node.children[index] as PowerShellNode, expanded: false });
        continue;
      }
      count.nodes += 1;
      const children = done.splice(done.length - node.children.length, node.children.length);
      done.push({ ...node, children: countedChildrenOf(children) });
    }
    return done[0] as PowerShellNode;
  };
  return {
    nodeTypes: () => grammar.nodeTypes(),
    parse: (text) => {
      const tree = grammar.parse(text);
      return { ...tree, root: counted(tree.root) };
    },
  };
};

const SHORT: readonly string[] = ['git status', 'git push origin main', 'a; b; c', 'if ($a) { Remove-Item b } else { Write-Host c }', 'a | % { b } | c', 'git -x:a b'];

const LONG: ReadonlyArray<readonly [name: string, command: string]> = [
  ['git followed by 32,000 words', `git ${'a '.repeat(32_000)}`],
  ['50,000 statements', 'a;'.repeat(50_000)],
];

describe(`the PowerShell reader: it reads at most ${READS_PER_NODE} children per node of the tree (R10)`, () => {
  const count: Count = { reads: 0, nodes: 0 };
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    const { grammar } = await coreReaderOf();
    read = createPowerShellReader({ grammar: countingGrammarOf(grammar, count), commandName: commandNameOf('core'), edition: 'core' });
  });

  const readsPerNodeOf = (command: string): number => {
    count.reads = 0;
    count.nodes = 0;
    read(command);
    return count.reads / count.nodes;
  };

  it.each(SHORT)('(⑫B) %j stays within the bound', (command) => {
    expect(readsPerNodeOf(command)).toBeLessThanOrEqual(READS_PER_NODE);
  });

  it.each(LONG)('(⑫B) %s stays within the bound', (_name, command) => {
    expect(readsPerNodeOf(command)).toBeLessThanOrEqual(READS_PER_NODE);
  }, CASE_TIMEOUT_MS);
});

const LARGE_TIMEOUT_MS = 60_000;

const LARGE: ReadonlyArray<readonly [name: string, command: string, segments: number]> = [
  ['400,000 statements', 'a;'.repeat(400_000), 400_000],
  ['git followed by 250,000 words', `git ${'a '.repeat(250_000)}`, 1],
];

describe(`the PowerShell reader: a large text is read once within ${LARGE_TIMEOUT_MS} ms`, () => {
  let read: (command: string) => CommandReading;

  beforeAll(async () => {
    ({ read } = await coreReaderOf());
  });

  it.each(LARGE)('(⑫B) %s is read into an analysis of its expected number of segments', (_name, command, segments) => {
    const reading = read(command);
    expect(reading).toHaveProperty('analysis');
    expect((reading as Extract<CommandReading, { analysis: unknown }>).analysis.segments).toHaveLength(segments);
  }, LARGE_TIMEOUT_MS);
});
