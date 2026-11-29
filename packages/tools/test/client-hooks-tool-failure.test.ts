import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PermissionSubject } from '@momonga/policy';
import type { CallOutcome, ToolContext, ToolHooks } from '@momonga/tools';
import { call, makeHarness, makeTool, toolSetOf } from './harness.ts';
import { ruleFor } from './helpers.ts';

type FailureCall = { callId: string; toolName: string; input: unknown; error: string };

const recordingHooks = () => {
  const failures: FailureCall[] = [];
  const posts: string[] = [];
  const hooks = {
    matchesPreToolUse: () => false,
    preToolUse: async () => undefined,
    postToolUse: async ({ callId }: { callId: string }) => {
      posts.push(callId);
      return undefined;
    },
    postToolUseFailure: async (failure: FailureCall) => {
      failures.push(failure);
    },
  } as ToolHooks;
  return { hooks, failures, posts };
};

const COMMAND_SCHEMA = {
  type: 'object',
  properties: { command: { type: 'string' }, network: { type: 'string' } },
  required: ['command'],
  additionalProperties: false,
} as const;

const toolsOf = (harness: ReturnType<typeof makeHarness>) => {
  const echo = makeTool('Echo', { execute: async () => ({ status: 'failed' as const, output: 'echo broke' }) });
  const slow = makeTool('Slow', {
    timeoutMs: 30,
    execute: (_input, ctx: ToolContext) =>
      new Promise((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve({ status: 'failed', output: 'aborted by signal' }), { once: true });
      }),
  });
  const bash = makeTool('Bash', {
    kind: 'execute',
    sideEffect: 'exec',
    subjectKind: 'command',
    inputSchema: COMMAND_SCHEMA,
    subject: (given): Extract<PermissionSubject, { kind: 'command' }> => ({
      kind: 'command',
      tool: 'Bash',
      command: String(given['command']),
      ...(given['network'] === 'open' ? { network: 'open' as const } : {}),
    }),
    execute: async () => ({ status: 'failed' as const, output: 'ran and failed' }),
  });
  const write = makeTool('Write', {
    kind: 'edit',
    sideEffect: 'write',
    subjectKind: 'path',
    inputSchema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'], additionalProperties: false },
    subject: (): Extract<PermissionSubject, { kind: 'path' }> => ({ kind: 'path', tool: 'Write', paths: [path.join(harness.layout.project, 'a.txt')], access: 'write' }),
    execute: async () => ({ status: 'failed' as const, output: 'write failed' }),
  });
  return [echo, slow, bash, write];
};

const outputOf = (outcome: CallOutcome | undefined): string => {
  if (outcome?.kind !== 'result') throw new Error(`expected a result outcome, got ${outcome?.kind}`);
  return outcome.result.output;
};

describe('§6.1 the executor reports a call that was tried and did not complete as PostToolUseFailure', () => {
  it('reports a failed call with its result text as error', async () => {
    const harness = makeHarness();
    const { hooks, failures, posts } = recordingHooks();
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(...toolsOf(harness)), [call('c1', 'Echo', { value: 'v' })], { hooks, mode: 'bypassPermissions' }));
    expect(outputOf(outcome)).toBe('echo broke');
    expect(failures).toEqual([{ callId: 'c1', toolName: 'Echo', input: { value: 'v' }, error: 'echo broke' }]);
    expect(posts).toEqual([]);
  });

  it('reports a timed out call with its timeout text as error', async () => {
    const harness = makeHarness();
    const { hooks, failures } = recordingHooks();
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(...toolsOf(harness)), [call('c1', 'Slow', { value: 'v' })], { hooks, mode: 'bypassPermissions' }));
    expect(outputOf(outcome)).toBe('Slow timed out after 30 ms');
    expect(failures).toEqual([{ callId: 'c1', toolName: 'Slow', input: { value: 'v' }, error: 'Slow timed out after 30 ms' }]);
  });

  it('reports a call of an unknown tool with its result text as error', async () => {
    const harness = makeHarness();
    const { hooks, failures } = recordingHooks();
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(...toolsOf(harness)), [call('c1', 'NoSuchTool', { a: 1 })], { hooks, mode: 'bypassPermissions' }));
    expect(failures).toEqual([{ callId: 'c1', toolName: 'NoSuchTool', input: { a: 1 }, error: outputOf(outcome) }]);
  });
  it('reports a call of an unknown tool also when the executor is given the offered tools, with the text main gives', async () => {
    const harness = makeHarness();
    const { hooks, failures } = recordingHooks();
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(...toolsOf(harness)), [call('c1', 'NoSuchTool', { a: 1 })], { hooks, mode: 'bypassPermissions', offered: { tools: ['Echo', 'Write'], catalog: [] } }));
    const text = 'Tool "NoSuchTool" was not offered in the request that produced this call, so it cannot run. Available tools: Echo, Write';
    expect(outputOf(outcome)).toBe(text);
    expect(failures).toEqual([{ callId: 'c1', toolName: 'NoSuchTool', input: { a: 1 }, error: text }]);
  });
});

