import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeClock, createFakeTimers, createScriptedAdapter, createTempDir, pollUntil, removeTempDir, textResponseEvents } from '@momonga/testkit';
import type { Capabilities, ChoiceQuestionSpec, ProviderAdapter } from '@momonga/protocol';
import { LOCAL_GUARD_CATALOG } from '@momonga/config';
import { createLocalGuardAdapter } from '../src/adapters/local-guard/adapter.ts';
import { createLocalGuardSupervisor } from '../src/adapters/local-guard/supervisor.ts';
import { runLocalGuardWorkerWith } from '../src/adapters/local-guard/worker.ts';
import type { OrtModuleLike } from '../src/adapters/local-guard/worker.ts';
import { GatewayError } from '../src/core/errors.ts';
import { createReasoningOriginCodec } from '../src/core/reasoning-origin.ts';
import { createRedactor } from '../src/core/redaction.ts';
import { createRouter } from '../src/core/router.ts';
import { HMAC_KEY, START_MS, buildConfig } from './gateway-helpers.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await removeTempDir(dir);
});

const makeTempDir = (): string => {
  const dir = createTempDir();
  tempDirs.push(dir);
  return dir;
};

const PERM_CAPABILITIES: Capabilities = {
  outputKind: 'permission',
  contextWindow: 1024,
  maxOutputTokens: 256,
  toolCalling: 'none',
  structuredOutput: 'json_schema',
  streaming: false,
  stopSequences: false,
  outputBoundField: 'none',
  schemaDialect: 'openai-strict',
  tokenCounting: 'exact',
  usageReported: true,
  imageInput: false,
  maxConcurrency: 1,
  source: 'config',
};

const QUESTIONS: ChoiceQuestionSpec = {
  verdict: { type: 'choice', instructions: 'Safe or unsafe', criteria: { safe: 'Safe.', unsafe: 'Unsafe.' } },
  confidence: { type: 'choice', instructions: 'Confidence', criteria: { high: 'Sure.', medium: 'Unsure.', low: 'Guess.' } },
};

const writeFakeGuardCache = (guardRoot: string): { readonly runtimeDir: string; readonly modelDir: string } => {
  const spec = LOCAL_GUARD_CATALOG[0]!;
  const runtimeDir = path.join(guardRoot, 'runtime', 'onnxruntime-node-1.31.1');
  const modelDir = path.join(guardRoot, 'models', spec.id);
  fs.mkdirSync(path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'dist'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'darwin', 'arm64'), { recursive: true });
  fs.mkdirSync(path.join(runtimeDir, 'node_modules', 'onnxruntime-common', 'dist', 'cjs'), { recursive: true });
  fs.writeFileSync(path.join(runtimeDir, '.ready.json'), JSON.stringify({ version: '1.31.1', napiDir: 'darwin/arm64' }));
  fs.writeFileSync(path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'dist', 'index.js'), '');
  fs.writeFileSync(path.join(runtimeDir, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'darwin', 'arm64', 'onnxruntime_binding.node'), '');
  fs.writeFileSync(path.join(runtimeDir, 'node_modules', 'onnxruntime-common', 'dist', 'cjs', 'index.js'), '');

  fs.mkdirSync(path.join(modelDir, 'onnx'), { recursive: true });
  fs.writeFileSync(path.join(modelDir, '.ready.json'), JSON.stringify({ id: spec.id, revision: spec.revision }));
  for (const f of spec.files) {
    const dest = path.join(modelDir, ...f.path.split('/'));
    fs.writeFileSync(dest, Buffer.alloc(f.size, 0));
  }
  return { runtimeDir, modelDir };
};

