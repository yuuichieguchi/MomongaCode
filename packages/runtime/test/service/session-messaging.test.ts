import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PEER_MESSAGE_MAX_BYTES, PEER_MESSAGE_MAX_SENDS_PER_RUN, SESSION_NAME_MAX_CHARS } from '@momonga/protocol';
import { ApiError } from '../../src/service/errors.ts';
import type { RunNotifier } from '../../src/service/notifier.ts';
import { createSessionMessagingService } from '../../src/service/session-messaging.ts';
import { expectError, startService } from './helpers.ts';

describe('session messaging service & routes', () => {
  it('patches session name and inbound policy and rejects invalid names', async () => {
    const env = await startService({ fakeTimers: true });
    const created = await env.createSession();

    const patched = await env.http('PATCH', `/v1/sessions/${created.id}`, {
      body: { name: '  auth-worker  ', inbound: 'hold' },
      contentType: 'application/merge-patch+json',
    });
    expect(patched.status).toBe(200);
    expect(patched.json.session.name).toBe('auth-worker');
    expect(patched.json.session.inbound).toBe('hold');

    const emptyName = await env.http('PATCH', `/v1/sessions/${created.id}`, {
      body: { name: '   ' },
      contentType: 'application/merge-patch+json',
    });
    expectError(emptyName, 400, 'invalid_request');

    const tooLong = await env.http('PATCH', `/v1/sessions/${created.id}`, {
      body: { name: 'a'.repeat(SESSION_NAME_MAX_CHARS + 1) },
      contentType: 'application/merge-patch+json',
    });
    expectError(tooLong, 400, 'invalid_request');

    const cleared = await env.http('PATCH', `/v1/sessions/${created.id}`, {
      body: { name: null, inbound: null },
      contentType: 'application/merge-patch+json',
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json.session.name).toBeUndefined();
    expect(cleared.json.session.inbound).toBeUndefined();
  });

  it('discovers only watched/running sessions, hides other roots children, and still lists refuse sessions', async () => {
    const env = await startService({ fakeTimers: true });
    const runNotifier = env.notifier as unknown as RunNotifier;
    const watched = await env.createSession();
    await env.http('PATCH', `/v1/sessions/${watched.id}`, { body: { name: 'watched', inbound: 'refuse' }, contentType: 'application/merge-patch+json' });
    const closedPast = await env.createSession();
    const running = await env.createSession();
    await env.http('PATCH', `/v1/sessions/${running.id}`, { body: { name: 'runner' }, contentType: 'application/merge-patch+json' });

    const runRes = await env.http('POST', `/v1/sessions/${running.id}/runs`, { body: { input: 'work' } });
    expect(runRes.status).toBe(202);
    const parentRunId: string = runRes.json.run.id;

    // Create child run under running root session.
    const child = await env.store.createChildRun({
      parentRunId,
      parentCallId: 'call-agent-1',
      input: 'sub-work',
      pins: {},
      model: running.model,
    });
    if (child.kind !== 'created') throw new Error('expected created child');

    // Watch `watched` via notifier so it counts as live-watched.
    const unwatch = runNotifier.watchSession(watched.id, () => undefined);
    try {
      const fromOther = await env.http('GET', `/v1/sessions/active?callerSessionId=${encodeURIComponent(watched.id)}`);
      expect(fromOther.status).toBe(200);
      const otherIds = (fromOther.json.sessions as { id: string }[]).map((s) => s.id);
      expect(otherIds).toEqual([running.id]);
      expect(otherIds).not.toContain(closedPast.id);
      expect(otherIds).not.toContain(child.session.id);

      const fromRunner = await env.http('GET', `/v1/sessions/active?callerSessionId=${encodeURIComponent(running.id)}`);
      expect(fromRunner.status).toBe(200);
      const runnerList = fromRunner.json.sessions as { id: string; relation: string; inbound: string; name: string | null }[];
      expect(runnerList.find((s) => s.id === watched.id)).toMatchObject({ relation: 'peer', inbound: 'refuse', name: 'watched' });
      expect(runnerList.find((s) => s.id === child.session.id)).toMatchObject({ relation: 'child' });
    } finally {
      unwatch();
    }
  });

  it('delivers to idle receiver waking a run, holds when inbound=hold, approves/rejects, and refuses when inbound=refuse', async () => {
    const env = await startService({ fakeTimers: true });
    const runNotifier = env.notifier as unknown as RunNotifier;
    const alice = await env.createSession();
    const bob = await env.createSession();
    await env.http('PATCH', `/v1/sessions/${alice.id}`, { body: { name: 'alice' }, contentType: 'application/merge-patch+json' });
    await env.http('PATCH', `/v1/sessions/${bob.id}`, { body: { name: 'bob', inbound: 'hold' }, contentType: 'application/merge-patch+json' });

    const unwatchAlice = runNotifier.watchSession(alice.id, () => undefined);
    const unwatchBob = runNotifier.watchSession(bob.id, () => undefined);
    try {
      // Hold policy -> held, appears in GET /v1/sessions/:id/messages.
      const heldRes = await env.http('POST', '/v1/sessions/messages', { body: { to: 'bob', text: 'please review', fromSessionId: alice.id } });
      expect(heldRes.status).toBe(200);
      expect(heldRes.json).toMatchObject({ outcome: 'held', toSessionId: bob.id, toName: 'bob' });

      const listHeld = await env.http('GET', `/v1/sessions/${bob.id}/messages?state=held`);
      expect(listHeld.status).toBe(200);
      expect(listHeld.json.messages).toHaveLength(1);
      const msgId: string = listHeld.json.messages[0].id;

      // Approve held message -> delivered and wakes idle bob session.
      const approved = await env.http('POST', `/v1/sessions/${bob.id}/messages/${msgId}/resolve`, { body: { decision: 'accept' } });
      expect(approved.status).toBe(200);
      expect(approved.json.message.state).toBe('delivered');

      const bobRuns = await env.http('GET', `/v1/sessions/${bob.id}/runs`);
      expect(bobRuns.json.runs).toHaveLength(1);

      // Refuse policy -> refused immediately.
      await env.http('PATCH', `/v1/sessions/${bob.id}`, { body: { inbound: 'refuse' }, contentType: 'application/merge-patch+json' });
      const refusedRes = await env.http('POST', '/v1/sessions/messages', { body: { to: bob.id, text: 'ping', fromSessionId: alice.id } });
      expect(refusedRes.status).toBe(200);
      expect(refusedRes.json.outcome).toBe('refused');
    } finally {
      unwatchAlice();
      unwatchBob();
    }
  });

  it('enforces all 4 auto inbound conditions for agent sends, child steer-only rule, and per-run rate limit', async () => {
    const env = await startService({ fakeTimers: true });
    const runNotifier = env.notifier as unknown as RunNotifier;
    const otherFolder = path.join(env.layout.root, 'other-repo');
    fs.mkdirSync(otherFolder);
    const untrustedFolder = path.join(env.layout.root, 'untrusted-repo');
    fs.mkdirSync(untrustedFolder);
    await env.http('PUT', '/v1/trust', { body: { path: env.layout.project, decision: 'trusted' } });
    await env.http('PUT', '/v1/trust', { body: { path: otherFolder, decision: 'trusted' } });
    await env.http('PUT', '/v1/trust', { body: { path: untrustedFolder, decision: 'untrusted' } });

    const s1 = await env.createSession({ permissionMode: 'manual' });
    const sSame = await env.createSession({ permissionMode: 'manual' });
    const sHigher = await env.createSession({ permissionMode: 'acceptEdits' });
    const sOtherFolder = await env.createSession({ cwd: otherFolder, permissionMode: 'manual' });
    const sUntrusted = await env.createSession({ cwd: untrustedFolder, permissionMode: 'manual' });

    const r1 = await env.http('POST', `/v1/sessions/${s1.id}/runs`, { body: { input: 'start' } });
    const senderRunId: string = r1.json.run.id;

    const rSecond = await env.http('POST', `/v1/sessions/${s1.id}/runs`, { body: { input: 'second' } });
    const rateRunId: string = rSecond.json.run.id;

    const sTainted = await env.createSession({ permissionMode: 'manual' });
    const rt = await env.http('POST', `/v1/sessions/${sTainted.id}/runs`, { body: { input: 'tainted' } });
    const rtId: string = rt.json.run.id;
    let c = env.store.claim('w1');
    while (c !== null && c.runId !== rtId) c = env.store.claim('w1');
    expect(c?.runId).toBe(rtId);
    env.store.append(c!, [
      { type: 'tool.call', callId: 'tc-1', providerCallId: 'tc-1', name: 'mcp__srv__read', kind: 'read', title: 'mcp', rawInput: {} },
      { type: 'tool.completed', callId: 'tc-1', status: 'completed', output: 'data' },
    ]);

    const signal = new AbortController().signal;
    const service = createSessionMessagingService({
      store: env.store,
      notifier: runNotifier,
      clock: env.clock,
      platform: process.platform,
      defaults: { runTimeoutMs: 60_000, limits: {} },
      defaultInbound: async () => 'auto',
      isTrusted: async (cwd, sig) => (await env.store.trust.decisionAsked(cwd, sig)).decision === 'trusted',
      isDraining: () => false,
      role: () => 'serving',
    });

    const unwatch = [
      runNotifier.watchSession(s1.id, () => undefined),
      runNotifier.watchSession(sSame.id, () => undefined),
      runNotifier.watchSession(sHigher.id, () => undefined),
      runNotifier.watchSession(sOtherFolder.id, () => undefined),
      runNotifier.watchSession(sUntrusted.id, () => undefined),
      runNotifier.watchSession(sTainted.id, () => undefined),
    ];
    try {
      // 1. All 4 conditions hold -> delivered.
      const ok = await service.send({ to: sSame.id, text: 'same folder ok', fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal });
      expect(ok.outcome).toBe('delivered');

      // 2. Higher target permission mode -> held.
      const higherHeld = await service.send({ to: sHigher.id, text: 'higher mode', fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal });
      expect(higherHeld.outcome).toBe('held');
      expect(higherHeld.reason).toContain('exceeds sender mode');

      // 3. Different folder -> held.
      const folderHeld = await service.send({ to: sOtherFolder.id, text: 'cross folder', fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal });
      expect(folderHeld.outcome).toBe('held');
      expect(folderHeld.reason).toContain('differs from receiving folder');

      // 4. Untrusted folder -> held.
      const untrustedHeld = await service.send({ to: sUntrusted.id, text: 'untrusted', fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal });
      expect(untrustedHeld.outcome).toBe('held');
      expect(untrustedHeld.reason).toContain('not trusted');

      // 5. Tainted sender run -> held.
      const taintedHeld = await service.send({ to: sSame.id, text: 'tainted msg', fromSessionId: sTainted.id, fromRunId: rtId, byPerson: false, signal });
      expect(taintedHeld.outcome).toBe('held');
      expect(taintedHeld.reason).toContain('sender run is tainted');

      // Child session accepts steer while running and rejects queue.
      const child = await env.store.createChildRun({
        parentRunId: senderRunId,
        parentCallId: 'call-child',
        input: 'child work',
        pins: {},
        model: s1.model,
      });
      if (child.kind !== 'created') throw new Error('expected child');
      await expect(service.send({ to: child.session.id, text: 'no queue', delivery: 'queue', fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal })).rejects.toMatchObject({ status: 400 });
      const steerChild = await service.send({ to: child.session.id, text: 'steer child', delivery: 'steer', fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal });
      expect(steerChild.outcome).toBe('delivered');

      // Size & rate limit enforcement.
      await expect(service.send({ to: sSame.id, text: 'x'.repeat(PEER_MESSAGE_MAX_BYTES + 1), fromSessionId: s1.id, fromRunId: senderRunId, byPerson: false, signal })).rejects.toBeInstanceOf(ApiError);
      for (let i = 0; i < PEER_MESSAGE_MAX_SENDS_PER_RUN; i += 1) {
        const res = await service.send({ to: sSame.id, text: `rate ${i}`, fromSessionId: s1.id, fromRunId: rateRunId, byPerson: false, signal });
        expect(['delivered', 'queued']).toContain(res.outcome);
      }
      await expect(service.send({ to: sSame.id, text: 'rate overflow', fromSessionId: s1.id, fromRunId: rateRunId, byPerson: false, signal })).rejects.toMatchObject({ status: 429, code: 'peer_message_rate_limit' });
    } finally {
      for (const stop of unwatch) stop();
    }
  });
});
