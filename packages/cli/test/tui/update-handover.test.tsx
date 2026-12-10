import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { ensureMomongaDirs, momongaPaths, systemClock, systemRandom, systemTiming } from '@momonga/foundation';
import { withTempDir } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { TestContext } from 'vitest';
import { SessionUpdatedError } from '../../src/daemon/ensure-daemon.ts';
import { createClientRecord } from '../../src/client/client-record.ts';
import { createRuntimeClient } from '../../src/client/runtime-client.ts';
import { newerListenerOf } from '../../src/handover/stream.ts';
import { createMover } from '../../src/handover/mover.ts';
import type { Mover } from '../../src/handover/mover.ts';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';
import type { CliPorts, Terminal } from '../../src/ports.ts';
import type { NoticeSource } from '../../src/tui/notices.ts';
import { runInteractive } from '../../src/tui/run-interactive.tsx';
import type { ShellPort } from '../../src/tui/slash.ts';
import { CLEAR_BEFORE_FIRST_FRAME } from '../../src/tui/terminal/synchronized.ts';
import type { UpdateWiring } from '../../src/update/background.ts';
import { SPINNER_FRAMES } from '../../src/tui/terminal/marks.ts';
import { fakeBackend } from '../fake-backend.ts';
import type { FakeBackend } from '../fake-backend.ts';
import { setupUpdate } from '../update-harness.ts';
import { FAKE_PERSON_CAPABILITY, REPORT, errno, fakeDaemon } from '../client/client-fixtures.ts';
import { virtualClock } from '../fake-supervisor.ts';

const backendControl = vi.hoisted(() => ({
  next: undefined as ((noticeSources: readonly NoticeSource[]) => FakeBackend) | undefined,
}));

vi.mock('ink', async (importOriginal) => {
  const original = await importOriginal<typeof import('ink')>();
  return {
    ...original,
    render: (node: Parameters<typeof original.render>[0], options?: Parameters<typeof original.render>[1]) =>
      original.render(node, typeof options === 'object' && options !== null && !('pipe' in options) ? { ...options, patchConsole: false } : options),
  };
});

vi.mock('../../src/tui/backend.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/tui/backend.ts')>()),
  createTuiBackend: (_ports: CliPorts, _paths: unknown, _options: unknown, _history: unknown, noticeSources: readonly NoticeSource[]) => {
    if (backendControl.next === undefined) throw new Error('missing fake backend factory');
    return backendControl.next(noticeSources);
  },
}));

const DA1_REPLY = Buffer.from('\u001b[?62;c');

const fakeRuntime = {
  skills: async () => ({ warnings: [] }),
  agents: async () => ({ warnings: [] }),
  memories: async () => [],
};

const makeFakeTerminal = (home: string) => {
  const screenFile = path.join(home, 'screen');
  const descriptor = fs.openSync(screenFile, 'w');
  const stdin = Object.assign(new EventEmitter(), {
    setRawMode: (on: boolean) => {
      if (on) queueMicrotask(() => stdin.emit('data', DA1_REPLY));
    },
    resume: () => undefined,
    pause: () => undefined,
  });
  const chunks: string[] = [];
  const stdout = Object.assign(new PassThrough(), {
    fd: descriptor,
    columns: 100,
    rows: 30,
    isTTY: true,
    getColorDepth: () => 1,
  });
  stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk.toString('utf8'));
  });
  const terminal = {
    stdin,
    stdout,
    colourOff: () => undefined,
  } as unknown as Terminal;
  return {
    terminal,
    send: (text: string) => stdin.emit('data', Buffer.from(text, 'utf8')),
    output: () => chunks.join(''),
    closeDescriptor: () => fs.closeSync(descriptor),
  };
};

const makeShell = (): ShellPort => ({
  run: async () => 0,
});

const makeUpdate = async (context: TestContext, home: string, version = '1.0.0') => {
  const harness = await setupUpdate(context, { version });
  const listeners = new Set<() => void>();
  const wiring: UpdateWiring = {
    ...harness.wiring,
    ports: {
      ...harness.ports,
      home,
      watch: (onChange) => {
        listeners.add(onChange);
        return () => void listeners.delete(onChange);
      },
    },
  };
  return {
    harness,
    wiring,
    emitWatch: () => {
      for (const listener of [...listeners]) listener();
    },
    watchCount: () => listeners.size,
  };
};