describe('§6.1 a call refused by a decision gets no PostToolUseFailure', () => {
  const failedCallBeside = async (refused: ReturnType<typeof call>, extra: Record<string, unknown>, hooksOverride?: Partial<ToolHooks>) => {
    const harness = makeHarness();
    const recorded = recordingHooks();
    const hooks = { ...recorded.hooks, ...hooksOverride } as ToolHooks;
    const outcomes = await harness.executor.runBatch(
      await harness.input(await toolSetOf(...toolsOf(harness)), [refused, call('c2', 'Echo', { value: 'v' })], { hooks, ...(typeof extra['rules'] === 'function' ? { ...extra, rules: (extra['rules'] as (h: typeof harness) => unknown)(harness) } : extra) }),
    );
    return { outcomes, failures: recorded.failures };
  };

  it('none for a call a PreToolUse hook denied', async () => {
    const { outcomes, failures } = await failedCallBeside(call('c1', 'Write', { file_path: 'a.txt' }), { mode: 'bypassPermissions' }, {
      matchesPreToolUse: (name: string) => name === 'Write',
      preToolUse: async () => ({ decision: 'deny', reason: 'frozen' }),
    });
    expect(outcomes[0]).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'hook' } } });
    expect(failures.map((failure) => failure.callId)).toEqual(['c2']);
  });

  it('none for a call a rule denied', async () => {
    const { outcomes, failures } = await failedCallBeside(call('c1', 'Bash', { command: 'make build' }), { mode: 'bypassPermissions', rules: (harness: ReturnType<typeof makeHarness>) => [ruleFor(harness.layout)('deny', 'Bash(make build)')] });
    expect(outcomes[0]).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'rule' } } });
    expect(failures.map((failure) => failure.callId)).toEqual(['c2']);
  });

  it('none for a call the mode refused', async () => {
    const { outcomes, failures } = await failedCallBeside(call('c1', 'Write', { file_path: 'a.txt' }), { mode: 'plan' });
    expect(outcomes[0]).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'mode' } } });
    expect(failures.map((failure) => failure.callId)).toEqual(['c2']);
  });

  it('none for a call whose network the sandbox setting refused', async () => {
    const { outcomes, failures } = await failedCallBeside(call('c1', 'Bash', { command: 'npm install', network: 'open' }), { mode: 'bypassPermissions', sandboxNetwork: 'deny' });
    expect(outcomes[0]).toMatchObject({ kind: 'result', result: { status: 'failed', denial: { source: 'setting' } } });
    expect(failures.map((failure) => failure.callId)).toEqual(['c2']);
  });
  it('none for a call refused for its arguments', async () => {
    const { outcomes, failures } = await failedCallBeside(call('c1', 'Bash', { network: 'open' }), { mode: 'bypassPermissions' });
    expect(outcomes[0]).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect(failures.map((failure) => failure.callId)).toEqual(['c2']);
  });

  it('none for a call to a tool that was not offered', async () => {
    const { outcomes, failures } = await failedCallBeside(call('c1', 'Write', { file_path: 'a.txt' }), { mode: 'bypassPermissions', offered: { tools: ['Echo'], catalog: [] } });
    expect(outputOf(outcomes[0])).toContain('was not offered');
    expect(failures.map((failure) => failure.callId)).toEqual(['c2']);
  });
});

describe('§6.1 a call that was not tried or that completed gets no PostToolUseFailure', () => {
  it('none for a cancelled call', async () => {
    const harness = makeHarness();
    const { hooks, failures } = recordingHooks();
    const controller = new AbortController();
    controller.abort();
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(...toolsOf(harness)), [call('c1', 'Echo', { value: 'v' })], { hooks, mode: 'bypassPermissions', signal: controller.signal }));
    expect(outputOf(outcome)).toBe('Echo was cancelled');
    expect(failures).toEqual([]);
  });

  it('none for a call a PreToolUse halt stopped, beside the call that carried the halt', async () => {
    const harness = makeHarness();
    const recorded = recordingHooks();
    const hooks = { ...recorded.hooks, matchesPreToolUse: () => true, preToolUse: async () => ({ halt: { reason: 'stop now' } }) } as ToolHooks;
    const outcomes = await harness.executor.runBatch(await harness.input(await toolSetOf(...toolsOf(harness)), [call('c1', 'Write', { file_path: 'a.txt' }), call('c2', 'Write', { file_path: 'a.txt' })], { hooks, mode: 'bypassPermissions' }));
    expect(outcomes.map((outcome) => outcome.kind === 'result' && outcome.result.status)).toEqual(['failed', 'failed']);
    expect(recorded.failures).toEqual([]);
  });

  it('none for a timed out call that reconciles as already applied', async () => {
    const harness = makeHarness();
    const { hooks, failures } = recordingHooks();
    const applied = makeTool('Applied', {
      kind: 'edit',
      sideEffect: 'write',
      subjectKind: 'none',
      timeoutMs: 30,
      execute: (_input, ctx: ToolContext) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve({ status: 'failed', output: 'aborted by signal' }), { once: true });
        }),
      reconcile: async () => ({ outcome: 'already_applied', output: 'it was written' }),
    });
    const [outcome] = await harness.executor.runBatch(await harness.input(await toolSetOf(applied), [call('c1', 'Applied', {})], { hooks, mode: 'bypassPermissions' }));
    expect(outcome).toMatchObject({ kind: 'result', reconciled: 'already_applied', result: { status: 'completed' } });
    expect(failures).toEqual([]);
  });
});
