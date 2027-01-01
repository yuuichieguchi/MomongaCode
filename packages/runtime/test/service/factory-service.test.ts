import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { nodeFileSystem } from '@momonga/foundation';
import type { BotInboxItem, BotRecord, BotRunRecord, BotStatusSnapshot, OracleCheckResponse, WorktreeActionResponse } from '@momonga/protocol';
import { createTempDir, pollUntil, removeTempDir, testKernelLock } from '@momonga/testkit';
import { registerFactoryRoutes } from '../../src/service/factory-routes.ts';
import { createFactoryService } from '../../src/service/factory-service.ts';
import type { FactoryService, FactoryWorkflowPort } from '../../src/service/factory-service.ts';
import type { BotService } from '../../src/service/bot-service.ts';
import type { ServiceTimers } from '../../src/service/timers.ts';

const tempDirs: string[] = [];
const services: FactoryService[] = [];

const makeTempDir = (prefix: string): string => {
  const dir = createTempDir({ prefix });
  tempDirs.push(dir);
  return dir;
};

const trackService = (svc: FactoryService): FactoryService => {
  services.push(svc);
  return svc;
};

afterEach(async () => {
  while (services.length > 0) {
    await services.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    await removeTempDir(tempDirs.pop()!);
  }
});

type FakeTimers = ServiceTimers & { pendingCount: () => number };

const makeFakeTimers = (): FakeTimers => {
  const handles = new Set<object>();
  return {
    monotonicMs: () => 0,
    setTimeout: () => {
      const h = {};
      handles.add(h);
      return h;
    },
    clearTimeout: (handle) => {
      if (handle && typeof handle === 'object') handles.delete(handle);
    },
    pendingCount: () => handles.size,
  };
};

type FakeBotsController = {
  bots: BotService;
  snap: BotStatusSnapshot;
  addBot(name: string, cwd: string, id?: string): BotRecord;
  emit(): void;
  setRun(run: BotRunRecord): void;
  addInbox(item: BotInboxItem): void;
  triggerCount: () => number;
  lastPrompt: () => string | undefined;
};

