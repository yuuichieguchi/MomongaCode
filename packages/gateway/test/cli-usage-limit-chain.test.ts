import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createOpenResponsesAdapter, unauthenticatedSource } from '@momonga/gateway';
import { PLAN_PROFILES, planProfileOf } from '@momonga/config';
import { DEFERRED_HEADER, STREAM_IDLE_HEADER } from '@momonga/protocol';
import { UNDICI_DEFAULT_LIVENESS, createFakeClock, createFakeTimers, openResponsesTextReply, startFakeOpenResponses } from '@momonga/testkit';
import { createCliSubprocessAdapter } from '../src/adapters/cli-subprocess/adapter.ts';
import type { CliChildProcess } from '../src/adapters/cli-subprocess/adapter.ts';
import { START_MS, postJson, readJson, readSse, registerCleanup, startGateway, userInput } from './gateway-helpers.ts';
import type { ConfigOverrides } from './gateway-helpers.ts';
import { REMOTE_CAPABILITIES } from './upstream-gateway-support.ts';

const CLAUDE_PROFILE = planProfileOf(PLAN_PROFILES, 'claude-code');
const CLAUDE_CLI = CLAUDE_PROFILE.externalCli!;
const CLAUDE_MODEL = 'claude-code/sonnet';
const SECOND_MODEL = 'secondary/upstream-model';
const USAGE_MESSAGE = 'Usage limit reached — Review your plan or usage in Claude settings.';
const CLAUDE_ACCOUNT = { profile: 'claude-code', account: 'claude-code' };
const RESETS_AT_SECONDS = START_MS / 1000 + 3600;

const USAGE_TEXT = "You've hit your session limit · resets 3:45pm";
const CAPACITY_TEXT = 'API Error: Request rejected (429) · this may be a temporary capacity issue.';

const MARKED_USAGE_LIMIT: readonly string[] = [
  JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: null,
    message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: USAGE_TEXT }] },
    error: 'rate_limit',
    api_error: 'usage_limit_reached',
    api_error_params: { rate_limit_info: { status: 'rejected', resetsAt: RESETS_AT_SECONDS, rateLimitType: 'five_hour' } },
  }),
  JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: USAGE_TEXT, api_error_status: 429, api_error: 'usage_limit_reached' }),
];

const CAPACITY_429: readonly string[] = [
  JSON.stringify({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: CAPACITY_TEXT }] }, error: 'rate_limit' }),
  JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: CAPACITY_TEXT, api_error_status: 429 }),
];

const OVERAGE_THEN_500: readonly string[] = [
  JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: RESETS_AT_SECONDS, rateLimitType: 'five_hour', isUsingOverage: true, overageStatus: 'allowed' } }),
  JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 500', api_error_status: 500 }),
];

const limitedChild = (lines: readonly string[]): CliChildProcess => {
  const child = new EventEmitter() as unknown as CliChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdin.resume();
  Object.assign(child, { stdin, stdout, stderr, exitCode: null, signalCode: null });
  child.kill = () => true;
  queueMicrotask(() => {
    for (const line of lines) stdout.write(`${line}\n`);
    stdout.end();
    stderr.end();
    (child as { exitCode: number | null }).exitCode = 1;
    child.emit('close', 1);
    child.emit('exit', 1);
  });
  return child;
};

const startClaudeChain = async (options: { second: boolean; retry?: ConfigOverrides['retry']; lines?: readonly string[] }) => {
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  let spawns = 0;
  const claude = createCliSubprocessAdapter({
    profile: CLAUDE_PROFILE,
    cli: CLAUDE_CLI,
    capabilities: async () => REMOTE_CAPABILITIES,
    clock,
    timers,
    statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
    spawnProcess: () => {
      spawns += 1;
      return limitedChild(options.lines ?? MARKED_USAGE_LIMIT);
    },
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
      chains: { [CLAUDE_MODEL]: options.second ? [CLAUDE_MODEL, SECOND_MODEL] : [CLAUDE_MODEL] },
      ...(options.retry === undefined ? {} : { retry: options.retry }),
    },
  });
  return { ...harness, fake, spawns: () => spawns };
};

describe('a claude CLI usage limit stops the request with its account and reset, like the other plan routes (sign-in.md 13.9, D6)', () => {
  it('answers 429 plan_usage_limit with plan and retry-after, and never asks the next chain member', async () => {
    const chain = await startClaudeChain({ second: true, retry: { maxAttempts: 1 } });

    const answer = await readJson(await postJson(chain.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi') }));

    expect(answer.status).toBe(429);
    expect(answer.body).toEqual({ error: { message: USAGE_MESSAGE, type: 'too_many_requests', param: null, code: 'plan_usage_limit', plan: CLAUDE_ACCOUNT } });
    expect(answer.headers['retry-after']).toBe('3600');
    expect(answer.headers[DEFERRED_HEADER]).toBeUndefined();
    expect(chain.spawns()).toBe(1);
    expect(chain.fake.requests).toHaveLength(0);
  });

  it('does not retry the CLI after a usage limit even when attempts remain', async () => {
    const chain = await startClaudeChain({ second: false, retry: { maxAttempts: 3 } });

    const answer = await readJson(await postJson(chain.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi') }));

    expect(answer.status).toBe(429);
    expect(chain.timers.pending()).toEqual([]);
    expect(chain.spawns()).toBe(1);
  });

  it('carries retry_after_ms and plan in the stream error event', async () => {
    const chain = await startClaudeChain({ second: true, retry: { maxAttempts: 1 } });

    const frames = await readSse(await postJson(chain.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi'), stream: true }, { [STREAM_IDLE_HEADER]: '60000' }));

    const [first] = frames;
    expect(first?.data).toMatchObject({ type: 'error', status: 429, retry_after_ms: 3_600_000 });
    expect(first?.data.error).toEqual({ message: USAGE_MESSAGE, type: 'too_many_requests', param: null, code: 'plan_usage_limit', plan: CLAUDE_ACCOUNT });
    expect(chain.fake.requests).toHaveLength(0);
  });

  it.each([
    ['a temporary capacity 429 with assistant error rate_limit', CAPACITY_429],
    ['a 500 after a rejected window that overage serves', OVERAGE_THEN_500],
  ])('answers %s from the next chain member, as a route failure and not a usage limit', async (_name, lines) => {
    const chain = await startClaudeChain({ second: true, retry: { maxAttempts: 1 }, lines });

    const answer = await readJson(await postJson(chain.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi') }));

    expect(answer.status).toBe(200);
    expect(chain.spawns()).toBe(1);
    expect(chain.fake.requests).toHaveLength(1);
  });

  it.each([
    ['a temporary capacity 429 with assistant error rate_limit', CAPACITY_429],
    ['a 500 after a rejected window that overage serves', OVERAGE_THEN_500],
  ])('answers %s alone in its chain as 502 plan_route_unavailable with no retry-after', async (_name, lines) => {
    const chain = await startClaudeChain({ second: false, retry: { maxAttempts: 1 }, lines });

    const answer = await readJson(await postJson(chain.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi') }));

    expect(answer.status).toBe(502);
    expect(answer.body.error).toMatchObject({ code: 'plan_route_unavailable', plan: CLAUDE_ACCOUNT });
    expect(answer.headers['retry-after']).toBeUndefined();
    expect(chain.spawns()).toBe(1);
  });
});
