import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools } from '../../src/builtins/index.ts';
import type { BuiltinToolOffer } from '../../src/builtins/shell-command.ts';
import type { AnyTool } from '../../src/types.ts';
import { toolSetOf } from '../harness.ts';

const TODAY_NAMES = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'BashOutput', 'KillBash', 'ReadOutput', 'UpdatePlan'];
const TODAY_TEXTS_SHA256 = '782c9cad790bc8c9e454b23e23d4f3617779441348f010a0bd8a7cf772268ea4';
const TODAY_DIGEST = '138ad8411d5f5c59f2a8ebd2caab546bee0424b0205cd830153feef23f8cca4c';

const textsHashOf = (tools: readonly AnyTool[]): string =>
  createHash('sha256').update(JSON.stringify(tools.map((tool) => [tool.name, tool.description, tool.conciseDescription ?? null, tool.inputSchema, tool.conciseParameterDescriptions ?? null]))).digest('hex');

const withPowerShell = (sandbox: 'mxc' | 'none'): BuiltinToolOffer => ({ ...TEST_BUILTIN_TOOL_OFFER, powershell: { sandbox } }) as BuiltinToolOffer;

describe('(⑧B ⑰A B6) an offer without the powershell slot builds the same tools as today', () => {
  it('(⑧B) names and order are unchanged', () => {
    expect(createBuiltinTools(TEST_BUILTIN_TOOL_OFFER).map((tool) => tool.name)).toEqual(TODAY_NAMES);
  });

  it('(⑧B) descriptions and schemas are unchanged', () => {
    expect(textsHashOf(createBuiltinTools(TEST_BUILTIN_TOOL_OFFER))).toBe(TODAY_TEXTS_SHA256);
  });

  it('(⑧B) the registry digest is unchanged', async () => {
    expect((await toolSetOf(...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER))).digest).toBe(TODAY_DIGEST);
  });
});

describe('(⑧B ⑰A B6) an offer with the powershell slot adds PowerShell right after Bash', () => {
  for (const sandbox of ['mxc', 'none'] as const) {
    it(`(⑧B ⑰A) ${sandbox} slot: PowerShell follows Bash and nothing else changes`, () => {
      expect(createBuiltinTools(withPowerShell(sandbox)).map((tool) => tool.name)).toEqual(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell', 'BashOutput', 'KillBash', 'ReadOutput', 'UpdatePlan']);
    });

    it(`(⑧B) ${sandbox} slot: the other tools keep today's texts`, () => {
      expect(textsHashOf(createBuiltinTools(withPowerShell(sandbox)).filter((tool) => tool.name !== 'PowerShell'))).toBe(TODAY_TEXTS_SHA256);
    });
  }
});
