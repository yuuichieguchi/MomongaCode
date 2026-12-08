import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES, planProfileOf } from '@momonga/config';
import { CREDENTIAL_CAPABILITY_ENV, EXTERNAL_CLI_PATH_ENV, externalCliEnv, hostUsername } from '@momonga/foundation';
import { TEST_FENCE, createFakeClock, createFakeTimers } from '@momonga/testkit';
import type { AdapterContext, AdapterRequest, StreamEvent } from '@momonga/protocol';
import { buildCliArgs, classifyCliError, createCliSubprocessAdapter } from '../src/adapters/cli-subprocess/adapter.ts';
import type { CliChildProcess } from '../src/adapters/cli-subprocess/adapter.ts';
import { parseExternalCliStatus } from '../src/adapters/cli-subprocess/status.ts';
import { UnsupportedInputError } from '../src/adapters/shared/failures.ts';
import { createRequestValidator } from '../src/core/validation.ts';

const CLAUDE_PROFILE = planProfileOf(PLAN_PROFILES, 'claude-code');
const CLAUDE_CLI = CLAUDE_PROFILE.externalCli!;

const makeFakeChild = (script: { lines?: string[]; stderr?: string; code?: number | null; error?: NodeJS.ErrnoException; holdOpen?: boolean }) => {
  const child = new EventEmitter() as unknown as CliChildProcess & EventEmitter & { killedSignals: string[]; stdinText: string };
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  child.stdinText = '';
  stdin.on('data', (chunk: Buffer) => {
    child.stdinText += chunk.toString('utf8');
  });
  Object.assign(child, { stdin, stdout, stderr, exitCode: null, signalCode: null, killedSignals: [] });
  child.kill = (signal?: NodeJS.Signals | number) => {
    child.killedSignals.push(String(signal ?? 'SIGTERM'));
    (child as { signalCode: string | null }).signalCode = 'SIGTERM';
    stdout.end();
    stderr.end();
    child.emit('close', null);
    child.emit('exit', null);
    return true;
  };

  queueMicrotask(() => {
    if (script.error !== undefined) {
      child.emit('error', script.error);
      stdout.end();
      stderr.end();
      return;
    }
    if (script.stderr) stderr.write(script.stderr);
    for (const line of script.lines ?? []) stdout.write(`${line}\n`);
    if (!script.holdOpen) {
      stdout.end();
      stderr.end();
      (child as { exitCode: number | null }).exitCode = script.code ?? 0;
      child.emit('close', script.code ?? 0);
      child.emit('exit', script.code ?? 0);
    }
  });
  return child;
};

const makeContext = (signal: AbortSignal = new AbortController().signal): AdapterContext => ({
  signal,
  attempt: 1,
  reasoningOrigin: { own: () => undefined },
  target: { name: 'claude-code/sonnet', display: 'claude-code/sonnet', model: 'sonnet' },
  capabilities: {
    contextWindow: 200000,
    maxOutputTokens: 16384,
    toolCalling: 'native',
    structuredOutput: 'none',
    streaming: true,
    stopSequences: false,
    schemaDialect: 'json-schema-2020-12',
    tokenCounting: 'estimated',
    usageReported: true,
    maxConcurrency: 1,
    source: 'declared',
    imageInput: false,
  },
});

const collect = async (gen: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const event of gen) out.push(event);
  return out;
};

describe('external CLI status parsing', () => {
  it('detects missing CLI, active JSON login with email, and signed-out states', () => {
    expect(parseExternalCliStatus(CLAUDE_CLI, { kind: 'missing' })).toEqual({ state: 'missing', cause: CLAUDE_CLI.installHint });
    expect(parseExternalCliStatus(CLAUDE_CLI, { kind: 'exited', code: 0, stdout: JSON.stringify({ loggedIn: true, email: 'dev@example.com' }), stderr: '' })).toEqual({
      state: 'active',
      email: 'dev@example.com',
    });
    expect(parseExternalCliStatus(CLAUDE_CLI, { kind: 'exited', code: 0, stdout: JSON.stringify({ loggedIn: false }), stderr: '' })).toEqual({
      state: 'not_signed_in',
      cause: 'Not signed in; run claude auth login',
    });
    expect(parseExternalCliStatus(CLAUDE_CLI, { kind: 'exited', code: 1, stdout: '', stderr: 'not logged in' })).toEqual({
      state: 'not_signed_in',
      cause: 'Not signed in; run claude auth login',
    });
  });
});

