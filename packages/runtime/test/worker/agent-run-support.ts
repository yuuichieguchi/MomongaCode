import fs from 'node:fs';
import path from 'node:path';
import { afterEach, vi } from 'vitest';
import { nodeFileSystem, systemTiming } from '@momonga/foundation';
import { CONVERSATION_CAPABILITIES } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_STDIO_LAUNCH, createTempDir, testProcessInspector } from '@momonga/testkit';
import type { CleanupContext } from '@momonga/testkit';
import { agyCloseReaction, agyInitializeReaction, agyNewSessionReaction, installFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript, FakeAcpReaction, InstalledFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { RuntimeStore } from '@momonga/store';
import type { AgentProgramHost } from '../../src/acp-agent/process.ts';
import { createAgentSessions } from '../../src/acp-agent/sessions.ts';
import type { AgentSessions, AgentSessionsDeps } from '../../src/acp-agent/sessions.ts';
import { createRunNotifier } from '../../src/service/notifier.ts';
import type { RunNotifier } from '../../src/service/notifier.ts';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { MODEL_ID } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

export const AGENT_SESSION = 'agy-session-1';
export const PROFILE = 'antigravity-test';
export const AGENT_PROGRAM = { command: 'agy', args: ['acp', '--sandbox'], installText: 'Install agy.', signInText: 'Sign in with agy.' };

export const scriptOf = (reactions: Readonly<Record<string, readonly FakeAcpReaction[]>>): FakeAcpAgentScript => ({ requestIds: 'text-from-one', reactions });

export const SIGNED_IN_START = { initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction(AGENT_SESSION)] } as const;

export const turnScript = (prompts: readonly FakeAcpReaction[], extra: Readonly<Record<string, readonly FakeAcpReaction[]>> = {}): FakeAcpAgentScript =>
  scriptOf({ ...SIGNED_IN_START, 'session/prompt': prompts, 'session/close': [agyCloseReaction()], ...extra });

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export type AgentPrograms = {
  readonly agent: InstalledFakeAcpAgent;
  readonly sessions: AgentSessions;
  readonly warnings: string[];
  readonly markers: string;
  readonly held: { value: boolean };
  readonly notifier: RunNotifier;
  readonly unclaimed: Array<{ sessionId: string; runId: string; cause: string }>;
};

export type AgentProgramsStore = Pick<RuntimeStore, 'recordAgentSessionEvent' | 'getRun' | 'withdrawApprovals'>;

export const agentPrograms = (context: CleanupContext, scripts: readonly FakeAcpAgentScript[], store: () => AgentProgramsStore, options: { readonly searchPath?: string | undefined; readonly spawnProcess?: AgentProgramHost['spawnProcess'] } = {}): AgentPrograms => {
  const agent = installFakeAcpAgent(context, 'agy', scripts);
  const root = createTempDir();
  const markers = path.join(root, 'agents');
  fs.mkdirSync(markers, { mode: 0o700 });
  const lifetime = new AbortController();
  const warnings: string[] = [];
  const held = { value: false };
  const notifier = createRunNotifier();
  const unclaimed: AgentPrograms['unclaimed'] = [];
  const deps: AgentSessionsDeps = {
    program: { files: nodeFileSystem, launch: TEST_STDIO_LAUNCH, markers: { dir: markers, inspector: testProcessInspector(), onWarning: (message) => void warnings.push(message) }, env: { PATH: agent.bin }, timing: systemTiming, ...(options.spawnProcess === undefined ? {} : { spawnProcess: options.spawnProcess }) },
    searchPath: 'searchPath' in options ? options.searchPath : agent.bin,
    files: nodeFileSystem,
    clientInfo: { name: 'MomongaCode', version: '0.0.0-test' },
    timing: systemTiming,
    limit: { limitMs: 600_000, label: 'the plan operation limit' },
    held: () => held.value,
    watchSession: (sessionId, wake) => notifier.watchSession(sessionId, wake),
    appendSessionEvent: (sessionId, payload) => store().recordAgentSessionEvent(sessionId, payload),
    runLive: (runId) => {
      const run = store().getRun(runId);
      return run !== undefined && !['COMPLETED', 'STOPPED', 'FAILED', 'CANCELLED'].includes(run.status);
    },
    unclaimedEnded: async (sessionId, runId, cause) => {
      unclaimed.push({ sessionId, runId, cause });
      await store().withdrawApprovals(runId);
    },
  };
  const sessions = createAgentSessions(deps, lifetime.signal);
  cleanups.push(async () => {
    lifetime.abort(new Error('the test ended'));
    await sessions.ended();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { agent, sessions, warnings, markers, held, notifier, unclaimed };
};

export type AgentEnv = AgentPrograms & {
  readonly env: Env;
  readonly worker: ReturnType<Env['worker']>;
};

export const agentEnv = async (context: CleanupContext, scripts: readonly FakeAcpAgentScript[], options: { readonly searchPath?: string | undefined; readonly spawnProcess?: AgentProgramHost['spawnProcess'] } = {}): Promise<AgentEnv> => {
  const env = await makeEnv();
  env.gateway.capabilitiesByModel[MODEL_ID] = CONVERSATION_CAPABILITIES;
  env.settings.agentTargets.set(MODEL_ID, { profile: PROFILE, model: 'gemini-4-neon', program: AGENT_PROGRAM });
  const programs = agentPrograms(context, scripts, () => env.store, options);
  return { ...programs, env, worker: env.worker('w-agent', { agentSessions: programs.sessions, wake: programs.notifier }) };
};

export const receivedMethods = (agent: InstalledFakeAcpAgent): string[][] =>
  agent.launches().map((launch) => launch.wire.flatMap((entry) => (entry.direction === 'received' && typeof entry.message['method'] === 'string' ? [entry.message['method']] : [])));
