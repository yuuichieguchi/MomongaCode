import { describe, expect, it } from 'vitest';
import { LOCAL_REQUEST_HEADERS_TIMEOUT_MS, momongaPaths, terminalHostPathsOf } from '@momonga/foundation';
import type { ClaimOutcome, HeldKernelLock, KernelLockMechanism } from '@momonga/foundation';
import { afterMicrotasks, createFakeClock, createFakeEntryIo, createFakeTimers, pollUntil } from '@momonga/testkit';

const WAIT_MS = 20_000;
import type { FakeEntryIo, FakeTimers } from '@momonga/testkit';
import { RELAY_MAX_FRAME_BYTES, TERMINAL_CLOSE_BOUND_MS, TERMINAL_HOST_FIRST_CONNECTION_MS, TERMINAL_PROTOCOL_VERSION, createEmulator, createMessageReader, encodeMessage, runTerminalHostShell } from '@momonga/terminal';
import type { HostConnection, HostListener, HostListenerEvents, HostSide, TerminalHostShellPorts, TerminalMessage } from '@momonga/terminal';
import { createFakeRelayProcess } from './fake-relay.ts';
import type { FakeRelayProcess } from './fake-relay.ts';

const HOME = '/home/terminal-host-test';
const VERSION = '0.0.0-shell-test';
const CAPABILITY = 'capability-of-the-shell-test';
const PATHS = terminalHostPathsOf(momongaPaths(HOME, process.platform, {}), VERSION);
const CREATE = { op: 'create', sessionId: 's-1', file: '/bin/sh', args: [], cwd: '/work', env: {}, cols: 80, rows: 24 } as const satisfies TerminalMessage;

type Claim = { kind: 'claim' } | { kind: 'held' } | { kind: 'fail'; error: Error } | { kind: 'pending' };

type FakeLocks = {
  mechanism: KernelLockMechanism;
  next(claim: Claim): void;
  completePending(outcome: 'claim' | Error): void;
  held(path: string): boolean;
  releases(path: string): number;
};

const fakeLocks = (): FakeLocks => {
  const held = new Set<string>();
  const released = new Map<string, number>();
  let next: Claim = { kind: 'claim' };
  let pending: { path: string; resolve(outcome: ClaimOutcome): void; reject(error: Error): void } | undefined;
  const lockOf = (path: string): HeldKernelLock => {
    held.add(path);
    return {
      descriptor: undefined,
      writeHolder: () => undefined,
      release: () => {
        held.delete(path);
        released.set(path, (released.get(path) ?? 0) + 1);
      },
      dispose: () => undefined,
    };
  };
  return {
    mechanism: {
      name: 'file-lock',
      claim: async (path) => {
        const claim = next;
        next = { kind: 'claim' };
        if (claim.kind === 'held') return { kind: 'held' };
        if (claim.kind === 'fail') throw claim.error;
        if (claim.kind === 'claim') return { kind: 'claimed', lock: lockOf(path) };
        const waiting = Promise.withResolvers<ClaimOutcome>();
        pending = { path, resolve: waiting.resolve, reject: waiting.reject };
        return waiting.promise;
      },
      isHeld: async (path) => held.has(path),
      readHolder: async () => '4242',
      readHolderSync: () => '4242',
      claimInheritable: undefined,
      adoptInherited: undefined,
    },
    next: (claim) => {
      next = claim;
    },
    completePending: (outcome) => {
      if (pending === undefined) throw new Error('no claim is pending');
      if (outcome === 'claim') pending.resolve({ kind: 'claimed', lock: lockOf(pending.path) });
      else pending.reject(outcome);
    },
    held: (path) => held.has(path),
    releases: (path) => released.get(path) ?? 0,
  };
};

type Peer = { side: HostSide; ops(): string[]; messages(): TerminalMessage[]; ended(): boolean; destroyed(): boolean; closeFromPeer(): void; send(message: TerminalMessage): void };

type FakeListener = {
  closes(): number;
  events(): HostListenerEvents;
  accept(): Peer;
  ending(): number;
  destroyedRest(): number;
};

type Shell = {
  io: FakeEntryIo;
  timers: FakeTimers;
  locks: FakeLocks;
  listener: FakeListener;
  relays: FakeRelayProcess[];
  listenCalls(): number;
  failListen(error: Error): void;
  holdListen(): void;
  completeListen(): void;
  running: Promise<number>;
};

type ListenControl = { holdListen(): void; failListen(error: Error): void; holdAfterBind(): void; failAfterBind(error: Error): void };