describe('CLI subprocess adapter', () => {
  it('accepts reasoning.effort = max in the gateway create request validator', () => {
    const validator = createRequestValidator();
    const parsed = validator.parseCreate({ model: 'claude-code/fable', input: 'hello', reasoning: { effort: 'max' } });
    expect(parsed.reasoning?.effort).toBe('max');
  });

  it('builds stateless, no-tools CLI args with exact effort levels including xhigh and max', () => {
    const args = buildCliArgs(CLAUDE_CLI, 'fable', 'max', 'Be concise');
    expect(args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--tools',
      '',
      '--no-session-persistence',
      '--setting-sources',
      '',
      '--model',
      'fable',
      '--effort',
      'max',
      '--system-prompt',
      'Be concise',
    ]);
    expect(buildCliArgs(CLAUDE_CLI, 'fable', 'max', 'Be concise', { streamJsonInput: true })).toEqual([
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--tools',
      '',
      '--no-session-persistence',
      '--setting-sources',
      '',
      '--model',
      'fable',
      '--effort',
      'max',
      '--system-prompt',
      'Be concise',
    ]);
  });

  it('streams text deltas, parses usage and modelUsage, and handles envelope tool calls', async () => {
    const observed: Array<{ model: string; numbers: { contextWindow?: number; maxOutputTokens?: number } }> = [];
    const seenArgs: string[][] = [];
    const clock = createFakeClock(1_800_000_000_000);
    const adapter = createCliSubprocessAdapter({
      profile: CLAUDE_PROFILE,
      cli: CLAUDE_CLI,
      capabilities: async () => makeContext().capabilities,
      clock,
      timers: createFakeTimers(clock),
      statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
      onObservedModel: (model, numbers) => observed.push({ model, numbers }),
      spawnProcess: (_cmd, args) => {
        seenArgs.push([...args]);
        if (seenArgs.length === 1) {
          return makeFakeChild({
            lines: [
              JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } } }),
              JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'from Claude' } } }),
              JSON.stringify({
                type: 'result',
                is_error: false,
                usage: { input_tokens: 120, output_tokens: 15, cache_read_input_tokens: 30 },
                modelUsage: { 'claude-sonnet-4-6': { contextWindow: 200000, maxOutputTokens: 64000 } },
              }),
            ],
          });
        }
        return makeFakeChild({
          lines: [
            JSON.stringify({
              type: 'stream_event',
              event: {
                type: 'content_block_delta',
                delta: { type: 'text_delta', text: '```json\n{"kind":"tool_calls","calls":[{"name":"read_file","arguments":{"path":"README.md"}}]}\n```' },
              },
            }),
            JSON.stringify({ type: 'result', is_error: false, usage: { input_tokens: 50, output_tokens: 20 } }),
          ],
        });
      },
    });

    const plainReq: AdapterRequest = { model: 'sonnet', input: [{ type: 'message', role: 'user', content: 'hi' }], reasoning_effort: 'xhigh' };
    const plainEvents = await collect(adapter.create(plainReq, makeContext()));
    const completed = plainEvents.find((event) => event.type === 'response.completed');
    expect(completed?.type).toBe('response.completed');
    expect(observed).toEqual([{ model: 'claude-sonnet-4-6', numbers: { contextWindow: 200000, maxOutputTokens: 64000 } }]);
    expect(seenArgs[0]).toContain('xhigh');

    const toolReq: AdapterRequest = {
      model: 'opus',
      input: [{ type: 'message', role: 'user', content: 'read readme' }],
      tools: [{ type: 'function', name: 'read_file', description: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
      fence: TEST_FENCE,
    };
    const toolEvents = await collect(adapter.create(toolReq, makeContext()));
    expect(toolEvents.some((event) => event.type === 'response.output_item.done' && event.item.type === 'function_call' && event.item.name === 'read_file')).toBe(true);
  });

  it('classifies auth, a usage refusal text, a rate-limit text, eligibility, missing binary, and network errors into plan codes', () => {
    expect(classifyCliError(CLAUDE_CLI, CLAUDE_PROFILE, 'spawn claude ENOENT', 'ENOENT').code).toBe('sign_in_required');
    expect(classifyCliError(CLAUDE_CLI, CLAUDE_PROFILE, 'Not logged in. Please sign in').code).toBe('plan_credential_rejected');
    expect(classifyCliError(CLAUDE_CLI, CLAUDE_PROFILE, 'Rate limit exceeded (429)').code).toBe('plan_route_unavailable');
    expect(classifyCliError(CLAUDE_CLI, CLAUDE_PROFILE, "You've hit your session limit · resets 3:45pm").code).toBe('plan_usage_limit');
    expect(classifyCliError(CLAUDE_CLI, CLAUDE_PROFILE, '403 subscription not eligible').code).toBe('plan_not_eligible');
    expect(classifyCliError(CLAUDE_CLI, CLAUDE_PROFILE, 'upstream overloaded').code).toBe('plan_route_unavailable');
  });

  it('terminates the subprocess on abort', async () => {
    let spawned: ReturnType<typeof makeFakeChild> | undefined;
    const clock = createFakeClock(1_800_000_000_000);
    const adapter = createCliSubprocessAdapter({
      profile: CLAUDE_PROFILE,
      cli: CLAUDE_CLI,
      capabilities: async () => makeContext().capabilities,
      clock,
      timers: createFakeTimers(clock),
      statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
      spawnProcess: () => {
        spawned = makeFakeChild({ holdOpen: true });
        return spawned;
      },
    });
    const controller = new AbortController();
    const pending = collect(adapter.create({ model: 'haiku', input: [{ type: 'message', role: 'user', content: 'hi' }] }, makeContext(controller.signal)));
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(spawned?.killedSignals).toContain('SIGTERM');
  });

  it('builds a clean external CLI env with the user PATH while stripping gateway credentials', () => {
    const built = externalCliEnv({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/alice',
      LANG: 'en_US.UTF-8',
      HTTPS_PROXY: 'http://proxy:3128',
      [EXTERNAL_CLI_PATH_ENV]: '/Users/alice/.local/bin:/opt/homebrew/bin:/usr/bin:/bin',
      [CREDENTIAL_CAPABILITY_ENV]: 'secret-cap',
      ANTHROPIC_API_KEY: 'sk-ant-should-not-leak',
    }, hostUsername);
    expect(built['PATH']).toBe('/Users/alice/.local/bin:/opt/homebrew/bin:/usr/bin:/bin');
    expect(built['HOME']).toBe('/Users/alice');
    expect(built['HTTPS_PROXY']).toBe('http://proxy:3128');
    expect(built['USER']).toBeTruthy();
    expect(built['LOGNAME']).toBe(built['USER']);
    expect(built[EXTERNAL_CLI_PATH_ENV]).toBeUndefined();
    expect(built[CREDENTIAL_CAPABILITY_ENV]).toBeUndefined();
    expect(built['ANTHROPIC_API_KEY']).toBeUndefined();

    const withDbus = externalCliEnv({
      PATH: '/usr/bin:/bin',
      HOME: '/home/alice',
      USER: 'alice',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    }, hostUsername);
    expect(withDbus['USER']).toBe('alice');
    expect(withDbus['LOGNAME']).toBe('alice');
    expect(withDbus['DBUS_SESSION_BUS_ADDRESS']).toBe('unix:path=/run/user/1000/bus');
  });

  it('sends images as stream-json user blocks and omits --input-format for text-only requests', async () => {
    const spawned: Array<{ args: string[]; child: ReturnType<typeof makeFakeChild> }> = [];
    const clock = createFakeClock(1_800_000_000_000);
    const baseContext = makeContext();
    const imageContext: AdapterContext = {
      ...baseContext,
      capabilities: {
        ...baseContext.capabilities,
        imageInput: true,
        imageTokens: { pixelsPerToken: 750, maxTokens: 1600, minTokens: 85 },
      },
    };
    const adapter = createCliSubprocessAdapter({
      profile: CLAUDE_PROFILE,
      cli: CLAUDE_CLI,
      capabilities: async () => imageContext.capabilities,
      clock,
      timers: createFakeTimers(clock),
      statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
      spawnProcess: (_cmd, args) => {
        const child = makeFakeChild({
          lines: [
            JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Seen it' } } }),
            JSON.stringify({ type: 'result', is_error: false, usage: { input_tokens: 80, output_tokens: 10 } }),
          ],
        });
        spawned.push({ args: [...args], child });
        return child;
      },
    });

    const pngBytes = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=';
    const singleReq: AdapterRequest = {
      model: 'sonnet',
      input: [
        {
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: 'What is in this screenshot?' },
            { type: 'input_image', image_url: `data:image/png;base64,${pngBytes}` },
          ],
        },
      ],
    };
    const singleEvents = await collect(adapter.create(singleReq, imageContext));
    expect(singleEvents.some((event) => event.type === 'response.completed')).toBe(true);
    expect(spawned[0]!.args).toContain('--input-format');
    expect(spawned[0]!.args).toContain('stream-json');
    expect(spawned[0]!.child.stdinText.endsWith('\n')).toBe(true);
    expect(JSON.parse(spawned[0]!.child.stdinText.trim())).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this screenshot?' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBytes } },
        ],
      },
    });

    const multiTurnReq: AdapterRequest = {
      model: 'sonnet',
      fence: TEST_FENCE,
      input: [
        { type: 'message', role: 'user', content: 'Read shot.png' },
        { type: 'function_call', call_id: 'call_1', name: 'Read', arguments: '{"file_path":"shot.png"}' },
        {
          type: 'function_call_output',
          call_id: 'call_1',
          output: [
            { type: 'input_text', text: 'Read image shot.png' },
            { type: 'input_image', image_url: `data:image/png;base64,${pngBytes}` },
          ],
        },
      ],
    };
    await collect(adapter.create(multiTurnReq, imageContext));
    expect(spawned[1]!.args).toContain('--input-format');
    const multiParsed = JSON.parse(spawned[1]!.child.stdinText.trim()) as { type: string; message: { role: string; content: Array<{ type: string; text?: string; source?: unknown }> } };
    expect(multiParsed.type).toBe('user');
    expect(multiParsed.message.role).toBe('user');
    expect(multiParsed.message.content).toHaveLength(2);
    expect(multiParsed.message.content[0]?.type).toBe('text');
    expect(multiParsed.message.content[0]?.text).toContain('User:\nRead shot.png');
    expect(multiParsed.message.content[0]?.text).toContain('Assistant:\n');
    expect(multiParsed.message.content[0]?.text).toContain('User:\n');
    expect(multiParsed.message.content[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: pngBytes },
    });

    const textOnlyReq: AdapterRequest = {
      model: 'sonnet',
      input: [{ type: 'message', role: 'user', content: 'Plain text only' }],
    };
    await collect(adapter.create(textOnlyReq, imageContext));
    expect(spawned[2]!.args).not.toContain('--input-format');
    expect(spawned[2]!.child.stdinText).toBe('Plain text only');

    const badMediaReq: AdapterRequest = {
      model: 'sonnet',
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_image', image_url: 'data:image/bmp;base64,Qk0=' }] }],
    };
    await expect(collect(adapter.create(badMediaReq, imageContext))).rejects.toThrow(UnsupportedInputError);
    expect(spawned).toHaveLength(3);

    const compacted = await adapter.compact!(
      {
        model: 'sonnet',
        input: singleReq.input,
        momonga: { fence: TEST_FENCE },
      },
      imageContext,
    );
    expect(compacted.summary).toBe('Seen it');
    expect(spawned[3]!.args).toContain('--input-format');
  });
});

