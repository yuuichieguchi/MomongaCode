import { describe, expect, it } from 'vitest';
import { defineTool } from '@momonga/tools';
import type { AnyTool } from '@momonga/tools';
import { TOKEN_SETTINGS_OFF } from './fake-settings.ts';
import { makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { normalizeFailureKey, stallSignatureOf } from '../../src/worker/loop-detection.ts';
import type { StallEventInput } from '../../src/worker/loop-detection.ts';

type Item = { type: string; role?: string; content?: unknown };

const inputOf = (body: unknown): Item[] => (body as { input: Item[] }).input;

const textOf = (item: Item | undefined): string => {
  if (item === undefined) return '';
  return typeof item.content === 'string' ? item.content : JSON.stringify(item.content);
};

const guidedEnv = async () => {
  const env = await makeEnv({ mode: 'bypassPermissions' });
  env.settings.contextValue = { ...TOKEN_SETTINGS_OFF, loopGuidance: true };
  return env;
};

const createCustomTools = (
  env: Awaited<ReturnType<typeof makeEnv>>,
  options: { bashFailAt?: Set<number>; editFailAt?: Set<number> } = {},
): { tools: AnyTool[]; counts: { bash: number; edit: number } } => {
  const counts = { bash: 0, edit: 0 };
  const bash = defineTool<Record<string, unknown>>({
    name: 'Bash',
    description: 'Run command',
    kind: 'execute',
    output: 'harness',
    sideEffect: 'exec',
    subjectKind: 'command',
    inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false },
    timeoutMs: 60_000,
    title: (input) => String(input['command']),
    subject: (input) => ({ kind: 'command', tool: 'Bash', command: String(input['command']) }),
    execute: async (input) => {
      counts.bash += 1;
      if (options.bashFailAt?.has(counts.bash)) {
        return {
          status: 'failed',
          output: `2026-12-09T10:00:0${counts.bash}.000Z ReferenceError: foo is not defined (${10 + counts.bash}ms)\nExit code 1`,
          exitCode: 1,
        };
      }
      return { status: 'completed', output: `passed: ${String(input['command'])}` };
    },
  });
  const edit = defineTool<Record<string, unknown>>({
    name: 'Edit',
    description: 'Edit file',
    kind: 'edit',
    output: 'harness',
    sideEffect: 'write',
    subjectKind: 'path',
    inputSchema: {
      type: 'object',
      properties: { file_path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } },
      required: ['file_path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
    timeoutMs: 60_000,
    title: (input) => `Edit ${String(input['file_path'])}`,
    locations: (input) => [{ path: String(input['file_path']) }],
    subject: (input) => ({ kind: 'path', tool: 'Edit', paths: [String(input['file_path'])], access: 'write' }),
    execute: async (input) => {
      counts.edit += 1;
      if (options.editFailAt?.has(counts.edit)) {
        return {
          status: 'failed',
          output: `old_string was not found in ${String(input['file_path'])}. It must match the file exactly, including whitespace and indentation.`,
        };
      }
      return { status: 'completed', output: `edited ${String(input['file_path'])}` };
    },
  });
  const others = env.toolbox.tools().filter((tool) => tool.name !== 'Bash');
  return { tools: [bash, edit, ...others], counts };
};

describe('normalizeFailureKey & stallSignatureOf', () => {
  it('strips timestamps, durations, hex addresses, and temp paths from failure output', () => {
    const a = normalizeFailureKey('2026-12-09T01:02:03.123Z TypeError: bad at 0x10ab34 (/var/folders/abc/x.ts) 12ms\nCommand failed: 1');
    const b = normalizeFailureKey('2026-12-09T09:10:11.999Z TypeError: bad at 0xdeadbeef (/var/folders/xyz/y.ts) 450 ms\nCommand failed: 1');
    expect(a).toBe(b);
    expect(a).toContain('TypeError: bad');
  });

  it('detects consecutive execute failures across intervening successful edits and resets on pass', () => {
    const makeCall = (seq: number, callId: string, name: string, rawInput: Record<string, unknown>): StallEventInput => ({
      seq,
      type: 'tool.call' as const,
      callId,
      providerCallId: callId,
      name,
      kind: name === 'Bash' ? ('execute' as const) : ('edit' as const),
      rawInput,
      title: name,
    });
    const makeDone = (seq: number, callId: string, status: 'completed' | 'failed', output: string): StallEventInput => ({
      seq,
      type: 'tool.completed' as const,
      callId,
      status,
      output,
    });
    const events = [
      makeCall(1, 'c1', 'Bash', { command: 'npm test' }),
      makeDone(2, 'c1', 'failed', 'ReferenceError: x is not defined (10ms)'),
      makeCall(3, 'c2', 'Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' }),
      makeDone(4, 'c2', 'completed', 'ok'),
      makeCall(5, 'c3', 'Bash', { command: 'npm test' }),
      makeDone(6, 'c3', 'failed', 'ReferenceError: x is not defined (25ms)'),
      makeCall(7, 'c4', 'Edit', { file_path: 'src/b.ts', old_string: 'c', new_string: 'd' }),
      makeDone(8, 'c4', 'completed', 'ok'),
      makeCall(9, 'c5', 'Bash', { command: 'npm test' }),
      makeDone(10, 'c5', 'failed', 'ReferenceError: x is not defined (41ms)'),
    ];
    const detected = stallSignatureOf({ events, threshold: 3, isExecute: (name) => name === 'Bash' });
    expect(detected).toBeDefined();
    expect(detected?.kind).toBe('execute_error');
    expect(detected?.count).toBe(3);
    expect(detected?.signature.startsWith('stall:err:')).toBe(true);
    expect(detected?.files).toEqual(['src/a.ts', 'src/b.ts']);

    const recovered = [
      ...events,
      makeCall(11, 'c6', 'Bash', { command: 'npm test' }),
      makeDone(12, 'c6', 'completed', 'all passed'),
    ];
    expect(stallSignatureOf({ events: recovered, threshold: 3, isExecute: (name) => name === 'Bash' })).toBeUndefined();
  });
});

