import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultContextSettings, defaultToolsSettings } from '@momonga/config';
import { createRedactor, systemClock } from '@momonga/foundation';
import { COMPACT_AT, ESTIMATED_CHARACTERS_PER_TOKEN, floorRatio } from '@momonga/protocol';
import type { CreateResponseBody, FunctionTool, Ratio } from '@momonga/protocol';
import { buildSystemPrompt, createChildRuns, createGovernancePort, createHistoryPort, createMemoryPort } from '@momonga/runtime';
import { inputCeilingFor } from '../../../context/src/budget.ts';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools, createDiagnosticsTools, createOperationTools, createSessionMessagingTools, createToolRegistry, defineTool } from '@momonga/tools';
import type { AnyTool } from '@momonga/tools';
import { loaderTierFor } from '../../src/worker/load-tools-tool.ts';
import { claimDeferredOf } from '../../src/worker/token-pin.ts';
import { inputTokensOf } from './fake-gateway.ts';
import { capabilitiesFor, diskAgentCatalog, diskSkillsPort, makeEnv, unavailableEvidenceRun } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

const unused = async (): Promise<never> => {
  throw new Error('unused in budget check');
};

const fullProductToolList = (includeOperations: boolean, extraMcp: readonly AnyTool[] = []): AnyTool[] => [
  ...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
  ...(includeOperations
    ? createOperationTools({
        runArgv: unused as never,
        forge: { request: unused, gitCredential: unused, gitDestination: unused } as never,
        settings: {},
        platform: process.platform,
      })
    : []),
  ...extraMcp,
];

const stubMcpTool = (name: string): AnyTool =>
  defineTool<{ text: string }>({
    name: `mcp__stub__${name}`,
    server: 'stub',
    kind: 'other',
    sideEffect: 'read_only',
    description: `Stub MCP tool ${name} for verifying LoadTools deferral headroom.`,
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    timeoutMs: 5000,
    title: () => name,
    subject: () => ({ kind: 'none', tool: `mcp__stub__${name}` }),
    execute: async () => ({ status: 'completed', output: 'ok' }),
  });

