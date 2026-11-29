import { describe, expect, it } from 'vitest';
import type { UdsClient } from '@momonga/foundation';
import { waitFor } from '@momonga/testkit';
import type { FakeChatCompletionsServer, FakeScriptedReply } from '@momonga/testkit';
import { readSse, startGateway, userInput } from './gateway-helpers.ts';
import { makeAdapter, startFake } from './cc-support.ts';

const ADMISSION_TIMEOUT_MS = 5000;
const UPSTREAM_ARRIVAL_BOUND_MS = 10_000;
const MODEL = 'fm/system';
const singleSlot = { chains: { [MODEL]: [MODEL] }, targets: { [MODEL]: { maxConcurrency: 1, admissionTimeoutMs: ADMISSION_TIMEOUT_MS } } };

const textReply = (text: string): FakeScriptedReply => ({
  kind: 'stream',
  chunks: [{ delta: { role: 'assistant', content: text } }, { delta: {}, finishReason: 'stop' }],
});

const completions = (fake: FakeChatCompletionsServer) => fake.requests.filter((request) => request.method === 'POST' && request.path === '/v1/chat/completions');

const userTextsOf = (fake: FakeChatCompletionsServer): string[] =>
  completions(fake).map((request) => {
    const messages = (request.body as { messages: { role: string; content: unknown }[] }).messages;
    const last = messages.filter((message) => message.role === 'user').at(-1);
    return typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content);
  });

const startSingleSlotGateway = async (script: FakeScriptedReply[]) => {
  const fake = await startFake({ scenario: 'tools-ok', maxConcurrency: 4, overflow: 'queue', script });
  const harness = await startGateway({ adapters: { [MODEL]: makeAdapter(fake) }, config: singleSlot });
  return { fake, ...harness };
};

type Sent = { settled: Promise<unknown> };

const send = (client: UdsClient, text: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Awaited<ReturnType<UdsClient['request']>>> =>
  client.request({
    method: 'POST',
    path: '/v1/responses',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model: MODEL, stream: true, input: userInput(text) }),
    ...(signal === undefined ? {} : { signal }),
  });

const sendAbortable = (client: UdsClient, text: string, signal: AbortSignal): Sent => ({
  settled: send(client, text, {}, signal).then(
    async (response) => {
      try {
        await response.text();
      } catch (error) {
        return error;
      }
      return 'ended';
    },
    (error: unknown) => error,
  ),
});

const completedText = async (pending: ReturnType<typeof send>): Promise<string> => {
  const frames = await readSse(await pending);
  const terminal = frames.at(-1)?.data;
  expect(terminal?.type).toBe('response.completed');
  return (terminal.response.output as any[])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content as any[])
    .map((part) => String(part.text ?? ''))
    .join('');
};

const admissionWaiting = (timers: { pending(): readonly { delayMs: number }[] }): boolean => timers.pending().some((timer) => timer.delayMs === ADMISSION_TIMEOUT_MS);

describe('a keyless streaming request whose client closes the connection', () => {
  it('releases the single model slot it holds, so the waiting keyed request reaches the upstream and completes', async () => {
    const { fake, client, timers } = await startSingleSlotGateway([textReply('keyed answer')]);
    const hold = fake.hold();
    try {
      const keylessClient = new AbortController();
      const keyless = sendAbortable(client, 'keyless suggestion', keylessClient.signal);
      await hold.waitForRequest({ timeoutMs: UPSTREAM_ARRIVAL_BOUND_MS, description: 'the keyless request at the upstream' });

      const keyed = send(client, 'keyed run step', { 'idempotency-key': 'keyed-run-step-1' });
      await waitFor(() => admissionWaiting(timers), { description: 'the keyed request waiting for admission' });
      expect(userTextsOf(fake)).toEqual(['keyless suggestion']);

      keylessClient.abort();
      expect(await keyless.settled).not.toBe('ended');
      await waitFor(() => completions(fake).length === 2, { description: 'the keyed request admitted to the upstream after the keyless client closed' });
      expect(userTextsOf(fake)).toEqual(['keyless suggestion', 'keyed run step']);
      expect(await completedText(keyed)).toBe('keyed answer');
    } finally {
      hold.release();
    }
  });

  it('leaves the admission queue when it was still waiting, so it never reaches the upstream after the holder finishes', async () => {
    const { fake, client, timers } = await startSingleSlotGateway([textReply('holder answer'), textReply('later answer')]);
    const hold = fake.hold();
    let released = false;
    try {
      const holder = send(client, 'keyed holder', { 'idempotency-key': 'keyed-holder-1' });
      await hold.waitForRequest({ timeoutMs: UPSTREAM_ARRIVAL_BOUND_MS, description: 'the keyed holder at the upstream' });

      const keylessClient = new AbortController();
      const keyless = sendAbortable(client, 'keyless waiting suggestion', keylessClient.signal);
      await waitFor(() => admissionWaiting(timers), { description: 'the keyless request waiting for admission' });
      keylessClient.abort();
      expect(await keyless.settled).not.toBe('ended');
      await waitFor(() => !admissionWaiting(timers), { description: 'the keyless waiter leaving the admission queue' });

      hold.release();
      released = true;
      expect(await completedText(holder)).toBe('holder answer');
      expect(await completedText(send(client, 'keyed later', { 'idempotency-key': 'keyed-later-1' }))).toBe('later answer');
      expect(userTextsOf(fake)).toEqual(['keyed holder', 'keyed later']);
    } finally {
      if (!released) hold.release();
    }
  });
});
