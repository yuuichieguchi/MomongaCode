import fs from 'node:fs';
import http from 'node:http';
import { describe, expect, it } from 'vitest';
import type { TestContext } from 'vitest';
import { ensureMomongaDirs, momongaPaths } from '@momonga/foundation';
import type { MemoryVerificationReport, MemoryView, TraceLedgerVerificationReport } from '@momonga/protocol';
import { firstGeneration, registerCleanup, testEndpointScope, withTempDir } from '@momonga/testkit';
import { memoryVerify } from '../src/commands/memory.ts';
import { verifyTraceLedger } from '../src/commands/trace.ts';
import { formatMemory, formatMemoryList, formatMemoryVerification, formatTraceLedgerVerification, shownModelIn } from '../src/memory/format.ts';
import type { CliPorts } from '../src/ports.ts';
import { buildProgram } from '../src/program.ts';
import { terminalPorts } from '../src/terminal-writer.ts';
import type { UpdatePorts } from '../src/update/ports.ts';
import { GITHUB_ENDPOINTS } from '../src/update/source.ts';
import { startFakeSupervisor, virtualClock } from './fake-supervisor.ts';
import { NO_HELPER } from './no-helper.ts';

const VERSION = '1.2.3';

type Seen = { method: string; url: string };
type Answer = { status: number; body: unknown };

const setup = async (context: TestContext, answer: (seen: Seen) => Answer) => {
  const home = withTempDir(context, { asHome: true });
  const paths = momongaPaths(home, process.platform, process.env);
  await ensureMomongaDirs(paths);
  const project = fs.realpathSync(withTempDir(context));
  const supervisor = await startFakeSupervisor({ paths, version: VERSION });
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    const entry = { method: request.method ?? '', url: request.url ?? '' };
    seen.push(entry);
    const reply = answer(entry);
    response.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => server.listen(firstGeneration(paths).sockets.runtime, resolve));
  registerCleanup(context, async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await supervisor.stop();
  });
  const out: string[] = [];
  const ports = terminalPorts({
    version: VERSION,
    env: { PATH: '/usr/bin' },
    home,
    cwd: project,
    clock: virtualClock(),
    endpointScope: testEndpointScope,
    self: { kind: 'script', execPath: '/opt/node', script: '/opt/momonga/main.js' },
    spawnDetached: () => {
      throw new Error('the daemon is already running');
    },
    stdout: { write: (text: string) => void out.push(text) },
    stderr: { write: () => undefined },
    personCapability: async () => 'f'.repeat(32),
    interrupt: new AbortController().signal,
  } as unknown as CliPorts);
  return { paths, ports, project, seen, out };
};

