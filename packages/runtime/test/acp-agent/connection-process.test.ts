import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { describe, expect, it, vi } from 'vitest';
import { groupAlive, nodeFileSystem, systemTiming } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_STDIO_LAUNCH, createTempDir, testProcessInspector } from '@momonga/testkit';
import { agyCommandCompleted, agyDenied, agyEndTurn, agyInitializeReaction, agyNewSessionReaction, agyPermissionTurn, agyRunCommand, agyTextChunk, installFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript, FakeAcpReaction } from '@momonga/testkit/fake-acp-agent';
import type { CleanupContext } from '@momonga/testkit';
import { agentProgramLink, openAgentConnection } from '../../src/acp-agent/connection.ts';
import type { AgentAnswer, AgentCallStart, AgentConnection, AgentEvent } from '../../src/acp-agent/connection.ts';
import { startAgentProgram } from '../../src/acp-agent/process.ts';
import type { AgentProgram } from '../../src/acp-agent/process.ts';
import { onCleanup, trackGroup } from '../process/helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SID = 'agy-session-1';
const USAGE = { inputTokens: 12095, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 12100 };
const CLIENT_INFO = { name: 'MomongaCode', version: '0.0.0-test' };
const LONG_MS = 600_000;

type Started = { readonly program: AgentProgram; readonly connection: AgentConnection; readonly updates: unknown[]; readonly signals: AbortSignal[]; readonly stderr: () => string; readonly markers: string; readonly cwd: string; readonly until: (condition: () => boolean) => Promise<void>; readonly answer: (start: AgentCallStart) => Promise<AgentAnswer<unknown>>; readonly events: AgentEvent[] };

const scriptOf = (prompt: FakeAcpReaction | undefined, initialize: FakeAcpReaction = agyInitializeReaction()): FakeAcpAgentScript => ({
  requestIds: 'text-from-one',
  reactions: { initialize: [initialize], 'session/new': [agyNewSessionReaction(SID)], ...(prompt === undefined ? {} : { 'session/prompt': [prompt] }) },
});

const startOver = async (context: CleanupContext, scripts: readonly FakeAcpAgentScript[]): Promise<Started> => {
  const installed = installFakeAcpAgent(context, 'agy', scripts);
  return startProgram({ file: path.join(installed.bin, 'agy'), args: ['acp'] });
};

