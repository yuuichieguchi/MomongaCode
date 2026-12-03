import { client, ndJsonStream } from '@agentclientprotocol/sdk';
import type { ClientContext } from '@agentclientprotocol/sdk';
import { spawnSync } from '@momonga/testkit/child-process';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { findProgramOnPathSync } from '@momonga/foundation/program-search';
import { nodeFileSystemSync } from '@momonga/foundation/node-file-system';
import { PLAN_PROFILE_COMMANDS, REAL_PROCESS_TEST_TIMEOUT_MS, fakeSecretProgramsBin, spawnTracked, withTempDir } from '@momonga/testkit';
import { readFakeAcpLaunches } from '../src/fake-acp-agent-engine.ts';
import { agyCancelTurn, agyCommandCompleted, agyDenied, agyPermissionTurn, agyRunCommand, agyEndTurn, agyInitializeReaction, agyLoadReaction, agyNewSessionReaction, agyTextChunk, installFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript, FakeAcpReaction } from '@momonga/testkit/fake-acp-agent';
import type { TrackedChild } from '../src/test-support.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SID = 'agy-session-1';
const CWD = '/workspace/project';
const USAGE = { inputTokens: 12095, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 12100 };

const FIRST: FakeAcpAgentScript = {
  requestIds: 'text-from-one',
  reactions: {
    initialize: [agyInitializeReaction()],
    'session/new': [agyNewSessionReaction(SID)],
    'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', '5')], answer: agyEndTurn(USAGE) }],
  },
};

const SECOND: FakeAcpAgentScript = {
  requestIds: 'text-from-one',
  reactions: {
    initialize: [agyInitializeReaction()],
    'session/load': [agyLoadReaction({ sessionId: SID, replay: [agyTextChunk(SID, 'user_message_chunk', 'What is 2 plus 3?'), agyTextChunk(SID, 'agent_message_chunk', '5')], used: 12100, title: 'Add Numbers' })],
  },
};

const EXITING: FakeAcpAgentScript = {
  requestIds: 'text-from-one',
  reactions: {
    initialize: [agyInitializeReaction()],
    'session/new': [agyNewSessionReaction(SID)],
    'session/prompt': [{ steps: [agyTextChunk(SID, 'agent_message_chunk', 'partial'), { kind: 'exit', code: 3 }], answer: agyEndTurn(USAGE) }],
  },
};

const exitOf = (child: TrackedChild): Promise<number | null> =>
  child.exitCode !== null ? Promise.resolve(child.exitCode) : new Promise((resolve) => child.once('exit', (code) => resolve(code)));

const overStdio = async <T>(child: TrackedChild, op: (agent: ClientContext) => Promise<T>): Promise<T> => {
  if (child.stdin === null || child.stdout === null) throw new Error('the fake agent was started without pipes');
  const stdin = child.stdin;
  const stream = ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>);
  const result = await client().connectWith(stream, op);
  stdin.end();
  return result;
};

