import { momongaPaths, ensureMomongaDirs } from '@momonga/foundation';
import type { PublicRunEvent } from '@momonga/protocol';
import { waitFor, withTempDir } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { AcpClientRecords } from '../../src/acp/agent.ts';
import type { ClientRecord } from '../../src/client/client-record.ts';
import type { RunEventFrame, RuntimeClient } from '../../src/client/runtime-client.ts';
import type { MoveSurface } from '../../src/handover/mover.ts';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { StreamRecord } from '../../src/handover/record.ts';
import type { CliPorts } from '../../src/ports.ts';
import { resumeStream, watchRun } from '../../src/run/headless.ts';
import { INITIALIZE, startAgent } from '../acp-harness.ts';
import { runView } from '../fake-backend.ts';
import { virtualClock } from '../fake-supervisor.ts';
import { fakeHandoverHost } from '../fake-handover-host.ts';

const seen = vi.hoisted(() => ({ log: [] as string[], bodies: [] as Record<string, unknown>[] }));

const frame = (seq: number, event: Record<string, unknown>): RunEventFrame => ({ id: seq, event: String(event['type']), data: { runId: 'run-1', sessionId: 'session-1', step: 1, createdAt: 1, id: seq, seq, ...event } as PublicRunEvent });

const fakeClient = {
  getRun: async () => runView({ id: 'run-1', status: 'COMPLETED', sessionId: 'session-1' }),
  childRuns: async () => [],
  cancel: async () => ({ status: 202, run: runView({ status: 'CANCELLED' }) }),
  streamEvents: async function* () {
    yield frame(3, { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'after the move\n' });
  },
  attachClient: async function* (body: Record<string, unknown>, options: { signal?: AbortSignal } = {}) {
    seen.bodies.push(body);
    seen.log.push(`attach:${String(body['source'])}`);
    yield { type: 'client.attached', clientId: String(body['clientId'] ?? 'client-new') };
    await new Promise<void>((resolve) => {
      if (options.signal?.aborted === true) resolve();
      options.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
  },
  detachClient: async (clientId: string, reason: string) => void seen.log.push(`detach:${clientId}:${reason}`),
  announceClientMove: async () => undefined,
  close: async () => undefined,
} as unknown as RuntimeClient;

vi.mock('../../src/daemon/ensure-daemon.ts', async (original) => ({ ...(await original<object>()), ensureSessionDaemon: async () => undefined, daemonReadyBoundMs: async () => 1000, restoreDaemon: () => async () => undefined }));

vi.mock('../../src/run/open-session.ts', async (original) => ({ ...(await original<object>()), connectSessionRuntime: () => fakeClient }));

const HEADLESS_RECORD = { format: HANDOVER_FORMAT, fromVersion: '1.2.3', toVersion: '1.2.4', session: 'session-1', lastSeq: { 'run-1': 2 }, kind: 'headless', runId: 'run-1', output: 'text', verbose: false, clientId: 'client-3' } as unknown as StreamRecord;

const portsOf = (home: string, stdout: string[]): CliPorts =>
  ({ version: '1.2.4', env: { PATH: '/usr/bin' }, home, cwd: home, platform: process.platform, clock: virtualClock(), random: () => 0.5, process: { pid: 4242 }, handover: fakeHandoverHost(), stdout: { write: (text: string) => void stdout.push(text) }, stderr: { write: () => undefined } }) as unknown as CliPorts;

describe('-p across an update move keeps its client record (design §3.3 (e), D18)', () => {
  it('writes the clientId of its record into the record of the move', async (context) => {
    const paths = momongaPaths(withTempDir(context, { asHome: true }), process.platform, process.env);
    const surfaces: MoveSurface[] = [];
    const checks: number[] = [];
    const gate = Promise.withResolvers<void>();
    const mover = {
      attach: (surface: MoveSurface) => {
        surfaces.push(surface);
        return () => undefined;
      },
      check: async () => void checks.push(1),
    };
    const record = { clientId: 'client-3', detach: async () => undefined } as unknown as ClientRecord;
    const client = { ...fakeClient, streamEvents: async function* () {
        yield frame(1, { type: 'user.message', text: 'go' });
        await gate.promise;
      } } as unknown as RuntimeClient;
    const ports = portsOf(paths.home, []);
    const watching = watchRun(ports, paths, { client, record, runId: 'run-1', format: 'text', verbose: false, interrupt: new AbortController().signal, onInterrupt: 'cancel', move: { mover, kind: 'headless', recordFile: (session) => `/run/handover/${session}.json` } });
    await waitFor(() => checks.length === 1, { description: 'the check made at the first frame' });
    expect(surfaces[0]?.snapshot('1.2.4')).toMatchObject({ kind: 'headless', session: 'session-1', clientId: 'client-3' });
    gate.resolve();
    await watching;
  });

  it('the new process reconnects with that clientId and attaches nothing new', async (context) => {
    seen.log.length = 0;
    seen.bodies.length = 0;
    const home = withTempDir(context, { asHome: true });
    const paths = momongaPaths(home, process.platform, process.env);
    await ensureMomongaDirs(paths);
    const stdout: string[] = [];
    await resumeStream(portsOf(home, stdout), paths, { record: HEADLESS_RECORD, file: '/run/handover/session-1.headless.client-3.json' }, new AbortController().signal);
    expect(seen.bodies).toHaveLength(1);
    expect(seen.bodies[0]).toMatchObject({ sessionId: 'session-1', kind: 'print', source: 'reconnect', clientId: 'client-3' });
    expect(seen.log[0]).toBe('attach:reconnect');
    expect(seen.log.filter((entry) => entry.startsWith('detach:'))).toEqual(['detach:client-3:other']);
    expect(stdout.join('')).toContain('after the move');
  });
});

describe('ACP across an update move keeps one record per session (design §3.3 (e), D18)', () => {
  const adoptingAgent = () => {
    const log: string[] = [];
    const ids = new Map<string, string>();
    let runtime: RuntimeClient | undefined;
    const clientRecords: AcpClientRecords = {
      attach: async () => {
        throw new Error('an adopted session must not attach');
      },
      adopt: async ({ sessionId, clientId }: { sessionId: string; clientId: string | undefined }) => {
        log.push(`adopt:${sessionId}:${String(clientId)}`);
        if (clientId !== undefined) ids.set(sessionId, clientId);
        const base = runtime as RuntimeClient;
        return { ...base, getSession: async (id: string) => ({ ...(await base.getSession(id)), id }) } as RuntimeClient;
      },
      detach: async (sessionId, reason) => void log.push(`detach:${reason}:${sessionId}`),
      detachAll: async (reason) => void log.push(`detachAll:${reason}`),
      clientIdOf: (sessionId: string) => {
        const id = ids.get(sessionId);
        if (id === undefined) throw new Error(`session ${sessionId} holds no client record`);
        return id;
      },
    };
    const harness = startAgent({ clientRecords }, INITIALIZE);
    runtime = harness.runtime as unknown as RuntimeClient;
    return { harness, log };
  };

  it('adopts each session with its own clientId, in the order of the record, and attaches or detaches nothing', async () => {
    const { harness, log } = adoptingAgent();
    await harness.bridge.adopt({ sessions: ['session-1', 'session-2'], clientIds: ['client-5', 'client-6'], lastSeq: {} });
    expect(log).toEqual(['adopt:session-1:client-5', 'adopt:session-2:client-6']);
    expect(harness.bridge.snapshot()).toMatchObject({ sessions: ['session-1', 'session-2'], clientIds: ['client-5', 'client-6'] });
    await harness.peer.close();
  });
});