describe('default-deferred diagnostics preserve context window headroom across 4096..16384 windows', () => {
  it('gives the loader the highest tier of what its catalog holds, never essential', async () => {
    const registryOf = async (extra: readonly AnyTool[]) => {
      const registry = createToolRegistry();
      for (const tool of [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER), ...createDiagnosticsTools({ port: {} as never }), ...extra]) registry.register(tool);
      return registry.snapshot();
    };
    const optionalOnly = await registryOf([]);
    expect(claimDeferredOf([], optionalOnly)).toContain('JobWatch');
    expect(loaderTierFor(claimDeferredOf([], optionalOnly), optionalOnly)).toBe('optional');
    const withMcp = await registryOf([stubMcpTool('read_only')]);
    expect(loaderTierFor(claimDeferredOf([], withMcp), withMcp)).toBe('common');
    expect(loaderTierFor(undefined, withMcp)).toBe('optional');
  });

  it('keeps Read, Edit and Write offered at W=4096 while the loader and the diagnostics are left out', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(4096, { maxOutputTokens: 1024, tokenCounting: 'estimated' }) });
    env.settings.contextValue = { ...defaultContextSettings(), observedCapacity: false };
    env.settings.toolsValue = defaultToolsSettings();
    env.gateway.script.push(textStep('Done.'));
    const run = await env.enqueue('Read the notes');
    const worker = env.worker('w-4096-full', {
      systemPrompt: buildSystemPrompt,
      toolList: () => fullProductToolList(false),
      memories: createMemoryPort({ platform: process.platform, store: env.store, settings: env.settings, evidenceRun: unavailableEvidenceRun }),
      history: createHistoryPort({ store: env.store, settings: env.settings, clock: systemClock, home: env.home, redactor: createRedactor({ credentials: [] }), enforcement: () => 'exact-paths' }),
      agents: { ...diskAgentCatalog(env.home, () => false), runs: createChildRuns({ store: env.store, listing: unused as never }) },
      sessionMessaging: { load: async (s) => ({ tools: createSessionMessagingTools({ port: { listActive: async () => [], send: unused }, self: { id: s.id, name: s.name } }) }) },
      diagnostics: { load: async () => ({ tools: createDiagnosticsTools({ port: {} as never }) }) },
    });
    await env.runOnce(worker);
    const body = env.ofType(run.id, 'model.requested')[0]?.body as { tools?: FunctionTool[] };
    const offered = (body?.tools ?? []).map((tool) => tool.name);
    for (const name of ['Glob', 'Grep', 'Read', 'Edit', 'Write']) expect(offered).toContain(name);
    expect(offered).not.toContain('JobWatch');
  });
  it('keeps GitCommit offered at W=8192 while deferring all 12 diagnostics tools into LoadTools', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(8192, { maxOutputTokens: 1024, tokenCounting: 'estimated' }) });
    env.settings.contextValue = defaultContextSettings();
    env.settings.toolsValue = defaultToolsSettings();
    env.gateway.script.push(textStep('Done.'));
    const run = await env.enqueue('commit the staged file');
    const worker = env.worker('w-8192', {
      systemPrompt: buildSystemPrompt,
      toolList: () => fullProductToolList(true),
      memories: createMemoryPort({ platform: process.platform, store: env.store, settings: env.settings, evidenceRun: unavailableEvidenceRun }),
      history: createHistoryPort({ store: env.store, settings: env.settings, clock: systemClock, home: env.home, redactor: createRedactor({ credentials: [] }), enforcement: () => 'exact-paths' }),
      governance: createGovernancePort({ store: env.store, settings: env.settings }),
      agents: { ...diskAgentCatalog(env.home, () => true), runs: createChildRuns({ store: env.store, listing: unused as never }) },
      sessionMessaging: { load: async (s) => ({ tools: createSessionMessagingTools({ port: { listActive: async () => [], send: unused }, self: { id: s.id, name: s.name } }) }) },
      diagnostics: { load: async () => ({ tools: createDiagnosticsTools({ port: {} as never }) }) },
    });
    await env.runOnce(worker);
    const body = env.ofType(run.id, 'model.requested')[0]?.body as { tools?: FunctionTool[] };
    const offered = (body?.tools ?? []).map((tool) => tool.name);
    expect(offered).toContain('GitCommit');
    for (const diag of createDiagnosticsTools({ port: {} as never })) {
      expect(offered).not.toContain(diag.name);
    }
    expect(offered).not.toContain('JobWatch');
  });

  it('emits zero tools_dropped notices and offers LoadTools at W=16384 with skills, operations, governance, and MCP tools', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(16_384, { maxOutputTokens: 1024, tokenCounting: 'estimated' }) });
    env.settings.contextValue = defaultContextSettings();
    env.settings.toolsValue = defaultToolsSettings();
    const skillDir = path.join(env.project, '.agents', 'skills', 'demo-skill');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo-skill\ndescription: Demo skill for budget test\n---\nFollow demo steps.\n');
    env.gateway.script.push(textStep('Done.'));
    const run = await env.enqueue('Inspect workspace');
    const worker = env.worker('w-16384', {
      systemPrompt: buildSystemPrompt,
      skills: diskSkillsPort(env.home, () => true),
      toolList: () => fullProductToolList(true, [stubMcpTool('read_only'), stubMcpTool('write_notes')]),
      memories: createMemoryPort({ platform: process.platform, store: env.store, settings: env.settings, evidenceRun: unavailableEvidenceRun }),
      history: createHistoryPort({ store: env.store, settings: env.settings, clock: systemClock, home: env.home, redactor: createRedactor({ credentials: [] }), enforcement: () => 'exact-paths' }),
      governance: createGovernancePort({ store: env.store, settings: env.settings }),
      agents: { ...diskAgentCatalog(env.home, () => true), runs: createChildRuns({ store: env.store, listing: unused as never }) },
      sessionMessaging: { load: async (s) => ({ tools: createSessionMessagingTools({ port: { listActive: async () => [], send: unused }, self: { id: s.id, name: s.name } }) }) },
      diagnostics: { load: async () => ({ tools: createDiagnosticsTools({ port: {} as never }) }) },
    });
    await env.runOnce(worker);
    const dropped = env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tools_dropped');
    expect(dropped).toEqual([]);
    const body = env.ofType(run.id, 'model.requested')[0]?.body as { tools?: FunctionTool[] };
    const offered = (body?.tools ?? []).map((tool) => tool.name);
    expect(offered).toContain('LoadTools');
    expect(offered).toContain('GitCommit');
  });

  it('keeps 16 Read calls at W=12288 between the 30% low mark and 70% default mark (a-compact-at invariant)', async () => {
    const capabilities = capabilitiesFor(12_288, { maxOutputTokens: 1024, tokenCounting: 'estimated' });
    const env = await makeEnv({ capabilities, mode: 'bypassPermissions' });
    env.settings.contextValue = defaultContextSettings();
    env.settings.toolsValue = defaultToolsSettings();
    for (let index = 1; index <= 16; index += 1) {
      const fillerPath = path.join(env.project, `filler-10-${index}.txt`);
      const lines = [1, 2].map((line) => `f${index}l${line}-`.padEnd(10, String.fromCharCode(97 + ((index + line) % 26)))).join('\n');
      fs.writeFileSync(fillerPath, `${lines}\n`);
      env.gateway.script.push(callsStep([{ callId: `call_${index}`, name: 'Read', args: { file_path: fillerPath } }]));
    }
    env.gateway.script.push(textStep('Done.'));
    const run = await env.enqueue('Search the haystack');
    const worker = env.worker('w-12288', {
      systemPrompt: buildSystemPrompt,
      toolList: () => fullProductToolList(false),
      memories: createMemoryPort({ platform: process.platform, store: env.store, settings: env.settings, evidenceRun: unavailableEvidenceRun }),
      history: createHistoryPort({ store: env.store, settings: env.settings, clock: systemClock, home: env.home, redactor: createRedactor({ credentials: [] }), enforcement: () => 'exact-paths' }),
      agents: { ...diskAgentCatalog(env.home, () => false), runs: createChildRuns({ store: env.store, listing: unused as never }) },
      sessionMessaging: { load: async (s) => ({ tools: createSessionMessagingTools({ port: { listActive: async () => [], send: unused }, self: { id: s.id, name: s.name } }) }) },
      diagnostics: { load: async () => ({ tools: createDiagnosticsTools({ port: {} as never }) }) },
    });
    await env.runOnce(worker);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const bodies = env.ofType(run.id, 'model.requested').map((event) => event.body as CreateResponseBody);
    const wireCounts = bodies.map((body) => inputTokensOf(body));
    const pinned = wireCounts[0]!;
    const peak = Math.max(...wireCounts);
    const ceiling = inputCeilingFor(capabilities);
    const defaultMark = pinned + floorRatio(COMPACT_AT, ceiling - pinned);
    const lowRatio: Ratio = { num: 30, den: 100 };
    const lowMark = pinned + floorRatio(lowRatio, ceiling - pinned);
    expect(peak).toBeLessThanOrEqual(defaultMark);
    expect(peak).toBeGreaterThan(lowMark);
    expect(ESTIMATED_CHARACTERS_PER_TOKEN).toBeGreaterThan(0);
  });

  it('excludes JobWatch and all diagnostics tools under the a-compaction lean deny list at W=4096', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(4096, { maxOutputTokens: 1024, tokenCounting: 'estimated' }), mode: 'bypassPermissions' });
    env.settings.contextValue = { ...defaultContextSettings(), observedCapacity: false };
    env.settings.toolsValue = defaultToolsSettings();
    const keep = ['Read', 'Write', 'Glob', 'Grep', 'ReadOutput', 'UpdatePlan'];
    const allBuiltins = createBuiltinTools(TEST_BUILTIN_TOOL_OFFER).map((tool) => tool.name);
    const diagNames = createDiagnosticsTools({ port: {} as never }).map((tool) => tool.name);
    const deny = [
      ...allBuiltins.filter((name) => !keep.includes(name) && name !== 'BashOutput' && name !== 'KillBash'),
      'Agent', 'MemorySave', 'MemorySearch', 'HistorySearch', 'HistoryRead', 'ListSessions', 'SendMessage',
      ...diagNames,
    ];
    env.settings.extraRules.push(...deny.map((rule) => ({ effect: 'deny' as const, rule })));
    env.gateway.script.push(textStep('Done.'));
    const run = await env.enqueue('Search the haystack');
    const worker = env.worker('w-4096', {
      systemPrompt: buildSystemPrompt,
      toolList: () => fullProductToolList(false),
      memories: createMemoryPort({ platform: process.platform, store: env.store, settings: env.settings, evidenceRun: unavailableEvidenceRun }),
      history: createHistoryPort({ store: env.store, settings: env.settings, clock: systemClock, home: env.home, redactor: createRedactor({ credentials: [] }), enforcement: () => 'exact-paths' }),
      agents: { ...diskAgentCatalog(env.home, () => false), runs: createChildRuns({ store: env.store, listing: unused as never }) },
      sessionMessaging: { load: async (s) => ({ tools: createSessionMessagingTools({ port: { listActive: async () => [], send: unused }, self: { id: s.id, name: s.name } }) }) },
      diagnostics: { load: async () => ({ tools: createDiagnosticsTools({ port: {} as never }) }) },
    });
    await env.runOnce(worker);
    const body = env.ofType(run.id, 'model.requested')[0]?.body as { tools?: FunctionTool[] };
    const offered = (body?.tools ?? []).map((tool) => tool.name);
    expect(offered).toEqual(['Glob', 'Grep', 'Read', 'ReadOutput', 'UpdatePlan']);
    expect(env.ofType(run.id, 'notice').filter((notice) => notice.code === 'tools_dropped')).toEqual([]);
  });

  it('offers CodeGraph, OracleCheck, and AppProof eagerly at W=128000 while keeping heavy audit tools deferred', async () => {
    const registry = createToolRegistry();
    for (const tool of [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER), ...createDiagnosticsTools({ port: {} as never })]) {
      registry.register(tool);
    }
    const snapshot = await registry.snapshot();
    const smallWindowDeferred = claimDeferredOf(['CodeGraph', 'OracleCheck', 'AppProof', 'TraceAttest'], snapshot, 16_384);
    expect(smallWindowDeferred).toContain('CodeGraph');
    expect(smallWindowDeferred).toContain('OracleCheck');
    expect(smallWindowDeferred).toContain('AppProof');
    expect(smallWindowDeferred).toContain('TraceAttest');

    const largeWindowDeferred = claimDeferredOf(['CodeGraph', 'OracleCheck', 'AppProof', 'TraceAttest'], snapshot, 128_000);
    expect(largeWindowDeferred).not.toContain('CodeGraph');
    expect(largeWindowDeferred).not.toContain('OracleCheck');
    expect(largeWindowDeferred).not.toContain('AppProof');
    expect(largeWindowDeferred).toContain('TraceAttest');
    expect(largeWindowDeferred).toContain('PolicyVerify');
  });
});
