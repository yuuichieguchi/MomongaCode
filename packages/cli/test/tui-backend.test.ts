import { ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import { testKernelLock, withTempDir } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { nodeFilesLockedBy } from '../src/node-ports.ts';
import { PollTimeout } from '../src/poll.ts';
import type { CliPorts, SelfExecutable } from '../src/ports.ts';
import { createTerminalPanePort, createTuiBackend } from '../src/tui/backend.ts';
import type { AttachmentOwner, TerminalHostClient, TerminalHostTarget } from '@momonga/terminal';
import { fakeHandoverHost } from './fake-handover-host.ts';
import { installedProgram, recordingSpawn, virtualClock } from './fake-supervisor.ts';

const SELF: SelfExecutable = { kind: 'script', execPath: '/opt/node', script: '/opt/momonga/main.js' };

describe('the TUI backend', () => {
  it('stops starting the daemon when the interface is closed during boot', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, process.env);
    await ensureMomongaDirs(paths);
    const holder: { backend?: ReturnType<typeof createTuiBackend> } = {};
    const { spawn, spawned } = recordingSpawn(() => {
      void holder.backend?.close();
      return undefined;
    });
    const ports = { version: '1.2.3', files: nodeFilesLockedBy(testKernelLock), env: { PATH: '/usr/bin' }, home, cwd: home, clock: virtualClock(), self: SELF, spawnDetached: spawn, handover: fakeHandoverHost(), ...installedProgram('1.2.3').ports } as unknown as CliPorts;
    holder.backend = createTuiBackend(ports, paths, {}, { load: async () => [], append: async () => undefined }, []);

    const failure: unknown = await holder.backend.boot().then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(spawned).toHaveLength(1);
    expect(failure).toBeDefined();
    expect(failure).not.toBeInstanceOf(PollTimeout);
    expect((failure as Error).name).toBe('AbortError');
  });

  it('opens a URL under the watch of its caller joined with the life of the interface', async (context) => {
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, process.env);
    await ensureMomongaDirs(paths);
    const opened: { url: URL; watch: AbortSignal }[] = [];
    const failures: string[] = [];
    const ports = {
      version: '1.2.3',
      env: { PATH: '/usr/bin' },
      home,
      cwd: home,
      clock: virtualClock(),
      self: SELF,
      openUrl: (url: URL, watch: AbortSignal, onFailure: (message: string) => void) => {
        opened.push({ url, watch });
        onFailure('stand-in failure');
      },
      handover: fakeHandoverHost(),
      ...installedProgram('1.2.3').ports,
    } as unknown as CliPorts;
    const backend = createTuiBackend(ports, paths, {}, { load: async () => [], append: async () => undefined }, []);
    const first = new AbortController();
    const second = new AbortController();
    backend.openUrl(new URL('https://example.com/a'), first.signal, (message) => failures.push(message));
    backend.openUrl(new URL('https://example.com/b'), second.signal, (message) => failures.push(message));
    expect(opened.map(({ url }) => url.href)).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(failures).toEqual(['stand-in failure', 'stand-in failure']);
    first.abort();
    expect(opened[0]?.watch.aborted).toBe(true);
    expect(opened[1]?.watch.aborted).toBe(false);
    await backend.close();
    expect(opened[1]?.watch.aborted).toBe(true);
  });
});