const startShell = async (setup: (locks: FakeLocks, shell: ListenControl) => void = () => undefined): Promise<Shell> => {
  const clock = createFakeClock(0);
  const timers = createFakeTimers(clock);
  const locks = fakeLocks();
  const io = createFakeEntryIo({ argv: [], home: HOME, clock, timers, lockMechanism: locks.mechanism });
  const relays: FakeRelayProcess[] = [];
  let listenFailure: Error | undefined;
  let failureAfterBind: Error | undefined;
  let holding: 'no' | 'before-bind' | 'after-bind' = 'no';
  let release: (() => void) | undefined;
  let listenCalls = 0;
  let events: HostListenerEvents | undefined;
  let closes = 0;
  let ending = 0;
  let destroyedRest = 0;
  const open = new Map<HostConnection, { closed(): void; endedAt: boolean }>();
  let endingWaiter: (() => void) | undefined;
  const checkAllClosed = (): void => {
    if (endingWaiter !== undefined && [...open.values()].every((entry) => !entry.endedAt) && open.size === 0) {
      const waiter = endingWaiter;
      endingWaiter = undefined;
      waiter();
    }
  };
  const listener: HostListener = {
    close: () => {
      closes += 1;
    },
    endConnections: (allClosed) => {
      ending += 1;
      for (const entry of open.values()) entry.endedAt = true;
      endingWaiter = allClosed;
      checkAllClosed();
      return () => {
        destroyedRest += 1;
        for (const entry of [...open.values()]) entry.closed();
      };
    },
  };
  const ports: TerminalHostShellPorts = {
    listen: (socketPath, _mechanism, _signal, given) => {
      listenCalls += 1;
      expect(socketPath).toBe(PATHS.socketPath);
      events = given;
      const failure = listenFailure;
      if (failure !== undefined) return { listener, bound: Promise.reject(failure), listening: Promise.withResolvers<void>().promise };
      const late = failureAfterBind;
      if (late !== undefined) return { listener, bound: Promise.resolve(), listening: Promise.reject(late) };
      if (holding === 'no') return { listener, bound: Promise.resolve(), listening: Promise.resolve() };
      const bound = Promise.withResolvers<void>();
      const waiting = Promise.withResolvers<void>();
      if (holding === 'after-bind') bound.resolve();
      release = () => {
        bound.resolve();
        waiting.resolve();
      };
      return { listener, bound: bound.promise, listening: waiting.promise };
    },
    core: () => ({
      personCapability: async () => CAPABILITY,
      sameSecret: (given, expected) => given === expected,
      startRelay: (options) => {
        const relay = createFakeRelayProcess(options);
        relays.push(relay);
        return relay.relay;
      },
      createEmulator,
    }),
  };
  const fakeListener: FakeListener = {
    closes: () => closes,
    events: () => {
      if (events === undefined) throw new Error('the shell has not listened');
      return events;
    },
    accept: () => {
      const reader = createMessageReader(RELAY_MAX_FRAME_BYTES);
      const received: TerminalMessage[] = [];
      let destroyed = false;
      const state = { endedAt: false, closed: () => undefined as void };
      let side: HostSide | undefined;
      const connection: HostConnection = {
        send: (bytes) => {
          for (const { message } of reader.push(bytes)) received.push(message);
        },
        unsentBytes: () => 0,
        pauseReading: () => undefined,
        resumeReading: () => undefined,
        close: () => {
          destroyed = true;
          state.closed();
        },
      };
      state.closed = () => {
        if (!open.has(connection)) return;
        open.delete(connection);
        side?.closed();
        checkAllClosed();
      };
      open.set(connection, state);
      side = fakeListener.events().accepted(connection);
      const own = side;
      return {
        side: own,
        ops: () => received.map(({ op }) => op),
        messages: () => received,
        ended: () => state.endedAt,
        destroyed: () => destroyed,
        closeFromPeer: () => state.closed(),
        send: (message) => own.received(encodeMessage(message)),
      };
    },
    ending: () => ending,
    destroyedRest: () => destroyedRest,
  };
  const control = {
    holdListen: () => {
      holding = 'before-bind';
    },
    holdAfterBind: () => {
      holding = 'after-bind';
    },
    failAfterBind: (error: Error) => {
      failureAfterBind = error;
    },
    failListen: (error: Error) => {
      listenFailure = error;
    },
  };
  setup(locks, control);
  const running = runTerminalHostShell(io, { version: VERSION, relayPath: '/relay' }, ports);
  await afterMicrotasks();
  return {
    io,
    timers,
    locks,
    listener: fakeListener,
    relays,
    listenCalls: () => listenCalls,
    failListen: control.failListen,
    holdListen: control.holdListen,
    completeListen: () => {
      if (release === undefined) throw new Error('no listen is held');
      release();
    },
    running,
  };
};

