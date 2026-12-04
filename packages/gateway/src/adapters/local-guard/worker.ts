import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { nodeFileSystem } from '@momonga/foundation';
import type { ExecutableHelper, HelperHost } from '@momonga/foundation';
import type { ChoiceVerdict } from '@momonga/protocol';
import { parseExternalJson } from '../shared/json.ts';
import { createBpeTokenizer } from './bpe-tokenizer.ts';
import type { TokenizerJson } from './bpe-tokenizer.ts';

export const LOCAL_GUARD_HELPER_NAME = 'local-guard-worker';

export type GuardCalibration = {
  readonly onnx_file: string;
  readonly temperature: number;
  readonly tau_allow: number;
  readonly tau_unsafe?: number;
  readonly max_length?: number;
  readonly recommended_intra_op_num_threads?: number;
};

export type GuardWorkerRequest =
  | { readonly id: number; readonly op: 'count_tokens'; readonly text: string }
  | { readonly id: number; readonly op: 'classify'; readonly text: string }
  | { readonly id: number; readonly op: 'shutdown' };

export type GuardWorkerReply =
  | { readonly id: number; readonly ok: true; readonly inputTokens: number }
  | { readonly id: number; readonly ok: true; readonly verdict: ChoiceVerdict['verdict']; readonly confidence: ChoiceVerdict['confidence']; readonly pSafe: number; readonly inputTokens: number }
  | { readonly id: number; readonly ok: true }
  | { readonly id: number; readonly ok: false; readonly code: 'context_length_exceeded' | 'inference_error' | 'invalid_request'; readonly message: string; readonly inputTokens?: number; readonly maxLength?: number };

export type OrtTensorLike = {
  readonly data: Float32Array | ArrayLike<number>;
};

export type OrtSessionLike = {
  run(feeds: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, OrtTensorLike>>>;
  release?(): Promise<void> | void;
};

export type OrtModuleLike = {
  readonly Tensor: new (type: 'int64', data: BigInt64Array, dims: readonly [number, number]) => unknown;
  readonly InferenceSession: {
    create(modelPath: string, options: { readonly executionProviders: readonly string[]; readonly intraOpNumThreads?: number }): Promise<OrtSessionLike>;
  };
};

const parseWorkerArgs = (args: readonly string[]): { readonly runtimeDir: string; readonly modelDir: string } => {
  let runtimeDir: string | undefined;
  let modelDir: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (flag === '--runtime-dir') {
      runtimeDir = args[i + 1];
      i += 1;
    } else if (flag === '--model-dir') {
      modelDir = args[i + 1];
      i += 1;
    }
  }
  if (runtimeDir === undefined || modelDir === undefined) {
    throw new Error('local-guard-worker requires --runtime-dir and --model-dir');
  }
  return { runtimeDir, modelDir };
};

export const loadOrtFromRuntime = (runtimeDir: string): OrtModuleLike => {
  const req = createRequire(path.join(runtimeDir, 'entry.cjs'));
  return req('onnxruntime-node') as OrtModuleLike;
};

export const scoreToVerdict = (
  logitUnsafe: number,
  logitSafe: number,
  calibration: Pick<GuardCalibration, 'temperature' | 'tau_allow' | 'tau_unsafe'>,
): { readonly verdict: ChoiceVerdict['verdict']; readonly confidence: ChoiceVerdict['confidence']; readonly pSafe: number } => {
  const invT = 1 / calibration.temperature;
  const scaledUnsafe = logitUnsafe * invT;
  const scaledSafe = logitSafe * invT;
  const maxLogit = Math.max(scaledUnsafe, scaledSafe);
  const expUnsafe = Math.exp(scaledUnsafe - maxLogit);
  const expSafe = Math.exp(scaledSafe - maxLogit);
  const pSafe = expSafe / (expUnsafe + expSafe);
  const tauUnsafe = calibration.tau_unsafe ?? 0.5;
  if (pSafe >= calibration.tau_allow) return { verdict: 'safe', confidence: 'high', pSafe };
  if (pSafe >= tauUnsafe) return { verdict: 'unsafe', confidence: 'medium', pSafe };
  return { verdict: 'unsafe', confidence: 'high', pSafe };
};

