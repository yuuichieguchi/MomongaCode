import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { TestContext } from 'vitest';
import { ConfigError } from '@momonga/config';
import { POLL_INTERVAL_MS, terminalHostPathsOf } from '@momonga/foundation';
import { ShellNotFoundError } from '@momonga/policy';
import type { Session } from '@momonga/store';
import { TerminalHostClosedError, TerminalHostProtocolError, TerminalHostRequestError } from '@momonga/terminal';
import type { CreateAnswer, CreateRequest } from '@momonga/terminal';
import { afterMicrotasks, createFakeClock, createFakeTimers, testKernelLock, withTempDir } from '@momonga/testkit';
import type { TerminalLaunch } from '../../src/ports.ts';
import { createTerminalHosts } from '../../src/process/terminal-hosts.ts';
import { createTerminalPort } from '../../src/process/terminal-port.ts';
import { TerminalStartError } from '../../src/terminal-start-error.ts';
import { createHostWorld, createStarter, holdHostLocks, listing } from './terminal-fakes.ts';
import type { FakeHost, StartedHost } from './terminal-fakes.ts';

const OWN = '2.0.0';
const SESSION = { id: 's1', cwd: '/w' } as Session;
const SIZE = { cols: 100, rows: 30 };
const LAUNCH: TerminalLaunch = { file: '/usr/bin/sandbox-exec', args: ['-p', 'profile', '--', '/bin/zsh', '-l'], cwd: '/w', env: { TERM: 'xterm-256color' } };

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await afterMicrotasks();
};

type Options = { held?: readonly string[]; launch?: () => Promise<TerminalLaunch>; onStart?: (started: StartedHost, index: number) => void; platform?: NodeJS.Platform };

const setup = async (context: TestContext, options: Options = {}) => {
  const run = withTempDir(context);
  const locks = await holdHostLocks(run, options.held ?? []);
  context.onTestFinished(() => {
    for (const lock of locks) lock.release();
  });
  const world = createHostWorld();
  const starter = createStarter(options.onStart);
  const clock = createFakeClock(1_000);
  const timers = createFakeTimers(clock);
  const platform = options.platform ?? 'darwin';
  const hosts = createTerminalHosts({
    paths: { run },
    version: OWN,
    platform,
    readdir: (directory) => fs.promises.readdir(directory),
    lock: testKernelLock(),
    capability: async () => 'cap',
    connect: world.connect,
    relay: async () => '/x/relay',
    start: starter.start,
    timers,
    clock,
    warn: () => undefined,
  });
  const terminal = vi.fn(options.launch ?? (async () => LAUNCH));
  const port = createTerminalPort({ hosts, userInput: { terminal }, platform });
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
  return { world, starter, port, terminal, socketOf, settle };
};

const created = (terminalId: string, existing = false) => async (): Promise<CreateAnswer> => ({ kind: 'created', terminalId, existing });

const hostWith = (version: string, extra: Partial<FakeHost> = {}): FakeHost => ({ version, terminals: [], ...extra });

const admitted = { signal: new AbortController().signal, admit: () => undefined };