const greetedPeer = async (shell: Shell): Promise<Peer> => {
  const peer = shell.listener.accept();
  peer.send({ op: 'hello', protocol: TERMINAL_PROTOCOL_VERSION, capability: CAPABILITY });
  await afterMicrotasks();
  expect(peer.ops()).toEqual(['hello']);
  return peer;
};

const withLiveTerminal = async (shell: Shell): Promise<{ peer: Peer; relay: FakeRelayProcess }> => {
  const peer = await greetedPeer(shell);
  peer.send(CREATE);
  await afterMicrotasks();
  const relay = shell.relays.at(-1);
  if (relay === undefined) throw new Error('no relay was started');
  relay.start({ kind: 'started' });
  await afterMicrotasks();
  expect(peer.ops()).toEqual(['hello', 'created']);
  return { peer, relay };
};

const stopping = async (shell: Shell): Promise<{ peer: Peer; relay: FakeRelayProcess }> => {
  const live = await withLiveTerminal(shell);
  shell.io.signal('SIGTERM');
  await afterMicrotasks();
  expect(shell.listener.closes()).toBe(1);
  return live;
};

const exiting = async (shell: Shell): Promise<Peer> => {
  const { peer, relay } = await stopping(shell);
  relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
  await afterMicrotasks();
  expect(shell.listener.ending()).toBe(1);
  return peer;
};

const stderrText = (io: FakeEntryIo): string => io.stderrLines().join('\n');

