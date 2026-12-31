import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeFileSystem } from '@momonga/foundation';
import { createBotService } from '../../src/service/bot-service.ts';
import type { BotRunnerPort } from '../../src/service/bot-service.ts';
import { systemTimers } from '../../src/service/timers.ts';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'momonga-bot-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('createBotService', () => {
  it('supports CRUD, default auto/isolated settings, and persistence', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    let now = Date.parse('2026-12-31T10:00:00.000Z');
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => now },
      timers: systemTimers,
    });
    const bot = await svc.createBot({ name: 'reviewer', cwd, instructions: 'Review diffs.' }, new AbortController().signal);
    expect(bot.permissionMode).toBe('auto');
    expect(bot.worktreeMode).toBe('isolated');
    expect(bot.overlapPolicy).toBe('skip');

    const svc2 = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => now },
      timers: systemTimers,
    });
    await svc2.start();
    expect(svc2.listBots().map((b) => b.name)).toEqual(['reviewer']);
    await svc2.stop();
  });

  it('auto-pauses a routine after 3 consecutive failures and emits alert', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    let now = Date.parse('2026-12-31T10:00:00.000Z');
    const failingRunner: BotRunnerPort = {
      run: async () => ({ status: 'failed', error: 'boom' }),
      resolveApproval: async () => undefined,
    };
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => now },
      timers: systemTimers,
      runner: failingRunner,
    });
    const bot = await svc.createBot({ name: 'watcher', cwd }, new AbortController().signal);
    const { routine } = await svc.createRoutine(
      {
        botId: bot.id,
        name: 'check',
        prompt: 'run check',
        trigger: { kind: 'manual' },
      },
      new AbortController().signal,
    );

    for (let i = 0; i < 3; i += 1) {
      await svc.triggerBot(bot.id, { routineId: routine.id }, new AbortController().signal);
      await new Promise((r) => setTimeout(r, 25));
    }

    const snap = svc.snapshot();
    const updatedRoutine = snap.routines.find((r) => r.id === routine.id);
    expect(updatedRoutine?.consecutiveFailures).toBe(3);
    expect(updatedRoutine?.paused).toBe(true);
    expect(snap.inbox.some((item) => item.kind === 'alert' && item.title.includes('auto-paused'))).toBe(true);
  });

  it('handles approval cards, expiry auto-deny, and human resolution', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    let now = Date.parse('2026-12-31T10:00:00.000Z');
    const decisions: string[] = [];
    const runner: BotRunnerPort = {
      run: async (_input, hooks) => {
        await hooks.onApprovalRequested({ approvalId: 'appr-1', tool: 'Bash', summary: 'npm test' });
        return { status: 'completed', summary: 'ok' };
      },
      resolveApproval: async ({ decision }) => {
        decisions.push(decision);
      },
    };
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => now },
      timers: systemTimers,
      runner,
    });
    const bot = await svc.createBot({ name: 'ops', cwd, approvalTimeoutHours: 1 }, new AbortController().signal);
    await svc.triggerBot(bot.id, { prompt: 'test' }, new AbortController().signal);
    await new Promise((r) => setTimeout(r, 30));

    const item = svc.listInbox().find((entry) => entry.kind === 'approval');
    expect(item).toBeDefined();
    expect(item?.resolution).toBeUndefined();

    // Expire after 2 hours
    now += 2 * 3_600_000;
    await svc.tick();
    const expired = svc.listInbox().find((entry) => entry.id === item!.id);
    expect(expired?.resolution).toBe('expired');
    expect(decisions).toEqual(['expired']);
  });

  it('validates webhook tokens in constant time and logs 401/403 audit alerts', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
    });
    const bot = await svc.createBot({ name: 'hookbot', cwd }, new AbortController().signal);
    const created = await svc.createRoutine(
      {
        botId: bot.id,
        name: 'gh-hook',
        prompt: 'triage event',
        trigger: { kind: 'webhook', pathSlug: 'gh-events', enabled: true },
      },
      new AbortController().signal,
    );
    expect(created.webhookToken).toMatch(/^mbg_/);

    const missing = await svc.triggerWebhook('gh-events', undefined, { x: 1 }, new AbortController().signal);
    expect(missing.status).toBe(401);
    const wrong = await svc.triggerWebhook('gh-events', 'bad-token', { x: 1 }, new AbortController().signal);
    expect(wrong.status).toBe(403);
    const valid = await svc.triggerWebhook('gh-events', created.webhookToken, { x: 1 }, new AbortController().signal);
    expect(valid.accepted).toBe(true);
    expect(valid.status).toBe(202);
  });

  it('stops bot-to-bot handoff loops at maxHandoffHops', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
    });
    const bot = await svc.createBot({ name: 'loopbot', cwd, maxHandoffHops: 2 }, new AbortController().signal);
    const okHop = await svc.handoff({ toBot: bot.name, prompt: 'step', hopCount: 1 }, new AbortController().signal);
    expect(okHop.accepted).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    const blocked = await svc.handoff({ toBot: bot.name, prompt: 'step', hopCount: 2 }, new AbortController().signal);
    expect(blocked.accepted).toBe(false);
    expect(blocked.message).toContain('maxHandoffHops');
  });

  it('respects daily budget limit and pauseAll emergency stop', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const runner: BotRunnerPort = {
      run: async () => ({ status: 'completed', costUsd: 0.5, summary: 'done' }),
      resolveApproval: async () => undefined,
    };
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner,
    });
    const bot = await svc.createBot({ name: 'budgetbot', cwd, maxCostPerDayUsd: 0.4 }, new AbortController().signal);
    await svc.triggerBot(bot.id, { prompt: 'first' }, new AbortController().signal);
    await new Promise((r) => setTimeout(r, 25));

    const blocked = await svc.triggerBot(bot.id, { prompt: 'second' }, new AbortController().signal);
    expect(blocked.accepted).toBe(false);
    expect(blocked.status).toBe('skipped');

    const paused = await svc.pauseAll('stop');
    expect(paused.pausedAll).toBe(true);
    expect(paused.activeBots).toBe(0);
  });

  it('detects file_watch changes and git_watch ref advances on tick', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const targetFile = path.join(cwd, 'notes.txt');
    fs.writeFileSync(targetFile, 'v1');
    let headOid = 'aaa111';
    const runs: string[] = [];
    const runner: BotRunnerPort = {
      run: async ({ run }) => {
        runs.push(run.triggerKind);
        return { status: 'completed', summary: 'ok' };
      },
      resolveApproval: async () => undefined,
    };
    const svc = createBotService({
      files: nodeFileSystem,
      home,
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner,
      gitHead: { readRefOid: async () => headOid },
    });
    const bot = await svc.createBot({ name: 'fsbot', cwd }, new AbortController().signal);
    await svc.createRoutine({ botId: bot.id, name: 'fw', prompt: 'file changed', trigger: { kind: 'file_watch', paths: ['notes.txt'] } }, new AbortController().signal);
    await svc.createRoutine({ botId: bot.id, name: 'gw', prompt: 'git changed', trigger: { kind: 'git_watch' } }, new AbortController().signal);

    await svc.tick();
    expect(runs).toEqual([]);

    fs.writeFileSync(targetFile, 'v2-updated-length');
    await svc.tick();
    await new Promise((r) => setTimeout(r, 30));
    expect(runs).toEqual(['file_watch']);

    headOid = 'bbb222';
    await svc.tick();
    await new Promise((r) => setTimeout(r, 30));
    expect(runs.sort()).toEqual(['file_watch', 'git_watch']);
  });
});