const startProgram = async (command: { readonly file: string; readonly args: readonly string[] }): Promise<Started> => {
  const root = createTempDir();
  onCleanup(() => fs.rmSync(root, { recursive: true, force: true }));
  const markers = path.join(root, 'agents');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(markers, { mode: 0o700 });
  fs.mkdirSync(cwd);
  const warnings: string[] = [];
  const program = await startAgentProgram(
    { files: nodeFileSystem, launch: TEST_STDIO_LAUNCH, markers: { dir: markers, inspector: testProcessInspector(), onWarning: (message) => void warnings.push(message) }, env: { PATH: '/usr/bin:/bin' }, timing: systemTiming },
    { ...command, cwd },
  );
  trackGroup(program.pgid);
  onCleanup(() => program.stop());
  onCleanup(() => expect(warnings).toEqual([]));
  const updates: unknown[] = [];
  const signals: AbortSignal[] = [];
  const waiters = new Set<() => void>();
  const changed = (): void => [...waiters].forEach((waiter) => waiter());
  const until = (condition: () => boolean): Promise<void> =>
    new Promise<void>((resolve) => {
      const check = (): void => {
        if (!condition()) return;
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
      check();
    });
  const events: AgentEvent[] = [];
  const link = agentProgramLink(program);
  const connection = openAgentConnection(link, {
    clientInfo: CLIENT_INFO,
    timing: systemTiming,
    receive: (event) => {
      events.push(event);
      if (event.kind === 'update') updates.push(event.params);
      if (event.kind === 'permission') signals.push(event.signal);
      changed();
    },
  });
  const answer = async (start: AgentCallStart): Promise<AgentAnswer<unknown>> => {
    if (start.kind === 'ended') return { kind: 'ended', end: await connection.ended };
    const { call } = start;
    const answered = (): AgentAnswer<unknown> | undefined => events.flatMap((event) => (event.kind === 'answer' && event.call === call ? [event.answer] : []))[0];
    await until(() => answered() !== undefined);
    const found = answered();
    if (found === undefined) throw new Error(`no answer to call ${call}`);
    return found;
  };
  return { program, connection, updates, signals, stderr: link.stderr, markers, cwd, until, answer, events };
};

const stoppedCleanly = async ({ program, markers }: Started): Promise<void> => {
  await program.stop();
  expect(await groupAlive(program.pgid)).toBe(false);
  expect(fs.readdirSync(markers)).toEqual([]);
  expect(program.child.stdout.destroyed).toBe(true);
  expect(program.child.stderr.destroyed).toBe(true);
  if (!program.child.stdin.closed) await once(program.child.stdin, 'close');
  expect(program.child.stdin.destroyed).toBe(true);
};

const run = agyRunCommand({ toolCallId: 'call_run', commandLine: 'echo ok', toolSummary: 'Echo ok' });
const PERMISSION_TURN = agyPermissionTurn({ sessionId: SID, tool: run, allowed: { completed: agyCommandCompleted('ok', 0), text: 'ran' }, denied: agyDenied('denied'), usage: USAGE });

describe('a connection over the stdio of a started agent program', () => {
  it('runs a turn over stdio, and the program ends with its input when the owner stops it', async (context) => {
    const started = await startOver(context, [scriptOf({ steps: [agyTextChunk(SID, 'agent_message_chunk', '5')], answer: agyEndTurn(USAGE) })]);
    const { connection, updates, answer } = started;
    expect((await answer(connection.initialize())).kind).toBe('answered');
    expect((await answer(connection.newSession({ cwd: started.cwd }))).kind).toBe('answered');
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'What is 2 plus 3?' }]))).toEqual({ kind: 'answered', result: { stopReason: 'end_turn', usage: USAGE } });
    expect(updates).toEqual([{ sessionId: SID, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '5' } } }]);
    await stoppedCleanly(started);
    expect(await started.program.exited).toEqual({ code: 0, signal: null });
    expect(await connection.ended).toEqual({ kind: 'exited', exit: { code: 0, signal: null } });
  });

  it('the program exiting before initialize answers ends initialize with the exit, and what it wrote on stderr is kept', async (context) => {
    const started = await startOver(context, []);
    expect(await started.answer(started.connection.initialize())).toEqual({ kind: 'ended', end: { kind: 'exited', exit: { code: 1, signal: null } } });
    await finished(started.program.child.stderr);
    expect(started.stderr()).toContain('the fake agent agy has no script for start 1');
    await stoppedCleanly(started);
  });

  it('the program exiting mid-turn ends the prompt with its exit after the updates it wrote before it', async (context) => {
    const started = await startOver(context, [scriptOf({ steps: [agyTextChunk(SID, 'agent_message_chunk', 'partial'), { kind: 'exit', code: 3 }], answer: agyEndTurn(USAGE) })]);
    const { connection, updates, answer } = started;
    await answer(connection.initialize());
    await answer(connection.newSession({ cwd: started.cwd }));
    expect(await answer(connection.prompt(SID, [{ type: 'text', text: 'go' }]))).toEqual({ kind: 'ended', end: { kind: 'exited', exit: { code: 3, signal: null } } });
    expect(JSON.stringify(updates)).toContain('partial');
    expect(await connection.ended).toEqual({ kind: 'exited', exit: { code: 3, signal: null } });
    await stoppedCleanly(started);
  });

  it('the program killed while a permission request is open ends the handler wait and the prompt with the exit', async (context) => {
    const started = await startOver(context, [scriptOf(PERMISSION_TURN)]);
    const { connection, signals, program, until, answer } = started;
    await answer(connection.initialize());
    await answer(connection.newSession({ cwd: started.cwd }));
    const prompted = connection.prompt(SID, [{ type: 'text', text: 'run' }]);
    await until(() => signals.length === 1);
    process.kill(-program.pgid, 'SIGKILL');
    const killed = { kind: 'exited', exit: { code: null, signal: 'SIGKILL' } };
    expect(await answer(prompted)).toEqual({ kind: 'ended', end: killed });
    expect(signals[0]?.aborted).toBe(true);
    expect(await connection.ended).toEqual(killed);
    await stoppedCleanly(started);
  });

  it('a leader that exits while its child holds the output ends the connection at the end of the output, which the owner stop brings, with the exit of the leader', async () => {
    const started = await startProgram({ file: '/bin/sh', args: ['-c', 'sleep 600 & exit 3'] });
    const { connection, program, answer } = started;
    const initializing = connection.initialize();
    expect(await program.exited).toEqual({ code: 3, signal: null });
    await program.stop();
    const exited = { kind: 'exited', exit: { code: 3, signal: null } };
    expect(await answer(initializing)).toEqual({ kind: 'ended', end: exited });
    expect(await connection.ended).toEqual(exited);
    await stoppedCleanly(started);
  });

  it('a program that closes its input and goes on: the next call answers ended at once, the end is failed with the write error within the grace, and nothing hangs', async () => {
    const started = await startProgram({ file: '/bin/sh', args: ['-c', 'exec 0<&-; echo closed >&2; sleep 600'] });
    const { connection, program, answer } = started;
    await once(program.child.stderr, 'data');
    const call = connection.initialize();
    expect(await connection.cancel(SID)).toEqual({ kind: 'ended' });
    expect(connection.setMode(SID, 'plan')).toEqual({ kind: 'ended' });
    const ended = await connection.ended;
    expect(ended).toMatchObject({ kind: 'failed', error: { code: 'EPIPE' } });
    expect(await answer(call)).toEqual({ kind: 'ended', end: ended });
    await stoppedCleanly(started);
  });

  it('a prompt written in the same turn as the kill of the program ends with an end of the connection and no stray stream error', async (context) => {
    const started = await startOver(context, [scriptOf({ steps: [{ kind: 'delay', ms: LONG_MS }], answer: agyEndTurn(USAGE) })]);
    const { connection, program, answer } = started;
    await answer(connection.initialize());
    await answer(connection.newSession({ cwd: started.cwd }));
    process.kill(-program.pgid, 'SIGKILL');
    const prompted = await answer(connection.prompt(SID, [{ type: 'text', text: 'too late' }]));
    expect(prompted.kind).toBe('ended');
    const ended = await connection.ended;
    expect(prompted).toEqual({ kind: 'ended', end: ended });
    expect(['exited', 'failed']).toContain(ended.kind);
    if (ended.kind === 'exited') expect(ended.exit).toEqual({ code: null, signal: 'SIGKILL' });
    await stoppedCleanly(started);
  });

  it.for([
    ['before initialize answers', 'initialize'],
    ['mid-turn', 'turn'],
    ['while a permission request is open', 'request'],
  ] as const)('the caller closing %s ends every outstanding wait with closed, and the owner stop then ends the program', async ([, point], context) => {
    const delayed: FakeAcpReaction = { steps: [{ kind: 'delay', ms: LONG_MS }], answer: { result: {} } };
    const prompt: FakeAcpReaction = point === 'request' ? PERMISSION_TURN : { steps: [agyTextChunk(SID, 'agent_message_chunk', 'working'), { kind: 'delay', ms: LONG_MS }], answer: agyEndTurn(USAGE) };
    const started = await startOver(context, [scriptOf(prompt, point === 'initialize' ? delayed : agyInitializeReaction())]);
    const { connection, signals, updates, until, answer } = started;
    const closed = { kind: 'ended', end: { kind: 'closed' } };
    if (point === 'initialize') {
      const initializing = connection.initialize();
      connection.close();
      expect(await answer(initializing)).toEqual(closed);
    } else {
      await answer(connection.initialize());
      await answer(connection.newSession({ cwd: started.cwd }));
      const prompted = connection.prompt(SID, [{ type: 'text', text: 'go' }]);
      await until(() => (point === 'request' ? signals.length === 1 : updates.length === 1));
      connection.close();
      expect(await answer(prompted)).toEqual(closed);
      if (point === 'request') expect(signals[0]?.aborted).toBe(true);
    }
    expect(await connection.ended).toEqual({ kind: 'closed' });
    await expect(finished(started.program.child.stdout)).rejects.toThrow('the connection to the agent ended: closed');
    expect(started.program.child.stdout.destroyed).toBe(true);
    await stoppedCleanly(started);
  });
});
