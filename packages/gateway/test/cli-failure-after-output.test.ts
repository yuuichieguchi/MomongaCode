import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createOpenResponsesAdapter, unauthenticatedSource } from '@momonga/gateway';
import { PLAN_PROFILES, planProfileOf } from '@momonga/config';
import { UNDICI_DEFAULT_LIVENESS, createFakeClock, createFakeTimers, openResponsesTextReply, startFakeOpenResponses } from '@momonga/testkit';
import { createCliSubprocessAdapter } from '../src/adapters/cli-subprocess/adapter.ts';
import type { CliChildProcess } from '../src/adapters/cli-subprocess/adapter.ts';
import { START_MS, postJson, readSse, registerCleanup, startGateway, userInput } from './gateway-helpers.ts';
import { REMOTE_CAPABILITIES } from './upstream-gateway-support.ts';

const CLAUDE_PROFILE = planProfileOf(PLAN_PROFILES, 'claude-code');
const CLAUDE_MODEL = 'claude-code/sonnet';
const SECOND_MODEL = 'secondary/upstream-model';
const STDERR = 'upstream overloaded';

const overloadedAfterText = (): CliChildProcess => {
  const child = new EventEmitter() as unknown as CliChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdin.resume();
  Object.assign(child, { stdin, stdout, stderr, exitCode: null, signalCode: null });
  child.kill = () => true;
  queueMicrotask(() => {
    stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Partial answer ' } } })}\n`);
    stderr.write(STDERR);
    stdout.end();
    stderr.end();
    (child as { exitCode: number | null }).exitCode = 1;
    child.emit('close', 1);
    child.emit('exit', 1);
  });
  return child;
};

const failedAfterText = async () => {
  const clock = createFakeClock(START_MS);
  const timers = createFakeTimers(clock);
  let spawns = 0;
  const claude = createCliSubprocessAdapter({
    profile: CLAUDE_PROFILE,
    cli: CLAUDE_PROFILE.externalCli!,
    capabilities: async () => REMOTE_CAPABILITIES,
    clock,
    timers,
    statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
    spawnProcess: () => {
      spawns += 1;
      return overloadedAfterText();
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
      chains: { [CLAUDE_MODEL]: [CLAUDE_MODEL, SECOND_MODEL] },
      retry: { maxAttempts: 1 },
    },
  });
  const frames = await readSse(await postJson(harness.client, '/v1/responses', { model: CLAUDE_MODEL, input: userInput('hi'), stream: true }));
  return { frames, terminal: frames.at(-1)?.data, secondRequests: fake.requests.length, spawns };
};

describe('a claude CLI that fails after streamed text with no sign of a limit (sign-in.md 13.9)', () => {
  it('ends with response.failed plan_route_unavailable carrying the stderr text as its whole message', async () => {
    const { frames, terminal } = await failedAfterText();

    expect(frames.some((frame) => frame.data.type === 'response.output_text.delta')).toBe(true);
    expect(terminal?.type).toBe('response.failed');
    expect(terminal?.response.error).toMatchObject({ code: 'plan_route_unavailable', message: STDERR });
    expect('retryAfterMs' in (terminal?.response.error ?? {})).toBe(false);
  });

  it('is marked retryable for the runtime', async () => {
    const { terminal } = await failedAfterText();

    expect(terminal?.response.momonga?.retryable).toBe(true);
  });

  it('moves to no other chain member after output and spawns the CLI once', async () => {
    const { secondRequests, spawns } = await failedAfterText();

    expect(secondRequests).toBe(0);
    expect(spawns).toBe(1);
  });
});
