import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LSP_TOOL_NAME, READ_TOOL_NAME } from '@momonga/protocol';
import { formatLspQueryResult, lspTool } from '../../src/index.ts';
import type { LspHost } from '../../src/index.ts';
import { makeHarness, toolSetOf } from '../harness.ts';
import { ruleFor } from '../helpers.ts';

describe('LSP built-in tool', () => {
  it('validates coordinates for position-based operations before reading', async () => {
    const harness = makeHarness();
    const filePath = path.join(harness.layout.project, 'app.ts');
    fs.writeFileSync(filePath, 'export const a = 1;\n');
    const toolSet = await toolSetOf(lspTool);
    let called = false;
    const lsp: LspHost = {
      query: async () => {
        called = true;
        return { operation: 'hover', hover: null };
      },
      diagnosticsAfterWrite: async () => [],
    };

    const outcomes = await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'c1', name: LSP_TOOL_NAME, arguments: JSON.stringify({ operation: 'goToDefinition', filePath: 'app.ts', line: 1 }) }],
        { mode: 'bypassPermissions', lsp },
      ),
    );
    expect(outcomes[0]?.kind).toBe('result');
    if (outcomes[0]?.kind === 'result') {
      expect(outcomes[0].result.status).toBe('failed');
      expect(outcomes[0].result.output).toContain('character must be a 1-based positive integer');
    }
    expect(called).toBe(false);
  });

  it('enforces Read deny rules before reading or invoking the LSP host', async () => {
    const harness = makeHarness();
    const secretFile = path.join(harness.layout.project, '.env');
    fs.writeFileSync(secretFile, 'API_KEY=secret\n');
    const toolSet = await toolSetOf(lspTool);
    let called = false;
    const lsp: LspHost = {
      query: async () => {
        called = true;
        return { operation: 'documentSymbol', symbols: [] };
      },
      diagnosticsAfterWrite: async () => [],
    };

    const outcomes = await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'c2', name: LSP_TOOL_NAME, arguments: JSON.stringify({ operation: 'documentSymbol', filePath: '.env' }) }],
        { mode: 'bypassPermissions', rules: [ruleFor(harness.layout)('deny', `${READ_TOOL_NAME}(.env)`)], lsp },
      ),
    );
    expect(outcomes[0]?.kind).toBe('result');
    if (outcomes[0]?.kind === 'result') {
      expect(outcomes[0].result.status).toBe('failed');
    }
    expect(called).toBe(false);
  });

  it('refuses binary files cleanly without calling LSP host', async () => {
    const harness = makeHarness();
    const binFile = path.join(harness.layout.project, 'blob.bin');
    fs.writeFileSync(binFile, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const toolSet = await toolSetOf(lspTool);
    let called = false;
    const lsp: LspHost = {
      query: async () => {
        called = true;
        return { operation: 'documentSymbol', symbols: [] };
      },
      diagnosticsAfterWrite: async () => [],
    };

    const outcomes = await harness.executor.runBatch(
      await harness.input(
        toolSet,
        [{ callId: 'c3', name: LSP_TOOL_NAME, arguments: JSON.stringify({ operation: 'documentSymbol', filePath: 'blob.bin' }) }],
        { mode: 'bypassPermissions', lsp },
      ),
    );
    expect(outcomes[0]?.kind).toBe('result');
    if (outcomes[0]?.kind === 'result') {
      expect(outcomes[0].result.status).toBe('failed');
      expect(outcomes[0].result.output).toContain('binary file');
    }
    expect(called).toBe(false);
  });

  it('truncates large location lists while reporting total count', () => {
    const locations = Array.from({ length: 120 }, (_, i) => ({
      uri: `file:///workspace/src/f${i}.ts`,
      range: { start: { line: i, character: 0 }, end: { line: i, character: 3 } },
    }));
    const text = formatLspQueryResult({ operation: 'findReferences', locations }, 'src/f0.ts', '/workspace', 1, 1);
    expect(text).toContain('20 more omitted; showing first 100 of 120');
  });
});