const relaunchedResuming: string[] = [];
const relaunchResuming = async (sessionId: string): Promise<'relayed'> => {
  relaunchedResuming.push(sessionId);
  return 'relayed';
};

const makePorts = (home: string, version: string, handover: CliPorts['handover']): CliPorts =>
  ({
    version,
    home,
    cwd: home,
    env: {},
    platform: process.platform,
    clock: systemClock,
    timers: systemTiming,
    random: systemRandom,
    files: {
      exists: async (file: string) => fs.existsSync(file),
      stat: async (file: string) => fs.promises.stat(file),
      lstat: async (file: string) => fs.promises.lstat(file),
      realpath: async (file: string) => fs.promises.realpath(file),
      readFile: async (file: string) => fs.promises.readFile(file, 'utf8'),
      readText: async (file: string) => fs.promises.readFile(file, 'utf8'),
      writeTextAtomically: async (file: string, text: string) => {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, text, 'utf8');
      },
    },
    stdout: { write: () => undefined },
    stderr: { write: () => undefined },
    interrupt: new AbortController().signal,
    handover,
  }) as unknown as CliPorts;

describe('runInteractive background update handover wiring', () => {
  it('relaunches directly into the new binary when boot fails with SessionUpdatedError', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, closeDescriptor } = makeFakeTerminal(home);
    const { wiring } = await makeUpdate(context, home);
    let relaunched = 0;
    let closed = 0;
    backendControl.next = () => ({
      ...fakeBackend(),
      boot: async () => {
        throw new SessionUpdatedError('2.0.0', 'momonga was updated to v2.0.0; reopen this session.', paths.logFiles.supervisor);
      },
      close: async () => {
        closed += 1;
      },
    });
    const ports = makePorts(home, '1.0.0', {
      args: [],
      started: undefined,
      mover: { attach: () => () => undefined, learned: async () => undefined, check: async () => undefined, refuse: () => undefined, standing: () => 'cannot-move' },
      removeRecord: () => undefined,
      relaunchResuming,
      relaunch: async () => {
        relaunched += 1;
        return 'relayed';
      },
    });

    try {
      const exit = await runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
      expect(exit).toBe(0);
      expect(relaunched).toBe(1);
      expect(closed).toBe(1);
    } finally {
      closeDescriptor();
    }
  });

  it('triggers mover.learned automatically when backgroundCheck finishes installing a newer version without any keypress', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring, watchCount } = await makeUpdate(context, home);
    const learned: Array<{ version: string; own: string }> = [];
    const bg = Promise.withResolvers<void>();
    const mover: Mover = {
      attach: () => () => undefined,
      learned: async (version, own) => {
        learned.push({ version, own });
      },
      check: async () => undefined,
      refuse: () => undefined,
      standing: () => 'moves-at-quiet-point',
    };
    backendControl.next = (noticeSources) => {
      const base = fakeBackend();
      return {
        ...base,
        startupNotices: async () => (await Promise.all(noticeSources.map((source) => source({ runtime: fakeRuntime as never, session: { cwd: home, model: 'scripted/default', id: 's1' } as never })))).flat(),
      };
    };
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [], backgroundCheck: { done: bg.promise } }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);
      expect(watchCount()).toBe(1);

      harness.state.value = { checkedAt: 10, outcome: { kind: 'installed', version: '2.0.0' }, announced: false };
      bg.resolve();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(learned).toEqual([{ version: '2.0.0', own: 'live' }]), { timeout: 5000 })]);
      expect(harness.state.value).toMatchObject({ announced: false });

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
      expect(watchCount()).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('shows a late failure notice in the TUI when backgroundCheck fails after startupNotices already ran', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring } = await makeUpdate(context, home);
    const learned: string[] = [];
    const bg = Promise.withResolvers<void>();
    let noticesRan = false;
    const mover: Mover = {
      attach: () => () => undefined,
      learned: async (version) => {
        learned.push(version);
      },
      check: async () => undefined,
      refuse: () => undefined,
      standing: () => 'cannot-move',
    };
    backendControl.next = (noticeSources) => {
      const base = fakeBackend();
      return {
        ...base,
        startupNotices: async () => {
          const found = (await Promise.all(noticeSources.map((source) => source({ runtime: fakeRuntime as never, session: { cwd: home, model: 'scripted/default', id: 's1' } as never })))).flat();
          noticesRan = true;
          return found;
        },
      };
    };
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [], backgroundCheck: { done: bg.promise } }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(noticesRan).toBe(true), { timeout: 5000 })]);

      harness.state.value = { checkedAt: 10, outcome: { kind: 'failed', code: 'checksum_mismatch', message: 'bad hash' }, announced: false };
      bg.resolve();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('checksum_mismatch'), { timeout: 5000 })]);
      expect(learned).toEqual([]);
      expect(harness.state.value).toMatchObject({ announced: true });

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('shows the notice when update.json arrives after startupNotices ran and no background check handle is held (a session moved by an update)', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring, emitWatch } = await makeUpdate(context, home);
    let noticesRan = false;
    const mover: Mover = {
      attach: () => () => undefined,
      learned: async () => undefined,
      check: async () => undefined,
      refuse: () => undefined,
      standing: () => 'cannot-move',
    };
    backendControl.next = (noticeSources) => {
      const base = fakeBackend();
      return {
        ...base,
        startupNotices: async () => {
          const found = (await Promise.all(noticeSources.map((source) => source({ runtime: fakeRuntime as never, session: { cwd: home, model: 'scripted/default', id: 's1' } as never })))).flat();
          noticesRan = true;
          return found;
        },
      };
    };
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(noticesRan).toBe(true), { timeout: 5000 })]);

      harness.state.value = { checkedAt: 10, outcome: { kind: 'failed', code: 'checksum_mismatch', message: 'bad hash' }, announced: false };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('checksum_mismatch'), { timeout: 5000 })]);
      expect(harness.state.value).toMatchObject({ announced: true });

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  const goneDaemonSession = async (context: TestContext, home: string, replace: () => Promise<'relayed'>) => {
    const daemon = await fakeDaemon(context);
    const state = { gone: false, restores: 0, replaced: 0 };
    const mover: Mover = createMover({
      version: '1.0.0',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: () => undefined,
      remove: () => undefined,
      handOver: () => undefined,
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: () => {
        state.replaced += 1;
        return replace();
      },
    });
    const client = createRuntimeClient({
      personCapability: async () => FAKE_PERSON_CAPABILITY,
      resolveSocket: async () => {
        if (state.gone) throw errno('ENOENT');
        return daemon.socketPath;
      },
      clock: { now: () => Date.now(), sleep: async () => undefined },
      restoreConnection: async () => {
        state.restores += 1;
        await newerListenerOf({ handover: { mover } as unknown as CliPorts['handover'] })('2.0.0', 'gone');
      },
    });
    const closing = new AbortController();
    const record = createClientRecord({ client, kind: 'tui', follows: true, report: () => REPORT, clock: virtualClock(), random: () => 0.5, reconnectBoundMs: 1000, restoreConnection: async () => undefined, signal: closing.signal });
    backendControl.next = () => {
      const base = fakeBackend();
      return {
        ...base,
        clientId: () => record.clientId,
        attachClient: async (source) => {
          await record.open({ sessionId: 'session-1', source });
        },
        detachClient: (reason) => record.detach(reason),
        announceClientMove: () => record.announceMove(),
      };
    };
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });
    return { state, ports, close: () => closing.abort() };
  };

  it('moves to the installed version although the daemon of this generation is already gone (the announcement of the move waits on nothing)', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring } = await makeUpdate(context, home, '1.0.0');
    const bg = Promise.withResolvers<void>();
    const session = await goneDaemonSession(context, home, () => new Promise(() => undefined));
    const running = runInteractive(session.ports, paths, terminal, { rootOptions: [], backgroundCheck: { done: bg.promise } }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);
      session.state.gone = true;
      harness.state.value = { checkedAt: 10, outcome: { kind: 'installed', version: '2.0.0' }, announced: false };
      bg.resolve();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(session.state.replaced).toBe(1), { timeout: 5000 })]);
      expect(session.state.restores).toBe(0);
      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      session.close();
      closeDescriptor();
    }
  }, 15_000);

  it('exits on /exit although the daemon of this generation is already gone', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { wiring } = await makeUpdate(context, home, '1.0.0');
    const session = await goneDaemonSession(context, home, async () => 'relayed');
    const running = runInteractive(session.ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
    try {
      await Promise.race([running.then(() => undefined), vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);
      session.state.gone = true;
      send('/exit\r');
      const exit = await running;
      expect(exit).toBe(0);
      expect(session.state.restores).toBe(0);
    } finally {
      session.close();
      closeDescriptor();
    }
  }, 15_000);

  const HANDOVER_SESSION_ID = 'aaaaaaaa11111111';

  const handoverBackend = () =>
    fakeBackend({
      conversations: [{ session: { id: HANDOVER_SESSION_ID, createdAt: 1 }, firstPrompt: 'hi', runs: [] }],
    });

  const adoptedRecord = (screen: 'fullscreen' | 'scrollback'): TuiRecord => ({
    format: HANDOVER_FORMAT,
    fromVersion: '1.0.0',
    toVersion: '2.0.0',
    kind: 'tui',
    session: HANDOVER_SESSION_ID,
    lastSeq: {},
    neg: 'plain',
    hint: 'ctrl+j',
    size: { columns: 100, rows: 30 },
    ...(screen === 'fullscreen' ? { view: { key: null, rowOffset: 0, following: true }, toggles: { thoughts: {} } } : { printed: 0 }),
    input: { text: '', cursor: 0, historyIndex: null },
    attachments: [],
    notes: [],
  });

  it('clears the adopted fullscreen alt-screen once before drawing the first handover frame', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { wiring } = await makeUpdate(context, home, '2.0.0');
    backendControl.next = handoverBackend;
    const record = adoptedRecord('fullscreen');
    const ports = makePorts(home, '2.0.0', {
      args: [],
      started: {
        file: path.join(paths.run, 'handover', `${HANDOVER_SESSION_ID}.tui.json`),
        parsed: { kind: 'record', record },
        terminal: { screen: 'fullscreen', modes: ['alt-screen', 'bracketed-paste', 'color-scheme', 'kitty-keys'] },
      },
      mover: { attach: () => () => undefined, learned: async () => undefined, check: async () => undefined, refuse: () => undefined, standing: () => 'cannot-move' },
      removeRecord: () => undefined,
      relaunchResuming,
    });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);
      const drawn = output();
      const clearAt = drawn.indexOf(CLEAR_BEFORE_FIRST_FRAME);
      const versionAt = drawn.indexOf('v2.0.0');
      const homeAt = drawn.indexOf('What shall we build');
      expect(clearAt).toBeGreaterThanOrEqual(0);
      expect(versionAt).toBeGreaterThan(clearAt);
      expect(homeAt).toBeGreaterThan(clearAt);
      expect(drawn).not.toContain('MomongaCode v2.0.0');

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('does not emit fullscreen clear when adopting a scrollback handover terminal', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { wiring } = await makeUpdate(context, home, '2.0.0');
    backendControl.next = handoverBackend;
    const record = adoptedRecord('scrollback');
    const ports = makePorts(home, '2.0.0', {
      args: [],
      started: {
        file: path.join(paths.run, 'handover', `${HANDOVER_SESSION_ID}.tui.json`),
        parsed: { kind: 'record', record },
        terminal: { screen: 'scrollback', modes: ['bracketed-paste', 'color-scheme', 'kitty-keys'] },
      },
      mover: { attach: () => () => undefined, learned: async () => undefined, check: async () => undefined, refuse: () => undefined, standing: () => 'cannot-move' },
      removeRecord: () => undefined,
      relaunchResuming,
    });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('MomongaCode v2.0.0'), { timeout: 5000 })]);
      expect(output()).not.toContain(CLEAR_BEFORE_FIRST_FRAME);
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);
      expect(output()).not.toContain(CLEAR_BEFORE_FIRST_FRAME);

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('does not include "Restarting into" in the TUI handover record notes or failure output', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring } = await makeUpdate(context, home, '1.0.0');
    const bg = Promise.withResolvers<void>();
    const writtenNotes: unknown[] = [];
    const mover = createMover({
      version: '1.0.0',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: (_file, text) => {
        writtenNotes.push((JSON.parse(text) as { notes: unknown }).notes);
      },
      remove: () => undefined,
      handOver: () => undefined,
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: () => Promise.reject(new Error('execve EACCES')),
    });
    backendControl.next = () => fakeBackend();
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [], backgroundCheck: { done: bg.promise } }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);

      harness.state.value = { checkedAt: 10, outcome: { kind: 'installed', version: '2.0.0' }, announced: false };
      bg.resolve();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('Could not restart into v2.0.0'), { timeout: 5000 })]);
      expect(writtenNotes).toEqual([[]]);
      expect(output()).not.toContain('Restarting into');

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('prefetches backend.sessions() right after boot() resolves so the first painted frame already renders sidebar sessions', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { wiring } = await makeUpdate(context, home, '1.0.0');
    const mover = createMover({
      version: '1.0.0',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: () => undefined,
      remove: () => undefined,
      handOver: () => undefined,
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: async () => 'relayed',
    });
    const openGate = Promise.withResolvers<void>();
    const events: string[] = [];
    const base = fakeBackend();
    backendControl.next = () => ({
      ...base,
      boot: async () => {
        events.push('boot');
        return base.boot();
      },
      sessions: async () => {
        events.push('sessions');
        return [{ id: 'sess-prefetched', createdAt: 1000, runs: 1, firstPrompt: 'prefetched session' }];
      },
      openSession: async (...args) => {
        events.push('openSession');
        await openGate.promise;
        return base.openSession(...args);
      },
    });
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('Sessions in'), { timeout: 5000 })]);
      expect(events.indexOf('sessions')).toBeGreaterThan(events.indexOf('boot'));
      expect(output()).toContain('prefetched session');

      openGate.resolve();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      openGate.resolve();
      closeDescriptor();
    }
  });

  it('shows downloading, installing, and ready indicators in the fullscreen footer while keeping sidebar version unchanged', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring, emitWatch } = await makeUpdate(context, home, '1.0.0');
    const bg = Promise.withResolvers<void>();
    const mover = createMover({
      version: '1.0.0',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: () => undefined,
      remove: () => undefined,
      handOver: () => undefined,
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: () => Promise.reject(new Error('execve EACCES')),
    });
    backendControl.next = () =>
      fakeBackend({
        conversations: [{ session: { id: 'sess-chat', createdAt: 1 }, firstPrompt: 'hello', runs: [] }],
      });
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [], reopen: { kind: 'id', id: 'sess-chat' }, backgroundCheck: { done: bg.promise } }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('tokens: 0'), { timeout: 5000 })]);
      expect(output()).toContain('v1.0.0');

      harness.control.lockHeld = true;
      harness.progress.value = { phase: 'downloading', version: '2.0.0', downloadedBytes: 0 };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('updating v2.0.0'), { timeout: 5000 })]);

      harness.progress.value = { phase: 'downloading', version: '2.0.0', downloadedBytes: 42, totalBytes: 100 };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('updating v2.0.0 (42%)'), { timeout: 5000 })]);

      harness.progress.value = { phase: 'installing', version: '2.0.0' };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('installing v2.0.0'), { timeout: 5000 })]);

      // Open /model overlay to keep surface non-quiet so ready indicator appears
      send('/model\r');
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('Models'), { timeout: 5000 })]);

      harness.control.lockHeld = false;
      harness.progress.value = undefined;
      harness.state.value = { checkedAt: 10, outcome: { kind: 'installed', version: '2.0.0' }, announced: false };
      bg.resolve();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('v2.0.0 ready · updating when idle'), { timeout: 5000 })]);
      expect(output()).not.toContain('v2.0.0\n');
      expect(output()).not.toContain('v1.0.0 →');

      // Once overlay closes, quiet point is reached and handover runs (fails in test -> clears ready indicator)
      const beforeRelease = output().length;
      send('\u001b');
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output().slice(beforeRelease)).toContain('Could not restart into v2.0.0'), { timeout: 5000 })]);
      const afterError = output().length;

      send('\u0004');
      await vi.waitFor(() => expect(output().slice(afterError)).toContain('again to exit'), { timeout: 5000 });
      expect(output().slice(afterError)).not.toContain('v2.0.0 ready');
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  }, 15_000);

  it('renders static footer status in scrollback with reducedMotion and announces phases once in screenReader', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    fs.writeFileSync(paths.settingsFile, JSON.stringify({ tui: { screen: 'scrollback', reducedMotion: true } }));
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring, emitWatch } = await makeUpdate(context, home, '1.0.0');
    const mover = createMover({
      version: '1.0.0',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: () => undefined,
      remove: () => undefined,
      handOver: () => undefined,
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: () => Promise.reject(new Error('execve EACCES')),
    });
    backendControl.next = () => fakeBackend();
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('◇ manual'), { timeout: 5000 })]);
      const startOffset = output().length;
      harness.control.lockHeld = true;
      harness.progress.value = { phase: 'downloading', version: '2.0.0', downloadedBytes: 42, totalBytes: 100 };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output().slice(startOffset)).toContain('updating v2.0.0 (42%)'), { timeout: 5000 })]);
      const chunk = output().slice(startOffset);
      for (const frame of SPINNER_FRAMES) expect(chunk).not.toContain(frame);

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('announces update phases once per phase in screenReader mode without per-percent spam', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, {});
    await ensureMomongaDirs(paths);
    const { terminal, send, output, closeDescriptor } = makeFakeTerminal(home);
    const { harness, wiring, emitWatch } = await makeUpdate(context, home, '1.0.0');
    const mover = createMover({
      version: '1.0.0',
      parties: async () => ({ writer: 4242, reader: 4242, namespace: 'single' }),
      write: () => undefined,
      remove: () => undefined,
      handOver: () => undefined,
      target: (recordFile) => ({ file: '/opt/momonga', args: ['--handover', recordFile], env: {} }),
      replace: () => Promise.reject(new Error('execve EACCES')),
    });
    backendControl.next = () => fakeBackend();
    const ports = makePorts(home, '1.0.0', { args: [], started: undefined, mover, removeRecord: () => undefined, relaunchResuming });

    const running = runInteractive(ports, paths, terminal, { rootOptions: [], screenReader: true }, wiring, makeShell());
    const unexpectedExit = running.then((code) => {
      throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(output())}`);
    });
    try {
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('mode: manual'), { timeout: 5000 })]);
      harness.control.lockHeld = true;
      harness.progress.value = { phase: 'downloading', version: '2.0.0', downloadedBytes: 25, totalBytes: 100 };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output()).toContain('updating v2.0.0'), { timeout: 5000 })]);

      const afterFirstDownload = output().length;
      harness.progress.value = { phase: 'downloading', version: '2.0.0', downloadedBytes: 75, totalBytes: 100 };
      emitWatch();
      harness.progress.value = { phase: 'installing', version: '2.0.0' };
      emitWatch();
      await Promise.race([unexpectedExit, vi.waitFor(() => expect(output().slice(afterFirstDownload)).toContain('installing v2.0.0'), { timeout: 5000 })]);

      const drawn = output();
      expect(drawn.match(/updating v2\.0\.0/g)).toHaveLength(1);
      expect(drawn.match(/installing v2\.0\.0/g)).toHaveLength(1);
      expect(drawn).not.toContain('75%');

      send('\u0004');
      await vi.waitFor(() => expect(output()).toContain('again to exit'), { timeout: 5000 });
      send('\u0004');
      expect(await running).toBe(0);
    } finally {
      closeDescriptor();
    }
  });

  it('preserves 24-bit truecolor fills across handover with carried backgroundColor and when adopting a legacy handover without backgroundColor', async (context) => {
    const makeRecord = (fromVersion: string, toVersion: string): TuiRecord => ({
      format: HANDOVER_FORMAT,
      fromVersion,
      toVersion,
      session: 'sess-handover-color',
      lastSeq: {},
      kind: 'tui',
      neg: 'kitty',
      hint: 'shift+enter',
      size: { columns: 100, rows: 30 },
      input: { text: '', cursor: 0, historyIndex: null },
      attachments: [],
      notes: [],
    });

    for (const scenario of ['carried', 'legacy'] as const) {
      const home = withTempDir(context, { asHome: true });
      const paths = momongaPaths(home, process.platform, {});
      await ensureMomongaDirs(paths);
      const screenFile = path.join(home, 'screen');
      const descriptor = fs.openSync(screenFile, 'w');
      const stdin = Object.assign(new EventEmitter(), {
        setRawMode: (on: boolean) => {
          if (!on) return;
          queueMicrotask(() => {
            const sent = fs.readFileSync(screenFile, 'utf8');
            if (sent.includes('\u001b]11;?')) {
              stdin.emit('data', Buffer.from('\u001b]11;rgb:1e1e/1e1e/2e2e\u001b\\\u001b[?62;c'));
            }
          });
        },
        resume: () => undefined,
        pause: () => undefined,
      });
      const chunks: string[] = [];
      const stdout = Object.assign(new PassThrough(), {
        fd: descriptor,
        columns: 100,
        rows: 30,
        isTTY: true,
        getColorDepth: () => 24,
      });
      stdout.on('data', (chunk: Buffer) => {
        chunks.push(chunk.toString('utf8'));
      });
      const terminal = { stdin, stdout, colourOff: () => undefined } as unknown as Terminal;
      const { wiring } = await makeUpdate(context, home, '2.0.0');
      backendControl.next = () => fakeBackend({ conversations: [{ session: { id: 'sess-handover-color', createdAt: 1 }, firstPrompt: 'hi', runs: [] }] });
      const record = makeRecord('1.0.0', '2.0.0');
      const ports = makePorts(home, '2.0.0', {
        args: [],
        started: {
          file: path.join(home, 'handover.json'),
          parsed: { kind: 'record', record },
          terminal: {
            screen: 'fullscreen',
            modes: ['alt-screen', 'bracketed-paste', 'color-scheme', 'kitty-keys'],
            ...(scenario === 'carried' ? { backgroundColor: 'rgb:1e1e/1e1e/2e2e', synchronizedOutput: true } : {}),
          },
        },
        mover: { attach: () => () => undefined, learned: async () => undefined, check: async () => undefined, refuse: () => undefined, standing: () => 'cannot-move' },
        removeRecord: () => undefined,
        relaunchResuming,
      });

      const running = runInteractive(ports, paths, terminal, { rootOptions: [] }, wiring, makeShell());
      const unexpectedExit = running.then((code) => {
        throw new Error(`runInteractive exited early with code ${code}; output=${JSON.stringify(chunks.join(''))}`);
      });
      try {
        await Promise.race([
          unexpectedExit,
          vi.waitFor(() => expect(chunks.join('')).toContain(CLEAR_BEFORE_FIRST_FRAME), { timeout: 5000 }),
        ]);
        await Promise.race([
          unexpectedExit,
          vi.waitFor(() => expect(chunks.join('')).toContain('tokens: 0'), { timeout: 5000 }),
        ]);
        const drawn = chunks.join('');
        const sentToTerm = fs.readFileSync(screenFile, 'utf8');
        // Filled card/input surfaces (▗▄ / ▝▀) are only enabled once backgroundColor is reported before the first frame.
        expect(drawn, `scenario=${scenario}`).toContain('▗▄');
        expect(drawn, `scenario=${scenario}`).toContain('▝▀');
        expect(drawn, `scenario=${scenario}`).not.toContain('╭────────────╮');
        if (scenario === 'carried') {
          expect(drawn).toContain('\u001b[?2026h');
          expect(sentToTerm).not.toContain('\u001b]11;?');
        } else {
          expect(sentToTerm).toContain('\u001b]11;?');
        }
      } finally {
        stdin.emit('data', Buffer.from('\u0004'));
        await vi.waitFor(() => expect(chunks.join('')).toContain('again to exit'), { timeout: 5000 }).catch(() => undefined);
        stdin.emit('data', Buffer.from('\u0004'));
        await running.catch(() => undefined);
        fs.closeSync(descriptor);
      }
    }
  }, 15_000);
});