describe('the terminal port: POST (table P)', () => {
  it('P9 a live terminal of the session is returned as it is: no launch facts, no host start', async (context) => {
    const { world, port, terminal, socketOf, starter } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')] }));
    expect(await port.open(SESSION, SIZE, admitted)).toEqual({ place: { terminalId: 't1', sessionId: 's1', socket: socketOf(OWN), version: OWN }, existing: true });
    expect(terminal).not.toHaveBeenCalled();
    expect(world.creates).toEqual([]);
    expect(starter.started).toEqual([]);
  });

  it('P10 no terminal goes on to create with the launch and the size', async (context) => {
    const { world, port, socketOf } = await setup(context);
    world.sockets.set(socketOf(OWN), hostWith(OWN, { create: created('t9') }));
    await port.open(SESSION, SIZE, admitted);
    expect(world.creates).toEqual([{ socketPath: socketOf(OWN), request: { sessionId: 's1', file: LAUNCH.file, args: LAUNCH.args, cwd: '/w', env: LAUNCH.env, cols: 100, rows: 30 } satisfies CreateRequest }]);
  });

  it.for([
    ['P12 no shell', new ShellNotFoundError('Bash needs bash at /bin/bash or /usr/bin/bash; install bash')],
    ['P13 settings error', new ConfigError('settings.json is not valid JSON')],
  ] as const)('%s: a start failure with the error message as cause', async ([, error], context) => {
    const { port, world } = await setup(context, { launch: () => Promise.reject(error) });
    const failure = await port.open(SESSION, SIZE, admitted).catch((thrown: unknown) => thrown);
    expect(failure).toEqual(new TerminalStartError(error.message));
    expect(world.dials).toEqual([]);
  });

  it('P14 another launch error propagates unchanged', async (context) => {
    const error = new TypeError('unexpected');
    const { port } = await setup(context, { launch: () => Promise.reject(error) });
    await expect(port.open(SESSION, SIZE, admitted)).rejects.toBe(error);
  });

  it('P15 an abort before the create throws the reason and sends no create', async (context) => {
    const controller = new AbortController();
    const reason = new Error('the request ended');
    const { port, world, socketOf } = await setup(context, {
      launch: async () => {
        controller.abort(reason);
        return LAUNCH;
      },
    });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { create: created('t1') }));
    await expect(port.open(SESSION, SIZE, { signal: controller.signal, admit: () => undefined })).rejects.toBe(reason);
    expect(world.creates).toEqual([]);
  });

  it('P17 the role is checked again right before the create', async (context) => {
    const { port, world, socketOf } = await setup(context);
    world.sockets.set(socketOf(OWN), hostWith(OWN, { create: created('t1') }));
    const refusal = new Error('moved');
    const admit = vi.fn(() => {
      expect(world.opened).toHaveLength(1);
      throw refusal;
    });
    await expect(port.open(SESSION, SIZE, { signal: admitted.signal, admit })).rejects.toBe(refusal);
    expect(world.creates).toEqual([]);
    expect(world.allDisposed()).toBe(true);
  });

  it('P18 created by this request: not existing, the place of the host, and the unprotected reason of the launch', async (context) => {
    const { port, world, socketOf } = await setup(context, { launch: async () => ({ ...LAUNCH, unprotected: 'no launcher' }) });
    world.sockets.set(socketOf(OWN), hostWith('2.0.0', { create: created('t1') }));
    expect(await port.open(SESSION, SIZE, admitted)).toEqual({ place: { terminalId: 't1', sessionId: 's1', socket: socketOf(OWN), version: '2.0.0' }, existing: false, unprotected: 'no launcher' });
    expect(world.allDisposed()).toBe(true);
  });

  it('P19 created by another request meanwhile: existing, no unprotected', async (context) => {
    const { port, world, socketOf } = await setup(context, { launch: async () => ({ ...LAUNCH, unprotected: 'no launcher' }) });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { create: created('t1', true) }));
    expect(await port.open(SESSION, SIZE, admitted)).toEqual({ place: { terminalId: 't1', sessionId: 's1', socket: socketOf(OWN), version: OWN }, existing: true });
  });

  it('P20 a create refused by the host is a start failure with its cause unchanged', async (context) => {
    const { port, world, socketOf } = await setup(context);
    world.sockets.set(socketOf(OWN), hostWith(OWN, { create: async () => ({ kind: 'error', cause: 'the program ended with status 127 before the terminal started' }) }));
    await expect(port.open(SESSION, SIZE, admitted)).rejects.toEqual(new TerminalStartError('the program ended with status 127 before the terminal started'));
  });

  it('P21 host gone during create: back to E1 with the starts unchanged, a new host is started and created on', async (context) => {
    const { port, world, socketOf, starter, settle } = await setup(context, {
      onStart: () => {
        world.sockets.set(socketOf(OWN), hostWith(OWN, { create: created('t2') }));
      },
    });
    world.sockets.set(socketOf(OWN), hostWith(OWN, {
      create: async () => {
        world.sockets.delete(socketOf(OWN));
        throw new TerminalHostClosedError('the connection to the terminal host closed');
      },
    }));
    expect((await settle(port.open(SESSION, SIZE, admitted))).place.terminalId).toBe('t2');
    expect(starter.started).toHaveLength(1);
    expect(world.allDisposed()).toBe(true);
  });

  it('E15 host gone during create after two starts: no third start', async (context) => {
    const closing = (): FakeHost =>
      hostWith(OWN, {
        create: async () => {
          world.sockets.delete(socketOf(OWN));
          throw new TerminalHostClosedError('the connection to the terminal host closed');
        },
      });
    const { port, world, socketOf, starter, settle } = await setup(context, {
      onStart: () => {
        world.sockets.set(socketOf(OWN), closing());
      },
    });
    world.sockets.set(socketOf(OWN), closing());
    await expect(settle(port.open(SESSION, SIZE, admitted))).rejects.toEqual(new TerminalStartError('the terminal host could not be started'));
    expect(starter.started).toHaveLength(2);
  });

  it('P22 an abort after the create was sent throws the reason, disposes the client and closes nothing', async (context) => {
    const { port, world, socketOf } = await setup(context);
    const controller = new AbortController();
    const reason = new Error('the request ended');
    world.sockets.set(socketOf(OWN), hostWith(OWN, {
      create: (_request, signal) =>
        new Promise<CreateAnswer>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          controller.abort(reason);
        }),
    }));
    await expect(port.open(SESSION, SIZE, { signal: controller.signal, admit: () => undefined })).rejects.toBe(reason);
    expect(world.closes).toEqual([]);
    expect(world.allDisposed()).toBe(true);
  });
});

