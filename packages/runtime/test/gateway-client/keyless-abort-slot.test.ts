import { describe, expect, it } from 'vitest';
import { fixedSocket } from '@momonga/foundation';
import type { CreateResponseBody, StreamEvent } from '@momonga/protocol';
import { waitFor } from '@momonga/testkit';
import type { FakeChatCompletionsServer, FakeScriptedReply } from '@momonga/testkit';
import { startGateway, userInput } from '../../../gateway/test/gateway-helpers.ts';
import { makeAdapter, startFake } from '../../../gateway/test/cc-support.ts';
import { createGatewayClient } from '../../src/gateway-client.ts';
import { CLIENT_VERSION } from './fixtures.ts';

const ADMISSION_TIMEOUT_MS = 5000;
const UPSTREAM_ARRIVAL_BOUND_MS = 10_000;
const MODEL = 'fm/system';
const DEADLINE_MS = 60_000;

const textReply = (text: string): FakeScriptedReply => ({
  kind: 'stream',
  chunks: [{ delta: { role: 'assistant', content: text } }, { delta: {}, finishReason: 'stop' }],
});

const completions = (fake: FakeChatCompletionsServer) => fake.requests.filter((request) => request.method === 'POST' && request.path === '/v1/chat/completions');

const bodyOf = (text: string): CreateResponseBody => ({ model: MODEL, stream: true, store: false, input: userInput(text) }) as CreateResponseBody;

const drain = async (events: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const seen: StreamEvent[] = [];
  for await (const event of events) seen.push(event);
  return seen;
};

describe('a keyless stream through the runtime gateway client', () => {
  it('frees the single model slot when the caller aborts it while the upstream holds it', async () => {
    const fake = await startFake({ scenario: 'tools-ok', maxConcurrency: 4, overflow: 'queue', script: [textReply('keyed answer')] });
    const { socketPath, clock } = await startGateway({
      adapters: { [MODEL]: makeAdapter(fake) },
      config: { chains: { [MODEL]: [MODEL] }, targets: { [MODEL]: { maxConcurrency: 1, admissionTimeoutMs: ADMISSION_TIMEOUT_MS } } },
    });
    const client = createGatewayClient({ resolveSocket: fixedSocket(socketPath), clock, version: CLIENT_VERSION });
    const hold = fake.hold();
    try {
      const keyless = new AbortController();
      const abandoned = drain(client.stream(bodyOf('keyless suggestion'), { deadlineAt: clock.now() + DEADLINE_MS, signal: keyless.signal, role: 'suggestion' })).then(
        () => 'ended',
        (error: unknown) => error,
      );
      await hold.waitForRequest({ timeoutMs: UPSTREAM_ARRIVAL_BOUND_MS, description: 'the keyless request at the upstream' });

      keyless.abort(new Error('the suggestion was dropped'));
      expect(await abandoned).not.toBe('ended');


      const keyed = drain(client.stream(bodyOf('keyed run step'), { idempotencyKey: 'keyed-run-step-1', deadlineAt: clock.now() + DEADLINE_MS, signal: new AbortController().signal }));
      await waitFor(() => completions(fake).length === 2, { description: 'the keyed request admitted to the upstream after the keyless caller aborted' });
      hold.release();
      const events = await keyed;
      expect(events.at(-1)?.type).toBe('response.completed');
    } finally {
      hold.release();
      await client.destroy();
    }
  });
});