describe('the terminal pane port of the TUI backend', () => {
  const location = { terminalId: 't1', socket: '/run/host.sock', version: '1.2.3' };
  const owner: AttachmentOwner = { onMessage: () => undefined, onClose: () => undefined };

  const runtimeLog = () => {
    const calls: unknown[][] = [];
    const runtime = {
      terminal: async (...given: unknown[]) => {
        calls.push(['terminal', ...given]);
        return location;
      },
      openTerminal: async (...given: unknown[]) => {
        calls.push(['openTerminal', ...given]);
        return { terminal: location, notices: { rules: true as const, unprotected: 'no sandbox' } };
      },
      closeTerminal: async (...given: unknown[]) => {
        calls.push(['closeTerminal', ...given]);
        return true;
      },
      terminals: async (...given: unknown[]) => {
        calls.push(['terminals', ...given]);
        return [{ ...location, sessionId: 's1' }, { terminalId: 't2', socket: '/run/b.sock', version: '1.2.3', sessionId: 's2' }];
      },
    };
    return { calls, runtime };
  };

  const dialing = () => {
    const dialed: { target: TerminalHostTarget; signal: AbortSignal }[] = [];
    const attached: unknown[] = [];
    let disposed = 0;
    const client = { version: '1.2.3', attach: (request: unknown) => {
      attached.push(request);
      return { input: () => undefined, resize: () => undefined, take: () => undefined, unsentBytes: () => 0 };
    }, dispose: () => void (disposed += 1) } as unknown as TerminalHostClient;
    const ports = { personCapability: async (home: string) => `capability-of-${home}`, terminalHost: { connect: async (target: TerminalHostTarget, signal: AbortSignal) => {
      dialed.push({ target, signal });
      return client;
    } } };
    return { ports, dialed, attached, disposed: () => disposed };
  };

  it('calls the four runtime methods: lookup, open with its notices, close, and one list of live sessions', async () => {
    const { calls, runtime } = runtimeLog();
    const signal = new AbortController().signal;
    const port = createTerminalPanePort(() => runtime as never, dialing().ports, '/home/alice');
    expect(await port.lookup('s1', signal)).toEqual(location);
    expect(await port.open('s1', { cols: 80, rows: 9 }, signal)).toEqual({ location, notices: { rules: true, unprotected: 'no sandbox' } });
    expect(await port.close('s1', signal)).toBe(true);
    expect(await port.live(signal)).toEqual(new Set(['s1', 's2']));
    expect(calls).toEqual([['terminal', 's1', signal], ['openTerminal', 's1', { cols: 80, rows: 9 }, signal], ['closeTerminal', 's1', signal], ['terminals', signal]]);
  });

  it('answers no terminal when the runtime has none', async () => {
    const { runtime } = runtimeLog();
    const port = createTerminalPanePort(() => ({ ...runtime, terminal: async () => null }) as never, dialing().ports, '/home/alice');
    expect(await port.lookup('s1', new AbortController().signal)).toBeUndefined();
  });

  it('dials the host with the person capability, attaches, and closes the connection on abort', async () => {
    const dial = dialing();
    const port = createTerminalPanePort(() => runtimeLog().runtime as never, dial.ports, '/home/alice');
    const controller = new AbortController();
    await port.attach(location, { cols: 80, rows: 9, take: 'if-free' }, owner, controller.signal);
    expect(dial.dialed).toEqual([{ target: { socketPath: '/run/host.sock', capability: 'capability-of-/home/alice' }, signal: controller.signal }]);
    expect(dial.attached).toEqual([{ terminalId: 't1', cols: 80, rows: 9, take: 'if-free' }]);
    expect(dial.disposed()).toBe(0);
    controller.abort();
    expect(dial.disposed()).toBe(1);
  });

  it('closes a connection dialled after the abort and attaches nothing', async () => {
    const dial = dialing();
    const controller = new AbortController();
    const ports = { ...dial.ports, terminalHost: { connect: async (target: TerminalHostTarget, signal: AbortSignal) => {
      const client = await dial.ports.terminalHost.connect(target, signal);
      controller.abort(new Error('left'));
      return client;
    } } };
    const port = createTerminalPanePort(() => runtimeLog().runtime as never, ports, '/home/alice');
    await expect(port.attach(location, { cols: 80, rows: 9, take: 'always' }, owner, controller.signal)).rejects.toThrow('left');
    expect(dial.disposed()).toBe(1);
    expect(dial.attached).toEqual([]);
  });
});
