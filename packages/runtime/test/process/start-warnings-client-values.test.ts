import { describe, expect, it, vi } from 'vitest';
import type { AgentSet } from '@momonga/agents';
import type { SkillSet } from '@momonga/skills';
import type { RuntimeStore } from '@momonga/store';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { clientValuesOf } from '../../src/process/client-values.ts';
import { createSessionFileFacts } from '../../src/process/session-file-facts.ts';
import { createSession, makeRuntimeFixture, signalNever, writeUserSettings } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const HOST_VARIABLE = 'MOMONGA_TEST_MCP_HOST';

const unusedSkills: SkillSet = {
  skills: [],
  warnings: [],
  readDirectories: [],
  catalog: undefined,
  activate: () => Promise.reject(new Error('no skill is activated in this test')),
  activationTool: () => undefined,
  recoveryTool: () => undefined,
};

const unusedAgents: AgentSet = {
  agents: [],
  pendingApproval: [],
  warnings: [],
  tool: () => {
    throw new Error('no agent tool is built in this test');
  },
};

const attachedClient = (store: RuntimeStore, sessionId: string, values: Record<string, string>): string => {
  const attached = store.clients.attach({ sessionId, kind: 'tui', source: 'startup', follows: true, values, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z' });
  if (attached.kind !== 'attached') throw new Error(`the client could not be attached: ${attached.code}`);
  return attached.record.clientId;
};

const runOfClient = async (store: RuntimeStore, sessionId: string, clientId: string | undefined): Promise<string> => {
  const result = (await store.createRunAndEnqueue(sessionId, { input: 'hello', timeoutMs: 3_600_000, limits: {}, pins: {}, ...(clientId === undefined ? {} : { clientId }) })) as { run?: { id: string } };
  const id = result.run?.id;
  if (id === undefined) throw new Error(`run was not created: ${JSON.stringify(result)}`);
  return id;
};

describe('the start route file facts and the tool set of a run of the same client give one text per MCP fact (design 3.1)', () => {
  it.each([
    { name: 'a client that gives the host', values: { [HOST_VARIABLE]: '192.0.2.10' }, expected: 'The address of remote is plain http' },
    { name: 'a client that gives nothing', values: undefined, expected: 'an MCP credential is a reference' },
  ])('$name', async ({ values, expected }) => {
    const f = await makeRuntimeFixture();
    writeUserSettings(f.temp.home, { mcpServers: { remote: { type: 'http', url: `http://\${${HOST_VARIABLE}}/mcp`, keepEnv: [HOST_VARIABLE] } } });
    const session = createSession(f.store, f.temp.project);
    const clientId = values === undefined ? undefined : attachedClient(f.store, session.id, values);
    const fileFacts = createSessionFileFacts({
      home: f.temp.home,
      settings: f.composition,
      skills: { load: () => Promise.resolve(unusedSkills) },
      agents: { load: () => Promise.resolve(unusedAgents) },
      valuesOf: clientValuesOf(f.store.clients),
    });

    const started = (await fileFacts(session, signalNever(), clientId)).map((fact) => fact.message);
    const set = await f.toolRuntime.port.toolSet(await runOfClient(f.store, session.id, clientId), { signal: signalNever(), env: Object.freeze({ PATH: '/usr/bin:/bin' }) });

    expect(started.filter((message) => message.startsWith(expected))).toHaveLength(1);
    expect(started).toEqual(set.fileWarnings);
  });
});
