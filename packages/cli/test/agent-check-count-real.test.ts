import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { FIRST_GENERATION, generationLayout, nodeFileSystem, personCapabilityOf, publishCurrentGeneration, systemRandom } from '@momonga/foundation';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_AGENT_PROFILE_ID, testAgentProfileData, testEndpointScope, testKernelLock } from '@momonga/testkit';
import { agyCloseReaction, agyInitializeReaction, agyNewSessionReaction, installFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import type { FakeAcpAgentScript } from '@momonga/testkit/fake-acp-agent';
import { RUNTIME_VERSION, launchRuntime, prepareStack, sessionEnvFor, startGateway } from '../../runtime/test/process/run-helpers.ts';
import { createTuiBackend } from '../src/tui/backend.ts';
import type { TuiBackend } from '../src/tui/backend.ts';
import { nodeFiles, nodeProcess } from '../src/node-ports.ts';
import type { CliPorts } from '../src/ports.ts';
import { terminalPorts } from '../src/terminal-writer.ts';
import { runAuthStatus } from '../src/commands/auth-wiring.ts';
import { fakeHandoverHost } from './fake-handover-host.ts';

vi.mock('../src/daemon/ensure-daemon.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/daemon/ensure-daemon.ts')>()),
  ensureSessionDaemon: async () => undefined,
  ensureCurrentDaemon: async () => undefined,
}));

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const AGENT_DATA = testAgentProfileData() as { acpAgent: Record<string, unknown> };
const PROFILES: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile({ ...AGENT_DATA, acpAgent: { ...AGENT_DATA.acpAgent, command: 'agy', args: ['acp'] } }, 'test profile') };
const SIGNED_IN: FakeAcpAgentScript = { requestIds: 'text-from-one', reactions: { initialize: [agyInitializeReaction()], 'session/new': [agyNewSessionReaction('agy-count')], 'session/close': [agyCloseReaction()] } };

const written: string[] = [];

const portsOf = (home: string, cwd: string): CliPorts =>
  terminalPorts({
    version: RUNTIME_VERSION,
    home,
    cwd,
    env: sessionEnvFor(home),
    platform: process.platform,
    process: nodeProcess,
    files: nodeFiles,
    handover: fakeHandoverHost(),
    interrupt: new AbortController().signal,
    clock: { now: () => Date.now(), sleep: async () => undefined },
    endpointScope: testEndpointScope,
    random: () => 0.5,
    planProfiles: PROFILES,
    personCapability: (of: string) => personCapabilityOf({ files: nodeFileSystem, random: systemRandom, lock: testKernelLock() }, of),
    stdout: { write: (text: string) => (written.push(text), true) },
    stderr: { write: () => true },
  } as unknown as CliPorts);

const bootedBackend = async (ports: CliPorts, paths: Parameters<typeof createTuiBackend>[1]): Promise<TuiBackend> => {
  const backend = createTuiBackend(ports, paths, {}, { load: async () => [], append: async () => undefined }, [], undefined, undefined);
  await backend.boot();
  return backend;
};

describe('the reads the start, a /login visit and /auth status make, through the real backend reader, the real runAuthStatus and the real runtime route', () => {
  it('the start read launches no agent; the /login list read and its row choice launch once; runAuthStatus launches once', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [SIGNED_IN, SIGNED_IN]);
    const stack = await prepareStack();
    await startGateway(stack.temp);
    await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const published = await publishCurrentGeneration(stack.temp.paths, { generation: FIRST_GENERATION, version: RUNTIME_VERSION, sockets: generationLayout(fs.realpathSync(stack.temp.home), FIRST_GENERATION).sockets }, { lock: testKernelLock() });
    expect(published).toBe('published');
    const ports = portsOf(stack.temp.home, stack.temp.project);
    const backend = await bootedBackend(ports, stack.temp.paths);
    try {
      const started = await backend.plan.accounts({ kind: 'none' });
      expect(started.profiles.map((profile) => profile.id)).toContain(TEST_AGENT_PROFILE_ID);
      expect(started.accounts.map((row) => row.profile)).not.toContain(TEST_AGENT_PROFILE_ID);
      expect(agent.launches()).toHaveLength(0);

      const visited = await backend.plan.accounts({ kind: 'all' });
      expect(visited.accounts.find((row) => row.profile === TEST_AGENT_PROFILE_ID)?.state).toBe('active');
      const chosen = await backend.plan.accounts({ kind: 'visit', checked: visited });
      expect(chosen.accounts.find((row) => row.profile === TEST_AGENT_PROFILE_ID)?.state).toBe('active');
      expect(agent.launches()).toHaveLength(1);

      expect(await runAuthStatus(ports, stack.temp.paths, { json: false })).toBe(0);
      expect(written.join('')).toContain(TEST_AGENT_PROFILE_ID);
      expect(agent.launches()).toHaveLength(2);
    } finally {
      await backend.close();
    }
  });
});
