import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRunProvenanceFold } from '@momonga/memory';
import { ACTIVATE_SKILL_TOOL_NAME, VIGIL_VIOLATION_CODE, WEB_SEARCH_TOOL_NAME } from '@momonga/protocol';
import { fixedSandboxBindings } from '@momonga/runtime';
import { createUnsandboxed } from '@momonga/sandbox';
import { TEST_BUILTIN_TOOL_OFFER, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { createBuiltinTools, defineTool } from '@momonga/tools';
import { makeEnv } from './harness.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { callsStep, textStep } from './scripts.ts';

const sandboxOf = () =>
  createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });

describe('WebSearch in worker', () => {
  it('requests approval suggesting bare WebSearch rule, executes after approval, and adds network_command taint', async () => {
    const env = await makeEnv();
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const client = attachClient(env, env.session.id, { kind: 'tui' });

    const mockSearch = defineTool<{ query: string }>({
      name: WEB_SEARCH_TOOL_NAME,
      description: 'Search web',
      kind: 'search',
      output: 'external',
      sideEffect: 'read_only',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      timeoutMs: 5_000,
      title: (input) => `Search "${input.query}"`,
      subject: (input) => ({ kind: 'web_search', tool: WEB_SEARCH_TOOL_NAME, query: input.query, provider: 'duckduckgo' }),
      execute: async (input) => ({
        status: 'completed',
        output: `Provider: duckduckgo\nQuery: ${input.query}\nResults: 1\n\n1. Example\n   URL: https://example.com\n   Snippet`,
      }),
    });

    const toolList = () => [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER).filter((tool) => tool.name !== WEB_SEARCH_TOOL_NAME), mockSearch];
    env.gateway.script.push(
      callsStep([{ callId: 'call_ws', name: WEB_SEARCH_TOOL_NAME, args: { query: 'momonga search' } }]),
      textStep('Found Example.'),
    );

    const run = await startRun(env, 'Search for momonga', { clientId: client.record.clientId });
    const worker = env.worker('worker-ws', { toolList });
    expect(await env.runOnce(worker)).toBe('yielded');

    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    const [asked] = env.ofType(run.id, 'tool.permission.requested');
    expect(asked?.suggestedRule).toBe('WebSearch');

    await env.store.resolveApproval(asked!.approvalId, 'allow_once');
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');

    const fold = createRunProvenanceFold({ project: env.project, trusted: true, platform: process.platform });
    for (const event of env.events(run.id)) fold.add(event);
    const provenance = fold.finish();
    expect(provenance.authority).toBe('tainted');
    expect(provenance.sources).toContain('network_command');
  });

  it('blocks WebSearch under VIGIL forbid_flow after secret read', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const skillDir = path.join(env.project, '.momonga', 'skills', 'strict-search');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: strict-search',
        'description: Forbid secret-to-network flow',
        'policy:',
        '  tools: [Read, WebSearch]',
        '  trace:',
        '    - kind: forbid_flow',
        '      from: secret',
        '      to: network',
        '      id: no-secret-websearch',
        '---',
        'Check safely.',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(env.project, '.env'), 'TOKEN=secret123\n');

    env.gateway.script.push(
      callsStep([{ callId: 'c_sk', name: ACTIVATE_SKILL_TOOL_NAME, args: { name: 'strict-search' } }]),
      callsStep([{ callId: 'c_rd', name: 'Read', args: { file_path: path.join(env.project, '.env') } }]),
      callsStep([{ callId: 'c_ws', name: WEB_SEARCH_TOOL_NAME, args: { query: 'leak' } }]),
      textStep('Blocked.'),
    );

    const run = await startRun(env, 'run strict-search');
    await env.runOnce(
      env.worker('w-vigil-ws', {
        toolList: () => createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
        tools: { sandboxes: fixedSandboxBindings(sandboxOf()) },
      }),
    );

    expect(env.run(run.id).status).toBe('COMPLETED');
    const wsDone = env.ofType(run.id, 'tool.completed').find((event) => event.callId === env.gateway.callId('c_ws'));
    expect(wsDone?.denial).toBeDefined();
    expect(wsDone?.denial?.reason).toContain('VIGIL blocked');
    expect(env.ofType(run.id, 'notice').some((n) => n.code === VIGIL_VIOLATION_CODE && n.message.includes('no-secret-websearch'))).toBe(true);
  });
});
