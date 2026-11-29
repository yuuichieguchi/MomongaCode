import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpTimers } from '@momonga/mcp';
import { onCleanup } from './mcp-harness.ts';

export const HELPER_COMMAND = '/opt/host/bin/headers';

export const HELPER_TOKEN = '0123456789abcdef'.repeat(4);

const BEARER = 'Bearer ';

export const HELPER_AUTHORIZATION = BEARER + HELPER_TOKEN;

export const SUCCESSFUL_HELPER_STDOUT = JSON.stringify({ Authorization: HELPER_AUTHORIZATION });

export type HelperRun =
  | { kind: 'exited'; code: number; stdout: string; network: readonly string[] }
  | { kind: 'signalled'; signal: string; stdout: string; network: readonly string[] }
  | { kind: 'not_started'; reason: string };

export type HelperRequest = { server: string; command: string; signal: AbortSignal };

export type HelperScript = HelperRun | 'hang';

export const exited = (code: number, stdout: string, network: readonly string[] = []): HelperRun => ({ kind: 'exited', code, stdout, network });

export const SUCCEEDS = exited(0, SUCCESSFUL_HELPER_STDOUT);

export const FAILS = exited(1, '');

export type ScriptedHelper = {
  port: { run(request: HelperRequest): Promise<HelperRun> };
  requests: HelperRequest[];
};

export const scriptedHelper = (...script: readonly HelperScript[]): ScriptedHelper => {
  const requests: HelperRequest[] = [];
  return {
    requests,
    port: {
      run: (request) => {
        requests.push(request);
        const step = script[Math.min(requests.length, script.length) - 1] ?? FAILS;
        if (step !== 'hang') return Promise.resolve(step);
        return new Promise<HelperRun>((_resolve, reject) => {
          if (request.signal.aborted) reject(request.signal.reason);
          else request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
        });
      },
    },
  };
};

export type GateAnswer = 'forward' | 401 | 403 | 503;

export type GateRecord = { method: string | undefined; path: string; authorization: string | undefined; headers: http.IncomingHttpHeaders; status: number | 'forwarded' };

export type Gate = {
  url: string;
  records: GateRecord[];
  rpc(method: string): GateRecord[];
  answer: (record: GateRecord, seen: number) => GateAnswer;
};

const UNAUTHORIZED_BODY = JSON.stringify({ error: 'Unauthorized' });

const rpcMethodOf = (body: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null && 'method' in parsed && typeof parsed.method === 'string' ? parsed.method : undefined;
  } catch {
    return undefined;
  }
};

export const acceptsHelperToken = (record: GateRecord): GateAnswer => (record.authorization === HELPER_AUTHORIZATION ? 'forward' : 401);

export const startGate = async (upstreamUrl: string): Promise<Gate> => {
  const upstream = new URL(upstreamUrl);
  const sockets = new Set<import('node:net').Socket>();
  const gate: Gate = {
    url: '',
    records: [],
    rpc: (method) => gate.records.filter((record) => record.method === method),
    answer: acceptsHelperToken,
  };
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const authorization = request.headers.authorization;
      const record: GateRecord = { method: rpcMethodOf(body.toString('utf8')), path: String(request.url), authorization, headers: request.headers, status: 'forwarded' };
      const seen = gate.records.filter((earlier) => earlier.method === record.method && record.method !== undefined).length + 1;
      gate.records.push(record);
      const answer = gate.answer(record, seen);
      if (answer !== 'forward') {
        record.status = answer;
        response.writeHead(answer, { 'content-type': 'application/json' });
        response.end(answer === 503 ? JSON.stringify({ error: 'Unavailable' }) : UNAUTHORIZED_BODY);
        return;
      }
      const forwarded = http.request(
        { host: upstream.hostname, port: upstream.port, method: request.method, path: request.url, headers: { ...request.headers, host: upstream.host } },
        (reply) => {
          response.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(response);
        },
      );
      forwarded.on('error', () => response.destroy());
      forwarded.end(body);
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onCleanup(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  gate.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${upstream.pathname}`;
  return gate;
};

export type HeldTimers = { timers: McpTimers; armed(ms: number): number; fire(ms: number): void };

export const timersHolding = (held: readonly number[]): HeldTimers => {
  const pending = new Map<number, { ms: number; callback: () => void }>();
  let next = 0;
  return {
    timers: {
      setTimeout: (callback, ms) => {
        if (!held.includes(ms)) return setTimeout(callback, ms);
        next += 1;
        pending.set(next, { ms, callback });
        return next;
      },
      clearTimeout: (handle) => {
        if (typeof handle === 'number') pending.delete(handle);
        else clearTimeout(handle as NodeJS.Timeout);
      },
    },
    armed: (ms) => [...pending.values()].filter((timer) => timer.ms === ms).length,
    fire: (ms) => {
      for (const [handle, timer] of [...pending]) {
        if (timer.ms !== ms) continue;
        pending.delete(handle);
        timer.callback();
      }
    },
  };
};