describe('the fake ACP agent as a process under a plan-profile command name', () => {
  it('speaks ACP over stdio, records what it received and the arguments it was started with, and each start takes the next script', async (context) => {
    const installed = installFakeAcpAgent(context, 'agy', [FIRST, SECOND]);
    const program = path.join(installed.bin, 'agy');
    const first = spawnTracked(context, program, ['acp', '--sandbox'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const answer = await overStdio(first, async (agent) => {
      await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      await agent.request('session/new', { cwd: CWD, mcpServers: [] });
      return agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'What is 2 plus 3? Answer with only the number.' }] });
    });
    expect(answer).toEqual({ stopReason: 'end_turn', usage: USAGE });
    expect(await exitOf(first)).toBe(0);
    const second = spawnTracked(context, program, ['acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const loaded = await overStdio(second, async (agent) => {
      await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      return agent.request('session/load', { sessionId: SID, cwd: CWD, mcpServers: [] });
    });
    expect(loaded).toMatchObject({ sessionId: SID });
    expect(await exitOf(second)).toBe(0);
    const launches = installed.launches();
    expect(launches.map(({ args }) => args)).toEqual([['acp', '--sandbox'], ['acp']]);
    expect(launches[0]?.wire.filter(({ direction }) => direction === 'received').map(({ message }) => message['method'])).toEqual(['initialize', 'session/new', 'session/prompt']);
    expect(launches[1]?.wire.filter(({ direction }) => direction === 'sent').map(({ message }) => (message['params'] as { update?: { sessionUpdate?: string } } | undefined)?.update?.sessionUpdate ?? 'answer')).toEqual([
      'answer',
      'user_message_chunk',
      'agent_message_chunk',
      'answer',
      'available_commands_update',
      'usage_update',
      'session_info_update',
    ]);
  });

  it('an exit step ends the process with the chosen code after what it sent before it', async (context) => {
    const installed = installFakeAcpAgent(context, 'agy', [EXITING]);
    const child = spawnTracked(context, path.join(installed.bin, 'agy'), ['acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let answered = false;
    await expect(
      overStdio(child, async (agent) => {
        await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
        await agent.request('session/new', { cwd: CWD, mcpServers: [] });
        await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
        answered = true;
      }),
    ).rejects.toThrow('ACP connection closed');
    expect(answered).toBe(false);
    expect(await exitOf(child)).toBe(3);
    expect(installed.launches()[0]?.wire.filter(({ direction }) => direction === 'sent').at(-1)?.message).toMatchObject({ params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'partial' } } } });
  });

  it('stdin ending while a permission request is open ends the process quietly: exit 0 and nothing on stderr', async (context) => {
    const run = agyRunCommand({ toolCallId: 'call_run', commandLine: 'echo ok', toolSummary: 'Echo ok' });
    const script: FakeAcpAgentScript = { ...FIRST, reactions: { ...FIRST.reactions, 'session/prompt': [agyPermissionTurn({ sessionId: SID, tool: run, allowed: { completed: agyCommandCompleted('ok', 0), text: 'ran' }, denied: agyDenied('denied'), usage: USAGE })] } };
    const installed = installFakeAcpAgent(context, 'agy', [script]);
    const child = spawnTracked(context, path.join(installed.bin, 'agy'), ['acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const stdin = child.stdin;
    if (stdin === null || child.stdout === null) throw new Error('the fake agent was started without pipes');
    const app = client().onRequest('session/request_permission', () => {
      stdin.end();
      return new Promise<never>(() => undefined);
    });
    await expect(
      app.connectWith(ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>), async (agent) => {
        await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
        await agent.request('session/new', { cwd: CWD, mcpServers: [] });
        await agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'run' }] });
      }),
    ).rejects.toThrow('ACP connection closed');
    expect(await exitOf(child)).toBe(0);
    expect(stderr).toBe('');
  });

  it.for<readonly [string, FakeAcpReaction]>([
    ['the cancel wait of a turn', agyCancelTurn({ sessionId: SID, before: [agyTextChunk(SID, 'agent_message_chunk', 'close-now')], used: 1, usage: USAGE, boundMs: 600_000 })],
    ['a delay', { steps: [agyTextChunk(SID, 'agent_message_chunk', 'close-now'), { kind: 'delay', ms: 600_000 }, agyTextChunk(SID, 'agent_message_chunk', 'late')], answer: agyEndTurn(USAGE) }],
    ['the writing of the answer', { steps: [agyTextChunk(SID, 'agent_message_chunk', 'close-now')], answer: agyEndTurn(USAGE) }],
  ])('stdin ending during %s ends the process quietly: exit 0 and nothing on stderr', async ([, reaction], context) => {
    const script: FakeAcpAgentScript = { ...FIRST, reactions: { ...FIRST.reactions, 'session/prompt': [reaction] } };
    const installed = installFakeAcpAgent(context, 'agy', [script]);
    const child = spawnTracked(context, path.join(installed.bin, 'agy'), ['acp'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const stdin = child.stdin;
    if (stdin === null || child.stdout === null) throw new Error('the fake agent was started without pipes');
    const app = client().onNotification('session/update', ({ params }) => {
      if (JSON.stringify(params).includes('close-now')) stdin.end();
    });
    const prompted = app.connectWith(ndJsonStream(Writable.toWeb(stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>), async (agent) => {
      await agent.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
      await agent.request('session/new', { cwd: CWD, mcpServers: [] });
      return agent.request('session/prompt', { sessionId: SID, prompt: [{ type: 'text', text: 'go' }] });
    });
    const ended = await prompted.then(
      () => 'answered',
      (error: unknown) => String(error),
    );
    expect(['answered', 'Error: ACP connection closed']).toContain(ended);
    expect(await exitOf(child)).toBe(0);
    expect(stderr).toBe('');
  });

  it('a start with no script left exits non-zero and says so', (context) => {
    const installed = installFakeAcpAgent(context, 'agy', []);
    const result = spawnSync(path.join(installed.bin, 'agy'), ['acp'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('the fake agent agy has no script for start 1');
  });
});

describe('the stand-ins for the plan-profile commands', () => {
  it('every plan-profile command, claude included, resolves to its stand-in first on the test PATH', () => {
    expect(PLAN_PROFILE_COMMANDS).toEqual(['claude', 'agy']);
    for (const program of PLAN_PROFILE_COMMANDS) expect(findProgramOnPathSync(program, process.env, nodeFileSystemSync)).toBe(path.join(fakeSecretProgramsBin(), program));
  });

  it.each(PLAN_PROFILE_COMMANDS)('the stand-in for %s refuses by default: it exits 1 and names itself a test stand-in', (program) => {
    const result = spawnSync(program, ['acp'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(`${program}: this is the test stand-in for the plan-profile command ${program}, which a test never starts for real; install the fake agent for ${program} (installFakeAcpAgent) to have one answer\n`);
  });

  it('started by name with the installed directory on its PATH, the stand-in first on that PATH finds the script there and runs the fake agent', (context) => {
    const installed = installFakeAcpAgent(context, 'agy', [FIRST]);
    const result = spawnSync('agy', ['acp'], { encoding: 'utf8', input: '', env: { ...process.env, PATH: `${installed.bin}${path.delimiter}${process.env['PATH'] ?? ''}` } });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(installed.launches().map(({ args }) => args)).toEqual([['acp']]);
  });

  it('installing the fake agent leaves the shared stand-in refusing', (context) => {
    installFakeAcpAgent(context, 'agy', [FIRST]);
    expect(spawnSync('agy', ['acp'], { encoding: 'utf8' }).status).toBe(1);
  });
});

const WRITTEN_STARTS = 40;
const LARGE_FIELD = 'x'.repeat(128 * 1024);

const WRITER_ENDED = 'writer.ended';

const recordWriterSource = (engine: string, directory: string): string =>
  [
    `const { recordFakeAcpStart, recordFakeAcpWire } = await import(${JSON.stringify(pathToFileURL(engine).href)});`,
    `const { writeFileSync } = await import('node:fs');`,
    `process.on('exit', () => writeFileSync(${JSON.stringify(path.join(directory, WRITER_ENDED))}, ''));`,
    `for (let index = 0; index < ${WRITTEN_STARTS}; index += 1) {`,
    `  const start = recordFakeAcpStart(${JSON.stringify(directory)}, 'agy', ['acp', ${JSON.stringify(LARGE_FIELD)}]);`,
    `  recordFakeAcpWire(${JSON.stringify(directory)}, 'agy', start, 0, { direction: 'received', message: { method: 'initialize', padding: ${JSON.stringify(LARGE_FIELD)} } });`,
    `  recordFakeAcpWire(${JSON.stringify(directory)}, 'agy', start, 1, { direction: 'sent', message: { id: 0, padding: ${JSON.stringify(LARGE_FIELD)} } });`,
    '}',
  ].join('\n');

const recordReaderSource = (engine: string, directory: string): string =>
  [
    `const { readFakeAcpLaunches } = await import(${JSON.stringify(pathToFileURL(engine).href)});`,
    `const { existsSync } = await import('node:fs');`,
    `const ended = ${JSON.stringify(path.join(directory, WRITER_ENDED))};`,
    `const partialReads = [];`,
    `const readAll = () => {`,
    `  try {`,
    `    for (const launch of readFakeAcpLaunches(${JSON.stringify(directory)}, 'agy')) if (launch.args.length !== 2 || launch.args[1] !== ${JSON.stringify(LARGE_FIELD)}) partialReads.push('a start record lost its arguments');`,
    `  } catch (error) {`,
    `    partialReads.push(String(error));`,
    `  }`,
    `};`,
    `while (!existsSync(ended)) readAll();`,
    `readAll();`,
    `process.stdout.write(JSON.stringify(partialReads));`,
  ].join('\n');

const stdoutOf = (child: TrackedChild): Promise<string> => {
  if (child.stdout === null) throw new Error('the record reader was started without a stdout pipe');
  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  return new Promise((resolve) => child.stdout?.once('end', () => resolve(Buffer.concat(chunks).toString('utf8'))));
};

describe("the fake agent's records, read by another process while one process writes them", () => {
  it('are never seen partly written: every read either lacks a record or holds it whole', async (context) => {
    const directory = withTempDir(context);
    const engine = path.resolve(import.meta.dirname, '..', 'src', 'fake-acp-agent-engine.ts');
    const reader = spawnTracked(context, process.execPath, ['--input-type=module', '-e', recordReaderSource(engine, directory)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const read = stdoutOf(reader);
    const writer = spawnTracked(context, process.execPath, ['--input-type=module', '-e', recordWriterSource(engine, directory)], { stdio: ['ignore', 'ignore', 'pipe'] });
    expect(await exitOf(writer)).toBe(0);
    expect(await exitOf(reader)).toBe(0);
    expect(JSON.parse(await read)).toEqual([]);
    expect(readFakeAcpLaunches(directory, 'agy').map((launch) => launch.wire.length)).toEqual(Array.from({ length: WRITTEN_STARTS }, () => 2));
  });
});
