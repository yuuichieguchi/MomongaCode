import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createOpenResponsesAdapter, unauthenticatedSource } from '@momonga/gateway';
import { PLAN_PROFILES, planProfileOf } from '@momonga/config';
import { UNDICI_DEFAULT_LIVENESS, createFakeClock, createFakeTimers, openResponsesTextReply, startFakeOpenResponses } from '@momonga/testkit';
import { createCliSubprocessAdapter } from '../src/adapters/cli-subprocess/adapter.ts';
import type { CliChildProcess } from '../src/adapters/cli-subprocess/adapter.ts';
import { START_MS, postJson, readSse, registerCleanup, startGateway, userInput } from './gateway-helpers.ts';
import type { ConfigOverrides } from './gateway-helpers.ts';
import { REMOTE_CAPABILITIES } from './upstream-gateway-support.ts';

const CLAUDE_PROFILE = planProfileOf(PLAN_PROFILES, 'claude-code');
const CLAUDE_CLI = CLAUDE_PROFILE.externalCli!;
const CLAUDE_MODEL = 'claude-code/sonnet';
const SECOND_MODEL = 'secondary/upstream-model';
const CLAUDE_ACCOUNT = { profile: 'claude-code', account: 'claude-code' };
const RESETS_AT_SECONDS = START_MS / 1000 + 3600;

const childAfterOutput = (failureLines: readonly string[]): CliChildProcess => {
  const child = new EventEmitter() as unknown as CliChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdin.resume();
  Object.assign(child, { stdin, stdout, stderr, exitCode: null, signalCode: null });
  child.kill = () => true;
  queueMicrotask(() => {
    stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Partial answer ' } } })}\n`);
    for (const line of failureLines) stdout.write(`${line}\n`);
    stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'API Error' })}\n`);
    stdout.end();
    stderr.end();
    (child as { exitCode: number | null }).exitCode = 1;
    child.emit('close', 1);
    child.emit('exit', 1);
  });
  return child;
};

const startAfterOutputChain = async (failureLines: readonly string[]) => {
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  const claude = createCliSubprocessAdapter({
    profile: CLAUDE_PROFILE,
    cli: CLAUDE_CLI,
    capabilities: async () => REMOTE_CAPABILITIES,
    clock,
    timers,
    statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
    spawnProcess: () => childAfterOutput(failureLines),
  });
  registerCleanup(() => claude.close());
  const fake = await startFakeOpenResponses({ script: [openResponsesTextReply(['from the second model'])] });
  registerCleanup(() => fake.close());
  const second = createOpenResponsesAdapter({
    authSource: unauthenticatedSource,
    liveness: UNDICI_DEFAULT_LIVENESS,
    resolveEndpoint: async () => ({ kind: 'unix', socketPath: fake.socketPath }),
    capabilities: async () => REMOTE_CAPABILITIES,
    clock,
  });
  registerCleanup(() => second.close());
  const harness = await startGateway({
    clock,
    timers,
    adapters: { [CLAUDE_MODEL]: claude, [SECOND_MODEL]: second },
    config: {
      targets: { [CLAUDE_MODEL]: { kind: 'remote' }, [SECOND_MODEL]: { kind: 'remote' } },
      chains: { [CLAUDE_MODEL]: [CLAUDE_MODEL, SECOND_MODEL] },
      retry: { maxAttempts: 1 },
    },
  });
  return { ...harness, fake };
};

const terminalAfterOutput = async (failureLines: readonly string[]) => {
  const chain = await startAfterOutputChain(failureLines);
  const frames = await readSse(await postJson(chain.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi'), stream: true }));
  return { frames, terminal: frames.at(-1)?.data, secondRequests: chain.fake.requests.length };
};

describe('a claude CLI usage limit after streamed text ends the stream as response.failed with its code, plan and reset (sign-in.md 7.3, 13.9)', () => {
  it('ends with response.failed plan_usage_limit carrying plan and retryAfterMs after an assistant api_error usage_limit_reached', async () => {
    const assistant = JSON.stringify({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'text', text: "You've hit your session limit · resets 3:45pm" }] },
      error: 'rate_limit',
      api_error: 'usage_limit_reached',
      api_error_params: { rate_limit_info: { status: 'rejected', resetsAt: RESETS_AT_SECONDS, rateLimitType: 'five_hour' } },
    });

    const { frames, terminal, secondRequests } = await terminalAfterOutput([assistant]);

    expect(frames.some((frame) => frame.data.type === 'response.output_text.delta')).toBe(true);
    expect(terminal?.type).toBe('response.failed');
    expect(terminal?.response.error).toMatchObject({ code: 'plan_usage_limit', plan: CLAUDE_ACCOUNT, retryAfterMs: 3_600_000 });
    expect(secondRequests).toBe(0);
  });

  it('ends with response.failed plan_usage_limit carrying plan and no retryAfterMs after an assistant api_error usage_limit_reached without a reset', async () => {
    const assistant = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'API Error' }] }, parent_tool_use_id: null, error: 'rate_limit', api_error: 'usage_limit_reached', uuid: 'u-2', session_id: 's-1' });

    const { frames, terminal, secondRequests } = await terminalAfterOutput([assistant]);

    expect(frames.some((frame) => frame.data.type === 'response.output_text.delta')).toBe(true);
    expect(terminal?.type).toBe('response.failed');
    expect(terminal?.response.error).toMatchObject({ code: 'plan_usage_limit', plan: CLAUDE_ACCOUNT });
    expect('retryAfterMs' in (terminal?.response.error ?? {})).toBe(false);
    expect(secondRequests).toBe(0);
  });

  it('does not end as a usage limit after a rejected rate_limit_event alone', async () => {
    const rejected = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: RESETS_AT_SECONDS, rateLimitType: 'five_hour' } });

    const { terminal, secondRequests } = await terminalAfterOutput([rejected]);

    expect(terminal?.type).toBe('response.failed');
    expect(terminal?.response.error).toMatchObject({ code: 'plan_route_unavailable', plan: CLAUDE_ACCOUNT });
    expect(secondRequests).toBe(0);
  });

  it('does not end as a usage limit after an assistant error rate_limit alone', async () => {
    const assistant = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'API Error' }] }, parent_tool_use_id: null, error: 'rate_limit', uuid: 'u-2', session_id: 's-1' });

    const { terminal, secondRequests } = await terminalAfterOutput([assistant]);

    expect(terminal?.type).toBe('response.failed');
    expect(terminal?.response.error).toMatchObject({ code: 'plan_route_unavailable', plan: CLAUDE_ACCOUNT });
    expect(secondRequests).toBe(0);
  });
});
