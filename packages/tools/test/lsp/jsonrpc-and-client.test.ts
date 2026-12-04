import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeFileSystem } from '@momonga/foundation';
import { createTempDir, removeTempDir } from '@momonga/testkit';
import { createLspManager, formatLspQueryResult, formatPostWriteDiagnostics } from '../../src/lsp/index.ts';

const FAKE_LSP_SOURCE = `'use strict';
const { pathToFileURL } = require('node:url');
let buf = Buffer.alloc(0);
let expected = null;
const docs = new Map();
let exitAfterShutdown = false;

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n', 'ascii'), body]));
}

function handle(msg) {
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        capabilities: {
          textDocumentSync: 1,
          definitionProvider: true,
          referencesProvider: true,
          hoverProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
          implementationProvider: true,
          callHierarchyProvider: process.env.DISABLE_CALL_HIERARCHY !== '1',
        },
      },
    });
    return;
  }
  if (msg.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: msg.id, result: null });
    exitAfterShutdown = true;
    return;
  }
  if (msg.method === 'exit') {
    process.exit(0);
    return;
  }
  if (msg.method === 'textDocument/didOpen') {
    const td = msg.params.textDocument;
    docs.set(td.uri, td.text);
    const diags = td.text.includes('TYPE_ERROR')
      ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 10 } }, severity: 1, source: 'fake-ts', code: 2322, message: 'Type mismatch on TYPE_ERROR' }]
      : [];
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: td.uri, diagnostics: diags } });
    return;
  }
  if (msg.method === 'textDocument/didChange') {
    const td = msg.params.textDocument;
    const text = msg.params.contentChanges[0].text;
    docs.set(td.uri, text);
    const diags = text.includes('TYPE_ERROR')
      ? [{ range: { start: { line: 1, character: 2 }, end: { line: 1, character: 12 } }, severity: 1, source: 'fake-ts', code: 2322, message: 'Type mismatch on TYPE_ERROR' }]
      : [];
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: td.uri, diagnostics: diags } });
    return;
  }
  if (msg.method === 'textDocument/definition') {
    const { textDocument, position } = msg.params;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { uri: textDocument.uri, range: { start: position, end: { line: position.line, character: position.character + 3 } } },
    });
    return;
  }
  if (msg.method === 'textDocument/references') {
    const { textDocument, position } = msg.params;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        { uri: textDocument.uri, range: { start: position, end: position } },
        { uri: textDocument.uri, range: { start: { line: 5, character: 4 }, end: { line: 5, character: 10 } } },
      ],
    });
    return;
  }
  if (msg.method === 'textDocument/implementation') {
    const { textDocument } = msg.params;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ targetUri: textDocument.uri, targetRange: { start: { line: 2, character: 0 }, end: { line: 2, character: 5 } }, targetSelectionRange: { start: { line: 2, character: 1 }, end: { line: 2, character: 5 } } }],
    });
    return;
  }
  if (msg.method === 'textDocument/hover') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { contents: { kind: 'markdown', value: 'const answer: number' }, range: { start: { line: 0, character: 6 }, end: { line: 0, character: 12 } } },
    });
    return;
  }
  if (msg.method === 'textDocument/documentSymbol') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        {
          name: 'Greeter',
          kind: 5,
          range: { start: { line: 0, character: 0 }, end: { line: 4, character: 1 } },
          selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 13 } },
          children: [
            {
              name: 'greet',
              kind: 6,
              detail: '() => string',
              range: { start: { line: 1, character: 2 }, end: { line: 3, character: 3 } },
              selectionRange: { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } },
            },
          ],
        },
      ],
    });
    return;
  }
  if (msg.method === 'workspace/symbol') {
    const uri = Array.from(docs.keys())[0] || pathToFileURL(process.cwd() + '/a.ts').href;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ name: msg.params.query || 'GlobalSym', kind: 12, location: { uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } } } }],
    });
    return;
  }
  if (msg.method === 'textDocument/prepareCallHierarchy') {
    const { textDocument, position } = msg.params;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ name: 'run', kind: 12, uri: textDocument.uri, range: { start: position, end: position }, selectionRange: { start: position, end: position } }],
    });
    return;
  }
  if (msg.method === 'callHierarchy/incomingCalls') {
    const uri = msg.params.item.uri;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ from: { name: 'caller', kind: 12, uri, range: { start: { line: 9, character: 0 }, end: { line: 9, character: 6 } }, selectionRange: { start: { line: 9, character: 0 }, end: { line: 9, character: 6 } } }, fromRanges: [{ start: { line: 9, character: 10 }, end: { line: 9, character: 13 } }] }],
    });
    return;
  }
  if (msg.method === 'callHierarchy/outgoingCalls') {
    const uri = msg.params.item.uri;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [{ to: { name: 'callee', kind: 12, uri, range: { start: { line: 12, character: 0 }, end: { line: 12, character: 6 } }, selectionRange: { start: { line: 12, character: 0 }, end: { line: 12, character: 6 } } }, fromRanges: [{ start: { line: 1, character: 4 }, end: { line: 1, character: 10 } }] }],
    });
    return;
  }
  if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
  }
}

process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    if (expected === null) {
      const idx = buf.indexOf('\\r\\n\\r\\n');
      if (idx === -1) return;
      const hdr = buf.subarray(0, idx).toString('ascii');
      const m = /Content-Length:\\s*(\\d+)/i.exec(hdr);
      expected = Number(m[1]);
      buf = buf.subarray(idx + 4);
    }
    if (buf.length < expected) return;
    const body = buf.subarray(0, expected).toString('utf8');
    buf = buf.subarray(expected);
    expected = null;
    handle(JSON.parse(body));
  }
});
`;

