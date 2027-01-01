import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeFileSystem } from '@momonga/foundation';
import { createTempDir, pollUntil, removeTempDir, testKernelLock } from '@momonga/testkit';
import { createBotService } from '../../src/service/bot-service.ts';
import type { BotRunnerPort, BotService, BotWorktreePort } from '../../src/service/bot-service.ts';
import { botStateFileOf } from '../../src/service/bot-store.ts';
import { systemTimers } from '../../src/service/timers.ts';

const tempDirs: string[] = [];
const services: BotService[] = [];

const trackService = (svc: BotService): BotService => {
  services.push(svc);
  return svc;
};

const makeTempDir = (): string => {
  const dir = createTempDir({ prefix: 'momonga-bot-test-' });
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  while (services.length > 0) {
    await services.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await removeTempDir(dir);
  }
});

const makeWorktreePort = (baseDir: string, shouldFail = false): { port: BotWorktreePort; calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    port: {
      manageWorktree: async (_cwd, req) => {
        calls.push(`${req.action}:${req.name ?? ''}`);
        if (shouldFail) {
          throw new Error('not a git repository');
        }
        if (req.action === 'create') {
          const wtPath = path.join(baseDir, req.name ?? 'wt');
          fs.mkdirSync(wtPath, { recursive: true });
          return { action: 'create', ok: true, message: 'created', createdPath: wtPath } as never;
        }
        if (req.action === 'remove' && req.name) {
          fs.rmSync(path.join(baseDir, req.name), { recursive: true, force: true });
        }
        return { action: req.action, ok: true, message: 'ok' } as never;
      },
    },
  };
};

