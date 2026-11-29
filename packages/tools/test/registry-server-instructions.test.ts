import { describe, expect, it } from 'vitest';
import { createToolRegistry } from '@momonga/tools';
import type { ToolSourceListing } from '@momonga/tools';
import { makeTool } from './harness.ts';

type InstructionsEntry = { name: string; instructions: string | undefined };

const serverInstructionsOf = (set: unknown): unknown => (set as { serverInstructions?: unknown }).serverInstructions;

type Tier = 'essential' | 'common' | 'optional';

const sourceOf = (server: string, instructions: string | undefined, toolCount = 1, tiers: readonly Tier[] = []) => {
  const listing = (): ToolSourceListing & { serverInstructions: InstructionsEntry } => ({
    tools: Array.from({ length: toolCount }, (_, index) => makeTool(`mcp__${server}__run${index}`, tiers[index] === undefined ? {} : { tier: tiers[index] })),
    notices: [],
    serverInstructions: { name: server, instructions },
  });
  return { id: `mcp__${server}`, list: async () => listing().tools, listWithNotices: async () => listing() };
};

describe('the tool set carries the instructions of the servers whose tools it lists (10.3)', () => {
  it('lists servers in the order of the tool set, not the order the sources were added', async () => {
    const registry = createToolRegistry();
    registry.addSource(sourceOf('zeta', 'Z.'));
    registry.addSource(sourceOf('alpha', 'A.'));
    const set = await registry.snapshot();

    expect(serverInstructionsOf(set)).toEqual([
      { name: 'alpha', instructions: 'A.' },
      { name: 'zeta', instructions: 'Z.' },
    ]);
  });

  it('places a server by its first tool in the tool set when its tools have different tiers', async () => {
    const registry = createToolRegistry();
    registry.addSource(sourceOf('alpha', 'A.', 1, ['optional']));
    registry.addSource(sourceOf('mid', 'M.', 1, ['common']));
    registry.addSource(sourceOf('zeta', 'Z.', 2, ['optional', 'essential']));
    const set = await registry.snapshot();

    expect(serverInstructionsOf(set)).toEqual([
      { name: 'zeta', instructions: 'Z.' },
      { name: 'mid', instructions: 'M.' },
      { name: 'alpha', instructions: 'A.' },
    ]);
  });

  it('holds one entry per listed server', async () => {
    const registry = createToolRegistry();
    registry.register(makeTool('Read'));
    registry.addSource(sourceOf('tools-a', 'Use run first.'));
    registry.addSource(sourceOf('tools-b', undefined));
    const set = await registry.snapshot();

    expect(serverInstructionsOf(set)).toEqual([
      { name: 'tools-a', instructions: 'Use run first.' },
      { name: 'tools-b', instructions: undefined },
    ]);
  });

  it('is empty when no source is a server', async () => {
    const registry = createToolRegistry();
    registry.register(makeTool('Read'));
    registry.addSource({ id: 'plain', list: async () => [makeTool('Other')] });

    expect(serverInstructionsOf(await registry.snapshot())).toEqual([]);
  });

  it('holds nothing for a source that failed to list', async () => {
    const registry = createToolRegistry();
    registry.addSource({
      id: 'mcp__tools-a',
      list: async () => Promise.reject(new Error('down')),
      listWithNotices: async () => Promise.reject(new Error('down')),
    });

    expect(serverInstructionsOf(await registry.snapshot())).toEqual([]);
  });

  it('holds nothing for a server that listed no tool', async () => {
    const registry = createToolRegistry();
    registry.addSource(sourceOf('tools-a', 'Use run first.'));
    registry.addSource(sourceOf('tools-d', 'Never shown.', 0));

    expect(serverInstructionsOf(await registry.snapshot())).toEqual([{ name: 'tools-a', instructions: 'Use run first.' }]);
  });

  it('gives a different digest when only the instructions of a server differ', async () => {
    const digestWith = async (instructions: string | undefined) => {
      const registry = createToolRegistry();
      registry.addSource(sourceOf('tools-a', instructions));
      return (await registry.snapshot()).digest;
    };

    expect(await digestWith('Use run first.')).not.toBe(await digestWith('Use list first.'));
    expect(await digestWith('Use run first.')).not.toBe(await digestWith(undefined));
  });
});