describe('the terminal port: DELETE (table D)', () => {
  it('D3 none, or windows: not closed', async (context) => {
    expect(await (await setup(context)).port.close('s1', admitted.signal)).toBe(false);
    expect(await (await setup(context, { platform: 'win32', held: [OWN] })).port.close('s1', admitted.signal)).toBe(false);
  });

  it('D4 close: the owning host closes the terminal', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')] }));
    expect(await port.close('s1', admitted.signal)).toBe(true);
    expect(world.closes).toEqual([{ socketPath: socketOf(OWN), terminalId: 't1' }]);
    expect(world.allDisposed()).toBe(true);
  });

  it('D5 host gone before close: not closed', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')], afterList: () => world.sockets.set(socketOf(OWN), { errno: 'ECONNREFUSED' }) }));
    expect(await port.close('s1', admitted.signal)).toBe(false);
  });

  it('D6 connection closed during close: closed', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')], close: 'closed' }));
    expect(await port.close('s1', admitted.signal)).toBe(true);
  });

  it('D7 close refused: the request fails', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')], close: 'error' }));
    await expect(port.close('s1', admitted.signal)).rejects.toBeInstanceOf(TerminalHostRequestError);
    expect(world.allDisposed()).toBe(true);
  });

  it.for(['wrong', 'refused-frame'] as const)('D7 a greeting answered wrongly (%s) for the close fails the request', async (hello, context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')], afterList: () => world.sockets.set(socketOf(OWN), hostWith(OWN, { hello })) }));
    await expect(port.close('s1', admitted.signal)).rejects.toBeInstanceOf(TerminalHostProtocolError);
  });

  it('D7 a close answered with the wrong kind fails the request', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 't1')], close: 'wrong' }));
    await expect(port.close('s1', admitted.signal)).rejects.toBeInstanceOf(TerminalHostProtocolError);
    expect(world.allDisposed()).toBe(true);
  });

  it('D7b close closes every listed terminal of the session', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: ['1.0.0', OWN] });
    world.sockets.set(socketOf('1.0.0'), hostWith('1.0.0', { terminals: [listing('s1', 'old')], close: 'closed' }));
    world.sockets.set(socketOf(OWN), hostWith(OWN, { terminals: [listing('s1', 'own'), listing('s2', 'other')] }));
    expect(await port.close('s1', admitted.signal)).toBe(true);
    expect(world.closes.map((close) => close.terminalId).sort()).toEqual(['old', 'own']);
  });

  it('D9 abort during close throws the reason', async (context) => {
    const { port, world, socketOf } = await setup(context, { held: [OWN] });
    const controller = new AbortController();
    const reason = new Error('the request ended');
    world.sockets.set(socketOf(OWN), hostWith(OWN, {
      terminals: [listing('s1', 't1')],
      closing: (signal) =>
        new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          controller.abort(reason);
        }),
    }));
    await expect(port.close('s1', controller.signal)).rejects.toBe(reason);
    expect(world.allDisposed()).toBe(true);
  });
});
