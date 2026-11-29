import { describe, expect, it } from 'vitest';
import type { FakeScriptedReply } from '@momonga/testkit';
import { titleOf } from './support/cases.ts';
import { readDb } from './support/db.ts';
import { createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import { createRuntimeClient } from './support/runtime-client.ts';
import type { RuntimeClient } from './support/runtime-client.ts';
import { startStack } from './support/stack.ts';
import type { E2eStack } from './support/stack.ts';
import { chatCompletions, messagesOf, textReply, toolCallReply } from './support/upstream.ts';
import { E2E_RUN_COMPLETED_BOUND_MS, E2E_TEST_TIMEOUT_MS, until } from './support/wait.ts';

type Json = Record<string, any>;

const PLAN_ARGS = { entries: [{ content: 'inspect the code', status: 'in_progress', priority: 'high' }] };
const SHARED_FIELDS = ['model', 'tools', 'tool_choice', 'prompt_cache_key'] as const;
const TRIM = 300;

const untilStatus = async (runtime: RuntimeClient, runId: string, status: string): Promise<void> => {
  await until(async () => (await runtime.getRun(runId)).run.status === status, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: `run ${runId} is ${status}` });
};

const payloadsOf = (home: E2eHome, runId: string, type: string): Json[] =>
  readDb<{ payload_json: string }>(home.paths.databases.runtime, 'SELECT payload_json FROM events WHERE run_id = ? AND type = ? ORDER BY seq', runId, type).map(
    (row) => JSON.parse(row.payload_json) as Json,
  );

const requestBodiesOf = (home: E2eHome, runId: string): Json[] => payloadsOf(home, runId, 'model.requested').map((payload) => payload['body'] as Json);

const firstDifference = (before: readonly unknown[], after: readonly unknown[]): string | undefined => {
  for (const [index, item] of before.entries()) {
    const left = JSON.stringify(item);
    const right = JSON.stringify(after[index]) ?? 'undefined';
    if (left === right) continue;
    let at = 0;
    while (at < left.length && left[at] === right[at]) at += 1;
    return `first differing index ${index} of ${before.length}, first differing character ${at}: last request of run 1 has ...${left.slice(at, at + TRIM)}; first request of run 2 has ...${right.slice(at, at + TRIM)}`;
  }
  return undefined;
};

const expectStartsWith = (label: string, before: readonly unknown[], after: readonly unknown[]): void => {
  expect(firstDifference(before, after), label).toBeUndefined();
  expect(after.slice(0, before.length), label).toEqual(before);
};

const lastAndFirst = (home: E2eHome, stack: E2eStack, firstRunId: string, secondRunId: string, upstreamOfRun1: number) => {
  const run1 = requestBodiesOf(home, firstRunId);
  const run2 = requestBodiesOf(home, secondRunId);
  const upstream = chatCompletions(stack.fake);
  return {
    lastOutput: (payloadsOf(home, firstRunId, 'model.responded').at(-1)?.['response'] as Json)['output'] as unknown[],
    last: run1.at(-1) as Json,
    first: run2[0] as Json,
    run1Requests: run1.length,
    upstreamLast: upstream[upstreamOfRun1 - 1],
    upstreamFirst: upstream[upstreamOfRun1],
  };
};

const UPSTREAM_KEYS = ['max_completion_tokens', 'model', 'stream', 'stream_options', 'tool_choice', 'tools'];

const expectSharedPrefix = (pair: ReturnType<typeof lastAndFirst>, newTask: string): void => {
  const { last, first } = pair;
  for (const field of SHARED_FIELDS) expect(first[field], `runtime body field ${field}`).toEqual(last[field]);
  const lastCache = last['momonga']?.['cache'] as Json;
  const firstCache = first['momonga']?.['cache'] as Json;
  expect(firstCache['stable'], 'momonga.cache.stable').toBe(lastCache['stable']);
  expect(firstCache['fixed'], 'momonga.cache.fixed').toBe(lastCache['fixed']);
  expect(first['momonga']?.['fence'], 'momonga.fence').toBe(last['momonga']?.['fence']);

  const lastInput = last['input'] as unknown[];
  const firstInput = first['input'] as unknown[];
  expectStartsWith('runtime input', lastInput, firstInput);
  const rest = firstInput.slice(lastInput.length);
  expect(rest, 'items after the prefix: run 1 final output, then the new user message').toEqual([
    ...pair.lastOutput,
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: newTask }] },
  ]);

  const upstreamLast = pair.upstreamLast?.body as Json;
  const upstreamFirst = pair.upstreamFirst?.body as Json;
  const withoutMessages = (body: Json): Json => Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'messages'));
  const lastRestBody = withoutMessages(upstreamLast);
  const firstRestBody = withoutMessages(upstreamFirst);
  expect(Object.keys(upstreamLast).sort(), 'keys of the chat-completions body at the fake upstream').toEqual(['messages', ...UPSTREAM_KEYS].sort());
  expect(firstRestBody, 'upstream body without messages').toEqual(lastRestBody);
  expectStartsWith('upstream messages', messagesOf(pair.upstreamLast), messagesOf(pair.upstreamFirst));
};

const twoRuns = async (script: FakeScriptedReply[], tasks: readonly [string, string]) => {
  const home = await createE2eHome();
  const stack = await startStack({ home, script });
  const runtime = createRuntimeClient(home);
  const { session } = await runtime.createSession({ permissionMode: 'bypassPermissions' });
  const first = (await runtime.createRun(session.id, tasks[0])).run;
  await untilStatus(runtime, first.id, 'COMPLETED');
  const upstreamOfRun1 = chatCompletions(stack.fake).length;
  const second = (await runtime.createRun(session.id, tasks[1])).run;
  await untilStatus(runtime, second.id, 'COMPLETED');
  return { home, stack, runtime, first, second, upstreamOfRun1 };
};

describe('the next run shares the prompt prefix of the run before', () => {
  it(titleOf('prompt-prefix-text'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const ran = await twoRuns([textReply('first answer'), textReply('second answer')], ['Say hello', 'And again']);
    try {
      const pair = lastAndFirst(ran.home, ran.stack, ran.first.id, ran.second.id, ran.upstreamOfRun1);
      expect(pair.run1Requests).toBe(1);
      expect(ran.upstreamOfRun1).toBe(1);
      expectSharedPrefix(pair, 'And again');
    } finally {
      await ran.runtime.close();
    }
  });

  it(titleOf('prompt-prefix-tool'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const ran = await twoRuns([toolCallReply('UpdatePlan', PLAN_ARGS, 'call_1'), textReply('planned one'), textReply('second answer')], ['Plan once', 'Now summarise']);
    try {
      const pair = lastAndFirst(ran.home, ran.stack, ran.first.id, ran.second.id, ran.upstreamOfRun1);
      expect(pair.run1Requests).toBe(2);
      expect(ran.upstreamOfRun1).toBe(2);
      expectSharedPrefix(pair, 'Now summarise');
    } finally {
      await ran.runtime.close();
    }
  });
});