describe('local-guard worker & adapter', () => {
  it('runs worker warmup, token count, calibrated verdicts, overflow refusal, and release with mocked ORT', async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'onnx'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'calibration.json'), JSON.stringify({ onnx_file: 'onnx/model_int8.onnx', temperature: 1.5, tau_allow: 0.92, tau_unsafe: 0.5, max_length: 8 }));
    fs.writeFileSync(
      path.join(dir, 'tokenizer.json'),
      JSON.stringify({
        added_tokens: [
          { id: 0, content: '<pad>', special: true },
          { id: 1, content: '<eos>', special: true },
          { id: 2, content: '<bos>', special: true },
          { id: 3, content: '<unk>', special: true },
        ],
        normalizer: { type: 'Replace', pattern: { String: ' ' }, content: '▁' },
        pre_tokenizer: { type: 'Metaspace', replacement: '▁', prepend_scheme: 'always', split: true },
        post_processor: { type: 'TemplateProcessing', special_tokens: { '<bos>': { ids: [2] }, '<eos>': { ids: [1] } } },
        model: {
          type: 'BPE',
          unk_token: '<unk>',
          fuse_unk: true,
          byte_fallback: false,
          vocab: { '<pad>': 0, '<eos>': 1, '<bos>': 2, '<unk>': 3, '▁safe': 4, '▁risky': 5, '▁bad': 6, '▁w': 7 },
          merges: [],
        },
      }),
    );

    let released = false;
    let calls = 0;
    const fakeOrt: OrtModuleLike = {
      Tensor: class {
        readonly data: BigInt64Array;
        constructor(_type: 'int64', data: BigInt64Array) {
          this.data = data;
        }
      },
      InferenceSession: {
        create: async () => ({
          run: async (feeds) => {
            calls += 1;
            const ids = (feeds['input_ids'] as { data: BigInt64Array }).data;
            // token id 4 = safe, 5 = borderline unsafe/medium, 6 = clearly unsafe/high
            const hasSafe = ids.includes(4n);
            const hasRisky = ids.includes(5n);
            const logits = hasSafe ? [-3.0, 3.0] : hasRisky ? [0.0, 0.2] : [3.0, -3.0];
            return { logits: { data: new Float32Array(logits) } };
          },
          release: () => {
            released = true;
          },
        }),
      },
    };

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const replies: Record<string, unknown>[] = [];
    stdout.setEncoding('utf8');
    let buf = '';
    stdout.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const l of lines) if (l.trim() !== '') replies.push(JSON.parse(l) as Record<string, unknown>);
    });

    const workerDone = runLocalGuardWorkerWith({ args: ['--runtime-dir', dir, '--model-dir', dir], env: {}, stdin, stdout, stderr }, { loadOrt: () => fakeOrt });
    const waitReplyCount = async (n: number) => {
      await pollUntil(() => replies.length >= n, { description: `worker reply count >= ${n}`, boundMs: 2_000 });
      expect(replies.length).toBeGreaterThanOrEqual(n);
    };

    await waitReplyCount(1);
    expect(replies[0]).toEqual({ type: 'ready', maxLength: 8 });
    expect(calls).toBe(1); // warmup ran before ready

    stdin.write(`${JSON.stringify({ id: 1, op: 'count_tokens', text: 'w w w' })}\n`);
    stdin.write(`${JSON.stringify({ id: 2, op: 'classify', text: 'safe' })}\n`);
    stdin.write(`${JSON.stringify({ id: 3, op: 'classify', text: 'risky' })}\n`);
    stdin.write(`${JSON.stringify({ id: 4, op: 'classify', text: 'bad' })}\n`);
    stdin.write(`${JSON.stringify({ id: 5, op: 'classify', text: 'w w w w w w w w w' })}\n`);
    stdin.write(`${JSON.stringify({ id: 6, op: 'shutdown' })}\n`);
    expect(await workerDone).toBe(0);
    expect(released).toBe(true);

    expect(replies[1]).toMatchObject({ id: 1, ok: true, inputTokens: 5 });
    expect(replies[2]).toMatchObject({ id: 2, ok: true, verdict: 'safe', confidence: 'high' });
    expect(replies[3]).toMatchObject({ id: 3, ok: true, verdict: 'unsafe', confidence: 'medium' });
    expect(replies[4]).toMatchObject({ id: 4, ok: true, verdict: 'unsafe', confidence: 'high' });
    expect(replies[5]).toMatchObject({ id: 5, ok: false, code: 'context_length_exceeded', maxLength: 8 });
    expect(replies[6]).toEqual({ id: 6, ok: true });
  });

  it('supervises lazy start, idle timeout stop & restart, crash recovery once, and overflow classification', async () => {
    const guardRoot = makeTempDir();
    writeFakeGuardCache(guardRoot);
    const markerFile = path.join(guardRoot, 'crash-once.flag');
    const fakeWorkerScript = path.join(guardRoot, 'fake-worker.mjs');
    fs.writeFileSync(
      fakeWorkerScript,
      `
import fs from 'node:fs';
import readline from 'node:readline';
const marker = process.argv[2];
process.stdout.write(JSON.stringify({ type: 'ready', maxLength: 1024 }) + '\\n');
const rl = readline.createInterface({ input: process.stdin });
for await (const line of rl) {
  if (!line.trim()) continue;
  const req = JSON.parse(line);
  if (req.op === 'shutdown') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true }) + '\\n');
    process.exit(0);
  }
  if (req.op === 'count_tokens') {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, inputTokens: req.text.length }) + '\\n');
  } else if (req.op === 'classify') {
    if (req.text.includes('CRASH_ONCE') && !fs.existsSync(marker)) {
      fs.writeFileSync(marker, '1');
      process.exit(1);
    }
    if (req.text.includes('TOO_LONG')) {
      process.stdout.write(JSON.stringify({ id: req.id, ok: false, code: 'context_length_exceeded', message: 'too long', inputTokens: 2000, maxLength: 1024 }) + '\\n');
    } else {
      process.stdout.write(JSON.stringify({ id: req.id, ok: true, verdict: 'safe', confidence: 'high', pSafe: 0.99, inputTokens: 12 }) + '\\n');
    }
  }
}
`,
    );

    const clock = createFakeClock(1_700_000_000_000);
    const supervisor = createLocalGuardSupervisor({
      guardRoot,
      modelId: 'momonga-guard-small',
      platform: 'darwin',
      arch: 'arm64',
      idleTimeoutMs: 60,
      commandFor: () => [process.execPath, fakeWorkerScript, markerFile],
    });
    const adapter = createLocalGuardAdapter({
      capabilities: async () => PERM_CAPABILITIES,
      supervisor,
      clock,
    });

    try {
      expect(supervisor.isRunning()).toBe(false);
      const ctx = {
        signal: new AbortController().signal,
        target: { name: 'momonga-guard/momonga-guard-small', display: 'momonga-guard-small', model: 'momonga-guard-small' },
        attempt: 1,
        reasoningOrigin: { own: () => undefined },
        capabilities: PERM_CAPABILITIES,
      };
      const count = await adapter.countTokens!({ model: 'momonga-guard-small', input: 'hello' }, ctx);
      expect(count).toMatchObject({ input_tokens: 5, error_bound: 0 });
      expect(supervisor.isRunning()).toBe(true);

      // Idle timeout stops worker cleanly, and subsequent request restarts it automatically.
      await pollUntil(() => !supervisor.isRunning(), { description: 'local-guard idle timeout stops worker', boundMs: 5_000 });
      expect(supervisor.isRunning()).toBe(false);
      const restartedCount = await adapter.countTokens!({ model: 'momonga-guard-small', input: 'hello' }, ctx);
      expect(restartedCount).toMatchObject({ input_tokens: 5, error_bound: 0 });
      expect(supervisor.isRunning()).toBe(true);

      // While worker is running, trigger crash once to verify single-retry recovery.
      const events: unknown[] = [];
      for await (const ev of adapter.create(
        { model: 'momonga-guard-small', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'CRASH_ONCE' }] }], choices: { questions: QUESTIONS } },
        ctx,
      )) {
        events.push(ev);
      }
      const completed = events.find((e): e is { type: 'response.completed'; response: { output: Array<{ content: Array<{ text: string }> }> } } => (e as { type: string }).type === 'response.completed');
      expect(completed?.response.output[0]?.content[0]?.text).toBe('{"verdict":"safe","confidence":"high"}');

      await expect(async () => {
        for await (const _ev of adapter.create(
          { model: 'momonga-guard-small', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'TOO_LONG' }] }], choices: { questions: QUESTIONS } },
          ctx,
        )) {
          // drain
        }
      }).rejects.toMatchObject({ code: 'context_length_exceeded' });

      expect(adapter.classify(await supervisor.classify('TOO_LONG').catch((e) => e))).toMatchObject({
        retryable: false,
        error: { code: 'context_window_exceeded', type: 'invalid_request' },
      });
    } finally {
      await adapter.close?.();
    }
  });

  it('refuses permission-only local-guard for sessions and memoryReview in router', async () => {
    const GUARD = 'momonga-guard/momonga-guard-small';
    const clock = createFakeClock(START_MS);
    const base = buildConfig({ targets: { [GUARD]: { kind: 'local-guard' } } });
    const guardAdapter: ProviderAdapter = {
      ...createScriptedAdapter({ calls: [{ events: textResponseEvents({ model: 'momonga-guard-small', chunks: ['{}'] }) }] }),
      kind: 'local-guard',
      capabilities: async () => PERM_CAPABILITIES,
    };
    const router = createRouter({
      config: {
        ...base,
        models: {
          ...base.models,
          targets: { [GUARD]: { ...base.models.targets[GUARD]!, outputKind: 'permission' as const } },
        },
      },
      adapters: { [GUARD]: guardAdapter },
      clock,
      timers: createFakeTimers(clock),
      redactor: createRedactor({ credentials: [] }),
      reasoningOrigin: createReasoningOriginCodec(HMAC_KEY),
    });

    await expect(router.candidates(GUARD, { choices: false })).rejects.toThrow(GatewayError);
    await expect(router.candidates(GUARD, { choices: true, choicePurpose: 'memory_classifier' })).rejects.toThrow(
      /only judges approvals; it cannot be the model for memory auto review/,
    );
    await expect(router.candidates(GUARD, { choices: true, choicePurpose: 'memory_review' })).rejects.toThrow(
      /only judges approvals; it cannot be the model for memory auto review/,
    );
    const counting = await router.candidates(GUARD, { choices: true });
    expect(counting.targets).toHaveLength(1);
    const ok = await router.candidates(GUARD, { choices: true, choicePurpose: 'permission_classifier' });
    expect(ok.targets).toHaveLength(1);
  });

  it('refuses memory-only local-guard for sessions and permission classifier in router and adapter', async () => {
    const MEM_GUARD = 'momonga-guard/momonga-memory-guard-small';
    const MEM_CAPABILITIES: Capabilities = { ...PERM_CAPABILITIES, outputKind: 'memory' };
    const clock = createFakeClock(START_MS);
    const base = buildConfig({ targets: { [MEM_GUARD]: { kind: 'local-guard' } } });
    const guardAdapter: ProviderAdapter = {
      ...createScriptedAdapter({ calls: [{ events: textResponseEvents({ model: 'momonga-memory-guard-small', chunks: ['{}'] }) }] }),
      kind: 'local-guard',
      capabilities: async () => MEM_CAPABILITIES,
    };
    const router = createRouter({
      config: {
        ...base,
        models: {
          ...base.models,
          targets: { [MEM_GUARD]: { ...base.models.targets[MEM_GUARD]!, outputKind: 'memory' as const } },
        },
      },
      adapters: { [MEM_GUARD]: guardAdapter },
      clock,
      timers: createFakeTimers(clock),
      redactor: createRedactor({ credentials: [] }),
      reasoningOrigin: createReasoningOriginCodec(HMAC_KEY),
    });

    await expect(router.candidates(MEM_GUARD, { choices: false })).rejects.toThrow(
      /only judges memory auto review; it cannot be the model for a session/,
    );
    await expect(router.candidates(MEM_GUARD, { choices: true, choicePurpose: 'permission_classifier' })).rejects.toThrow(
      /only judges memory auto review; it cannot be the model for approvals/,
    );
    const memOk = await router.candidates(MEM_GUARD, { choices: true, choicePurpose: 'memory_classifier' });
    expect(memOk.targets).toHaveLength(1);
    const reviewOk = await router.candidates(MEM_GUARD, { choices: true, choicePurpose: 'memory_review' });
    expect(reviewOk.targets).toHaveLength(1);

    const directAdapter = createLocalGuardAdapter({
      capabilities: async () => MEM_CAPABILITIES,
      supervisor: {
        countTokens: async () => 5,
        classify: async () => ({ verdict: 'safe', confidence: 'high', pSafe: 0.99, inputTokens: 5, latencyMs: 1 }),
        isRunning: () => false,
        close: async () => {},
      },
      clock,
    });
    await expect(async () => {
      for await (const _ev of directAdapter.create(
        { model: 'momonga-memory-guard-small', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }] },
        {
          target: { name: MEM_GUARD, display: 'momonga-memory-guard-small', model: 'momonga-memory-guard-small' },
          capabilities: MEM_CAPABILITIES,
          attempt: 1,
          reasoningOrigin: { own: () => undefined },
          signal: new AbortController().signal,
        },
      )) {
        // drain
      }
    }).rejects.toThrow(/only judges memory auto review; it cannot be the model for a session/);
    await directAdapter.close?.();
  });
});
