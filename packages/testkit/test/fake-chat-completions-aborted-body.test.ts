import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeChatCompletions } from '@momonga/testkit';
import type { FakeChatCompletionsServer } from '@momonga/testkit';

const servers: FakeChatCompletionsServer[] = [];
const rejections: unknown[] = [];
const recordRejection = (reason: unknown): void => {
  rejections.push(reason);
};

afterEach(async () => {
  process.off('unhandledRejection', recordRejection);
  rejections.splice(0);
  for (const server of servers.splice(0)) await server.close();
});

const sendPartialBodyAndLeave = (socketPath: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(socketPath, () => {
      socket.write(
        'POST /v1/chat/completions HTTP/1.1\r\nhost: fake\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{"model":"sys',
        () => socket.destroy(),
      );
    });
    socket.on('error', reject);
    socket.on('close', () => resolve());
  });

const complete = (socketPath: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const request = http.request(
      { socketPath, method: 'POST', path: '/v1/chat/completions', headers: { 'content-type': 'application/json' } },
      (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      },
    );
    request.on('error', reject);
    request.end(JSON.stringify({ model: 'system', messages: [{ role: 'user', content: 'hi' }] }));
  });

describe('fake chat completions with a client that leaves mid-body', () => {
  it('records nothing for the abandoned request, raises no unhandled rejection, and serves the next one', async () => {
    process.on('unhandledRejection', recordRejection);
    const fake = await startFakeChatCompletions({ scenario: 'none' });
    servers.push(fake);
    await sendPartialBodyAndLeave(fake.socketPath);
    const status = await complete(fake.socketPath);
    expect(status).toBe(200);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/v1/chat/completions' });
    expect(rejections).toEqual([]);
  });
});