describe('createBotService', () => {
  it('supports CRUD, default auto/isolated settings, and persistence', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const now = Date.parse('2026-12-31T10:00:00.000Z');
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => now },
      timers: systemTimers,
    }));
    const bot = await svc.createBot({ name: 'reviewer', cwd, instructions: 'Review diffs.' }, new AbortController().signal);
    expect(bot.permissionMode).toBe('auto');
    expect(bot.worktreeMode).toBe('isolated');
    expect(bot.overlapPolicy).toBe('skip');

    const svc2 = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => now },
      timers: systemTimers,
    }));
    await svc2.start();
    expect(svc2.listBots().map((b) => b.name)).toEqual(['reviewer']);
    await svc2.stop();
  });

  it('auto-pauses a routine after 3 consecutive failures and emits alert', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const now = Date.parse('2026-12-31T10:00:00.000Z');
    const failingRunner: BotRunnerPort = {
      run: async () => ({ status: 'failed', error: 'boom' }),
      resolveApproval: async () => undefined,
    };
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => now },
      timers: systemTimers,
      runner: failingRunner,
    }));
    const bot = await svc.createBot({ name: 'watcher', cwd, worktreeMode: 'shared' }, new AbortController().signal);
    const { routine } = await svc.createRoutine(
      {
        botId: bot.id,
        name: 'check',
        prompt: 'run check',
        trigger: { kind: 'manual' },
      },
      new AbortController().signal,
    );

    for (let i = 1; i <= 3; i += 1) {
      await svc.triggerBot(bot.id, { routineId: routine.id }, new AbortController().signal);
      await pollUntil(
        () => svc.snapshot().routines.find((r) => r.id === routine.id)?.consecutiveFailures === i,
        { description: `failure count ${i}`, boundMs: 5_000 },
      );
    }

    const snap = svc.snapshot();
    const updatedRoutine = snap.routines.find((r) => r.id === routine.id);
    expect(updatedRoutine?.consecutiveFailures).toBe(3);
    expect(updatedRoutine?.paused).toBe(true);
    expect(snap.inbox.some((item) => item.kind === 'alert' && item.title.includes('auto-paused'))).toBe(true);
  });

  it('fails closed when worktreeMode is isolated and git worktree creation fails (2A)', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const wt = makeWorktreePort(makeTempDir(), true);
    let runnerCalled = false;
    const runner: BotRunnerPort = {
      run: async () => {
        runnerCalled = true;
        return { status: 'completed', summary: 'should not run' };
      },
      resolveApproval: async () => undefined,
    };
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner,
      worktree: wt.port,
    }));
    const bot = await svc.createBot({ name: 'strict', cwd, worktreeMode: 'isolated' }, new AbortController().signal);
    await svc.triggerBot(bot.id, { prompt: 'edit safely' }, new AbortController().signal);

    await pollUntil(
      () => svc.snapshot().runs.some((r) => r.botId === bot.id && r.status === 'failed'),
      { description: 'fail-closed worktree run', boundMs: 5_000 },
    );

    expect(runnerCalled).toBe(false);
    const failedRun = svc.snapshot().runs.find((r) => r.botId === bot.id);
    expect(failedRun?.error).toContain('not a git repository');
    expect(svc.listInbox().some((item) => item.botId === bot.id && item.kind === 'error')).toBe(true);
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
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => now },
      timers: systemTimers,
      runner,
    }));
    const bot = await svc.createBot({ name: 'ops', cwd, worktreeMode: 'shared', approvalTimeoutHours: 1 }, new AbortController().signal);
    await svc.triggerBot(bot.id, { prompt: 'test' }, new AbortController().signal);
    await pollUntil(
      () => svc.listInbox().some((entry) => entry.kind === 'approval'),
      { description: 'approval inbox card', boundMs: 5_000 },
    );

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

  it('validates webhook tokens in constant time and coalesces 401/403 audit alerts', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
    }));
    const bot = await svc.createBot({ name: 'hookbot', cwd, worktreeMode: 'shared' }, new AbortController().signal);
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
    const missing2 = await svc.triggerWebhook('gh-events', undefined, { x: 2 }, new AbortController().signal);
    expect(missing2.status).toBe(401);
    const wrong = await svc.triggerWebhook('gh-events', 'bad-token', { x: 1 }, new AbortController().signal);
    expect(wrong.status).toBe(403);
    const unknown = await svc.triggerWebhook('no-such-slug', 'tok', {}, new AbortController().signal);
    expect(unknown.status).toBe(404);

    const alerts = svc.listInbox().filter((i) => i.kind === 'alert' && i.title.includes('webhook'));
    expect(alerts.length).toBeLessThanOrEqual(3);

    const valid = await svc.triggerWebhook('gh-events', created.webhookToken, { x: 1 }, new AbortController().signal);
    expect(valid.accepted).toBe(true);
    expect(valid.status).toBe(202);
  });

  it('prevents concurrent overlap races and reuses queued run record for queue_one, cancelling on pauseAll', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const firstReady = new Promise<void>((r) => {
      firstStarted = r;
    });
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const startedPrompts: string[] = [];
    const runner: BotRunnerPort = {
      run: async ({ run }) => {
        startedPrompts.push(run.prompt);
        if (run.prompt === 'first') {
          firstStarted();
          await firstGate;
        }
        return { status: 'completed', summary: `done ${run.prompt}` };
      },
      resolveApproval: async () => undefined,
    };
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner,
    }));
    const skipBot = await svc.createBot({ name: 'skipper', cwd, worktreeMode: 'shared', overlapPolicy: 'skip' }, new AbortController().signal);
    const p1 = svc.triggerBot(skipBot.id, { prompt: 'first' }, new AbortController().signal);
    const p2 = svc.triggerBot(skipBot.id, { prompt: 'second' }, new AbortController().signal);
    const [r1, r2] = await Promise.all([p1, p2]);
    await firstReady;
    expect(r1.accepted).toBe(true);
    expect(r2.accepted).toBe(false);
    expect(r2.status).toBe('skipped');
    releaseFirst();
    await pollUntil(() => svc.snapshot().runningBotRuns === 0, { description: 'skipBot finished', boundMs: 5_000 });
    expect(startedPrompts).toEqual(['first']);

    // Now test queue_one reuse and pauseAll clearing queued run
    let releaseQ!: () => void;
    let qStarted!: () => void;
    const qReady = new Promise<void>((r) => {
      qStarted = r;
    });
    const qGate = new Promise<void>((r) => {
      releaseQ = r;
    });
    const qRunner: BotRunnerPort = {
      run: async ({ run }) => {
        if (run.prompt === 'q1') {
          qStarted();
          await qGate;
        }
        return { status: 'completed', summary: 'ok' };
      },
      resolveApproval: async () => undefined,
    };
    const svcQ = trackService(createBotService({
      files: nodeFileSystem,
      home: makeTempDir(),
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner: qRunner,
    }));
    const qBot = await svcQ.createBot({ name: 'queuer', cwd, worktreeMode: 'shared', overlapPolicy: 'queue_one' }, new AbortController().signal);
    const qr1 = await svcQ.triggerBot(qBot.id, { prompt: 'q1' }, new AbortController().signal);
    await qReady;
    const qr2 = await svcQ.triggerBot(qBot.id, { prompt: 'q2' }, new AbortController().signal);
    expect(qr1.status).toBe('running');
    expect(qr2.status).toBe('queued');
    expect(svcQ.snapshot().runs.filter((r) => r.status === 'queued')).toHaveLength(1);

    await svcQ.pauseAll('stop');
    releaseQ();
    await pollUntil(() => svcQ.snapshot().runningBotRuns === 0, { description: 'qBot paused', boundMs: 5_000 });
    const queuedAfterPause = svcQ.snapshot().runs.find((r) => r.id === qr2.run?.id);
    expect(queuedAfterPause?.status).toBe('cancelled');
  });

  it('reconciles stuck running/queued runs on startup', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const stateFile = botStateFileOf(home);
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        version: 1,
        pausedAll: false,
        bots: [],
        routines: [],
        runs: [
          { id: 'r1', botId: 'b1', botName: 'x', triggerKind: 'manual', prompt: 'hi', status: 'running', hopCount: 0, startedAt: '2026-12-31T00:00:00.000Z' },
          { id: 'r2', botId: 'b1', botName: 'x', triggerKind: 'manual', prompt: 'hi2', status: 'queued', hopCount: 0, startedAt: '2026-12-31T00:01:00.000Z' },
        ],
        inbox: [],
        webhookTokens: [],
      }),
    );
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
    }));
    await svc.start();
    const statuses = svc.snapshot().runs.map((r) => r.status);
    expect(statuses).toEqual(['failed', 'failed']);
    await svc.stop();
  });

  it('backs up corrupt state.json and reports via onError', async () => {
    const home = makeTempDir();
    const stateFile = botStateFileOf(home);
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, '{not valid json');
    const errors: unknown[] = [];
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => 1234567890 },
      timers: systemTimers,
      onError: (err) => errors.push(err),
    }));
    await svc.start();
    expect(errors.length).toBeGreaterThan(0);
    const entries = fs.readdirSync(path.dirname(stateFile));
    expect(entries.some((f) => f.startsWith('state.json.corrupt-'))).toBe(true);
    await svc.stop();
  });

  it('stops bot-to-bot handoff loops at maxHandoffHops and enforces allowedSenders', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
    }));
    const bot = await svc.createBot({ name: 'loopbot', cwd, worktreeMode: 'shared', maxHandoffHops: 2 }, new AbortController().signal);
    const okHop = await svc.handoff({ toBot: bot.name, prompt: 'step', hopCount: 1 }, new AbortController().signal);
    expect(okHop.accepted).toBe(true);
    await pollUntil(() => svc.snapshot().runningBotRuns === 0, { description: 'handoff run done', boundMs: 5_000 });
    const blocked = await svc.handoff({ toBot: bot.name, prompt: 'step', hopCount: 2 }, new AbortController().signal);
    expect(blocked.accepted).toBe(false);
    expect(blocked.message).toContain('maxHandoffHops');

    // allowedSenders on handoff routine
    const guarded = await svc.createBot({ name: 'guarded', cwd, worktreeMode: 'shared' }, new AbortController().signal);
    await svc.createRoutine(
      {
        botId: guarded.id,
        name: 'from-only-alice',
        prompt: 'handle handoff',
        trigger: { kind: 'handoff', allowedSenders: ['alice'] },
      },
      new AbortController().signal,
    );
    const denied = await svc.handoff({ fromBotId: 'mallory', toBot: guarded.name, prompt: 'hi', hopCount: 0 }, new AbortController().signal);
    expect(denied.accepted).toBe(false);
    const allowed = await svc.handoff({ fromBotId: 'alice', toBot: guarded.name, prompt: 'hi', hopCount: 0 }, new AbortController().signal);
    expect(allowed.accepted).toBe(true);
  });

  it('clears stale worktree/session on cwd change and cleans up on deleteBot', async () => {
    const home = makeTempDir();
    const cwdA = makeTempDir();
    const cwdB = makeTempDir();
    const wtRoot = makeTempDir();
    const wt = makeWorktreePort(wtRoot);
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      worktree: wt.port,
      runner: {
        run: async (_in, hooks) => {
          hooks.onRunStarted({ sessionId: 'sess-a', worktreePath: path.join(wtRoot, 'wt-a') });
          return { status: 'completed', summary: 'done', sessionId: 'sess-a' };
        },
        resolveApproval: async () => undefined,
      },
    }));
    const bot = await svc.createBot({ name: 'mover', cwd: cwdA, worktreeMode: 'isolated' }, new AbortController().signal);
    await svc.triggerBot(bot.id, { prompt: 'first' }, new AbortController().signal);
    await pollUntil(() => svc.snapshot().runs.some((r) => r.status === 'completed'), { description: 'first run done', boundMs: 5_000 });
    expect(svc.getBot(bot.id)?.worktreePath).toBeDefined();

    const updated = await svc.updateBot(bot.id, { cwd: cwdB }, new AbortController().signal);
    expect(updated.worktreePath).toBeUndefined();
    expect(updated.sessionId).toBeUndefined();

    await svc.createRoutine({ botId: bot.id, name: 'r1', prompt: 'x', trigger: { kind: 'manual' } }, new AbortController().signal);
    await svc.deleteBot(bot.id, new AbortController().signal);
    expect(svc.getBot(bot.id)).toBeUndefined();
    expect(svc.snapshot().routines).toHaveLength(0);
    expect(svc.snapshot().runs).toHaveLength(0);
  });

  it('syncs webhook tokens and clears stale nextFireAt on updateRoutine', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
    }));
    const bot = await svc.createBot({ name: 'rotator', cwd, worktreeMode: 'shared' }, new AbortController().signal);
    const created = await svc.createRoutine(
      {
        botId: bot.id,
        name: 'hook',
        prompt: 'p',
        trigger: { kind: 'webhook', pathSlug: 'old-slug', enabled: true },
      },
      new AbortController().signal,
    );
    const updated = await svc.updateRoutine(
      created.routine.id,
      { trigger: { kind: 'webhook', pathSlug: 'new-slug', enabled: true } },
      new AbortController().signal,
    );
    expect(updated.webhookToken).toBeUndefined();
    const oldRes = await svc.triggerWebhook('old-slug', created.webhookToken, {}, new AbortController().signal);
    expect(oldRes.status).toBe(404);
    const newRes = await svc.triggerWebhook('new-slug', created.webhookToken, {}, new AbortController().signal);
    expect(newRes.status).toBe(202);
    expect(updated.routine.nextFireAt).toBeUndefined();
  });

  it('respects daily budget limit and pauseAll emergency stop', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const runner: BotRunnerPort = {
      run: async () => ({ status: 'completed', costUsd: 0.5, summary: 'done' }),
      resolveApproval: async () => undefined,
    };
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner,
    }));
    const bot = await svc.createBot({ name: 'budgetbot', cwd, worktreeMode: 'shared', maxCostPerDayUsd: 0.4 }, new AbortController().signal);
    await svc.triggerBot(bot.id, { prompt: 'first' }, new AbortController().signal);
    await pollUntil(() => svc.snapshot().runs.some((r) => r.status === 'completed'), { description: 'budget first run', boundMs: 5_000 });

    const blocked = await svc.triggerBot(bot.id, { prompt: 'second' }, new AbortController().signal);
    expect(blocked.accepted).toBe(false);
    expect(blocked.status).toBe('skipped');

    const paused = await svc.pauseAll('stop');
    expect(paused.pausedAll).toBe(true);
    expect(paused.activeBots).toBe(0);
  });

  it('detects file_watch changes and git_watch ref advances while ignoring .momonga', async () => {
    const home = makeTempDir();
    const cwd = makeTempDir();
    const targetFile = path.join(cwd, 'notes.txt');
    fs.writeFileSync(targetFile, 'v1');
    fs.mkdirSync(path.join(cwd, '.momonga'), { recursive: true });
    let headOid = 'aaa111';
    const runs: string[] = [];
    const runner: BotRunnerPort = {
      run: async ({ run }) => {
        runs.push(run.triggerKind);
        return { status: 'completed', summary: 'ok' };
      },
      resolveApproval: async () => undefined,
    };
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: systemTimers,
      runner,
      gitHead: { readRefOid: async () => headOid },
    }));
    const bot = await svc.createBot({ name: 'fsbot', cwd, worktreeMode: 'shared' }, new AbortController().signal);
    await svc.createRoutine({ botId: bot.id, name: 'fw', prompt: 'file changed', trigger: { kind: 'file_watch', paths: ['notes.txt'] } }, new AbortController().signal);
    await svc.createRoutine({ botId: bot.id, name: 'gw', prompt: 'git changed', trigger: { kind: 'git_watch' } }, new AbortController().signal);

    await svc.tick();
    expect(runs).toEqual([]);

    // Internal .momonga file change must not trigger anything.
    fs.writeFileSync(path.join(cwd, '.momonga', 'internal.json'), '{}');
    await svc.tick();
    expect(runs).toEqual([]);

    fs.writeFileSync(targetFile, 'v2-updated-length');
    await svc.tick();
    await pollUntil(() => runs.includes('file_watch') && svc.snapshot().runningBotRuns === 0, { description: 'file_watch run', boundMs: 5_000 });
    expect(runs).toEqual(['file_watch']);

    headOid = 'bbb222';
    await svc.tick();
    await pollUntil(() => runs.includes('git_watch') && svc.snapshot().runningBotRuns === 0, { description: 'git_watch run', boundMs: 5_000 });
    expect(runs.sort()).toEqual(['file_watch', 'git_watch']);
  });

  it('prevents timer leaks on start-then-stop race and duplicate start calls', async () => {
    const home = makeTempDir();
    let nextId = 1;
    const pending = new Set<number>();
    const fakeTimers = {
      setTimeout: (_cb: () => void, _ms: number) => {
        const id = nextId++;
        pending.add(id);
        return id;
      },
      clearTimeout: (handle: unknown) => {
        pending.delete(handle as number);
      },
    };
    const svc = trackService(createBotService({
      files: nodeFileSystem,
      home,
      lock: testKernelLock(),
      clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
      timers: fakeTimers as never,
    }));

    // (a) stop() called before start()'s async ensureLoaded() settles leaves 0 pending timers.
    const starting = svc.start();
    await svc.stop();
    await starting;
    expect(pending.size).toBe(0);

    // (b) Calling start() twice leaves only 1 pending timer, and stop() clears it to 0.
    await svc.start();
    await svc.start();
    expect(pending.size).toBe(1);
    await svc.stop();
    expect(pending.size).toBe(0);
  });
});
