import { describe, expect, it } from 'vitest';
import { mcpInstructionsBlock } from '@momonga/mcp';

const HEADER = '# MCP Server Instructions\n\nThe following MCP servers have provided instructions for how to use their tools and resources:';
const MARKER = '(instructions cut at 4096 characters)';

describe('the instructions block of the MCP servers', () => {
  it('is absent when no server has instructions', () => {
    expect(mcpInstructionsBlock([])).toBeUndefined();
    expect(mcpInstructionsBlock([{ name: 'tools-a', instructions: undefined }])).toBeUndefined();
  });

  it('opens with the heading, a blank line and the sentence', () => {
    expect(mcpInstructionsBlock([{ name: 'tools-a', instructions: 'Use run.' }])?.startsWith(HEADER)).toBe(true);
  });

  it('gives each server with instructions its heading, in order, separated by a blank line', () => {
    const block = mcpInstructionsBlock([
      { name: 'tools-a', instructions: 'Use run.' },
      { name: 'tools-b', instructions: undefined },
      { name: 'tools-c', instructions: 'Use list.' },
    ]);
    expect(block).toBeDefined();
    const a = block!.indexOf('## tools-a');
    const c = block!.indexOf('## tools-c');
    expect(a).toBeGreaterThan(HEADER.length - 1);
    expect(c).toBeGreaterThan(a);
    expect(block).not.toContain('## tools-b');
    expect(block!.slice(a, c)).toContain('Use run.');
    expect(block!.slice(a, c).endsWith('\n\n')).toBe(true);
    expect(block!.slice(c)).toContain('Use list.');
    expect(block).not.toContain(MARKER);
  });

  it('keeps instructions of exactly 4096 code points whole', () => {
    const text = '\u{1F600}'.repeat(4096);
    const block = mcpInstructionsBlock([{ name: 'tools-a', instructions: text }])!;
    expect(block).toContain(text);
    expect(block).not.toContain(MARKER);
  });

  it('cuts at 4096 code points, not UTF-16 units, and appends the marker', () => {
    const kept = '\u{1F600}'.repeat(4096);
    const block = mcpInstructionsBlock([{ name: 'tools-a', instructions: `${kept}X${'\u{1F600}'.repeat(10)}` }])!;
    expect(block).toContain(kept);
    expect(block).not.toContain(`${kept}X`);
    expect(block).not.toContain('\u{1F600}'.repeat(4097));
    expect(block).toContain(MARKER);
    expect(block.indexOf(MARKER)).toBeGreaterThan(block.indexOf(kept) + kept.length - 1);
  });
});

describe('a server with empty instructions adds nothing (10.3)', () => {
  it('leaves out the section of a server whose instructions are empty', () => {
    const block = mcpInstructionsBlock([
      { name: 'empty-one', instructions: '' },
      { name: 'tools-a', instructions: 'Use tools-a.' },
    ]);
    expect(block).toBe('# MCP Server Instructions\n\nThe following MCP servers have provided instructions for how to use their tools and resources:\n\n## tools-a\nUse tools-a.');
  });

  it('gives no block when every server has empty instructions', () => {
    expect(mcpInstructionsBlock([{ name: 'empty-one', instructions: '' }, { name: 'empty-two', instructions: '' }])).toBeUndefined();
  });
});
