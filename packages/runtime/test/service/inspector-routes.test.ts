import { describe, expect, it } from 'vitest';
import { defineProductSchema } from '@momonga/foundation';
import { RUN_API_SCHEMAS } from '@momonga/protocol';
import type { InspectorSnapshot } from '@momonga/protocol';
import { expectError, startService, toolCallPayload } from './helpers.ts';

describe('Agent Inspector & Memory PATCH HTTP routes', () => {
  it('returns 404 for unknown session and clean empty snapshot before any run starts', async () => {
    const env = await startService();
    expectError(await env.http('GET', '/v1/sessions/unknown-session/inspector'), 404, 'not_found');

    const session = await env.createSession();
    const res = await env.http('GET', `/v1/sessions/${session.id}/inspector`);
    expect(res.status).toBe(200);
    const snapshot = res.json as InspectorSnapshot;
    expect(snapshot.session.id).toBe(session.id);
    expect(snapshot.agent.status).toBe('IDLE');
    expect(snapshot.context.currentTokens).toBeNull();
    expect(snapshot.context.contextWindow).toBeGreaterThan(0);
    expect(snapshot.usage.cost.totalUsd).toBeNull();
    expect(snapshot.usage.cache.hitRatio).toBeNull();
  });

  it('captures live run state, redacts session env secrets, and supports context exclusion', async () => {
    const env = await startService();
    const secretVal = 'SESSION_ENV_CREDENTIAL_12345';
    const bearerVal = 'Bearer bearer_secret_value_abcdef1234';
    const session = await env.createSession({ env: { PATH: '/usr/bin:/bin', LANG: 'C', APP_RUNTIME_VALUE: secretVal } });
    const run = await env.createRun(session.id, { input: `inspect sk-abcdefghijklmno ${bearerVal} ${secretVal}` });
    const claim = env.claimRun(run.id);

    env.append(claim, [
      { type: 'run.started', attempt: 1, now: env.clock.now(), pins: { completion: { requirements: ['All tests pass'] } } },
      { type: 'user.message', text: `inspect sk-abcdefghijklmno ${bearerVal} ${secretVal}` },
      { type: 'model.requested', step: 1, attempt: 1, digest: 'd1', body: {} },
      toolCallPayload('call-1', 'out.txt'),
      { type: 'tool.started', callId: 'call-1', idemKey: 'idem-1' },
      { type: 'tool.completed', callId: 'call-1', status: 'completed', output: `token=${secretVal} ${bearerVal} sk-1234567890abcdef` },
      {
        type: 'model.responded',
        step: 1,
        attempt: 1,
        response: {
          status: 'completed',
          output: [],
          usage: {
            input_tokens: 1200,
            output_tokens: 150,
            total_tokens: 1350,
            input_tokens_details: { cached_tokens: 600 },
          },
        },
      },
      { type: 'verification.started', round: 1, conditionId: 'cond-1', attempt: 1, command: 'npm test', mutationSeq: 0 },
      { type: 'verification.completed', round: 1, conditionId: 'cond-1', command: 'npm test', outcome: 'passed', durationMs: 320, exitCode: 0, output: 'ok', mutationSeq: 0 },
    ]);

    const res = await env.http('GET', `/v1/sessions/${session.id}/inspector`);
    expect(res.status).toBe(200);
    const snap = res.json as InspectorSnapshot;
    const rawJson = JSON.stringify(snap);
    expect(rawJson).not.toContain(secretVal);
    expect(rawJson).not.toContain('bearer_secret_value_abcdef1234');
    expect(rawJson).not.toContain('sk-1234567890abcdef');
    expect(rawJson).not.toContain('sk-abcdefghijklmno');

    expect(snap.execution.toolCalls).toHaveLength(1);
    expect(snap.execution.toolCalls[0]!.status).toBe('completed');
    expect(snap.execution.completionConditions[0]!.state).toBe('passed');
    expect(snap.execution.requirements).toContain('All tests pass');
    expect(snap.usage.totals.inputTokens).toBe(1200);
    expect(snap.usage.totals.cachedInputTokens).toBe(600);
    const outputItem = snap.context.items.find((item) => item.category === 'history.toolOutputs');
    expect(outputItem).toMatchObject({
      callId: 'call-1',
      label: expect.stringMatching(/^result:call-1 #\d+$/),
      source: 'tool:call-1',
      toolName: 'Write',
    });

    // Exclude and then restore a tool output callId in session context.
    const ex = await env.http('POST', `/v1/sessions/${session.id}/inspector/context/exclude`, {
      body: { callId: 'call-1', excluded: true },
    });
    expect(ex.status).toBe(200);
    expect((ex.json as InspectorSnapshot).context.evictedCallIds).toContain('call-1');

    const restored = await env.http('POST', `/v1/sessions/${session.id}/inspector/context/exclude`, {
      body: { callId: 'call-1', excluded: false },
    });
    expect(restored.status).toBe(200);
    expect((restored.json as InspectorSnapshot).context.evictedCallIds).not.toContain('call-1');
  });

  it('supports memory controls, live retrieval search trace, and safe PATCH memory editing', async () => {
    const env = await startService();
    const session = await env.createSession();

    const m1 = await env.http('POST', '/v1/memories', {
      body: { scope: 'user', kind: 'fact', text: 'Authentication uses JWT middleware in src/auth.ts' },
    });
    expect(m1.status).toBe(201);
    const memId = m1.json.memory.id as string;

    const m2 = await env.http('POST', '/v1/memories', {
      body: { scope: 'user', kind: 'fact', text: 'Unrelated styling convention uses prettier' },
    });
    expect(m2.status).toBe(201);

    // Session pin & exclude controls.
    const pinned = await env.http('POST', `/v1/sessions/${session.id}/inspector/memory/control`, {
      body: { memoryId: memId, action: 'pin' },
    });
    expect(pinned.status).toBe(200);
    const pinnedSnap = pinned.json as InspectorSnapshot;
    expect(pinnedSnap.memory.sessionControls.pinnedIds).toContain(memId);
    expect(pinnedSnap.memory.lifecycle.some((ev) => ev.kind === 'session_pinned' && ev.memoryId === memId)).toBe(true);

    // Live memory retrieval trace search.
    const search = await env.http('POST', `/v1/sessions/${session.id}/inspector/memory/search`, {
      body: { query: 'Authentication' },
    });
    expect(search.status).toBe(200);
    const trace = search.json.trace;
    expect(trace.query).toBe('Authentication');
    expect(trace.candidateCount).toBe(2);
    expect(trace.selectedCount).toBe(1);
    const hit = trace.candidates.find((c: { id: string }) => c.id === memId);
    expect(hit.matched).toBe(true);
    expect(hit.decision).toBe('included');
    expect(hit.pinned).toBe(true);

    // Invalid PATCH leaves old memory untouched.
    const badPatch = await env.http('PATCH', `/v1/memories/${memId}`, { body: { text: '' } });
    expect(badPatch.status).toBe(400);
    const stillThere = await env.http('GET', `/v1/memories/${memId}`);
    expect(stillThere.status).toBe(200);

    // Valid PATCH creates updated memory and retires previous.
    const okPatch = await env.http('PATCH', `/v1/memories/${memId}`, {
      body: { text: 'Authentication uses JWT middleware in src/auth-v2.ts' },
    });
    expect(okPatch.status).toBe(200);
    expect(okPatch.json.memory.text).toContain('src/auth-v2.ts');
    const prevAfter = await env.http('GET', `/v1/memories/${memId}`);
    expect(prevAfter.json.memory.retiredAt).not.toBeNull();
  });

  it('populates redacted prompt-cache prefix diffs matching InspectorSnapshot schema across consecutive requests', async () => {
    const env = await startService();
    const secretVal = 'TOP_SECRET_ENV_VALUE_999';
    const session = await env.createSession({ env: { PATH: '/usr/bin:/bin', APP_RUNTIME_VALUE: secretVal } });
    const run = await env.createRun(session.id, { input: 'hello' });
    const claim = env.claimRun(run.id);

    const sysMsg = { type: 'message', role: 'system', content: 'sys' };
    const usr1 = { type: 'message', role: 'user', content: `first with ${secretVal}` };
    const usr2 = { type: 'message', role: 'user', content: `replaced with ${secretVal}` };
    const toolA = { type: 'function', name: 'Read', description: 'read file', parameters: { type: 'object', properties: {} }, strict: true };
    const toolB = { type: 'function', name: 'Bash', description: 'run bash', parameters: { type: 'object', properties: {} }, strict: true };

    env.append(claim, [
      { type: 'run.started', attempt: 1, now: env.clock.now(), pins: {} },
      { type: 'model.requested', step: 1, attempt: 1, digest: 'd1', body: { input: [sysMsg, usr1], tools: [toolA] } },
      { type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output: [], usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: { cached_tokens: 0 } } } },
      { type: 'model.requested', step: 2, attempt: 1, digest: 'd2', body: { input: [sysMsg, usr2], tools: [toolA] }, prefix: { preservedItems: 1, toolsChanged: false, causes: ['eviction'] } },
      { type: 'model.responded', step: 2, attempt: 1, response: { status: 'completed', output: [], usage: { input_tokens: 120, output_tokens: 20, total_tokens: 140, input_tokens_details: { cached_tokens: 40 } } } },
      { type: 'model.requested', step: 3, attempt: 1, digest: 'd3', body: { input: [sysMsg, usr2], tools: [toolA, toolB] }, prefix: { preservedItems: 0, toolsChanged: true, causes: ['tools_loaded'] } },
      { type: 'model.responded', step: 3, attempt: 1, response: { status: 'completed', output: [], usage: { input_tokens: 150, output_tokens: 25, total_tokens: 175, input_tokens_details: { cached_tokens: 0 } } } },
    ]);

    const res = await env.http('GET', `/v1/sessions/${session.id}/inspector`);
    expect(res.status).toBe(200);
    const snap = res.json as InspectorSnapshot;
    const validate = defineProductSchema<InspectorSnapshot>('InspectorSnapshot', RUN_API_SCHEMAS.InspectorSnapshot);
    const checked = validate(snap);
    expect(checked.valid, checked.valid ? '' : JSON.stringify(checked.errors)).toBe(true);

    expect(JSON.stringify(snap)).not.toContain(secretVal);
    expect(snap.usage.cache.diffs).toHaveLength(3);
    expect(snap.usage.cache.diffs![0]!.kind).toBe('warmup');
    expect(snap.usage.cache.diffs![1]).toMatchObject({
      kind: 'item_changed',
      causes: ['eviction'],
      preservedItems: 1,
      itemDiff: { index: 1, previousLabel: 'message:user', currentLabel: 'message:user' },
    });
    expect(snap.usage.cache.diffs![2]).toMatchObject({
      kind: 'tools_changed',
      causes: ['tools_loaded'],
      toolDiff: { added: ['Bash'], removed: [], modified: [] },
    });
    expect(snap.usage.requests[1]!.cacheDiff?.kind).toBe('item_changed');
    expect(snap.usage.requests[2]!.cacheDiff?.toolDiff?.added).toEqual(['Bash']);
  });

  it('populates previousToolName and currentToolName on function_call_output cache diffs using session tool.call events even after compaction', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id, { input: 'hello' });
    const claim = env.claimRun(run.id);

    const sysMsg = { type: 'message', role: 'system', content: 'sys' };
    const outPrev = { type: 'function_call_output', call_id: 'fc_call-1', output: 'full output' };
    const outCurr = { type: 'function_call_output', call_id: 'fc_call-1', output: '[omitted]' };
    const toolA = { type: 'function', name: 'Write', description: 'write file', parameters: { type: 'object', properties: {} }, strict: true };

    env.append(claim, [
      { type: 'run.started', attempt: 1, now: env.clock.now(), pins: {} },
      toolCallPayload('call-1', 'out.txt'),
      { type: 'tool.started', callId: 'call-1', idemKey: 'idem-1' },
      { type: 'tool.completed', callId: 'call-1', status: 'completed', output: 'ok' },
      { type: 'model.requested', step: 1, attempt: 1, digest: 'd1', body: { input: [sysMsg, outPrev], tools: [toolA] } },
      { type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output: [], usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110, input_tokens_details: { cached_tokens: 0 } } } },
      { type: 'model.requested', step: 2, attempt: 1, digest: 'd2', body: { input: [sysMsg, outCurr], tools: [toolA] }, prefix: { preservedItems: 1, toolsChanged: false, causes: ['eviction'] } },
      { type: 'model.responded', step: 2, attempt: 1, response: { status: 'completed', output: [], usage: { input_tokens: 80, output_tokens: 10, total_tokens: 90, input_tokens_details: { cached_tokens: 30 } } } },
    ]);

    const res = await env.http('GET', `/v1/sessions/${session.id}/inspector`);
    expect(res.status).toBe(200);
    const snap = res.json as InspectorSnapshot;
    const validate = defineProductSchema<InspectorSnapshot>('InspectorSnapshot', RUN_API_SCHEMAS.InspectorSnapshot);
    const checked = validate(snap);
    expect(checked.valid, checked.valid ? '' : JSON.stringify(checked.errors)).toBe(true);

    expect(snap.usage.cache.diffs?.[1]).toMatchObject({
      kind: 'item_changed',
      itemDiff: {
        index: 1,
        previousLabel: 'function_call_output:fc_call-1',
        currentLabel: 'function_call_output:fc_call-1',
        previousToolName: 'Write',
        currentToolName: 'Write',
      },
    });
  });
});