const tempDirs: string[] = [];

const makeTempWorkspace = () => {
  const dir = createTempDir({ prefix: 'mg-lsp-unit-' });
  tempDirs.push(dir);
  const serverPath = path.join(dir, 'fake-lsp.cjs');
  fs.writeFileSync(serverPath, FAKE_LSP_SOURCE);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"tmp"}');
  const filePath = path.join(dir, 'index.ts');
  fs.writeFileSync(filePath, 'const answer = 42;\nexport default answer;\n');
  return { dir, serverPath, filePath };
};

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await removeTempDir(dir);
});

describe('LspClient and LspManager over stdio JSON-RPC', () => {
  it('supports all 10 LSP operations, 1-based to 0-based coordinate conversion, and post-write diagnostics', async () => {
    const { dir, serverPath, filePath } = makeTempWorkspace();
    const manager = createLspManager({
      files: nodeFileSystem,
      readConfig: () => ({
        enabled: true,
        diagnosticsOnEdit: true,
        servers: {
          typescript: {
            command: process.execPath,
            args: [serverPath],
            extensions: ['.ts'],
          },
        },
      }),
    });

    try {
      const host = manager.forWorkspace({ cwd: dir, env: process.env as Record<string, string>, isTrusted: () => true });
      const text = fs.readFileSync(filePath, 'utf8');
      const ac = new AbortController();

      // 1-based (2, 8) -> server echoes 0-based (1, 7) -> formatted back as 2:8
      const def = await host.query({ operation: 'goToDefinition', filePath, text, line: 2, character: 8 }, ac.signal);
      expect(formatLspQueryResult(def, 'index.ts', dir, 2, 8)).toBe('index.ts:2:8');

      const refs = await host.query({ operation: 'findReferences', filePath, text, line: 1, character: 7 }, ac.signal);
      expect(formatLspQueryResult(refs, 'index.ts', dir, 1, 7)).toBe('index.ts:1:7\nindex.ts:6:5');

      const impl = await host.query({ operation: 'goToImplementation', filePath, text, line: 1, character: 7 }, ac.signal);
      expect(formatLspQueryResult(impl, 'index.ts', dir, 1, 7)).toBe('index.ts:3:2');

      const hover = await host.query({ operation: 'hover', filePath, text, line: 1, character: 7 }, ac.signal);
      expect(formatLspQueryResult(hover, 'index.ts', dir, 1, 7)).toContain('const answer: number');

      const docSyms = await host.query({ operation: 'documentSymbol', filePath, text }, ac.signal);
      expect(formatLspQueryResult(docSyms, 'index.ts', dir)).toContain('Class Greeter (index.ts:1:7)\n  Method greet — () => string (index.ts:2:3)');

      const wsSyms = await host.query({ operation: 'workspaceSymbol', filePath, text, query: 'answerSym' }, ac.signal);
      expect(formatLspQueryResult(wsSyms, 'index.ts', dir)).toContain('Function answerSym (index.ts:1:1)');

      const prep = await host.query({ operation: 'prepareCallHierarchy', filePath, text, line: 1, character: 1 }, ac.signal);
      expect(formatLspQueryResult(prep, 'index.ts', dir, 1, 1)).toBe('Function run (index.ts:1:1)');

      const inc = await host.query({ operation: 'incomingCalls', filePath, text, line: 1, character: 1 }, ac.signal);
      expect(formatLspQueryResult(inc, 'index.ts', dir, 1, 1)).toBe('Function caller (index.ts:10:1) [calls at 10:11]');

      const out = await host.query({ operation: 'outgoingCalls', filePath, text, line: 1, character: 1 }, ac.signal);
      expect(formatLspQueryResult(out, 'index.ts', dir, 1, 1)).toBe('Function callee (index.ts:13:1) [called at 2:5]');

      const cleanDiags = await host.query({ operation: 'diagnostics', filePath, text }, ac.signal);
      expect(formatLspQueryResult(cleanDiags, 'index.ts', dir)).toBe('No diagnostics reported for index.ts');

      // Post-write diagnostics on change introducing TYPE_ERROR
      const diags = await host.diagnosticsAfterWrite(filePath, 'const x = 1;\nconst y: string = TYPE_ERROR;\n', ac.signal);
      expect(formatPostWriteDiagnostics(diags, dir)).toContain('index.ts:2:3 [error] Type mismatch on TYPE_ERROR (fake-ts 2322)');

      // Status shows running with PID
      const statusBefore = await manager.status(dir, process.env as Record<string, string>, true);
      const tsView = statusBefore.servers.find((s) => s.id === 'typescript');
      expect(tsView?.state).toBe('running');
      expect(tsView?.pid).toBeGreaterThan(0);

      // Stop removes running PID cleanly
      const stopped = await manager.stop(dir, 'typescript');
      expect(stopped).toEqual(['typescript']);
      const statusAfter = await manager.status(dir, process.env as Record<string, string>, true);
      expect(statusAfter.servers.find((s) => s.id === 'typescript')?.state).toBe('detected');
    } finally {
      await manager.closeAll();
    }
  });

  it('refuses unsupported server operations cleanly based on initialize capabilities', async () => {
    const { dir, serverPath, filePath } = makeTempWorkspace();
    const manager = createLspManager({
      files: nodeFileSystem,
      readConfig: () => ({
        enabled: true,
        diagnosticsOnEdit: true,
        servers: {
          typescript: {
            command: process.execPath,
            args: [serverPath],
            extensions: ['.ts'],
            env: { DISABLE_CALL_HIERARCHY: '1' },
          },
        },
      }),
    });

    try {
      const host = manager.forWorkspace({ cwd: dir, env: process.env as Record<string, string>, isTrusted: () => true });
      const text = fs.readFileSync(filePath, 'utf8');
      await expect(
        host.query({ operation: 'incomingCalls', filePath, text, line: 1, character: 1 }, new AbortController().signal),
      ).rejects.toThrow(/does not support incomingCalls/);
    } finally {
      await manager.closeAll();
    }
  });
});