describe('a claude CLI that exits non-zero after streamed text with no sign of a limit (sign-in.md 13.9)', () => {
  it('ends with response.failed plan_route_unavailable, the stderr text and status 503 after one spawn', async () => {
    let spawns = 0;
    const clock = createFakeClock(1_800_000_000_000);
    const adapter = createCliSubprocessAdapter({
      profile: CLAUDE_PROFILE,
      cli: CLAUDE_CLI,
      capabilities: async () => makeContext().capabilities,
      clock,
      timers: createFakeTimers(clock),
      statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
      spawnProcess: () => {
        spawns += 1;
        return makeFakeChild({
          lines: [JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Partial answer ' } } })],
          stderr: 'upstream overloaded',
          code: 1,
        });
      },
    });

    const events = await collect(adapter.create({ model: 'sonnet', input: [{ type: 'message', role: 'user', content: 'hi' }] }, makeContext()));

    expect(events.some((event) => event.type === 'response.output_text.delta')).toBe(true);
    const terminal = events.at(-1);
    expect(terminal?.type).toBe('response.failed');
    expect(terminal?.type === 'response.failed' ? terminal.response.error : undefined).toMatchObject({ code: 'plan_route_unavailable', message: 'upstream overloaded', status: 503 });
    expect(spawns).toBe(1);
  });
});
