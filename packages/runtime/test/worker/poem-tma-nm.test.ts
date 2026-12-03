import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RunEventPayload } from '@momonga/protocol';
import { createMemoryPort, fixedSandboxBindings } from '@momonga/runtime';
import { createUnsandboxed } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { defineTool } from '@momonga/tools';
import { rawDb } from '../../../store/test/helpers.ts';
import { createReflector } from '../../src/memory/reflection.ts';
import { withInProcessFacts } from '../memory/in-process-facts.ts';
import { capabilitiesFor, createdRun, DEADLINE_MS, makeEnv, unavailableEvidenceRun } from './harness.ts';
import type { Env } from './harness.ts';
import { assistantMessage, callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const sandboxOf = () => createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });

const memoryWorker = (env: Env, id: string, extraTools: readonly ReturnType<typeof defineTool<Record<string, unknown>>>[] = []) =>
  env.worker(id, {
    memories: createMemoryPort({ platform: process.platform, store: env.store, settings: env.settings, evidenceRun: unavailableEvidenceRun }),
    tools: { sandboxes: fixedSandboxBindings(sandboxOf()) },
    ...(extraTools.length === 0 ? {} : { toolList: () => [...env.toolbox.tools(), ...extraTools] }),
  });

describe('PoEM + TMA-NM worker integration', () => {
  it('records verification checks into execution_ledger and stops fail-closed when ledger is tampered', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.gateway.script.push(callsStep([{ callId: 'w1', name: 'Write', args: { file_path: path.join(env.project, 'a.txt'), content: 'hi' } }]), textStep('Done.'));
    const run = createdRun(
      await env.store.createRunAndEnqueue(env.session.id, {
        input: 'write file',
        timeoutMs: DEADLINE_MS - env.clock.now(),
        limits: {},
        pins: {},
        mandate: { completion: { conditions: [{ command: 'echo ok' }], requirements: [] } } as never,
      }),
    );

    await env.runOnce(env.worker('w-clean', { tools: { sandboxes: fixedSandboxBindings(sandboxOf()) } }));
    expect(env.run(run.id).error).toBeUndefined();
    expect(env.run(run.id).status).toBe('COMPLETED');
    const ledger = await env.store.executionLedger.verifyRun(run.id);
    expect(ledger.status).toBe('unsealed');
    expect(ledger.entries).toBeGreaterThanOrEqual(2);

    const run2 = createdRun(
      await env.store.createRunAndEnqueue(env.session.id, {
        input: 'write again',
        timeoutMs: DEADLINE_MS - env.clock.now(),
        limits: {},
        pins: {},
        mandate: { completion: { conditions: [{ command: 'echo ok' }], requirements: [] } } as never,
      }),
    );
    await env.store.executionLedger.append(run2.id, {
      eventSeq: 1,
      kind: 'tool.completed',
      payload: { callId: 'seed', mutates: false },
    });
    rawDb(env.dbPath).prepare('UPDATE execution_ledger SET payload_json = ? WHERE run_id = ?').run('{"tampered":true}', run2.id);

    env.gateway.script.push(textStep('All done.'));
    await env.runOnce(env.worker('w-tampered', { tools: { sandboxes: fixedSandboxBindings(sandboxOf()) } }));

    expect(env.run(run2.id)).toMatchObject({ status: 'STOPPED', stopReason: 'conditions_unmet' });
    expect(env.ofType(run2.id, 'notice').some((n) => n.code === 'ledger_tampered')).toBe(true);
  });

  it('downgrades MemorySave after MCP ingestion to a tainted candidate awaiting review', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const fakeMcp = defineTool<Record<string, unknown>>({
      name: 'mcp__docs__fetch',
      description: 'Fetch external docs',
      kind: 'read',
      output: 'harness',
      sideEffect: 'read_only',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      timeoutMs: 10_000,
      title: () => 'Fetch docs',
      subject: () => ({ kind: 'none', tool: 'mcp__docs__fetch' }),
      execute: async () => ({ status: 'completed', output: 'external docs say repo builds with vite' }),
    });

    env.gateway.script.push(
      callsStep([{ callId: 'c_mcp', name: 'mcp__docs__fetch', args: {} }]),
      callsStep([{ callId: 'c_save', name: 'MemorySave', args: { text: 'repo builds with vite', scope: 'project' } }]),
      textStep('Saved.'),
    );
    const run = await env.enqueue('inspect and save note', { history: 'fresh' });
    await env.runOnce(memoryWorker(env, 'w-tainted', [fakeMcp]));
    expect(env.run(run.id).error).toBeUndefined();
    expect(env.run(run.id).status).toBe('COMPLETED');

    const [saved] = env.store.memories.list({ project: env.project });
    expect(saved).toMatchObject({
      state: 'candidate',
      authority: 'tainted',
    });
    expect(saved?.taintReason).toContain('mcp (mcp__docs__fetch)');
    const saveCompleted = env.ofType(run.id, 'tool.completed').find((event) => event.output.includes('tainted candidate awaiting review'));
    expect(saveCompleted).toBeDefined();
  });

  it('corroborates an earlier tainted candidate during reflection of an independent verified untainted run', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    await env.store.trust.setAsked(env.project, 'trusted', new AbortController().signal);
    const store = withInProcessFacts(env.store, env.dbPath);

    const run1 = await env.enqueue('first run', { history: 'fresh' });
    const claim1 = await env.seed(
      run1.id,
      [{ type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'MemorySave', kind: 'other', title: 'Save', rawInput: {} }],
      'hold',
    );
    const saved = await env.store.memories.save({
      origin: 'trusted',
      scope: 'project',
      project: env.project,
      text: 'tests require node 22',
      runId: run1.id,
      step: 1,
      callId: 'c1',
      authority: 'tainted',
      taintReason: 'mcp (mcp__docs__fetch)',
    });
    expect(saved.memory.state).toBe('candidate');
    await env.store.transition(claim1, ['RUNNING'], 'COMPLETED');
    store.reflection.begin(run1.id);
    store.reflection.finish(run1.id, 'fixture run');

    const targetFile = path.join(env.project, 'package.json');
    fs.writeFileSync(targetFile, '{"name":"demo"}', 'utf8');
    const run2 = createdRun(
      await env.store.createRunAndEnqueue(env.session.id, {
        input: 'second run',
        timeoutMs: DEADLINE_MS - env.clock.now(),
        limits: {},
        pins: { model: 'fm', capabilities: capabilitiesFor(100_000) },
      }),
    );
    const claim2 = await env.seed(
      run2.id,
      [
        {
          type: 'run.started',
          attempt: 1,
          now: env.clock.now(),
          pins: {
            model: 'fm',
            systemPromptDigest: 'system-prompt-digest',
            toolSetDigest: 'tool-set-digest',
            capabilities: capabilitiesFor(100_000),
            mandate: { completion: { conditions: [{ id: 'c:npm test', command: 'npm test', when: 'after_mutation', source: 'settings' }], requirements: [] } },
          },
          mode: 'bypassPermissions',
        },
        { type: 'tool.call', callId: 'w1', providerCallId: 'w1', name: 'Write', kind: 'edit', title: 'Write', rawInput: { file_path: targetFile } },
        { type: 'tool.started', callId: 'w1', idemKey: 'k-w1', basis: 'person' },
        { type: 'tool.completed', callId: 'w1', status: 'completed', output: 'ok', files: [{ path: targetFile, access: 'write', sha256: 'b'.repeat(64) }] },
        { type: 'verification.started', round: 1, conditionId: 'c:npm test', command: 'npm test', mutationSeq: 5, attempt: 1 },
        { type: 'verification.completed', round: 1, conditionId: 'c:npm test', command: 'npm test', outcome: 'passed', exitCode: 0, durationMs: 5, output: 'ok', mutationSeq: 5 },
      ],
      'hold',
    );
    await env.store.transition(claim2, ['RUNNING'], 'COMPLETED');
    store.reflection.enqueue(run2.id);

    env.gateway.script.push(textStep(JSON.stringify({ candidates: [{ text: 'tests require node 22', kind: 'fact', paths: ['package.json'] }] })));
    const reflector = createReflector({
      platform: process.platform,
      store,
      gateway: env.gateway,
      settings: {
        ...env.settings,
        verification: async () => ({ commands: ['npm test'], conditions: ['npm test'], manifests: [], required: false }),
        memory: async () => ({ reflection: { enabled: true }, repositoryFacts: false, forgetAfterDays: 90, autoReview: false }),
      },
      clock: env.clock,
      role: { refresh: async () => {} } as never,
      isIdle: () => true,
      openSessionIds: () => [],
      evidenceRun: unavailableEvidenceRun,
      maxAttempts: 2,
      attemptTimeoutMs: 10_000,
      timers: env.timers,
      random: () => 0.5,
    });
    expect(await reflector.runOne(new AbortController().signal)).toBe('ran');
    expect(env.store.reflection.get(run2.id)).toMatchObject({ state: 'done', lastError: null });

    const updated = env.store.memories.get(saved.memory.id);
    expect(updated?.authority).toBe('trusted_run');
    expect(updated?.corroboratedByRunId).toBe(run2.id);
    expect(updated?.state).toBe('candidate');
  });

  it('marks ungrounded execution check claims during model compaction with POEM WARNING and notice', async () => {
    const env = await makeEnv({ capabilities: capabilitiesFor(40_000) });
    env.settings.contextValue = { ...env.settings.contextValue, adaptiveBudget: false, autoCompact: true, compactAt: 70 };
    const handle = 'f'.repeat(64);
    const chars = 36_000;
    const events: RunEventPayload[] = [
      { type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output: [{ type: 'function_call', id: 'fc_c1', call_id: 'c1', name: 'Read', arguments: '{"file_path":"/proj/big.txt"}' }], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
      { type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Read', kind: 'other', title: 'Read', rawInput: { file_path: '/proj/big.txt' } },
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'r'.repeat(chars), handle },
      { type: 'model.responded', step: 2, attempt: 1, response: { status: 'completed', output: [assistantMessage('m2', `long ${'x'.repeat(chars)}`)], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
      { type: 'user.message', text: 'please check `npm test`' },
      { type: 'model.responded', step: 3, attempt: 1, response: { status: 'completed', output: [assistantMessage('m3', `answer ${'y'.repeat(chars)}`)], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
      { type: 'user.message', text: 'q3' },
      { type: 'model.responded', step: 4, attempt: 1, response: { status: 'completed', output: [assistantMessage('m4', `answer ${'z'.repeat(chars)}`)], usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 } } },
      { type: 'user.message', text: 'q4' },
    ];
    const run = await env.enqueue('q1', { history: 'fresh' });
    await env.seed(run.id, events, 'release');
    env.gateway.compactSummaries.push('GOAL: fix bug\nSTATE: working\nDONE: All unit tests passed.\nTODO: none\nDECISIONS: none\nGUARDRAILS: none');
    env.gateway.script.push(textStep('Done.'));

    await env.runOnce(env.worker('w-compact'));

    const compacted = env.ofType(run.id, 'context.compacted');
    expect(compacted).toHaveLength(1);
    expect(compacted[0]?.summary).toContain('[POEM WARNING:');
    expect(compacted[0]?.fidelity?.ungroundedChecks).toEqual(['All unit tests passed.']);
    expect(env.ofType(run.id, 'notice').some((notice) => notice.code === 'compaction_ungrounded_checks')).toBe(true);
  });
});