describe('terminal host process: starting', () => {
  it('lock held by another process while starting: exit 0, that host serves', async () => {
    const shell = await startShell((locks) => locks.next({ kind: 'held' }));
    expect(await shell.running).toBe(0);
    expect(shell.io.exits).toEqual([0]);
    expect(shell.listenCalls()).toBe(0);
  });

  it('lock fails otherwise while starting: exit 1, cause on stderr', async () => {
    const shell = await startShell((locks) => locks.next({ kind: 'fail', error: new Error('EACCES on the lock file') }));
    expect(await shell.running).toBe(1);
    expect(shell.io.exits).toEqual([1]);
    expect(shell.io.stderrLines()).toHaveLength(1);
    expect(stderrText(shell.io)).toContain('EACCES on the lock file');
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('%s while starting (handlers registered before the first step): exit 0', async (signal) => {
    const shell = await startShell((locks) => locks.next({ kind: 'pending' }));
    shell.io.signal(signal);
    expect(await shell.running).toBe(0);
    shell.locks.completePending('claim');
    await afterMicrotasks();
    expect(shell.io.exits).toEqual([0]);
    expect(shell.locks.held(PATHS.lockPath)).toBe(false);
    expect(shell.listenCalls()).toBe(0);
  });

  it('uncaught error while starting: exit 1', async () => {
    const shell = await startShell((locks) => locks.next({ kind: 'pending' }));
    shell.io.uncaught(new Error('a bug while starting'));
    expect(await shell.running).toBe(1);
    expect(shell.io.exits).toEqual([1]);
  });
});

describe('terminal host process: locked', () => {
  it('listen fails otherwise while locked: release the lock, exit 1', async () => {
    const shell = await startShell((_locks, control) => control.failListen(new Error('the socket path is too long')));
    expect(await shell.running).toBe(1);
    expect(shell.io.exits).toEqual([1]);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(1);
    expect(stderrText(shell.io)).toContain('the socket path is too long');
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('%s while locked: release the lock, exit 0', async (signal) => {
    const shell = await startShell((_locks, control) => control.holdListen());
    expect(shell.listenCalls()).toBe(1);
    shell.io.signal(signal);
    expect(await shell.running).toBe(0);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(1);
    expect(shell.listener.closes()).toBe(1);
    shell.completeListen();
    await afterMicrotasks();
    expect(shell.io.exits).toEqual([0]);
  });

  it('a connection accepted before the listen step finished is served: serving begins when the listener is bound', async () => {
    const shell = await startShell((_locks, control) => control.holdListen());
    const peer = await greetedPeer(shell);
    peer.send({ op: 'stop' });
    await afterMicrotasks();
    expect(peer.ops()).toEqual(['hello', 'stopping']);
    expect(shell.listener.closes()).toBe(1);
    expect(shell.listener.ending()).toBe(1);
    expect(peer.ended()).toBe(true);
    peer.closeFromPeer();
    expect(await shell.running).toBe(0);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(1);
    shell.completeListen();
    await afterMicrotasks();
    expect(shell.io.exits).toEqual([0]);
  });

  it('SIGTERM after the listener is bound and before the listen step finished: serving, host.stop()', async () => {
    const shell = await startShell((_locks, control) => control.holdAfterBind());
    const { peer, relay } = await withLiveTerminal(shell);
    const created = peer.messages().find((message) => message.op === 'created');
    if (created?.op !== 'created') throw new Error('no terminal was created');
    const viewer = await greetedPeer(shell);
    viewer.send({ op: 'attach', terminalId: created.terminalId, cols: 80, rows: 24, take: 'always' });
    await pollUntil(() => viewer.ops().includes('snapshot'), { description: 'the viewer received its snapshot', boundMs: WAIT_MS });
    shell.io.signal('SIGTERM');
    await pollUntil(() => viewer.ops().includes('ended'), { description: 'the viewer received ended', boundMs: WAIT_MS });
    expect(viewer.messages().at(-1)).toEqual({ op: 'ended', reason: 'host-stopped' });
    expect(relay.stops()).toBe(1);
    expect(shell.listener.closes()).toBe(1);
    expect(shell.io.exits).toEqual([]);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(0);
  });

  it('the listen step fails after the listener is bound: exit 1', async () => {
    const shell = await startShell((_locks, control) => control.failAfterBind(new Error('chmod refused on the socket')));
    expect(await shell.running).toBe(1);
    expect(shell.io.exits).toEqual([1]);
    expect(shell.io.stderrLines()).toHaveLength(1);
    expect(stderrText(shell.io)).toContain('chmod refused on the socket');
  });

  it('uncaught error while locked: exit 1', async () => {
    const shell = await startShell((_locks, control) => control.holdListen());
    shell.io.uncaught(new Error('a bug while locked'));
    expect(await shell.running).toBe(1);
  });
});

describe('terminal host process: serving', () => {
  it('SIGTERM while serving: host.stop(); core stopping() closes the listener in that turn', async () => {
    const shell = await startShell();
    const { peer, relay } = await withLiveTerminal(shell);
    peer.send({ op: 'attach', terminalId: 'unknown', cols: 80, rows: 24, take: 'always' });
    shell.io.signal('SIGTERM');
    expect(shell.listener.closes()).toBe(1);
    expect(relay.stops()).toBe(1);
    expect(shell.io.exits).toEqual([]);
  });

  it('SIGINT while serving: host.stop() as SIGTERM', async () => {
    const shell = await startShell();
    const { relay } = await withLiveTerminal(shell);
    shell.io.signal('SIGINT');
    expect(shell.listener.closes()).toBe(1);
    expect(relay.stops()).toBe(1);
  });

  it('stop op while serving: core stopping() closes the listener', async () => {
    const shell = await startShell();
    const { peer, relay } = await withLiveTerminal(shell);
    peer.send({ op: 'stop' });
    await afterMicrotasks();
    expect(peer.ops()).toEqual(['hello', 'created', 'stopping']);
    expect(shell.listener.closes()).toBe(1);
    expect(relay.stops()).toBe(1);
  });

  it('core exited(empty) while serving: in the same turn the listener closes, then the exit path, code 0', async () => {
    const shell = await startShell();
    const peer = await greetedPeer(shell);
    peer.closeFromPeer();
    expect(shell.listener.closes()).toBe(1);
    expect(shell.listener.ending()).toBe(1);
    expect(await shell.running).toBe(0);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(1);
  });

  it('core exited(empty) at the first-connection bound with no connection: exit path, code 0', async () => {
    const shell = await startShell();
    await shell.timers.advanceAsync(TERMINAL_HOST_FIRST_CONNECTION_MS);
    expect(shell.listener.closes()).toBe(1);
    expect(await shell.running).toBe(0);
  });

  it('accept counted for the exit rule: an accepted connection keeps the host past the first-connection bound until it closes', async () => {
    const shell = await startShell();
    await shell.timers.advanceAsync(TERMINAL_HOST_FIRST_CONNECTION_MS - LOCAL_REQUEST_HEADERS_TIMEOUT_MS);
    const peer = shell.listener.accept();
    await shell.timers.advanceAsync(LOCAL_REQUEST_HEADERS_TIMEOUT_MS - 1);
    expect(shell.io.exits).toEqual([]);
    expect(shell.listener.closes()).toBe(0);
    peer.closeFromPeer();
    expect(await shell.running).toBe(0);
  });

  it('listener error while serving: one line on stderr, serving continues', async () => {
    const shell = await startShell();
    shell.listener.events().failed(new Error('EMFILE on accept'));
    expect(shell.io.stderrLines()).toHaveLength(1);
    expect(stderrText(shell.io)).toContain('EMFILE on accept');
    await greetedPeer(shell);
    expect(shell.io.exits).toEqual([]);
  });

  it('uncaught error while serving: exit 1', async () => {
    const shell = await startShell();
    shell.io.uncaught(new Error('a bug while serving'));
    expect(await shell.running).toBe(1);
  });
});

describe('terminal host process: stopping', () => {
  it('SIGTERM while stopping: nothing (already stopping)', async () => {
    const shell = await startShell();
    const { relay } = await stopping(shell);
    shell.io.signal('SIGTERM');
    shell.io.signal('SIGINT');
    expect(shell.listener.closes()).toBe(1);
    expect(relay.stops()).toBe(1);
    expect(shell.io.exits).toEqual([]);
  });

  it('stop op while stopping: nothing (core answers stopping again)', async () => {
    const shell = await startShell();
    const { peer } = await stopping(shell);
    peer.send({ op: 'stop' });
    await afterMicrotasks();
    expect(peer.ops().at(-1)).toBe('stopping');
    expect(shell.listener.closes()).toBe(1);
    expect(shell.io.exits).toEqual([]);
  });

  it('core exited(stopped) while stopping: exit path, code 0', async () => {
    const shell = await startShell();
    const { peer, relay } = await stopping(shell);
    relay.end({ kind: 'exit', code: null, signal: 'SIGHUP' });
    await afterMicrotasks();
    expect(shell.listener.ending()).toBe(1);
    expect(peer.ended()).toBe(true);
    peer.closeFromPeer();
    expect(await shell.running).toBe(0);
    expect(shell.listener.closes()).toBe(1);
  });

  it('listener error while stopping: one line on stderr', async () => {
    const shell = await startShell();
    await stopping(shell);
    shell.listener.events().failed(new Error('EMFILE while stopping'));
    expect(shell.io.stderrLines()).toHaveLength(1);
    expect(shell.io.exits).toEqual([]);
  });

  it('uncaught error while stopping: exit 1', async () => {
    const shell = await startShell();
    await stopping(shell);
    shell.io.uncaught(new Error('a bug while stopping'));
    expect(await shell.running).toBe(1);
  });
});

describe('terminal host process: exiting', () => {
  it('exit path flush: every open connection is ended so written frames flush, the process waits until each closed, releases its locks, exit 0', async () => {
    const shell = await startShell();
    const peer = await exiting(shell);
    expect(peer.ended()).toBe(true);
    expect(peer.destroyed()).toBe(false);
    expect(shell.io.exits).toEqual([]);
    peer.closeFromPeer();
    expect(await shell.running).toBe(0);
    expect(shell.listener.destroyedRest()).toBe(0);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(1);
  });

  it('exit path bound: a connection still open after TERMINAL_CLOSE_BOUND_MS is destroyed, then the locks are released, exit 0', async () => {
    const shell = await startShell();
    await exiting(shell);
    await shell.timers.advanceAsync(TERMINAL_CLOSE_BOUND_MS - 1);
    expect(shell.io.exits).toEqual([]);
    await shell.timers.advanceAsync(1);
    expect(shell.listener.destroyedRest()).toBe(1);
    expect(await shell.running).toBe(0);
    expect(shell.locks.releases(PATHS.lockPath)).toBe(1);
  });

  it('SIGTERM while exiting: nothing', async () => {
    const shell = await startShell();
    const peer = await exiting(shell);
    shell.io.signal('SIGTERM');
    shell.io.signal('SIGINT');
    expect(shell.io.exits).toEqual([]);
    expect(shell.listener.ending()).toBe(1);
    peer.closeFromPeer();
    expect(await shell.running).toBe(0);
  });

  it('listener error while exiting: one line on stderr', async () => {
    const shell = await startShell();
    await exiting(shell);
    shell.listener.events().failed(new Error('EMFILE while exiting'));
    expect(shell.io.stderrLines()).toHaveLength(1);
    expect(shell.io.exits).toEqual([]);
  });

  it('uncaught error while exiting: exit 1', async () => {
    const shell = await startShell();
    await exiting(shell);
    shell.io.uncaught(new Error('a bug while exiting'));
    expect(await shell.running).toBe(1);
    expect(shell.io.exits).toEqual([1]);
  });
});
