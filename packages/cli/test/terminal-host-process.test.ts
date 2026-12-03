import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureMomongaDirs, inspectProcessLock, momongaPaths, nodeFileSystem, personCapabilityOf, systemRandom, terminalHostPathsOf } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, createTempDir, hostBuiltPtyRelay, killGroupsForCleanup, pollUntil, realProcessTestSignal, registerCleanup, removeTempDir, standInEnv, systemTempRoot, testKernelLock } from '@momonga/testkit';
import type { CleanupContext } from '@momonga/testkit';
import { spawn } from '@momonga/testkit/child-process';
import type { ChildProcess } from '@momonga/testkit/child-process';
import { RELAY_MAX_FRAME_BYTES, TERMINAL_PROTOCOL_VERSION, connectTerminalHost, createMessageReader, encodeMessage, nodeClientPorts } from '@momonga/terminal';
import type { AttachmentMessage, TerminalAttachment, TerminalHostClient } from '@momonga/terminal';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const PRODUCT_ENTRY = path.resolve(import.meta.dirname, '..', 'src', 'main.ts');
const VERSION = (JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
const WAIT_MS = 20_000;
const BUILD_WAIT_MS = 600_000;

type Host = { child: ChildProcess; home: string; socketPath: string; lockPath: string };

type Harness = {
  freshHome(): Promise<string>;
  launch(home: string): ChildProcess;
  start(): Promise<Host>;
  connect(host: Host): Promise<TerminalHostClient>;
  capabilityOf(home: string): Promise<string>;
  rawSocket(host: Host): Promise<net.Socket>;
  ownGroup(pgid: number): void;
};

const relayBinary = hostBuiltPtyRelay();

const exited = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null;

const exitOf = async (child: ChildProcess, what: string): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => {
  await pollUntil(() => exited(child), { description: what, boundMs: WAIT_MS });
  return { code: child.exitCode, signal: child.signalCode };
};

const harnessOf = (context: CleanupContext): Harness => {
  const homes: string[] = [];
  const groups: number[] = [];
  const clients: TerminalHostClient[] = [];
  const sockets: net.Socket[] = [];
  registerCleanup(
    context,
    async () => {
      try {
        for (const client of clients) client.dispose();
        for (const socket of sockets) socket.destroy();
        await killGroupsForCleanup(groups);
      } finally {
        for (const home of homes) await removeTempDir(home);
      }
    },
    REAL_PROCESS_TEST_TIMEOUT_MS,
  );
  const freshHome = async (): Promise<string> => {
    const home = createTempDir({ asHome: true });
    homes.push(home);
    await ensureMomongaDirs(momongaPaths(home, process.platform, {}));
    return home;
  };
  const launch = (home: string): ChildProcess => {
    const child = spawn(process.execPath, [PRODUCT_ENTRY, '__terminal-host', `--relay=${relayBinary()}`], {
      detached: true,
      stdio: 'ignore',
      env: { ...standInEnv(), HOME: home, TMPDIR: systemTempRoot() },
    });
    if (child.pid === undefined) throw new Error('the terminal host was not started');
    groups.push(child.pid);
    return child;
  };
  const start = async (): Promise<Host> => {
    const home = await freshHome();
    const { socketPath, lockPath } = terminalHostPathsOf(momongaPaths(home, process.platform, {}), VERSION);
    const child = launch(home);
    await pollUntil(() => fs.existsSync(socketPath) || exited(child), { description: 'the terminal host listens on its socket', boundMs: WAIT_MS });
    expect(exited(child)).toBe(false);
    return { child, home, socketPath, lockPath };
  };
  const capabilityOf = (home: string): Promise<string> => personCapabilityOf({ files: nodeFileSystem, random: systemRandom, lock: testKernelLock() }, home);
  const connect = async (host: Host): Promise<TerminalHostClient> => {
    const client = await connectTerminalHost(nodeClientPorts, { socketPath: host.socketPath, capability: await capabilityOf(host.home) }, realProcessTestSignal());
    clients.push(client);
    return client;
  };
  const rawSocket = async (host: Host): Promise<net.Socket> => {
    const socket = net.connect(host.socketPath);
    sockets.push(socket);
    const dial: { state: 'dialing' | 'connected' | Error } = { state: 'dialing' };
    socket.once('connect', () => {
      dial.state = 'connected';
    });
    socket.once('error', (error) => {
      dial.state = error;
    });
    await pollUntil(() => dial.state !== 'dialing', { description: 'the raw socket connected', boundMs: WAIT_MS });
    if (dial.state instanceof Error) throw dial.state;
    return socket;
  };
  return { freshHome, launch, start, connect, capabilityOf, rawSocket, ownGroup: (pgid) => groups.push(pgid) };
};

type Viewer = { terminalId: string; attachment: TerminalAttachment; order: string[]; text(): string };

const attachViewer = (client: TerminalHostClient, terminalId: string): Viewer => {
  const order: string[] = [];
  const decoder = new TextDecoder();
  let text = '';
  const attachment = client.attach(
    { terminalId, cols: 80, rows: 24, take: 'always' },
    {
      onMessage: (message: AttachmentMessage, bytes) => {
        order.push(message.op === 'ended' ? `ended:${message.reason}` : message.op);
        if (bytes !== undefined) text += decoder.decode(bytes, { stream: true });
      },
      onClose: () => {
        order.push('close');
      },
    },
  );
  return { terminalId, attachment, order, text: () => text };
};

const openShell = async (harness: Harness, host: Host): Promise<Viewer> => {
  const runtime = await harness.connect(host);
  const cwd = await harness.freshHome();
  const created = await runtime.create({ sessionId: 's-1', file: '/bin/sh', args: [], cwd, env: { PATH: '/usr/bin:/bin', HOME: cwd, TERM: 'xterm-256color', PS1: '$ ' }, cols: 80, rows: 24 }, realProcessTestSignal());
  if (created.kind !== 'created') throw new Error(`the terminal was not created: ${created.cause}`);
  const client = await harness.connect(host);
  const viewer = attachViewer(client, created.terminalId);
  await pollUntil(() => viewer.order.includes('snapshot'), { description: 'the viewer received its snapshot', boundMs: WAIT_MS });
  viewer.attachment.input(new TextEncoder().encode('echo pid=$$\r'));
  await pollUntil(() => /pid=\d+\r?\n/.test(viewer.text()), { description: 'the shell printed its pid', boundMs: WAIT_MS });
  harness.ownGroup(Number(/pid=(\d+)\r?\n/.exec(viewer.text())?.[1]));
  return viewer;
};

describe('momonga __terminal-host as its own process', () => {
  beforeAll(() => {
    relayBinary();
  }, BUILD_WAIT_MS);

  it('starts and answers hello with its version', async (context) => {
    const harness = harnessOf(context);
    const host = await harness.start();
    const client = await harness.connect(host);
    expect(client.version).toBe(VERSION);
    expect(await client.list(realProcessTestSignal())).toEqual([]);
  });

  it('a second start of the same version exits 0 while the first serves', async (context) => {
    const harness = harnessOf(context);
    const first = await harness.start();
    const client = await harness.connect(first);
    const second = harness.launch(first.home);
    expect(await exitOf(second, 'the second host exits')).toEqual({ code: 0, signal: null });
    expect(exited(first.child)).toBe(false);
    expect(await client.list(realProcessTestSignal())).toEqual([]);
  });

  it('exitDrops: stop with an attached viewer delivers ended host-stopped before the connection closes, also to a viewer that had not read its backlog, exit 0', async (context) => {
    const harness = harnessOf(context);
    const host = await harness.start();
    const viewer = await openShell(harness, host);
    const slow = await harness.rawSocket(host);
    slow.pause();
    slow.write(encodeMessage({ op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, capability: await harness.capabilityOf(host.home) }));
    slow.write(encodeMessage({ op: 'attach', terminalId: viewer.terminalId, cols: 80, rows: 24, take: 'if-free' }));
    viewer.attachment.input(new TextEncoder().encode("head -c 3000000 /dev/zero | tr '\\0' a; echo flood-$((6*7))\r"));
    await pollUntil(() => viewer.text().includes('flood-42'), { description: 'the flood reached the reading viewer', boundMs: WAIT_MS });

    const stopper = await harness.connect(host);
    await stopper.stop(realProcessTestSignal());
    const reader = createMessageReader(RELAY_MAX_FRAME_BYTES);
    const slowOrder: string[] = [];
    const slowErrors: Error[] = [];
    let slowClosed = false;
    slow.on('data', (chunk: Buffer) => {
      for (const { message } of reader.push(new Uint8Array(chunk))) slowOrder.push(message.op === 'ended' ? `ended:${message.reason}` : message.op);
    });
    slow.on('error', (error) => slowErrors.push(error));
    slow.on('close', () => {
      slowClosed = true;
    });
    slow.resume();

    await pollUntil(() => slowClosed && viewer.order.includes('close'), { description: 'both viewer connections closed', boundMs: WAIT_MS });
    expect(viewer.order.slice(-2)).toEqual(['ended:host-stopped', 'close']);
    expect(slowOrder.slice(0, 2)).toEqual(['hello', 'attached']);
    expect(slowOrder.at(-1)).toBe('ended:host-stopped');
    expect(slowErrors).toEqual([]);
    expect(await exitOf(host.child, 'the host exits after stop')).toEqual({ code: 0, signal: null });
  });

  it('a client that keeps sending requests during a stop still receives ended host-stopped on its attachment before the close', async (context) => {
    const harness = harnessOf(context);
    const host = await harness.start();
    const viewer = await openShell(harness, host);
    const busy = await harness.rawSocket(host);
    busy.pause();
    busy.write(encodeMessage({ op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, capability: await harness.capabilityOf(host.home) }));
    busy.write(encodeMessage({ op: 'attach', terminalId: viewer.terminalId, cols: 80, rows: 24, take: 'if-free' }));
    viewer.attachment.input(new TextEncoder().encode("head -c 3000000 /dev/zero | tr '\\0' b; echo busy-$((6*7))\r"));
    await pollUntil(() => viewer.text().includes('busy-42'), { description: 'the flood reached the reading viewer', boundMs: WAIT_MS });

    const reader = createMessageReader(RELAY_MAX_FRAME_BYTES);
    const busyOrder: string[] = [];
    const busyErrors: Error[] = [];
    let busyClosed = false;
    busy.on('data', (chunk: Buffer) => {
      for (const { message } of reader.push(new Uint8Array(chunk))) busyOrder.push(message.op === 'ended' ? `ended:${message.reason}` : message.op);
    });
    busy.on('error', (error) => busyErrors.push(error));
    busy.on('close', () => {
      busyClosed = true;
    });
    const stopper = await harness.connect(host);
    await stopper.stop(realProcessTestSignal());
    let sent = 0;
    await pollUntil(() => {
      if (busy.writable) {
        busy.write(encodeMessage({ op: 'list' }));
        sent += 1;
      }
      return !exited(host.child) ? sent >= 20 : true;
    }, { description: 'requests were sent during the stop', boundMs: WAIT_MS });
    busy.resume();

    await pollUntil(() => busyClosed, { description: 'the busy connection closed', boundMs: WAIT_MS });
    expect(busyOrder.slice(0, 2)).toEqual(['hello', 'attached']);
    expect(busyOrder.filter((op) => op.startsWith('ended'))).toEqual(['ended:host-stopped']);
    expect(busyOrder.indexOf('ended:host-stopped')).toBeGreaterThan(1);
    expect(busyErrors).toEqual([]);
    expect(await exitOf(host.child, 'the host exits after stop')).toEqual({ code: 0, signal: null });
  });

  it('SIGTERM ends it with code 0', async (context) => {
    const harness = harnessOf(context);
    const host = await harness.start();
    const viewer = await openShell(harness, host);
    host.child.kill('SIGTERM');
    expect(await exitOf(host.child, 'the host exits after SIGTERM')).toEqual({ code: 0, signal: null });
    await pollUntil(() => viewer.order.includes('close'), { description: 'the viewer connection closed', boundMs: WAIT_MS });
    expect(viewer.order.slice(-2)).toEqual(['ended:host-stopped', 'close']);
  });

  it('the empty host exits once its last connection closes, its lock free', async (context) => {
    const harness = harnessOf(context);
    const host = await harness.start();
    const client = await harness.connect(host);
    expect(exited(host.child)).toBe(false);
    client.dispose();
    expect(await exitOf(host.child, 'the empty host exits')).toEqual({ code: 0, signal: null });
    expect(await inspectProcessLock(host.lockPath, { mechanism: testKernelLock() })).toEqual({ state: 'free' });
  });
});
