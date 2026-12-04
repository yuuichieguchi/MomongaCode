import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDIT_TOOL_NAME, READ_TOOL_NAME, WRITE_TOOL_NAME } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools } from '../../src/builtins/index.ts';
import type { LspHost } from '../../src/index.ts';
import { makeHarness, toolSetOf } from '../harness.ts';

describe('Post-write LSP diagnostics on Edit and Write (案Y)', () => {
  it('appends error and warning diagnostics to Edit and Write outputs when reported', async () => {
    const harness = makeHarness();
    const target = path.join(harness.layout.project, 'sample.ts');
    fs.writeFileSync(target, 'export const a = 1;\n');
    const builtins = createBuiltinTools(TEST_BUILTIN_TOOL_OFFER);
    const readTool = builtins.find((t) => t.name === READ_TOOL_NAME)!;
    const editTool = builtins.find((t) => t.name === EDIT_TOOL_NAME)!;
    const writeTool = builtins.find((t) => t.name === WRITE_TOOL_NAME)!;
    const toolSet = await toolSetOf(readTool, editTool, writeTool);
    const lsp: LspHost = {
      query: async () => ({ operation: 'diagnostics', diagnostics: [] }),
      diagnosticsAfterWrite: async (filePath, text) => {
        if (!text.includes('broken')) return [];
        return [
          {
            uri: `file://${filePath}`,
            range: { start: { line: 0, character: 14 }, end: { line: 0, character: 20 } },
            severity: 'error',
            source: 'ts',
            code: 2304,
            message: 'Cannot find name "broken"',
          },
          {
            uri: `file://${filePath}`,
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
            severity: 'warning',
            message: 'Unused export',
          },
          {
            uri: `file://${filePath}`,
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
            severity: 'hint',
            message: 'Hint should be omitted',
          },
        ];
      },
    };

    // Read before Edit/Write
    await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'r1', name: READ_TOOL_NAME, arguments: JSON.stringify({ file_path: 'sample.ts' }) }],
        { mode: 'bypassPermissions', lsp },
      ),
    );

    // Edit with error -> appends LSP diagnostics
    const editRes = await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'e1', name: EDIT_TOOL_NAME, arguments: JSON.stringify({ file_path: 'sample.ts', old_string: '1', new_string: 'broken' }) }],
        { mode: 'bypassPermissions', lsp },
      ),
    );
    expect(editRes[0]?.kind).toBe('result');
    if (editRes[0]?.kind === 'result') {
      expect(editRes[0].result.status).toBe('completed');
      expect(editRes[0].result.output).toContain('LSP diagnostics (1 error(s), 1 warning(s)):');
      expect(editRes[0].result.output).toContain('sample.ts:1:15 [error] Cannot find name "broken" (ts 2304)');
      expect(editRes[0].result.output).not.toContain('Hint should be omitted');
    }

    // Write clean content -> no LSP diagnostics section
    const writeClean = await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'w1', name: WRITE_TOOL_NAME, arguments: JSON.stringify({ file_path: 'sample.ts', content: 'export const ok = 2;\n' }) }],
        { mode: 'bypassPermissions', lsp },
      ),
    );
    expect(writeClean[0]?.kind).toBe('result');
    if (writeClean[0]?.kind === 'result') {
      expect(writeClean[0].result.status).toBe('completed');
      expect(writeClean[0].result.output).not.toContain('LSP diagnostics');
    }

    // Write new file with error while LSP throws -> never fails the Write
    const failingLsp: LspHost = {
      query: async () => ({ operation: 'diagnostics', diagnostics: [] }),
      diagnosticsAfterWrite: async () => {
        throw new Error('LSP crashed');
      },
    };
    const writeNew = await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'w2', name: WRITE_TOOL_NAME, arguments: JSON.stringify({ file_path: 'new.ts', content: 'export const z = broken;\n' }) }],
        { mode: 'bypassPermissions', lsp: failingLsp },
      ),
    );
    expect(writeNew[0]?.kind).toBe('result');
    if (writeNew[0]?.kind === 'result') {
      expect(writeNew[0].result.status).toBe('completed');
      expect(writeNew[0].result.output).not.toContain('LSP crashed');
    }
  });
});
