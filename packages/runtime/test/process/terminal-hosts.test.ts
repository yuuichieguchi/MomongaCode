import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { TestContext } from 'vitest';
import { POLL_INTERVAL_MS, acquireProcessLock, terminalHostPathsOf } from '@momonga/foundation';
import type { KernelLockMechanism } from '@momonga/foundation';
import { TERMINAL_HOST_FIRST_CONNECTION_MS, TerminalHostProtocolError, TerminalHostRequestError } from '@momonga/terminal';
import { afterMicrotasks, createFakeClock, createFakeTimers, testKernelLock, withTempDir } from '@momonga/testkit';
import { createTerminalHosts } from '../../src/process/terminal-hosts.ts';
import type { TerminalHostStarts } from '../../src/process/terminal-hosts.ts';
import { TerminalStartError } from '../../src/terminal-start-error.ts';
import { createHostWorld, createStarter, holdHostLocks, listing } from './terminal-fakes.ts';
import type { FakeHost, StartedHost } from './terminal-fakes.ts';

const OWN = '2.0.0';

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await afterMicrotasks();
};

type Options = {
  held?: readonly string[];
  platform?: NodeJS.Platform;
  relay?: (() => Promise<string>) | undefined;
  onStart?: (started: StartedHost, index: number) => void;
  lock?: KernelLockMechanism;
  readdir?: (directory: string) => Promise<string[]>;
  run?: string;
};

const setup = async (context: TestContext, options: Options = {}) => {
  const run = options.run ?? withTempDir(context);
  const locks = await holdHostLocks(run, options.held ?? []);
  context.onTestFinished(() => {
    for (const lock of locks) lock.release();
  });
  const world = createHostWorld();
  const starter = createStarter(options.onStart);
  const clock = createFakeClock(1_000);
  const timers = createFakeTimers(clock);
  const readdir = vi.fn(options.readdir ?? ((directory: string) => fs.promises.readdir(directory)));
  const hosts = createTerminalHosts({
    paths: { run },
    version: OWN,
    platform: options.platform ?? 'darwin',
    readdir,
    lock: options.lock ?? testKernelLock(),
    capability: async () => 'the-capability',
    connect: world.connect,
    relay: 'relay' in options ? options.relay : async () => '/x/momonga-pty-relay',
    start: starter.start,
    timers,
    clock,
    warn: () => undefined,
  });
  const socketOf = (version: string): string => terminalHostPathsOf({ run }, version).socketPath;
  const settle = async <T>(work: Promise<T>): Promise<T> => {
    let done = false;
    work.then(
      () => (done = true),
      () => (done = true),
    );
    await flush();
    while (!done && timers.pending().length > 0) await timers.advanceAsync(POLL_INTERVAL_MS);
    return work;
  };
  return { run, world, starter, timers, hosts, socketOf, readdir, settle };
};

const host = (version: string, terminals: FakeHost['terminals'] = [], extra: Partial<FakeHost> = {}): FakeHost => ({ version, terminals, ...extra });

const fresh = (): TerminalHostStarts => ({ made: 0 });

const signal = new AbortController().signal;