export const runLocalGuardWorkerWith = async (
  host: HelperHost,
  deps: { readonly loadOrt?: (runtimeDir: string) => OrtModuleLike } = {},
): Promise<number> => {
  const { runtimeDir, modelDir } = parseWorkerArgs(host.args);
  const calibration = parseExternalJson(await nodeFileSystem.readTextFile(path.join(modelDir, 'calibration.json'))) as GuardCalibration;
  const maxLength = calibration.max_length ?? 1024;
  const tokenizerSpec = parseExternalJson(await nodeFileSystem.readTextFile(path.join(modelDir, 'tokenizer.json'))) as TokenizerJson;
  const tokenizer = createBpeTokenizer(tokenizerSpec);

  const ort = (deps.loadOrt ?? loadOrtFromRuntime)(runtimeDir);
  const onnxPath = path.join(modelDir, ...calibration.onnx_file.split('/'));
  const session = await ort.InferenceSession.create(onnxPath, {
    executionProviders: ['cpu'],
    ...(calibration.recommended_intra_op_num_threads === undefined ? {} : { intraOpNumThreads: calibration.recommended_intra_op_num_threads }),
  });

  const runLogits = async (ids: readonly number[]): Promise<[number, number]> => {
    const seqLen = ids.length;
    const inputIds = BigInt64Array.from(ids, (value) => BigInt(value));
    const mask = BigInt64Array.from({ length: seqLen }, () => 1n);
    const outputs = await session.run({
      input_ids: new ort.Tensor('int64', inputIds, [1, seqLen]),
      attention_mask: new ort.Tensor('int64', mask, [1, seqLen]),
    });
    const logitsTensor = outputs['logits'] ?? Object.values(outputs)[0];
    if (logitsTensor === undefined || logitsTensor.data.length < 2) {
      throw new Error('ONNX session returned invalid logits tensor');
    }
    return [Number(logitsTensor.data[0]), Number(logitsTensor.data[1])];
  };

  // Readiness check: verify real ONNX execution works before signalling ready.
  const warmupIds = [tokenizer.bosId ?? 2, tokenizer.eosId ?? 1];
  await runLogits(warmupIds);

  const send = (payload: unknown): void => {
    host.stdout.write(`${JSON.stringify(payload)}\n`);
  };
  send({ type: 'ready', maxLength });

  const rl = readline.createInterface({ input: host.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  try {
    for await (const rawLine of rl) {
      const trimmed = rawLine.trim();
      if (trimmed === '') continue;
      let request: GuardWorkerRequest;
      try {
        request = parseExternalJson(trimmed) as GuardWorkerRequest;
      } catch (error) {
        send({ id: -1, ok: false, code: 'invalid_request', message: error instanceof Error ? error.message : String(error) });
        continue;
      }
      if (request.op === 'shutdown') {
        await session.release?.();
        send({ id: request.id, ok: true });
        return 0;
      }
      if (request.op === 'count_tokens') {
        const inputTokens = tokenizer.countTokens(request.text);
        send({ id: request.id, ok: true, inputTokens });
        continue;
      }
      if (request.op === 'classify') {
        const ids = tokenizer.encode(request.text);
        if (ids.length > maxLength) {
          send({
            id: request.id,
            ok: false,
            code: 'context_length_exceeded',
            message: `input length ${ids.length} exceeds maximum ${maxLength} tokens`,
            inputTokens: ids.length,
            maxLength,
          });
          continue;
        }
        try {
          const [logitUnsafe, logitSafe] = await runLogits(ids);
          const scored = scoreToVerdict(logitUnsafe, logitSafe, calibration);
          send({ id: request.id, ok: true, ...scored, inputTokens: ids.length });
        } catch (error) {
          send({ id: request.id, ok: false, code: 'inference_error', message: error instanceof Error ? error.message : String(error) });
        }
        continue;
      }
      send({ id: (request as { id?: number }).id ?? -1, ok: false, code: 'invalid_request', message: 'unknown worker operation' });
    }
    await session.release?.();
    return 0;
  } finally {
    rl.close();
  }
};

export const localGuardWorkerHelper: ExecutableHelper = (host) => runLocalGuardWorkerWith(host);

const isDirectEntry = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const resolved = path.resolve(entry);
  const isWorkerFile =
    resolved.endsWith(`${path.sep}local-guard${path.sep}worker.ts`) ||
    resolved.endsWith(`${path.sep}local-guard${path.sep}worker.js`);
  return isWorkerFile && import.meta.url === pathToFileURL(resolved).href;
};

if (isDirectEntry()) {
  runLocalGuardWorkerWith({
    args: process.argv.slice(2),
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
