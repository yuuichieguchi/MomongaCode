import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EDIT_TOOL_NAME, LSP_TOOL_NAME, READ_TOOL_NAME } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools, createLspManager } from '@momonga/tools';
import { nodeFileSystem } from '@momonga/foundation';
import { capabilitiesFor, makeEnv } from './harness.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

const WORKER_FAKE_LSP = `'use strict';
let buf = Buffer.alloc(0);
let expected = null;
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n', 'ascii'), body]));
}
function handle(msg) {
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { textDocumentSync: 1, definitionProvider: true, publishDiagnostics: true } } });
  } else if (msg.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: msg.id, result: null });
  } else if (msg.method === 'exit') {
    process.exit(0);
  } else if (msg.method === 'textDocument/didOpen' || msg.method === 'textDocument/didChange') {
    const td = msg.params.textDocument;
    const text = msg.method === 'textDocument/didOpen' ? td.text : msg.params.contentChanges[0].text;
    const diags = text.includes('BAD') ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } }, severity: 1, message: 'BAD symbol' }] : [];
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: td.uri, diagnostics: diags } });
  } else if (msg.method === 'textDocument/definition') {
    send({ jsonrpc: '2.0', id: msg.id, result: { uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 13 }, end: { line: 0, character: 14 } } } });
  }
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    if (expected === null) {
      const idx = buf.indexOf('\\r\\n\\r\\n');
      if (idx === -1) return;
      expected = Number(/Content-Length:\\s*(\\d+)/i.exec(buf.subarray(0, idx).toString('ascii'))[1]);
      buf = buf.subarray(idx + 4);
    }
    if (buf.length < expected) return;
    const msg = JSON.parse(buf.subarray(0, expected).toString('utf8'));
    buf = buf.subarray(expected);
    expected = null;
    handle(msg);
  }
});
`;

describe('LSP tool and post-edit diagnostics in runtime worker', () => {
  it('runs LSP goToDefinition and Edit post-write diagnostics in a trusted workspace and refuses LSP when untrusted', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions', capabilities: capabilitiesFor(100_000) });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const fakeLspPath = path.join(env.project, 'fake-lsp.cjs');
    fs.writeFileSync(fakeLspPath, WORKER_FAKE_LSP);
    const targetFile = path.join(env.project, 'main.ts');
    fs.writeFileSync(targetFile, 'export const v = 1;\n');

    const manager = createLspManager({
      files: nodeFileSystem,
      readConfig: () => ({
        enabled: true,
        diagnosticsOnEdit: true,
        servers: {
          typescript: { command: process.execPath, args: [fakeLspPath], extensions: ['.ts'] },
        },
      }),
    });

    try {
      const client = attachClient(env, env.session.id, { kind: 'tui' });
      env.gateway.script.push(
        callsStep([{ callId: 'c_read', name: READ_TOOL_NAME, args: { file_path: 'main.ts' } }]),
        callsStep([{ callId: 'c_lsp', name: LSP_TOOL_NAME, args: { operation: 'goToDefinition', filePath: 'main.ts', line: 1, character: 14 } }]),
        callsStep([{ callId: 'c_edit', name: EDIT_TOOL_NAME, args: { file_path: 'main.ts', old_string: '1', new_string: 'BAD' } }]),
        textStep('Done with LSP.'),
      );

      const run = await startRun(env, 'Inspect and edit main.ts', { clientId: client.record.clientId });
      const worker = env.worker('worker-lsp', {
        toolList: () => createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
        tools: {
          lspHost: (session, toolEnv, trusted) =>
            manager.forWorkspace({ cwd: session.cwd, env: { ...process.env, ...toolEnv } as Record<string, string>, isTrusted: () => trusted }),
        },
      });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('COMPLETED');

      const completed = env.ofType(run.id, 'tool.completed');
      expect(completed).toHaveLength(3);
      expect(completed[1]?.output).toBe('main.ts:1:14');
      expect(completed[2]?.output).toContain('LSP diagnostics (1 error(s), 0 warning(s)):');
      expect(completed[2]?.output).toContain('BAD symbol');

      // Untrusted run: LSP refuses cleanly
      env.settings.trustedValue = false;
      env.gateway.script.push(
        callsStep([{ callId: 'c_untrusted', name: LSP_TOOL_NAME, args: { operation: 'goToDefinition', filePath: 'main.ts', line: 1, character: 14 } }]),
        textStep('Untrusted blocked.'),
      );
      const run2 = await startRun(env, 'Try LSP untrusted', { clientId: client.record.clientId });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run2.id).status).toBe('COMPLETED');
      const [untrustedOutcome] = env.ofType(run2.id, 'tool.completed');
      expect(untrustedOutcome?.status).toBe('failed');
      expect(untrustedOutcome?.output).toContain('untrusted');
    } finally {
      await manager.closeAll();
    }
  });
});