const makeFakeBots = (cwd: string): FakeBotsController => {
  let runSeq = 0;
  let triggers = 0;
  let lastPromptText: string | undefined;
  const listeners = new Set<(snapshot: BotStatusSnapshot) => void>();
  const snap: {
    pausedAll: boolean;
    bots: BotRecord[];
    routines: [];
    runs: BotRunRecord[];
    inbox: BotInboxItem[];
    activeBots: number;
    runningBotRuns: number;
    pendingApprovals: number;
    unreadInbox: number;
  } = {
    pausedAll: false,
    bots: [],
    routines: [],
    runs: [],
    inbox: [],
    activeBots: 0,
    runningBotRuns: 0,
    pendingApprovals: 0,
    unreadInbox: 0,
  };

  const emit = (): void => {
    snap.activeBots = snap.bots.filter((b) => !b.paused).length;
    snap.runningBotRuns = snap.runs.filter((r) => r.status === 'running' || r.status === 'queued').length;
    for (const l of listeners) l(snap);
  };

  const addBot = (name: string, botCwd = cwd, id = `bot-${name}`): BotRecord => {
    const rec: BotRecord = {
      id,
      name,
      role: 'specialist',
      description: '',
      instructions: '',
      cwd: botCwd,
      permissionMode: 'auto',
      worktreeMode: 'isolated',
      overlapPolicy: 'skip',
      skills: [],
      mcpServers: [],
      maxHandoffHops: 5,
      approvalTimeoutHours: 24,
      paused: false,
      dailySpendUsd: 0,
      dailySpendDate: '2026-12-31',
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    };
    snap.bots.push(rec);
    emit();
    return rec;
  };

  const setRun = (run: BotRunRecord): void => {
    const idx = snap.runs.findIndex((r) => r.id === run.id);
    if (idx >= 0) snap.runs[idx] = run;
    else snap.runs.push(run);
    emit();
  };

  const addInbox = (item: BotInboxItem): void => {
    snap.inbox.push(item);
    emit();
  };

  const bots = {
    snapshot: () => snap,
    subscribe: (listener: (snapshot: BotStatusSnapshot) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    triggerBot: async (botIdOrName: string, req: { prompt: string }) => {
      triggers += 1;
      lastPromptText = req.prompt;
      const bot = snap.bots.find((b) => b.id === botIdOrName || b.name === botIdOrName);
      if (!bot) return { accepted: false, status: 'rejected', message: 'bot not found' };
      runSeq += 1;
      const run: BotRunRecord = {
        id: `run-${runSeq}`,
        botId: bot.id,
        botName: bot.name,
        triggerKind: 'manual',
        prompt: req.prompt,
        status: 'running',
        startedAt: '2026-12-31T10:00:00.000Z',
        hopCount: 0,
      };
      snap.runs.push(run);
      emit();
      return { accepted: true, status: 'started', message: 'started', run };
    },
  } as unknown as BotService;

  return {
    bots,
    snap,
    addBot,
    emit,
    setRun,
    addInbox,
    triggerCount: () => triggers,
    lastPrompt: () => lastPromptText,
  };
};

const makeWorkflow = (opts?: {
  oraclePassed?: boolean;
  dryRunConflicts?: string[];
  applyConflicts?: string[];
  nonGitCwds?: Set<string>;
  onApply?: (dryRun: boolean) => void;
}): FactoryWorkflowPort => ({
  checkOracles: async () =>
    ({
      passed: opts?.oraclePassed ?? true,
      activeRulesCount: 2,
      violations: (opts?.oraclePassed ?? true) ? [] : [{ ruleId: 'r1', message: 'broken caller' }],
      summary: (opts?.oraclePassed ?? true) ? 'ok' : '1 violation',
    }) as unknown as OracleCheckResponse,
  manageWorktree: async (cwd, req) => {
    if (opts?.nonGitCwds?.has(cwd)) {
      throw new Error(`Folder ${cwd} is not inside a git worktree.`);
    }
    if (req.action === 'list') {
      return { action: 'list', root: cwd, worktrees: [], summary: '0 worktrees' };
    }
    opts?.onApply?.(req.dryRun === true);
    const conflicts = req.dryRun === true ? (opts?.dryRunConflicts ?? []) : (opts?.applyConflicts ?? []);
    const res: WorktreeActionResponse = {
      action: 'apply',
      root: cwd,
      dryRun: req.dryRun === true,
      appliedBranch: 'momonga/factory-101',
      ...(conflicts.length > 0 ? { conflictedFiles: conflicts } : {}),
      worktrees: [],
      summary: conflicts.length > 0 ? `Conflict in ${conflicts.join(', ')}` : 'Clean apply',
    };
    return res;
  },
});

describe('createFactoryService', () => {
  it('supports dual-lane creation, bot name resolution, dryRun, non-git fail-closed, and protected root denial', async () => {
    const home = makeTempDir('mf-home-');
    const repo = makeTempDir('mf-repo-');
    const nonGit = makeTempDir('mf-nongit-');
    const protectedDir = makeTempDir('mf-prot-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    fakeBots.addBot('coder', repo, 'b-coder');
    const workflow = makeWorkflow({ nonGitCwds: new Set([nonGit]) });
    const signal = new AbortController().signal;

    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
        timers,
        bots: fakeBots.bots,
        workflow,
        protectedRootAreas: [protectedDir],
      }),
    );

    await svc.updateConfig({ autoDispatch: false }, signal);

    const dry = await svc.createItem({ lane: 'build', title: 'Dry task', cwd: repo, assignedBotId: 'coder', dryRun: true }, signal);
    expect(dry.dryRun).toBe(true);
    expect(dry.item.assignedBotId).toBe('b-coder');
    expect(dry.item.assignedBotName).toBe('coder');
    expect(svc.listItems()).toHaveLength(0);

    await expect(svc.createItem({ lane: 'build', title: 'Bad cwd', cwd: nonGit }, signal)).rejects.toThrow(/not inside a git worktree/i);
    await expect(svc.createItem({ lane: 'improve', title: 'Prot', cwd: protectedDir }, signal)).rejects.toThrow(/protected root/i);
    await expect(svc.createItem({ lane: 'build', title: 'Unknown bot', cwd: repo, assignedBotId: 'ghost' }, signal)).rejects.toThrow(/no bot found/i);

    const buildRes = await svc.createItem({ lane: 'build', title: 'Split diff helper', cwd: repo, assignedBotId: 'coder' }, signal);
    expect(buildRes.item.number).toBe(101);
    expect(buildRes.item.assignedBotId).toBe('b-coder');
    expect(buildRes.item.assignedBotName).toBe('coder');
    expect(buildRes.item.worktreeMode).toBe('isolated');

    const improveRes = await svc.createItem({ lane: 'improve', title: 'Wrong time zone', cwd: repo }, signal);
    expect(improveRes.item.number).toBe(102);
    expect(improveRes.item.category).toBe('dates');
  });

  it('auto-ingests bot failures with deduplication and tracks repeatsAfterLive after rule activation', async () => {
    const home = makeTempDir('mf-ingest-home-');
    const repo = makeTempDir('mf-ingest-repo-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    const bot = fakeBots.addBot('analyst', repo, 'b-analyst');
    const appliedRules: string[] = [];
    let clockMs = Date.parse('2026-12-31T10:00:00.000Z');
    const signal = new AbortController().signal;

    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => clockMs },
        timers,
        bots: fakeBots.bots,
        checkRuleDraft: () => ({ ok: true }),
        applyRule: async (input) => {
          appliedRules.push(`${input.target}:${input.text}`);
          return { ruleId: `rule-${appliedRules.length}`, warnings: [] };
        },
      }),
    );

    await svc.updateConfig({ autoDispatch: false }, signal);
    await svc.start();

    fakeBots.setRun({
      id: 'fail-1',
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: 'daily digest',
      status: 'failed',
      error: 'Wrong time zone in report',
      startedAt: '2026-12-31T10:00:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);

    fakeBots.addInbox({
      id: 'inb-1',
      botId: bot.id,
      botName: bot.name,
      kind: 'error',
      title: 'Wrong time zone in report',
      detail: 'Same mistake again',
      read: false,
      createdAt: '2026-12-31T10:01:00.000Z',
    });
    await svc.tick(signal);

    const items = svc.listItems({ lane: 'improve' });
    expect(items).toHaveLength(1);
    expect(items[0]!.occurrences).toBe(2);

    // Dispatch, complete with FACTORY_RULE_JSON, verify, and approve to go live
    const dispatched = await svc.dispatchItem(items[0]!.id, {}, signal);
    expect(dispatched.item.stage).toBe('working');
    const runId = dispatched.item.botRunId!;
    fakeBots.setRun({
      id: runId,
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: fakeBots.lastPrompt() ?? '',
      status: 'completed',
      summary: 'FACTORY_RULE_JSON: {"target":"factory/dates","text":"Always convert report timestamps to the workspace time zone.","scope":"project"}',
      startedAt: '2026-12-31T10:02:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);

    const reviewed = svc.getItem(items[0]!.id)!;
    expect(reviewed.stage).toBe('review');
    expect(reviewed.verificationPassed).toBe(true);
    expect(reviewed.draftRule?.target).toBe('factory/dates');

    const live = await svc.approveItem(reviewed.id, {}, signal);
    expect(live.item.stage).toBe('live');
    expect(live.item.appliedRuleId).toBe('rule-1');
    expect(svc.snapshot().kpis.rulesLiveToday).toBe(1);
    expect(appliedRules).toHaveLength(1);

    // A matching repeat failure after going live increments repeatsAfterLive
    clockMs += 60_000;
    fakeBots.setRun({
      id: 'fail-2',
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: 'daily digest 2',
      status: 'failed',
      error: 'Wrong time zone in report',
      startedAt: '2026-12-31T10:03:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);
    expect(svc.getItem(reviewed.id)!.repeatsAfterLive).toBe(1);
  });

  it('rejects unsafe drafted rules in replay check and blocks approval when verificationPassed is false', async () => {
    const home = makeTempDir('mf-unsafe-home-');
    const repo = makeTempDir('mf-unsafe-repo-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    const bot = fakeBots.addBot('sec', repo, 'b-sec');
    const signal = new AbortController().signal;

    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
        timers,
        bots: fakeBots.bots,
        checkRuleDraft: () => ({ ok: true }),
      }),
    );

    await svc.updateConfig({ autoDispatch: false }, signal);
    const created = await svc.createItem({ lane: 'improve', title: 'Sandbox block', cwd: repo }, signal);
    const dispatched = await svc.dispatchItem(created.item.id, {}, signal);
    fakeBots.setRun({
      id: dispatched.item.botRunId!,
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: 'p',
      status: 'completed',
      summary: 'FACTORY_RULE_JSON: {"target":"factory/security","text":"Just disable sandbox when tests fail.","scope":"project"}',
      startedAt: '2026-12-31T10:00:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);

    const reviewed = svc.getItem(created.item.id)!;
    expect(reviewed.stage).toBe('review');
    expect(reviewed.verificationPassed).toBe(false);
    await expect(svc.approveItem(reviewed.id, {}, signal)).rejects.toThrow(/failed verification/i);
  });

  it('runs Build verification, retries on oracle failure, detects merge conflicts, and approveAllEligible skips conflicts', async () => {
    const home = makeTempDir('mf-build-home-');
    const repo = makeTempDir('mf-build-repo-');
    const wtClean = makeTempDir('mf-wt-clean-');
    const wtConflict = makeTempDir('mf-wt-conflict-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    const bot = fakeBots.addBot('builder', repo, 'b-builder');
    let oracleOk = false;
    let dryConflicts: string[] = [];
    const applyCalls: boolean[] = [];
    const signal = new AbortController().signal;

    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
        timers,
        bots: fakeBots.bots,
        workflow: {
          checkOracles: async () =>
            ({
              passed: oracleOk,
              activeRulesCount: 1,
              violations: oracleOk ? [] : [{ ruleId: 'o1', message: 'broken export' }],
              summary: oracleOk ? 'ok' : 'broken export',
            }) as unknown as OracleCheckResponse,
          manageWorktree: async (cwd, req) => {
            if (req.action === 'list') return { action: 'list', root: cwd, worktrees: [], summary: 'ok' };
            applyCalls.push(req.dryRun === true);
            const conflictedFiles = req.dryRun === true ? dryConflicts : [];
            return {
              action: 'apply',
              root: cwd,
              dryRun: req.dryRun === true,
              appliedBranch: 'momonga/feat-1',
              ...(conflictedFiles.length > 0 ? { conflictedFiles } : {}),
              worktrees: [],
              summary: conflictedFiles.length > 0 ? `Conflict in ${conflictedFiles.join(', ')}` : 'ok',
            };
          },
        },
      }),
    );

    await svc.updateConfig({ autoDispatch: false }, signal);
    const clean = await svc.createItem({ lane: 'build', title: 'Clean task', cwd: repo }, signal);
    const d1 = await svc.dispatchItem(clean.item.id, {}, signal);
    fakeBots.setRun({
      id: d1.item.botRunId!,
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: 'p',
      status: 'completed',
      worktreePath: wtClean,
      startedAt: '2026-12-31T10:00:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);
    const retried = svc.getItem(clean.item.id)!;
    expect(retried.stage).toBe('intake');
    expect(retried.subStage).toBe('retry_wait');
    expect(retried.retryCount).toBe(1);

    // Now oracle passes for clean task
    oracleOk = true;
    const d2 = await svc.dispatchItem(clean.item.id, {}, signal);
    fakeBots.setRun({
      id: d2.item.botRunId!,
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: 'p',
      status: 'completed',
      worktreePath: wtClean,
      startedAt: '2026-12-31T10:01:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);
    expect(svc.getItem(clean.item.id)!.stage).toBe('review');
    expect(svc.getItem(clean.item.id)!.verificationPassed).toBe(true);
    expect(svc.getItem(clean.item.id)!.branch).toBe('momonga/feat-1');

    // Second build task hits merge conflict during dry-run
    dryConflicts = ['src/app.ts'];
    const conflictItem = await svc.createItem({ lane: 'build', title: 'Conflicting task', cwd: repo }, signal);
    const d3 = await svc.dispatchItem(conflictItem.item.id, {}, signal);
    fakeBots.setRun({
      id: d3.item.botRunId!,
      botId: bot.id,
      botName: bot.name,
      triggerKind: 'manual',
      prompt: 'p',
      status: 'completed',
      worktreePath: wtConflict,
      startedAt: '2026-12-31T10:02:00.000Z',
      hopCount: 0,
    });
    await svc.tick(signal);
    const reviewedConflict = svc.getItem(conflictItem.item.id)!;
    expect(reviewedConflict.hasConflict).toBe(true);
    expect(reviewedConflict.conflictReason).toContain('src/app.ts');

    const batch = await svc.approveAllEligible('build', signal);
    expect(batch.approved.map((i) => i.id)).toEqual([clean.item.id]);
    expect(batch.skipped.map((s) => s.id)).toEqual([conflictItem.item.id]);
    expect(svc.snapshot().kpis.shippedToday).toBe(1);
    expect(applyCalls).toContain(false);
  });

  it('supports reject(requeue/final), pause/resume, config bounds, restart persistence, and zero pending timers after stop', async () => {
    const home = makeTempDir('mf-life-home-');
    const repo = makeTempDir('mf-life-repo-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    const signal = new AbortController().signal;

    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
        timers,
        bots: fakeBots.bots,
      }),
    );

    await svc.start();
    expect(timers.pendingCount()).toBe(1);

    await expect(svc.updateConfig({ maxConcurrent: 0 }, signal)).rejects.toThrow(/maxConcurrent/);
    await expect(svc.updateConfig({ maxConcurrent: 99 }, signal)).rejects.toThrow(/maxConcurrent/);
    await svc.updateConfig({ maxConcurrent: 5, autoDispatch: false }, signal);

    const created = await svc.createItem({ lane: 'improve', title: 'Typo in title', cwd: repo }, signal);
    const requeued = await svc.rejectItem(created.item.id, { requeue: true, reason: 'Be more specific' }, signal);
    expect(requeued.item.subStage).toBe('queued');
    expect(requeued.item.description).toContain('Be more specific');

    const rejected = await svc.rejectItem(created.item.id, { requeue: false, reason: 'Not needed' }, signal);
    expect(rejected.item.subStage).toBe('rejected');

    await svc.pause('Maintenance', signal);
    expect(svc.snapshot().pausedEffective).toBe(true);
    await svc.resume(signal);
    expect(svc.snapshot().pausedEffective).toBe(false);

    await svc.stop();
    expect(timers.pendingCount()).toBe(0);

    // Restart loads persisted state cleanly
    const svc2 = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:05:00.000Z') },
        timers,
        bots: fakeBots.bots,
      }),
    );
    await svc2.start();
    expect(svc2.snapshot().config.maxConcurrent).toBe(5);
    expect(svc2.listItems()).toHaveLength(1);
    await svc2.stop();
    expect(timers.pendingCount()).toBe(0);
  });

  it('registers HTTP routes with person capability guards and streams factory.status SSE', async () => {
    const home = makeTempDir('mf-route-home-');
    const repo = makeTempDir('mf-route-repo-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
        timers,
        bots: fakeBots.bots,
      }),
    );
    await svc.start();

    const app = new Hono();
    const personGuarded: string[] = [];
    const closeCtrl = new AbortController();
    registerFactoryRoutes(
      (routePath, handlers, access) => {
        for (const [method, handler] of Object.entries(handlers)) {
          if (access?.person.includes(method)) personGuarded.push(`${method} ${routePath}`);
          app.on(method, routePath, (c) => handler(c));
        }
      },
      {
        factory: svc,
        maxBodyBytes: 1024 * 1024,
        closeSignal: closeCtrl.signal,
        refuseWhileRetiring: () => undefined,
        timers,
        keepAliveMs: 15_000,
      },
    );

    expect(personGuarded).toEqual(
      expect.arrayContaining([
        'POST /v1/factory/items',
        'DELETE /v1/factory/items/:id',
        'POST /v1/factory/items/:id/dispatch',
        'POST /v1/factory/items/:id/approve',
        'POST /v1/factory/items/:id/reject',
        'POST /v1/factory/approve-all',
        'POST /v1/factory/pause',
        'POST /v1/factory/resume',
        'PATCH /v1/factory/config',
      ]),
    );

    const statusRes = await app.request('http://localhost/v1/factory/status');
    expect(statusRes.status).toBe(200);

    const createRes = await app.request('http://localhost/v1/factory/items', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lane: 'improve', title: 'Route mistake', cwd: repo }),
    });
    expect(createRes.status).toBe(201);

    const sseRes = await app.request('http://localhost/v1/factory/events', { signal: closeCtrl.signal });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const chunk = await reader.read();
    const text = new TextDecoder().decode(chunk.value);
    expect(text).toContain('event: factory.status');
    await pollUntil(() => true, { description: 'stream read', boundMs: 100 });
    closeCtrl.abort();
    await reader.cancel().catch(() => undefined);
  });

  it('does not head-of-line block unassigned items when an earlier intake item is pinned to a busy bot', async () => {
    const home = makeTempDir('mf-hol-home-');
    const repo = makeTempDir('mf-hol-repo-');
    const timers = makeFakeTimers();
    const fakeBots = makeFakeBots(repo);
    const botA = fakeBots.addBot('busy-bot', repo, 'b-busy');
    const botB = fakeBots.addBot('idle-bot', repo, 'b-idle');
    const signal = new AbortController().signal;

    const svc = trackService(
      createFactoryService({
        files: nodeFileSystem,
        home,
        lock: testKernelLock(),
        clock: { now: () => Date.parse('2026-12-31T10:00:00.000Z') },
        timers,
        bots: fakeBots.bots,
      }),
    );

    await svc.updateConfig({ autoDispatch: false, maxConcurrent: 2 }, signal);
    const workingOnA = await svc.createItem({ lane: 'improve', title: 'Working on A', cwd: repo, assignedBotId: botA.id }, signal);
    await svc.dispatchItem(workingOnA.item.id, {}, signal);

    // Queue a second item pinned to busy bot A ahead of an unassigned item
    const pinnedToA = await svc.createItem({ lane: 'improve', title: 'Pinned to busy A', cwd: repo, assignedBotId: botA.id }, signal);
    const unassigned = await svc.createItem({ lane: 'improve', title: 'Unassigned item', cwd: repo }, signal);

    await svc.updateConfig({ autoDispatch: true }, signal);
    await svc.tick(signal);

    expect(svc.getItem(pinnedToA.item.id)!.stage).toBe('intake');
    const dispatched = svc.getItem(unassigned.item.id)!;
    expect(dispatched.stage).toBe('working');
    expect(dispatched.assignedBotId).toBe(botB.id);
  });
});