describe('ensure the host of this runtime (table E)', () => {
  it('E1 a host that answers hello is used and nothing is started', async (context) => {
    const { hosts, world, socketOf, starter } = await setup(context);
    world.sockets.set(socketOf(OWN), host(OWN));
    const client = await hosts.own(signal, fresh());
    expect(client.socketPath).toBe(socketOf(OWN));
    expect(client.version).toBe(OWN);
    expect(world.capabilities).toEqual(['the-capability']);
    expect(starter.started).toEqual([]);
  });

  it.for(['ENOENT', 'ECONNREFUSED'])('E2 a dial that fails with %s resolves the relay and starts a host', async (errno, context) => {
    const { hosts, world, socketOf, starter, settle } = await setup(context, {
      onStart: () => {
        world.sockets.set(socketOf(OWN), host(OWN));
      },
    });
    world.sockets.set(socketOf(OWN), { errno });
    const starts = fresh();
    const client = await settle(hosts.own(signal, starts));
    expect(client.socketPath).toBe(socketOf(OWN));
    expect(starter.started.map((started) => started.relayPath)).toEqual(['/x/momonga-pty-relay']);
    expect(starts.made).toBe(1);
  });

  it.for(['EACCES', 'ENOTSOCK', 'ENAMETOOLONG'])('E3 a dial that fails with %s starts nothing and fails the start', async (errno, context) => {
    const { hosts, world, socketOf, starter } = await setup(context);
    world.sockets.set(socketOf(OWN), { errno });
    const failure = await hosts.own(signal, fresh()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TerminalStartError);
    expect((failure as Error).message).toBe("the terminal host's socket is held by another program");
    expect(starter.started).toEqual([]);
  });

  it.for(['wrong', 'refused-frame'] as const)('E3b a greeting answered wrongly (%s) starts nothing and fails the request', async (hello, context) => {
    const { hosts, world, socketOf, starter } = await setup(context);
    world.sockets.set(socketOf(OWN), host(OWN, [], { hello }));
    const failure = await hosts.own(signal, fresh()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TerminalHostProtocolError);
    expect(starter.started).toEqual([]);
  });

  it('E4 no relay in this build: no start, the cause names it', async (context) => {
    const { hosts, starter } = await setup(context, { relay: undefined });
    await expect(hosts.own(signal, fresh())).rejects.toThrow(new TerminalStartError('the terminal relay is not part of this build'));
    expect(starter.started).toEqual([]);
  });

  it('E5 a relay that cannot be placed: no start, its own message is the cause', async (context) => {
    const { hosts, starter } = await setup(context, { relay: () => Promise.reject(new Error('the digest of momonga-pty-relay does not match its manifest')) });
    const failure = await hosts.own(signal, fresh()).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TerminalStartError);
    expect((failure as Error).message).toBe('the digest of momonga-pty-relay does not match its manifest');
    expect(starter.started).toEqual([]);
  });

  it('E5b a slow relay is bounded by the request signal only', async (context) => {
    const { hosts, starter, timers } = await setup(context, { relay: () => new Promise<string>(() => undefined) });
    const controller = new AbortController();
    const owning = hosts.own(controller.signal, fresh());
    await flush();
    expect(timers.pending()).toEqual([]);
    const reason = new Error('the request ended');
    controller.abort(reason);
    await expect(owning).rejects.toBe(reason);
    expect(starter.started).toEqual([]);
  });

  it('E6 a start that reports a spawn failure ends the request with its message, no second start', async (context) => {
    const { hosts, starter, settle } = await setup(context, { onStart: (started) => started.exit({ kind: 'failed', error: new Error('spawn /opt/momonga ENOENT') }) });
    const failure = await settle(hosts.own(signal, fresh())).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TerminalStartError);
    expect((failure as Error).message).toBe('spawn /opt/momonga ENOENT');
    expect(starter.started).toHaveLength(1);
  });

  it('E7 after a start the dial is repeated every POLL_INTERVAL_MS while the child lives', async (context) => {
    const { hosts, world, socketOf, timers } = await setup(context, {
      onStart: () => {
        world.sockets.set(socketOf(OWN), { errno: 'ECONNREFUSED' });
      },
    });
    const owning = hosts.own(signal, fresh());
    await flush();
    expect(world.dials).toHaveLength(2);
    expect(timers.pending().map((timer) => timer.delayMs)).toContain(POLL_INTERVAL_MS);
    await timers.advanceAsync(POLL_INTERVAL_MS);
    world.sockets.set(socketOf(OWN), host(OWN, [], { hello: 'closed' }));
    await timers.advanceAsync(POLL_INTERVAL_MS);
    expect(world.dials).toHaveLength(4);
    world.sockets.set(socketOf(OWN), host(OWN));
    await timers.advanceAsync(POLL_INTERVAL_MS);
    expect((await owning).socketPath).toBe(socketOf(OWN));
    expect(world.dials).toHaveLength(5);
  });

  it('E8 a dial that answers is ready, also when the started child lost the lock race', async (context) => {
    const { hosts, world, socketOf, starter, settle } = await setup(context, {
      onStart: (started) => {
        world.sockets.set(socketOf(OWN), host(OWN));
        started.exit({ kind: 'exited', code: 0, signal: null });
      },
    });
    expect((await settle(hosts.own(signal, fresh()))).version).toBe(OWN);
    expect(starter.started).toHaveLength(1);
  });

  it('E9 a child that exited 0 is followed by one more dial, which answers', async (context) => {
    const { hosts, world, socketOf, starter, timers } = await setup(context, { onStart: (started) => started.exit({ kind: 'exited', code: 0, signal: null }) });
    const owning = hosts.own(signal, fresh());
    await flush();
    world.sockets.set(socketOf(OWN), host(OWN));
    await timers.advanceAsync(POLL_INTERVAL_MS);
    expect((await owning).version).toBe(OWN);
    expect(starter.started).toHaveLength(1);
  });

  it('E10 E9 failing after the first start starts once more', async (context) => {
    const { hosts, world, socketOf, starter, settle } = await setup(context, {
      onStart: (started, index) => {
        if (index === 0) started.exit({ kind: 'exited', code: 0, signal: null });
        else world.sockets.set(socketOf(OWN), host(OWN));
      },
    });
    const starts = fresh();
    expect((await settle(hosts.own(signal, starts))).version).toBe(OWN);
    expect(starter.started).toHaveLength(2);
    expect(starts.made).toBe(2);
  });

  it('E11 E9 failing after the second start: no third start', async (context) => {
    const { hosts, starter, settle } = await setup(context, { onStart: (started) => started.exit({ kind: 'exited', code: 0, signal: null }) });
    await expect(settle(hosts.own(signal, fresh()))).rejects.toThrow(new TerminalStartError('the terminal host could not be started'));
    expect(starter.started).toHaveLength(2);
  });

  it('E11 a request that already made two starts and finds no host starts no third', async (context) => {
    const { hosts, starter } = await setup(context);
    await expect(hosts.own(signal, { made: 2 })).rejects.toThrow(new TerminalStartError('the terminal host could not be started'));
    expect(starter.started).toEqual([]);
  });

  it.for([
    [{ kind: 'exited', code: 3, signal: null }, 'the terminal host ended with exit code 3'],
    [{ kind: 'exited', code: null, signal: 'SIGKILL' }, 'the terminal host ended by signal SIGKILL'],
  ] as const)('E12 a child that ended otherwise: no second start (%o)', async ([exit, cause], context) => {
    const { hosts, starter, settle } = await setup(context, { onStart: (started) => started.exit(exit) });
    await expect(settle(hosts.own(signal, fresh()))).rejects.toThrow(new TerminalStartError(cause));
    expect(starter.started).toHaveLength(1);
  });

  it('E13 no answer within TERMINAL_HOST_FIRST_CONNECTION_MS of the start: no second start', async (context) => {
    const { hosts, starter, timers } = await setup(context);
    const owning = hosts.own(signal, fresh());
    const failure = owning.catch((error: unknown) => error);
    await flush();
    await timers.advanceAsync(TERMINAL_HOST_FIRST_CONNECTION_MS - POLL_INTERVAL_MS);
    expect(starter.started).toHaveLength(1);
    await timers.advanceAsync(POLL_INTERVAL_MS);
    expect(await failure).toEqual(new TerminalStartError(`the terminal host did not answer within ${TERMINAL_HOST_FIRST_CONNECTION_MS / 1000} s`));
    expect(starter.started).toHaveLength(1);
  });

  it('E13 a greeting that hangs is ended by the same bound', async (context) => {
    const { hosts, world, socketOf, timers } = await setup(context, {
      onStart: () => {
        world.sockets.set(socketOf(OWN), { pending: new Promise(() => undefined) });
      },
    });
    const failure = hosts.own(signal, fresh()).catch((error: unknown) => error);
    await flush();
    await timers.advanceAsync(TERMINAL_HOST_FIRST_CONNECTION_MS);
    expect(await failure).toEqual(new TerminalStartError(`the terminal host did not answer within ${TERMINAL_HOST_FIRST_CONNECTION_MS / 1000} s`));
  });

  it('E14 an abort while dialing throws the abort reason and leaves the child', async (context) => {
    const { hosts, starter, timers } = await setup(context);
    const controller = new AbortController();
    const owning = hosts.own(controller.signal, fresh());
    const failure = owning.catch((error: unknown) => error);
    await flush();
    await timers.advanceAsync(POLL_INTERVAL_MS);
    const reason = new Error('the request ended');
    controller.abort(reason);
    expect(await failure).toBe(reason);
    expect(starter.started).toHaveLength(1);
    expect(timers.pending()).toEqual([]);
  });

  it('E17 two requests that both start: both reach the winner, the loser exits 0', async (context) => {
    const { hosts, world, socketOf, starter, settle } = await setup(context, {
      onStart: (started, index) => {
        if (index === 1) {
          world.sockets.set(socketOf(OWN), host(OWN));
          return;
        }
        started.exit({ kind: 'exited', code: 0, signal: null });
      },
    });
    const first = hosts.own(signal, fresh());
    const second = hosts.own(signal, fresh());
    const [one, two] = await settle(Promise.all([first, second]));
    expect([one.socketPath, two.socketPath]).toEqual([socketOf(OWN), socketOf(OWN)]);
    expect(starter.started).toHaveLength(2);
  });
});