describe('PoEM + TMA-NM CLI formatting and commands', () => {
  it('formats authority, seal status, taint reason, corroboration, and check ledger seq on memory views', () => {
    const view: MemoryView = {
      id: 'mem-t1',
      scope: 'project',
      origin: 'trusted',
      project: '/work/app',
      text: 'build with vite',
      source: { kind: 'tool', sessionId: 's1', runId: 'run-1', step: 1, callId: 'c1', seq: 2 },
      createdAt: 0,
      keptAt: 1000,
      kind: 'fact',
      state: 'candidate',
      duplicateOf: null,
      supersedes: [],
      supersededBy: [],
      retiredAt: null,
      evidence: [{ kind: 'check', runId: 'run-1', conditionId: 'test', seq: 5, command: 'npm test', exitCode: 0, ledgerSeq: 2, ledgerMac: 'ab'.repeat(32) }],
      contributedAt: null,
      keptByClassifier: null,
      authority: 'tainted',
      seal: 'sealed',
      sealKeyId: 'k1',
      sealMac: 'cd'.repeat(32),
      sealPrevMac: null,
      sealStatus: 'valid',
      taintReason: 'mcp (mcp__docs__fetch)',
      corroboratedByRunId: 'run-2',
      status: 'unbound',
    };
    const shown = formatMemory(view, shownModelIn(new Map()));
    expect(shown).toContain('authority: tainted');
    expect(shown).toContain('seal: valid');
    expect(shown).toContain('taint: mcp (mcp__docs__fetch)');
    expect(shown).toContain('corroborated by: run run-2');
    expect(shown).toContain('ledger #2');

    const listed = formatMemoryList([view, { ...view, id: 'mem-t2', sealStatus: 'tampered' }]);
    expect(listed).toContain('mem-t1  [project /work/app]  build with vite');
    expect(listed).toContain('mem-t2  [project /work/app]  [tampered]  build with vite');
  });

  it('formats memory and trace ledger verification reports cleanly', () => {
    const memReport: MemoryVerificationReport = {
      status: 'tampered',
      total: 3,
      valid: 2,
      unsealed: 0,
      legacy: 0,
      tampered: 1,
      keyMissing: 0,
      findings: [{ memoryId: 'm-bad', status: 'tampered', reason: 'memory HMAC verification failed' }],
    };
    const ledgerReport: TraceLedgerVerificationReport = {
      runId: 'run-7',
      status: 'valid',
      entries: 4,
      findings: [],
    };
    expect(formatMemoryVerification(memReport)).toContain('status: tampered');
    expect(formatMemoryVerification(memReport)).toContain('m-bad (tampered): memory HMAC verification failed');
    expect(formatTraceLedgerVerification(ledgerReport)).toContain('run: run-7');
    expect(formatTraceLedgerVerification(ledgerReport)).toContain('entries: 4');
  });

  it('runs memoryVerify and returns exit code 0 for valid and 1 for tampered', async (context) => {
    const okSetup = await setup(context, () => ({
      status: 200,
      body: { status: 'valid', total: 1, valid: 1, unsealed: 0, legacy: 0, tampered: 0, keyMissing: 0, findings: [] },
    }));
    expect(await memoryVerify(okSetup.ports, okSetup.paths, true)).toBe(0);
    expect(okSetup.seen).toEqual([{ method: 'GET', url: '/v1/memories/verify' }]);
    expect(JSON.parse(okSetup.out.join(''))).toMatchObject({ status: 'valid', total: 1 });

    const badSetup = await setup(context, () => ({
      status: 200,
      body: {
        status: 'tampered',
        total: 1,
        valid: 0,
        unsealed: 0,
        legacy: 0,
        tampered: 1,
        keyMissing: 0,
        findings: [{ memoryId: 'm1', status: 'tampered', reason: 'memory HMAC verification failed' }],
      },
    }));
    expect(await memoryVerify(badSetup.ports, badSetup.paths, false)).toBe(1);
    expect(badSetup.out.join('')).toContain('status: tampered');
  });

  it('runs verifyTraceLedger via HTTP and registers trace verify alongside trace [run-id] without conflict', async (context) => {
    const { paths, ports, seen, out } = await setup(context, (req) => {
      if (req.url === '/v1/runs/run-99/ledger/verify') {
        return {
          status: 200,
          body: { runId: 'run-99', status: 'tampered', entries: 2, findings: [{ entrySeq: 2, eventSeq: 4, reason: 'HMAC verification failed' }] },
        };
      }
      if (req.url === '/v1/runs/run-1/trace') {
        return {
          status: 200,
          body: {
            runId: 'run-1',
            summary: { steps: 1, chatCalls: 0, sideCalls: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheReadNotReportedCalls: 0, errorCount: 0, durationMs: 1, chatResults: [] },
            spans: [],
          },
        };
      }
      return { status: 404, body: { error: { code: 'not_found', message: 'missing' } } };
    });

    expect(await verifyTraceLedger(ports, paths, 'run-99', false)).toBe(1);
    expect(seen).toEqual([{ method: 'GET', url: '/v1/runs/run-99/ledger/verify' }]);
    expect(out.join('')).toContain('entry #2 (event 4): HMAC verification failed');

    const completed: number[] = [];
    const program = buildProgram({
      ports,
      entries: { supervise: async () => 0, gateway: async () => 0, runtime: async () => 0, terminalHost: async () => 0 },
      update: () => ({ ports: { self: { kind: 'script', execPath: '/node', script: '/main.js' } } as unknown as UpdatePorts, build: { repo: undefined, teamId: undefined, publicKey: undefined }, endpoints: GITHUB_ENDPOINTS }),
      interrupt: new AbortController().signal,
      helper: NO_HELPER,
      entryIo: (argv) => ({ argv: [...argv], stdin: ports.stdin, stdout: ports.stdout, stderr: ports.stderr, cwd: ports.cwd, home: ports.home, env: ports.env, version: VERSION }) as never,
      complete: (code) => completed.push(code),
    });
    await program.parseAsync(['trace', 'verify', 'run-99', '--json'], { from: 'user' });
    expect(completed).toEqual([1]);
    expect(seen.at(-1)).toEqual({ method: 'GET', url: '/v1/runs/run-99/ledger/verify' });
  });
});
