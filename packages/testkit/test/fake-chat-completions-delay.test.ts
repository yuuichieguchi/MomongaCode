import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeChatCompletions } from '../src/fake-chat-completions.ts';
import type { FakeChatCompletionsServer, FakeScriptedReply } from '../src/fake-chat-completions.ts';
import { createFakeClock } from '../src/fake-clock.ts';
import { createFakeTimers } from '../src/fake-timers.ts';
import { waitFor } from '../src/wait-for.ts';

const servers: FakeChatCompletionsServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const streamOf = (text: string, delayMs?: number): FakeScriptedReply => ({
  kind: 'stream',
  chunks: [{ delta: { role: 'assistant', content: text } }, { delta: {}, finishReason: 'stop' }],
  ...(delayMs === undefined ? {} : { delayMs }),
});

const body = { model: 'system', stream: true, messages: [{ role: 'user', content: 'hi' }] };

const post = (socketPath: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const request = http.request({ socketPath, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });

describe('fake chat completions: delayMs on a scripted stream reply', () => {
  it('serves a delayed reply no earlier than its delay and an undelayed reply at once', async () => {
    const clock = createFakeClock(0);
    const timers = createFakeTimers(clock);
    const server = await startFakeChatCompletions({ scenario: 'tools-ok', script: [streamOf('slow', 300), streamOf('quick')], timers });
    servers.push(server);

    const slow = post(server.socketPath);
    let slowSettled = false;
    void slow.then(() => {
      slowSettled = true;
    });
    await waitFor(() => timers.pending().length === 1, { description: 'the delayed reply timer to arm' });
    expect(timers.pending()[0]?.delayMs).toBe(300);

    await timers.advanceAsync(299);
    expect(slowSettled).toBe(false);
    expect(timers.pending()).toHaveLength(1);

    await timers.advanceAsync(1);
    expect(await slow).toContain('slow');

    expect(await post(server.socketPath)).toContain('quick');
    expect(timers.pending()).toEqual([]);
  });

  it('keeps serving after a client gave up while a delayed reply was waiting', async () => {
    const clock = createFakeClock(0);
    const timers = createFakeTimers(clock);
    const server = await startFakeChatCompletions({ scenario: 'tools-ok', script: [streamOf('abandoned', 400), streamOf('next')], timers });
    servers.push(server);

    const request = http.request({ socketPath: server.socketPath, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } });
    const closed = new Promise<void>((resolve) => request.once('close', () => resolve()));
    request.on('error', () => undefined);
    request.end(JSON.stringify(body));

    await waitFor(() => timers.pending().length === 1, { description: 'the abandoned reply delay timer to arm' });
    request.destroy();
    await closed;
    await waitFor(() => server.disconnects() === 1 && timers.pending().length === 0, {
      description: 'the server to observe the disconnect and clear its delay timer',
    });

    await timers.advanceAsync(400);
    expect(await post(server.socketPath)).toContain('next');
  });
});
