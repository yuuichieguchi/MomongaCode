import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { entry, legacyConfig, makePool, makeRecordFile, modernConfig } from './mcp-harness.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type InstructionsEntry = { name: string; instructions: string | undefined };

const serverInstructionsOf = (set: unknown): InstructionsEntry[] => (set as { serverInstructions?: InstructionsEntry[] }).serverInstructions ?? [];

describe('a server listing carries the instructions of its initialize result (10.3)', () => {
  it('puts the instructions of the server into the tool set once its tools are listed', async () => {
    const harness = makePool([entry('tools-a', modernConfig(makeRecordFile()))]);
    const set = await harness.snapshot();

    expect(set.tools.some((tool) => tool.name.startsWith('mcp__tools-a__'))).toBe(true);
    expect(serverInstructionsOf(set)).toEqual([{ name: 'tools-a', instructions: 'Modern fixture server' }]);
  });

  it('gives each listed server its own entry under its own name', async () => {
    const harness = makePool([entry('tools-a', modernConfig(makeRecordFile())), entry('tools-b', legacyConfig())]);
    const set = await harness.snapshot();

    expect(serverInstructionsOf(set).map((item) => item.name)).toEqual(['tools-a', 'tools-b']);
    expect(serverInstructionsOf(set).find((item) => item.name === 'tools-a')?.instructions).toBe('Modern fixture server');
  });

  it('contributes nothing for a server that could not be reached', async () => {
    const harness = makePool([entry('tools-a', { command: '/nonexistent/momonga-mcp-server' }), entry('tools-b', modernConfig(makeRecordFile()))]);
    const set = await harness.snapshot();

    expect(serverInstructionsOf(set).map((item) => item.name)).toEqual(['tools-b']);
  });
});

describe('alwaysLoad reaches the tools of its server (10.4)', () => {
  it('marks every tool of a server configured alwaysLoad: true', async () => {
    const harness = makePool([entry('tools-a', { ...modernConfig(makeRecordFile()), alwaysLoad: true } as ReturnType<typeof modernConfig>)]);
    const tools = (await harness.snapshot()).tools.filter((tool) => tool.server === 'tools-a');

    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((tool) => (tool as { alwaysLoad?: unknown }).alwaysLoad === true)).toBe(true);
  });

  it.each([
    ['alwaysLoad: false', { alwaysLoad: false }],
    ['no alwaysLoad', {}],
  ])('leaves the tools of a server with %s unmarked', async (_label, extra) => {
    const harness = makePool([entry('tools-a', { ...modernConfig(makeRecordFile()), ...extra } as ReturnType<typeof modernConfig>)]);
    const tools = (await harness.snapshot()).tools.filter((tool) => tool.server === 'tools-a');

    expect(tools.length).toBeGreaterThan(0);
    expect(tools.some((tool) => (tool as { alwaysLoad?: unknown }).alwaysLoad === true)).toBe(false);
  });
});
