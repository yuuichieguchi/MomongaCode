import { describe, expect, it, vi } from 'vitest';
import type { PermissionMode } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import type { AutoClassifier, CallOutcome } from '@momonga/tools';
import { installedPowerShellGrammarBytes } from '../../../../scripts/powershell-grammar-assets.ts';
import { loadPowerShellGrammar } from '../../../tools/src/powershell/grammar.ts';
import type { PowerShellGrammarBytes } from '../../../tools/src/powershell/grammar.ts';
import { call, makeHarness, toolSetOf } from '../../../tools/test/harness.ts';
import { placeFor, powerShellTool, rulesOf } from '../../../tools/test/powershell-call-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

type GrammarSource = () => PowerShellGrammarBytes | Promise<PowerShellGrammarBytes>;

type GrammarStart = (input: { platform: NodeJS.Platform; grammar: GrammarSource; warn(text: string): void; signal: AbortSignal }) => Promise<void>;

const liveSignal = (): AbortSignal => new AbortController().signal;

const neverSettling: GrammarSource = () => new Promise<PowerShellGrammarBytes>(() => undefined);

const grammarStart = async (): Promise<GrammarStart> => {
  const module = (await import('../../src/process/powershell-grammar-start.ts').catch(() => ({}))) as { installPowerShellGrammarAtStart?: GrammarStart };
  if (module.installPowerShellGrammarAtStart === undefined) throw new Error('powershell-grammar-start.ts does not export installPowerShellGrammarAtStart');
  return module.installPowerShellGrammarAtStart;
};

const countingSource = (bytes: () => PowerShellGrammarBytes): { source: GrammarSource; asked: () => number } => {
  let asked = 0;
  return {
    source: () => {
      asked += 1;
      return bytes();
    },
    asked: () => asked,
  };
};

const allowingClassifier: AutoClassifier = { classify: async () => 'allow' };

type Seen = 'asks a person only' | 'asks, a policy may answer' | 'refused' | string;

const seenOf = (outcome: CallOutcome | undefined, spawned: number): Seen => {
  if (spawned !== 0) return `ran ${spawned} times`;
  if (outcome?.kind === 'needs_approval') return outcome.decision.humanOnly === true ? 'asks a person only' : 'asks, a policy may answer';
  if (outcome?.kind === 'result' && outcome.result.denial !== undefined) return 'refused';
  return `unexpected ${JSON.stringify(outcome)}`;
};

const removeItem = async (callId: string, mode: PermissionMode, deny: boolean): Promise<Seen> => {
  const harness = makeHarness();
  const place = await placeFor(harness, rulesOf(harness, deny ? [['deny', 'Bash(Remove-Item:*)']] : []));
  const tools = await toolSetOf(await powerShellTool());
  const extra = { ...place.extra, mode, ...(mode === 'auto' ? { classifier: allowingClassifier } : {}) };
  const [outcome] = await harness.executor.runBatch(await harness.input(tools, [call(callId, 'PowerShell', { command: 'Remove-Item x' })], extra as never));
  return seenOf(outcome, place.spawned.length);
};

describe('the PowerShell grammar at runtime start (W7, plan §2)', () => {
  for (const platform of ['darwin', 'linux', 'freebsd'] as const) {
    it(`${platform}: the grammar source is never asked and nothing is logged`, async () => {
      const start = await grammarStart();
      const { source, asked } = countingSource(installedPowerShellGrammarBytes);
      const warnings: string[] = [];
      await start({ platform, grammar: source, warn: (text) => warnings.push(text), signal: liveSignal() });
      expect(asked()).toBe(0);
      expect(warnings).toEqual([]);
    });
  }

  it('win32, a source that throws: one warn line with its message, the start goes on, and the analysis is not installed', async () => {
    const start = await grammarStart();
    const message = 'the embedded asset tree-sitter-powershell.wasm does not match the checksum in powershell-grammar-manifest.json: reinstall momonga';
    const warnings: string[] = [];
    await start({
      platform: 'win32',
      grammar: () => {
        throw new Error(message);
      },
      warn: (text) => warnings.push(text),
      signal: liveSignal(),
    });
    expect(warnings).toEqual([message]);
    expect(await removeItem('grammar-throwing-source', 'manual', true)).toBe('asks a person only');
  });

  it('win32, a load that fails: one warn line with the load error message, the start goes on, and the analysis is not installed', async () => {
    const start = await grammarStart();
    const bytes = { runtime: installedPowerShellGrammarBytes().runtime, grammar: new TextEncoder().encode('not a wasm module') };
    const loadError = await loadPowerShellGrammar(bytes).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    expect(loadError === undefined).toBe(false);
    const warnings: string[] = [];
    await start({ platform: 'win32', grammar: () => bytes, warn: (text) => warnings.push(text), signal: liveSignal() });
    expect(warnings).toEqual([loadError?.message]);
    expect(await removeItem('grammar-failing-load', 'manual', true)).toBe('asks a person only');
  });

  for (const [mode, expected] of [
    ['manual', 'asks a person only'],
    ['auto', 'asks a person only'],
    ['bypassPermissions', 'refused'],
  ] as const) {
    it(`(unchanged) not installed, a deny rule Bash(Remove-Item:*) that could match Remove-Item x in ${mode}: ${expected} (decide.ts unanalysedUnderDeny)`, async () => {
      expect(await removeItem(`grammar-uninstalled-deny-${mode}`, mode, true)).toBe(expected);
    });
  }

  it('(unchanged) not installed, no rule, Remove-Item x in manual: it asks (sandboxedDefault)', async () => {
    expect(await removeItem('grammar-uninstalled-unruled', 'manual', false)).toBe('asks, a policy may answer');
  });

  it('win32, a source that never settles and a start signal that aborts: rejects with the signal reason, no warn line, and the analysis is not installed (S1)', async () => {
    const start = await grammarStart();
    const controller = new AbortController();
    const warnings: string[] = [];
    const starting = start({ platform: 'win32', grammar: neverSettling, warn: (text) => warnings.push(text), signal: controller.signal });
    const stopping = new Error('the runtime start is being torn down');
    controller.abort(stopping);
    expect(await starting.then(() => 'resolved', (error: unknown) => error)).toBe(stopping);
    expect(warnings).toEqual([]);
    expect(await removeItem('grammar-aborted-pending', 'manual', true)).toBe('asks a person only');
  });

  it('win32, a start signal already aborted: rejects with the signal reason, no warn line, and the analysis is not installed (S1)', async () => {
    const start = await grammarStart();
    const controller = new AbortController();
    const stopping = new Error('the runtime start was torn down before the grammar');
    controller.abort(stopping);
    const warnings: string[] = [];
    const starting = start({ platform: 'win32', grammar: neverSettling, warn: (text) => warnings.push(text), signal: controller.signal });
    expect(await starting.then(() => 'resolved', (error: unknown) => error)).toBe(stopping);
    expect(warnings).toEqual([]);
    expect(await removeItem('grammar-aborted-before', 'manual', true)).toBe('asks a person only');
  });

  it('win32: installed once at start from the source, so the deny rule now refuses Remove-Item x in manual', async () => {
    const start = await grammarStart();
    const { source, asked } = countingSource(installedPowerShellGrammarBytes);
    const warnings: string[] = [];
    await start({ platform: 'win32', grammar: source, warn: (text) => warnings.push(text), signal: liveSignal() });
    expect(asked()).toBe(1);
    expect(warnings).toEqual([]);
    expect(await removeItem('grammar-installed-deny', 'manual', true)).toBe('refused');
  });
});
