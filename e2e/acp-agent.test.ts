import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT_WAITING_FOR_APPROVAL } from '@momonga/foundation';
import {
  AGY_COMMANDS,
  agyCloseReaction,
  agyCommandCompleted,
  agyCommandsUpdate,
  agyDenied,
  agyEndTurn,
  agyInitializeReaction,
  agyLoadReaction,
  agyLoadUnknownReaction,
  agyNewSessionReaction,
  agyPermissionTurn,
  agyRunCommand,
  agyTextChunk,
  agyUsageUpdate,
  installFakeAcpAgent,
} from '@momonga/testkit/fake-acp-agent';
import type { CleanupContext } from '@momonga/testkit';
import type { FakeAcpAgentScript, FakeAcpReaction, InstalledFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import { startAcpClient } from './support/acp.ts';
import { titleOf } from './support/cases.ts';
import { runCli, stopDaemonCli } from './support/cli.ts';
import { createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import { SESSION_PATH } from './support/runtime-client.ts';
import { baseSettings, sandboxChoiceOf, writeSettingsFile } from './support/stack.ts';
import { E2E_TEST_TIMEOUT_MS } from './support/wait.ts';

const MODEL = 'antigravity/gemini-4-neon';
const FIRST_SESSION = 'agy-session-1';
const SECOND_SESSION = 'agy-session-2';
const USAGE = { inputTokens: 5, outputTokens: 5, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0, totalTokens: 10 };

const scriptOf = (reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>): FakeAcpAgentScript => ({ requestIds: 'text-from-one', reactions });

const answerTurn = (sessionId: string, text: string): FakeAcpReaction => ({ steps: [agyTextChunk(sessionId, 'agent_message_chunk', text)], answer: agyEndTurn(USAGE) });

const permissionTurn = (sessionId: string): FakeAcpReaction =>
  agyPermissionTurn({
    sessionId,
    tool: agyRunCommand({ toolCallId: 'call-p', commandLine: 'echo ok', toolSummary: 'echo' }),
    allowed: { completed: agyCommandCompleted('ok', 0), text: 'ran it' },
    denied: agyDenied('user denied permission'),
    usage: USAGE,
  });

type Prepared = { home: E2eHome; project: string; agent: InstalledFakeAcpAgent; env: Record<string, string> };

const prepare = async (context: CleanupContext, launches: readonly FakeAcpAgentScript[]): Promise<Prepared> => {
  const home = await createE2eHome();
  const project = fs.realpathSync.native(home.project);
  const agent = installFakeAcpAgent(context, 'agy', launches);
  const sandbox = sandboxChoiceOf({ home }).kind;
  const base = baseSettings(home, sandbox);
  writeSettingsFile(home, { ...base, models: { connections: [{ adapter: 'acp-agent', plan: { profile: 'antigravity' }, models: [{ id: 'gemini-4-neon' }] }], start: MODEL }, memory: { reflection: { enabled: false } } });
  const env = { PATH: `${agent.bin}${path.delimiter}${SESSION_PATH}` };
  const trusted = await runCli(home, ['trust', home.project, '--set', 'trusted'], { env });
  if (trusted.code !== 0) throw new Error(`momonga trust exited ${trusted.code}: ${trusted.stderr}`);
  return { home, project, agent, env };
};

const promptsOf = (agent: InstalledFakeAcpAgent, launch: number): string[][] =>
  (agent.launches()[launch]?.wire ?? []).flatMap((entry) => {
    const { message } = entry;
    if (entry.direction !== 'received' || message['method'] !== 'session/prompt') return [];
    const params = message['params'] as { prompt: { type: string; text?: string }[] };
    return [params.prompt.map((block) => block.text ?? '')];
  });

const methodsOf = (agent: InstalledFakeAcpAgent, launch: number): string[] =>
  (agent.launches()[launch]?.wire ?? []).flatMap((entry) => (entry.direction === 'received' && typeof entry.message['method'] === 'string' ? [entry.message['method']] : []));

const outcomesOf = (agent: InstalledFakeAcpAgent): unknown[] =>
  agent.launches().flatMap((launch) =>
    launch.wire.flatMap((entry) => {
      const result = entry.direction === 'received' ? entry.message['result'] : undefined;
      const outcome = typeof result === 'object' && result !== null ? (result as Record<string, unknown>)['outcome'] : undefined;
      return outcome === undefined ? [] : [outcome];
    }),
  );

const sessionIdOf = (stdout: string): string => {
  const parsed = JSON.parse(stdout.trim()) as { session_id?: string };
  if (parsed.session_id === undefined) throw new Error(`no session_id in ${stdout}`);
  return parsed.session_id;
};

describe('acp agent: a conversation run by an agent program', () => {
  it(titleOf('agent-print-approval'), { timeout: E2E_TEST_TIMEOUT_MS }, async (context) => {
    const { home, agent, env } = await prepare(context, [scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(FIRST_SESSION)], 'session/prompt': [permissionTurn(FIRST_SESSION)], 'session/close': [agyCloseReaction()] })]);

    const waiting = await runCli(home, ['-p', 'Run echo', '--model', MODEL], { env });

    expect(waiting.code).toBe(EXIT_WAITING_FOR_APPROVAL);
    expect(waiting.stdout).toBe('');
    const runId = /momonga attach (\S+)/.exec(waiting.stderr)?.[1] ?? '';
    expect(runId).not.toBe('');
    const listed = await runCli(home, ['approve'], { env });
    const approvalId = listed.stdout.split('\n')[0]?.split(/\s+/)[0] ?? '';
    expect(approvalId).not.toBe('');
    expect(listed.stdout).toContain('allow_once');
    expect(listed.stdout).toContain('reject_once');
    expect(listed.stdout).not.toContain('allow_always');
    expect(waiting.stderr).toContain(`momonga approve ${approvalId} allow_once`);

    const resolved = await runCli(home, ['approve', approvalId, 'allow_once'], { env });
    expect(resolved.code).toBe(0);
    expect(resolved.stdout).toContain('resolved: allow_once');

    const finished = await runCli(home, ['attach', runId], { env });
    expect(finished.code).toBe(0);
    expect(finished.stdout).toBe('ran it\n');
    expect(outcomesOf(agent)).toEqual([{ outcome: 'selected', optionId: 'allow' }]);
    expect(agent.launches()).toHaveLength(1);
    expect(methodsOf(agent, 0).filter((method) => method === 'session/new')).toHaveLength(1);
  });

  it(titleOf('agent-editor'), { timeout: E2E_TEST_TIMEOUT_MS }, async (context) => {
    const opening = { ...agyNewSessionReaction(FIRST_SESSION), afterAnswer: [agyCommandsUpdate(FIRST_SESSION), agyUsageUpdate(FIRST_SESSION, 100)] };
    const { home, project, agent, env } = await prepare(context, [scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [opening], 'session/prompt': [permissionTurn(FIRST_SESSION)], 'session/close': [agyCloseReaction()] })]);
    const acp = startAcpClient(home, {
      env,
      permission: ({ options }) => {
        const option = options.find((candidate) => candidate.kind === 'allow_once');
        if (option === undefined) throw new Error(`no allow_once option among ${JSON.stringify(options)}`);
        return { outcome: { outcome: 'selected', optionId: option.optionId } };
      },
    });
    await acp.initialize();
    const { sessionId } = await acp.agent.request('session/new', { cwd: project, mcpServers: [] });

    const answered = await acp.agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Run echo' }] });

    expect(answered.stopReason).toBe('end_turn');
    expect(acp.permissionRequests).toHaveLength(1);
    expect(acp.permissionRequests[0]?.options.map((option) => [option.optionId, option.kind])).toEqual([['allow', 'allow_once'], ['deny', 'reject_once']]);
    expect(outcomesOf(agent)).toEqual([{ outcome: 'selected', optionId: 'allow' }]);
    const announced = await acp.untilUpdate((notification) => notification.update.sessionUpdate === 'available_commands_update' && notification.update.availableCommands.some((command) => command.name === AGY_COMMANDS[0]?.['name']), 'the commands of the agent');
    expect(announced.update.sessionUpdate).toBe('available_commands_update');
    const options = await acp.untilUpdate((notification) => notification.update.sessionUpdate === 'config_option_update' && notification.update.configOptions.some((option) => option.id === 'mode'), 'the modes of the agent as a mode option');
    expect(options.update.sessionUpdate).toBe('config_option_update');
    expect(await acp.finish()).toEqual({ code: 0, signal: null });
  });

  it(titleOf('agent-resume'), { timeout: E2E_TEST_TIMEOUT_MS }, async (context) => {
    const first = scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(FIRST_SESSION)], 'session/prompt': [answerTurn(FIRST_SESSION, 'first answer')], 'session/close': [agyCloseReaction()] });
    const second = scriptOf({
      initialize: [agyInitializeReaction()],
      'session/load': [agyLoadReaction({ sessionId: FIRST_SESSION, replay: [], used: 10, title: 'first' })],
      'session/prompt': [answerTurn(FIRST_SESSION, 'second answer')],
      'session/close': [agyCloseReaction()],
    });
    const { home, agent, env } = await prepare(context, [first, second]);
    const ran = await runCli(home, ['-p', 'first question', '--model', MODEL, '--output-format', 'json'], { env });
    expect(ran.code).toBe(0);
    const sessionId = sessionIdOf(ran.stdout);
    const supervisorPid = Number(/pid (\d+)/.exec((await runCli(home, ['daemon', 'status'], { env })).stdout)?.[1]);
    await stopDaemonCli(home, [supervisorPid]);

    const resumed = await runCli(home, ['-p', 'second question', '--resume', sessionId, '--output-format', 'json'], { env });

    expect(resumed.code).toBe(0);
    expect(JSON.parse(resumed.stdout.trim())).toMatchObject({ result: 'second answer' });
    expect(agent.launches()).toHaveLength(2);
    expect(methodsOf(agent, 1)).toEqual(expect.arrayContaining(['initialize', 'session/load', 'session/prompt']));
    expect(methodsOf(agent, 1)).not.toContain('session/new');
    expect(promptsOf(agent, 1)).toEqual([['second question']]);
  });

  it(titleOf('agent-resume-lost'), { timeout: E2E_TEST_TIMEOUT_MS }, async (context) => {
    const first = scriptOf({ initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(FIRST_SESSION)], 'session/prompt': [answerTurn(FIRST_SESSION, 'first answer')], 'session/close': [agyCloseReaction()] });
    const second = scriptOf({
      initialize: [agyInitializeReaction()],
      'session/load': [agyLoadUnknownReaction(FIRST_SESSION)],
      'session/new': [agyNewSessionReaction(SECOND_SESSION)],
      'session/prompt': [answerTurn(SECOND_SESSION, 'second answer')],
      'session/close': [agyCloseReaction()],
    });
    const { home, agent, env } = await prepare(context, [first, second]);
    const ran = await runCli(home, ['-p', 'first question', '--model', MODEL, '--output-format', 'json'], { env });
    expect(ran.code).toBe(0);
    const sessionId = sessionIdOf(ran.stdout);
    const supervisorPid = Number(/pid (\d+)/.exec((await runCli(home, ['daemon', 'status'], { env })).stdout)?.[1]);
    await stopDaemonCli(home, [supervisorPid]);

    const resumed = await runCli(home, ['-p', 'second question', '--resume', sessionId, '--output-format', 'json'], { env });

    expect(resumed.code).toBe(0);
    expect(JSON.parse(resumed.stdout.trim())).toMatchObject({ result: 'second answer' });
    expect(methodsOf(agent, 1)).toEqual(['initialize', 'session/load', 'session/new', 'session/prompt', 'session/close']);
    const [prompt] = promptsOf(agent, 1);
    expect(prompt).toHaveLength(2);
    expect(prompt?.[0]).toContain('first question');
    expect(prompt?.[0]).toContain('first answer');
    expect(prompt?.[1]).toBe('second question');
  });
});
