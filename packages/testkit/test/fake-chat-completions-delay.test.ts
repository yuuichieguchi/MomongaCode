import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeChatCompletions } from '../src/fake-chat-completions.ts';
import type { FakeChatCompletionsServer, FakeScriptedReply } from '../src/fake-chat-completions.ts';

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

const post = (socketPath: string): Promise<{ text: string; ms: number }> =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const request = http.request({ socketPath, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - started }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });

describe('fake chat completions: delayMs on a scripted stream reply', () => {
  it('serves a delayed reply no earlier than its delay and an undelayed reply at once', async () => {
    const server = await startFakeChatCompletions({ scenario: 'tools-ok', script: [streamOf('slow', 300), streamOf('quick')] });
    servers.push(server);
    const slow = await post(server.socketPath);
    expect(slow.text).toContain('slow');
    expect(slow.ms).toBeGreaterThanOrEqual(280);
    const quick = await post(server.socketPath);
    expect(quick.text).toContain('quick');
    expect(quick.ms).toBeLessThan(250);
  });

  it('keeps serving after a client gave up while a delayed reply was waiting', async () => {
    const server = await startFakeChatCompletions({ scenario: 'tools-ok', script: [streamOf('abandoned', 400), streamOf('next')] });
    servers.push(server);
    await new Promise<void>((resolve) => {
      const request = http.request({ socketPath: server.socketPath, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } });
      request.on('error', () => resolve());
      request.end(JSON.stringify(body));
      setTimeout(() => request.destroy(), 50);
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 450));
    const next = await post(server.socketPath);
    expect(next.text).toContain('next');
  });
});
