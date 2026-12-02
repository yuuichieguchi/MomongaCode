import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, pollUntil, testKernelLock } from '@momonga/testkit';
import { nodeTerminalHostShellPorts } from '@momonga/terminal';
import type { HostConnection, HostListener } from '@momonga/terminal';

const WAIT_MS = 20_000;

type Accepted = { connection: HostConnection; received: Uint8Array[]; closes: number };

const roots: string[] = [];
const sockets: net.Socket[] = [];
const listeners: HostListener[] = [];

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const listener of listeners.splice(0)) listener.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const listening = async (): Promise<{ socketPath: string; accepted: Accepted[]; listener: HostListener }> => {
  const root = createTempDir();
  roots.push(root);
  const directory = path.join(root, 'run');
  fs.mkdirSync(directory, { mode: 0o700 });
  const socketPath = path.join(directory, 'h.sock');
  const accepted: Accepted[] = [];
  const opening = nodeTerminalHostShellPorts.listen(socketPath, testKernelLock(), AbortSignal.timeout(WAIT_MS), {
    accepted: (connection) => {
      const entry: Accepted = { connection, received: [], closes: 0 };
      accepted.push(entry);
      return {
        received: (chunk) => entry.received.push(chunk),
        closed: () => {
          entry.closes += 1;
        },
      };
    },
    failed: () => undefined,
  });
  listeners.push(opening.listener);
  await opening.listening;
  return { socketPath, accepted, listener: opening.listener };
};

describe('the Node host listener on the exit path', () => {
  it('after the exit path began, a chunk arriving on a connection is not delivered to the core', async () => {
    const { socketPath, accepted, listener } = await listening();
    const peer = net.connect(socketPath);
    sockets.push(peer);
    let peerClosed = false;
    peer.on('close', () => {
      peerClosed = true;
    });
    peer.on('error', () => undefined);
    peer.resume();
    await pollUntil(() => accepted.length === 1, { description: 'the connection was accepted', boundMs: WAIT_MS });
    let allClosed = false;
    listener.endConnections(() => {
      allClosed = true;
    });
    peer.write(new Uint8Array([7, 7]));
    peer.end();
    await pollUntil(() => allClosed && peerClosed, { description: 'the connection closed', boundMs: WAIT_MS });
    expect(accepted[0]?.received).toEqual([]);
  });

  it('after the exit path began, a core send writes nothing and what was written before is flushed', async () => {
    const { socketPath, accepted, listener } = await listening();
    const peer = net.connect(socketPath);
    sockets.push(peer);
    peer.pause();
    let length = 0;
    let peerClosed = false;
    peer.on('close', () => {
      peerClosed = true;
    });
    peer.on('error', () => undefined);
    await pollUntil(() => accepted.length === 1, { description: 'the connection was accepted', boundMs: WAIT_MS });
    const [first] = accepted;
    if (first === undefined) throw new Error('no connection');
    const before = new Uint8Array(4 * 1024 * 1024).fill(1);
    first.connection.send(before);
    let allClosed = false;
    listener.endConnections(() => {
      allClosed = true;
    });
    first.connection.send(new Uint8Array([9, 9, 9]));
    first.connection.pauseReading();
    first.connection.resumeReading();
    peer.on('data', (chunk: Buffer) => {
      length += chunk.length;
    });
    peer.resume();
    await pollUntil(() => allClosed && peerClosed, { description: 'the connection closed', boundMs: WAIT_MS });
    expect(length).toBe(before.length);
  });

  it("after the exit path began, a connection's close is not delivered to the core", async () => {
    const { socketPath, accepted, listener } = await listening();
    const peer = net.connect(socketPath);
    sockets.push(peer);
    peer.on('error', () => undefined);
    peer.resume();
    await pollUntil(() => accepted.length === 1, { description: 'the connection was accepted', boundMs: WAIT_MS });
    let allClosed = false;
    listener.endConnections(() => {
      allClosed = true;
    });
    await pollUntil(() => allClosed, { description: 'the connection closed', boundMs: WAIT_MS });
    expect(accepted[0]?.closes).toBe(0);
  });
});