describe('lookup across hosts (table L)', () => {
  it('L1 on win32 nothing is read', async (context) => {
    const { hosts, readdir } = await setup(context, { platform: 'win32', held: [OWN] });
    expect(await hosts.find('s1', signal)).toBeUndefined();
    expect(await hosts.findAll('s1', signal)).toEqual([]);
    expect(await hosts.all(signal)).toEqual([]);
    expect(readdir).not.toHaveBeenCalled();
  });

  it('L2 a missing run directory finds none', async (context) => {
    const { hosts, world } = await setup(context, { run: path.join(withTempDir(context), 'run') });
    expect(await hosts.all(signal)).toEqual([]);
    expect(world.dials).toEqual([]);
  });

  it('L3 no host lock finds none', async (context) => {
    const { hosts, world } = await setup(context);
    expect(await hosts.find('s1', signal)).toBeUndefined();
    expect(world.dials).toEqual([]);
  });

  it('L4 the socket lock, the socket and other names are ignored', async (context) => {
    const { hosts, world, run } = await setup(context);
    const locks = await Promise.all([`terminal-host-v${OWN}.sock.lock`, 'terminal-host-v.lock'].map((name) => acquireProcessLock(path.join(run, name), undefined, { mechanism: testKernelLock() })));
    context.onTestFinished(() => {
      for (const lock of locks) lock.release();
    });
    fs.writeFileSync(path.join(run, `terminal-host-v${OWN}.sock`), '');
    expect(await hosts.all(signal)).toEqual([]);
    expect(world.dials).toEqual([]);
  });

  it('L5 a free lock file is skipped without a dial', async (context) => {
    const { hosts, world, run } = await setup(context);
    fs.writeFileSync(terminalHostPathsOf({ run }, OWN).lockPath, '');
    expect(await hosts.all(signal)).toEqual([]);
    expect(world.dials).toEqual([]);
  });

  it('L6 a held lock with an unreadable holder is still dialed', async (context) => {
    const lock: KernelLockMechanism = { ...testKernelLock(), isHeld: async () => true, readHolder: async () => 'not a pid' };
    const { hosts, world, socketOf } = await setup(context, { lock, readdir: async () => [`terminal-host-v${OWN}.lock`] });
    world.sockets.set(socketOf(OWN), host(OWN, [listing('s1', 't1')]));
    expect(await hosts.all(signal)).toEqual([{ terminalId: 't1', sessionId: 's1', socket: socketOf(OWN), version: OWN }]);
  });

  it.for(['ENOENT', 'ECONNREFUSED'])('L7 a held host whose dial fails with %s counts as gone', async (errno, context) => {
    const { hosts, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), { errno });
    expect(await hosts.all(signal)).toEqual([]);
    expect(world.dials).toEqual([socketOf(OWN)]);
  });

  it('L8 the listing of a host becomes places with its socket and its hello version', async (context) => {
    const { hosts, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), host('2.0.0', [listing('s1', 't1'), listing('s2', 't2')]));
    expect(await hosts.all(signal)).toEqual([
      { terminalId: 't1', sessionId: 's1', socket: socketOf(OWN), version: '2.0.0' },
      { terminalId: 't2', sessionId: 's2', socket: socketOf(OWN), version: '2.0.0' },
    ]);
    expect(await hosts.find('s2', signal)).toEqual({ terminalId: 't2', sessionId: 's2', socket: socketOf(OWN), version: '2.0.0' });
  });

  it('L9 several held versions are all dialed and merged, each entry with its host version', async (context) => {
    const { hosts, world, socketOf } = await setup(context, { held: ['1.0.0', OWN, '3.0.0'] });
    world.sockets.set(socketOf('1.0.0'), host('1.0.0', [listing('s1', 'old')]));
    world.sockets.set(socketOf(OWN), host(OWN, [listing('s2', 'own')]));
    world.sockets.set(socketOf('3.0.0'), host('3.0.0', [listing('s3', 'new')]));
    expect(await hosts.all(signal)).toEqual([
      { terminalId: 'new', sessionId: 's3', socket: socketOf('3.0.0'), version: '3.0.0' },
      { terminalId: 'own', sessionId: 's2', socket: socketOf(OWN), version: OWN },
      { terminalId: 'old', sessionId: 's1', socket: socketOf('1.0.0'), version: '1.0.0' },
    ]);
  });

  it('L10 two hosts list the session: find prefers the own version, else the newest; findAll gives both', async (context) => {
    const { hosts, world, socketOf } = await setup(context, { held: ['1.0.0', OWN, '3.0.0'] });
    world.sockets.set(socketOf('1.0.0'), host('1.0.0', [listing('s1', 'old'), listing('s2', 'old2')]));
    world.sockets.set(socketOf(OWN), host(OWN, [listing('s1', 'own')]));
    world.sockets.set(socketOf('3.0.0'), host('3.0.0', [listing('s1', 'new'), listing('s2', 'new2')]));
    expect((await hosts.find('s1', signal))?.terminalId).toBe('own');
    expect((await hosts.find('s2', signal))?.terminalId).toBe('new2');
    expect((await hosts.findAll('s1', signal)).map((place) => place.terminalId)).toEqual(['new', 'own', 'old']);
  });

  it.for([
    ['a greeting answered wrongly', { hello: 'wrong' }, TerminalHostProtocolError],
    ['a frame refused while greeting', { hello: 'refused-frame' }, TerminalHostProtocolError],
    ['list answered error', { list: 'error' }, TerminalHostRequestError],
    ['an answer of the wrong kind to list', { list: 'wrong' }, TerminalHostProtocolError],
    ['a frame refused while listing', { list: 'refused-frame' }, TerminalHostProtocolError],
  ] as const)('L11 %s fails the request and disposes every client', async ([, extra, kind], context) => {
    const { hosts, world, socketOf } = await setup(context, { held: ['1.0.0', OWN] });
    world.sockets.set(socketOf('1.0.0'), host('1.0.0', [listing('s1', 'old')]));
    world.sockets.set(socketOf(OWN), host(OWN, [], extra));
    await expect(hosts.all(signal)).rejects.toBeInstanceOf(kind);
    expect(world.allDisposed()).toBe(true);
  });

  it.for([
    ['while greeting', { hello: 'closed' }],
    ['while listing', { list: 'closed' }],
  ] as const)('L12 a connection that closes %s counts as gone', async ([, extra], context) => {
    const { hosts, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), host(OWN, [listing('s1', 't1')], extra));
    expect(await hosts.all(signal)).toEqual([]);
    expect(world.allDisposed()).toBe(true);
  });

  it('L13 an abort throws the reason and disposes every client', async (context) => {
    const { hosts, world, socketOf } = await setup(context, { held: ['1.0.0', OWN] });
    world.sockets.set(socketOf('1.0.0'), host('1.0.0', [listing('s1', 'old')]));
    world.sockets.set(socketOf(OWN), { pending: new Promise(() => undefined) });
    const controller = new AbortController();
    const finding = hosts.all(controller.signal);
    await afterMicrotasks();
    const reason = new Error('the request ended');
    controller.abort(reason);
    await expect(finding).rejects.toBe(reason);
    expect(world.allDisposed()).toBe(true);
  });

  it('L14 a readdir failure other than ENOENT, or a failing lock probe, propagates', async (context) => {
    const denied = Object.assign(new Error('denied'), { code: 'EACCES' });
    const unreadable = await setup(context, { readdir: () => Promise.reject(denied) });
    await expect(unreadable.hosts.all(signal)).rejects.toBe(denied);
    const probeFailure = new Error('the lock probe failed');
    const lock: KernelLockMechanism = { ...testKernelLock(), isHeld: () => Promise.reject(probeFailure) };
    const failing = await setup(context, { lock, readdir: async () => [`terminal-host-v${OWN}.lock`] });
    await expect(failing.hosts.find('s1', signal)).rejects.toBe(probeFailure);
  });

  it('L15 every client opened is disposed after a lookup that succeeded', async (context) => {
    const { hosts, world, socketOf } = await setup(context, { held: ['1.0.0', OWN] });
    world.sockets.set(socketOf('1.0.0'), host('1.0.0', [listing('s1', 'old')]));
    world.sockets.set(socketOf(OWN), host(OWN, [listing('s2', 'own')]));
    await hosts.all(signal);
    expect(world.opened).toHaveLength(2);
    expect(world.allDisposed()).toBe(true);
  });
});
