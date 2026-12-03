import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_PROFILES, assertPlanProfile } from '@momonga/config';
import type { PlanProfiles } from '@momonga/config';
import { FIRST_GENERATION, createUdsClient, fixedSocket, generationLayout, groupAlive, readMarkerGroup } from '@momonga/foundation';
import { agentAccountsTargetOf } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_AGENT_PROFILE_ID, pollUntil, testAgentProfileData, withTempDir } from '@momonga/testkit';
import { installFakeAcpAgent } from '@momonga/testkit/fake-acp-agent';
import { PERSON_CAPABILITY_TEST_HEADER, personCapabilityFileOf } from '../service/helpers.ts';
import { onCleanup } from './helpers.ts';
import { launchRuntime, prepareGeneration, prepareStack, scopedPaths } from './run-helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SLOW_STOP_MS = 3_000;

vi.mock('../../src/acp-agent/process.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/acp-agent/process.ts')>();
  return {
    ...original,
    startAgentProgram: async (...args: Parameters<typeof original.startAgentProgram>) => {
      const started = await original.startAgentProgram(...args);
      return { ...started, stop: async () => {
        await new Promise((resolve) => setTimeout(resolve, SLOW_STOP_MS));
        await started.stop();
      } };
    },
  };
});

const AGENT_DATA = testAgentProfileData() as { acpAgent: Record<string, unknown> };
const PROFILES: PlanProfiles = { ...PLAN_PROFILES, [TEST_AGENT_PROFILE_ID]: assertPlanProfile({ ...AGENT_DATA, acpAgent: { ...AGENT_DATA.acpAgent, command: 'agy', args: ['acp'] } }, 'test profile') };

describe('the runtime stop accounts for a check in flight', () => {
  it('a runtime stopped while a check whose stop takes 3 s hangs and whose asker has left leaves no program, no marker and no folder of the check when the stop returns', async (context) => {
    const agent = installFakeAcpAgent(context, 'agy', [{ requestIds: 'text-from-one', reactions: { initialize: [{ steps: [{ kind: 'delay', ms: 600_000 }], answer: { result: {} } }] } }]);
    const checkRoot = withTempDir(context);
    vi.stubEnv('TMPDIR', checkRoot);
    onCleanup(() => void vi.unstubAllEnvs());
    const stack = await prepareStack();
    await prepareGeneration(stack.temp);
    const launched = await launchRuntime(stack.temp, { planProfiles: PROFILES, planCommandPath: agent.bin });
    const asker = new AbortController();
    const client = createUdsClient(fixedSocket(generationLayout(stack.temp.home, FIRST_GENERATION).sockets.runtime), { connectTimeoutMs: 0 });
    onCleanup(() => client.destroy());
    const asked = client.request({ method: 'GET', path: agentAccountsTargetOf({ kind: 'all' }), headers: { [PERSON_CAPABILITY_TEST_HEADER]: fs.readFileSync(personCapabilityFileOf(stack.temp.home), 'utf8') }, signal: asker.signal }).then(
      () => 'answered' as const,
      (error: unknown) => error,
    );
    const markers = scopedPaths(stack.temp).markers.agents;
    const checkFolders = (): string[] => fs.readdirSync(checkRoot).filter((name) => name.startsWith('momonga-agent-check-'));
    const recordedGroups = async (): Promise<number[]> => (await Promise.all(fs.readdirSync(markers).map((marker) => readMarkerGroup(path.join(markers, marker))))).filter((group): group is number => group !== undefined);
    await pollUntil(async () => agent.launches().length === 1 && checkFolders().length === 1 && (await recordedGroups()).length === 1, { description: 'the check to start the program and record its group', boundMs: 20_000 });
    const groups = await recordedGroups();
    const left = new Error('the asker left');
    asker.abort(left);
    expect(await asked).toBe(left);
    const closed = await launched.handle.close();
    expect(closed.abandoned).toEqual([]);
    expect(checkFolders()).toEqual([]);
    expect(fs.readdirSync(scopedPaths(stack.temp).markers.agents)).toEqual([]);
    for (const group of groups) expect(await groupAlive(group)).toBe(false);
  });
});