describe('outcome-based stall detection in worker', () => {
  it('warns once on repeated execute failures with intervening edits, injects stall guidance, and stops on a further failure', async () => {
    const env = await guidedEnv();
    const { tools } = createCustomTools(env, { bashFailAt: new Set([1, 2, 3, 4]) });
    env.gateway.script.push(
      callsStep([{ callId: 'b1', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'e1', name: 'Edit', args: { file_path: 'src/app.ts', old_string: 'v1', new_string: 'v2' } }]),
      callsStep([{ callId: 'b2', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'e2', name: 'Edit', args: { file_path: 'src/app.ts', old_string: 'v2', new_string: 'v3' } }]),
      callsStep([{ callId: 'b3', name: 'Bash', args: { command: 'npm test' } }]),
      // Model responds after 3rd failure: triggers warning, Edit e3 still runs
      callsStep([{ callId: 'e3', name: 'Edit', args: { file_path: 'src/app.ts', old_string: 'v3', new_string: 'v4' } }]),
      // Next model turn sees stall guidance and runs Bash again -> fails 4th time
      callsStep([{ callId: 'b4', name: 'Bash', args: { command: 'npm test' } }]),
      // Next model response sees 4th failure -> worker stops before running e4
      callsStep([{ callId: 'e4', name: 'Edit', args: { file_path: 'src/app.ts', old_string: 'v4', new_string: 'v5' } }]),
      textStep('never reached'),
    );
    const run = await env.enqueue('Fix bug', { limits: { loopThreshold: 3 } });

    await env.runOnce(env.worker('worker-1', { toolList: () => tools }));

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'loop' });
    const warnings = env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tool_stall_warned');
    const stops = env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tool_stall_detected');
    expect(warnings).toHaveLength(1);
    expect(stops).toHaveLength(1);

    const requests = env.ofType(run.id, 'model.requested');
    const guidedRequest = requests[6]!;
    const lastItem = inputOf(guidedRequest.body).at(-1);
    expect(textOf(lastItem)).toContain('Stall warning from the runtime');
    expect(textOf(lastItem)).toContain('src/app.ts');
  });

  it('includes AdvisorConsult fromStall hint when analysis role is configured', async () => {
    const env = await guidedEnv();
    env.gateway.roles = { analysis: 'gpt-4.1' };
    const { tools } = createCustomTools(env, { bashFailAt: new Set([1, 2, 3]) });
    env.gateway.script.push(
      callsStep([{ callId: 'b1', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'b2', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'b3', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'e1', name: 'Edit', args: { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' } }]),
      textStep('stopped diagnosing'),
    );
    const run = await env.enqueue('Fix bug', { limits: { loopThreshold: 3 } });

    await env.runOnce(env.worker('worker-1', { toolList: () => tools }));

    expect(env.run(run.id)).toMatchObject({ status: 'COMPLETED' });
    const guidedRequest = env.ofType(run.id, 'model.requested').at(-1)!;
    expect(textOf(inputOf(guidedRequest.body).at(-1))).toContain('AdvisorConsult with fromStall: true');
  });

  it('warns on repeated failed Edit calls targeting the same file with guidance referencing Read outline=true', async () => {
    const env = await guidedEnv();
    const { tools } = createCustomTools(env, { editFailAt: new Set([1, 2, 3]) });
    env.gateway.script.push(
      callsStep([{ callId: 'e1', name: 'Edit', args: { file_path: 'src/target.ts', old_string: 'a', new_string: 'b' } }]),
      callsStep([{ callId: 'e2', name: 'Edit', args: { file_path: 'src/target.ts', old_string: 'c', new_string: 'd' } }]),
      callsStep([{ callId: 'e3', name: 'Edit', args: { file_path: 'src/target.ts', old_string: 'e', new_string: 'f' } }]),
      callsStep([{ callId: 'x1', name: 'Echo', args: { value: 'pause' } }]),
      textStep('done reading'),
    );
    const run = await env.enqueue('Edit file', { limits: { loopThreshold: 3 } });

    await env.runOnce(env.worker('worker-1', { toolList: () => tools }));

    expect(env.run(run.id)).toMatchObject({ status: 'COMPLETED' });
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tool_stall_warned')).toHaveLength(1);
    const guidedRequest = env.ofType(run.id, 'model.requested').at(-1)!;
    const text = textOf(inputOf(guidedRequest.body).at(-1));
    expect(text).toContain('Edit has failed 3 times in a row on the same file');
    expect(text).toContain('outline=true');
  });

  it('stops immediately without warning when loopGuidance is false', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.contextValue = { ...TOKEN_SETTINGS_OFF, loopGuidance: false };
    const { tools } = createCustomTools(env, { bashFailAt: new Set([1, 2, 3]) });
    env.gateway.script.push(
      callsStep([{ callId: 'b1', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'b2', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'b3', name: 'Bash', args: { command: 'npm test' } }]),
      callsStep([{ callId: 'b4', name: 'Bash', args: { command: 'npm test' } }]),
    );
    const run = await env.enqueue('No guidance', { limits: { loopThreshold: 3 } });

    await env.runOnce(env.worker('worker-1', { toolList: () => tools }));

    expect(env.run(run.id)).toMatchObject({ status: 'STOPPED', stopReason: 'loop' });
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tool_stall_warned')).toEqual([]);
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tool_stall_detected')).toHaveLength(1);
  });
});
