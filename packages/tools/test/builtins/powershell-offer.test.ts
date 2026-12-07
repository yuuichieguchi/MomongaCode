import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createOperationTools } from '@momonga/tools';
import { createBuiltinTools } from '../../src/builtins/index.ts';
import { NO_FORGE, countingRunner } from '../operations/support.ts';
import type { BuiltinToolOffer } from '../../src/builtins/shell-command.ts';
import type { AnyTool } from '../../src/types.ts';
import { toolSetOf } from '../harness.ts';

const TODAY_NAMES = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'BashOutput', 'JobWatch', 'KillBash', 'ReadOutput', 'UpdatePlan', 'AskUserQuestion', 'WebFetch', 'WebSearch', 'LSP', 'EnterPlanMode', 'ExitPlanMode'];
const TODAY_TEXTS_SHA256 = '626963adb0f0cdea276130dc2d4fe86de392173a8cb032c37d4a8d8e96f8f83b';
const TODAY_DIGEST = '7f3aa4ad22adf2afca3872dd429564ab64eb9cede89898b46c656c3a3344fb39';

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
    it(`(⑧B ${sandbox === 'mxc' ? '⑯A ' : ''}⑰A) ${sandbox} slot: PowerShell follows Bash and nothing else changes`, () => {
      expect(createBuiltinTools(withPowerShell(sandbox)).map((tool) => tool.name)).toEqual(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell', 'BashOutput', 'JobWatch', 'KillBash', 'ReadOutput', 'UpdatePlan', 'AskUserQuestion', 'WebFetch', 'WebSearch', 'LSP', 'EnterPlanMode', 'ExitPlanMode']);
    });

    it(`(⑧B) ${sandbox} slot: the other tools keep today's texts`, () => {
      expect(textsHashOf(createBuiltinTools(withPowerShell(sandbox)).filter((tool) => tool.name !== 'PowerShell'))).toBe(TODAY_TEXTS_SHA256);
    });
  }
});

describe('(⑯A ㉕B ㉖B) on a host whose powershell slot is mxc, only PowerShell is placed in the powershell slot', () => {
  it('(⑯A ㉕B ㉖B) every built-in and every Git, pull request and issue tool but PowerShell has no sandbox slot, so it runs in the bound sandbox', () => {
    const tools = [...createBuiltinTools(withPowerShell('mxc')), ...createOperationTools({ runArgv: countingRunner().run, forge: NO_FORGE, settings: {}, platform: process.platform })];
    const slots = Object.fromEntries(tools.map((tool) => [tool.name, tool.sandboxSlot ?? null]));
    expect(Object.keys(slots).sort()).toEqual([
      'AskUserQuestion', 'Bash', 'BashOutput', 'Edit', 'EnterPlanMode', 'ExitPlanMode', 'GitBranch', 'GitCommit', 'GitFetch', 'GitPush', 'GitStage', 'GitUpdate', 'Glob', 'Grep', 'IssueComment', 'IssueRead', 'JobWatch', 'KillBash', 'LSP', 'PowerShell',
      'PullRequestComment', 'PullRequestComments', 'PullRequestCreate', 'PullRequestMerge', 'PullRequestStatus', 'Read', 'ReadOutput', 'UpdatePlan', 'WebFetch', 'WebSearch', 'Write',
    ]);
    expect(slots['PowerShell']).toBe('powershell');
    expect(Object.entries(slots).filter(([name, slot]) => name !== 'PowerShell' && slot !== null)).toEqual([]);
  });
});
