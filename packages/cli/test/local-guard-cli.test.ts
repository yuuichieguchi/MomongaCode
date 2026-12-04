import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { withTempDir } from '@momonga/testkit';
import { runModelsForm } from '../src/commands/models.ts';
import { createLocalGuardPort } from '../src/commands/local-guard-port.ts';
import { nodePorts } from '../src/node-ports.ts';
import { homeWith, shellOf } from './models-shell-harness.ts';

describe('local-guard CLI cleanup and port', () => {
  it('invokes localGuard.remove on momonga models remove and remove-server and surfaces cleanup errors on stderr', async (context) => {
    const home = homeWith(context, {
      models: {
        connections: [
          { adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.8:27b', capabilities: { contextWindow: 32768, maxOutputTokens: 8192 } }] },
          { adapter: 'local-guard', models: [{ id: 'momonga-guard-small' }, { id: 'momonga-guard-base' }, { id: 'momonga-memory-guard-small' }] },
        ],
      },
      autoMode: { classifier: 'momonga-guard/momonga-guard-small' },
      memory: { autoReviewModel: 'momonga-guard/momonga-memory-guard-small' },
    });
    const removed: string[] = [];
    const h = shellOf(home);
    h.shell.localGuard = {
      arch: 'arm64',
      inspect: async () => 'ready',
      ensure: async () => undefined,
      remove: async (modelId) => {
        removed.push(modelId);
      },
    };
    const codeSingle = await runModelsForm(h.shell, 'remove', { args: ['momonga-guard/momonga-memory-guard-small'], options: { yes: true } });
    expect(codeSingle).toBe(0);
    expect(removed).toEqual(['momonga-memory-guard-small']);
    expect(h.err()).toBe('');

    const failing = shellOf(home);
    failing.shell.localGuard = {
      arch: 'arm64',
      inspect: async () => 'ready',
      ensure: async () => undefined,
      remove: async () => {
        throw new Error('EBUSY: file is locked');
      },
    };
    const codeServer = await runModelsForm(failing.shell, 'remove-server', { args: ['momonga-guard'], options: { yes: true } });
    expect(codeServer).toBe(0);
    expect(failing.err()).toContain('EBUSY: file is locked');
  });

  it('createLocalGuardPort inspects unsupported and missing states without touching real cache', async (context) => {
    const guardRoot = path.join(withTempDir(context), 'guard');
    const ports = nodePorts('0.0.0-test', new AbortController().signal, guardRoot);
    const unsupported = createLocalGuardPort(guardRoot, 'darwin', 'ia32', ports);
    expect(await unsupported.inspect('momonga-guard-small')).toBe('unsupported');

    const missing = createLocalGuardPort(guardRoot, 'darwin', 'arm64', ports);
    expect(await missing.inspect('momonga-guard-small')).toBe('missing');
  });
});
