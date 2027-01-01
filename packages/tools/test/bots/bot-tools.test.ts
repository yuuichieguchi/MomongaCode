import { describe, expect, it } from 'vitest';
import { BOT_MANAGE_ACTIONS, BOT_MANAGE_TOOL_NAME, createBotTools } from '../../src/bots/tools.ts';

const stubPort = (opts?: { onHandoff?: (req: Record<string, unknown>) => void }) => ({
  status: () => ({
    pausedAll: false,
    bots: [],
    routines: [],
    runs: [],
    inbox: [],
    activeBots: 0,
    runningBotRuns: 0,
    pendingApprovals: 0,
    unreadInbox: 0,
  }),
  getBot: () => undefined,
  listRoutinesFor: () => [],
  listInbox: () => [],
  createRoutine: async (req: Record<string, unknown>) => ({ routine: { id: 'r1', ...req }, dryRun: req['dryRun'] === true, nextFirePreviews: ['2027-01-01T00:00:00.000Z'] }) as never,
  updateRoutine: async (id: string, req: Record<string, unknown>) => ({ routine: { id, ...req }, dryRun: req['dryRun'] === true, nextFirePreviews: [] }) as never,
  triggerBot: async (bot: string, req: Record<string, unknown>) => ({ accepted: true, dryRun: req['dryRun'] === true, status: 'dry_run', message: `would run ${bot}` }) as never,
  handoff: async (req: Record<string, unknown>) => {
    opts?.onHandoff?.(req);
    return { accepted: true, dryRun: req['dryRun'] === true, status: 'dry_run', message: `would hand off to ${String(req['toBot'])}` } as never;
  },
});

describe('BotManage tool', () => {
  it('is optional, deferred by default, write side-effect, planModePerCall, and excludes human-only actions', () => {
    const [tool] = createBotTools({ port: stubPort() });
    expect(tool?.name).toBe(BOT_MANAGE_TOOL_NAME);
    expect(tool?.tier).toBe('optional');
    expect(tool?.deferByDefault).toBe(true);
    expect(tool?.sideEffect).toBe('write');
    expect(tool?.planModePerCall).toBe(true);
    expect(BOT_MANAGE_ACTIONS).not.toContain('approve');
    expect(BOT_MANAGE_ACTIONS).not.toContain('delete_bot');
    expect(BOT_MANAGE_ACTIONS).not.toContain('resume_all');
    expect(BOT_MANAGE_ACTIONS).not.toContain('set_permission_mode');
  });

  it('executes status and dryRun trigger_run/create_routine with valid triggerKind schedule', async () => {
    const [tool] = createBotTools({ port: stubPort() });
    const ctx = { signal: new AbortController().signal } as never;

    const statusRes = await tool!.execute({ action: 'status' } as never, ctx, undefined);
    if (statusRes.status !== 'completed') throw new Error(`expected completed, got ${statusRes.status}`);
    expect(statusRes.output).toContain('"pausedAll": false');

    const routineRes = await tool!.execute(
      {
        action: 'create_routine',
        bot: 'reviewer',
        name: 'daily',
        prompt: 'check tests',
        triggerKind: 'schedule',
        cron: '0 9 * * *',
        dryRun: true,
      } as never,
      ctx,
      undefined,
    );
    if (routineRes.status !== 'completed') throw new Error(`expected completed, got ${routineRes.status}`);
    expect(routineRes.output).toContain('"dryRun": true');
  });

  it('rejects unknown triggerKind, paused: false, and unsafe watchPaths', async () => {
    const [tool] = createBotTools({ port: stubPort() });
    const ctx = { signal: new AbortController().signal } as never;

    await expect(
      tool!.execute(
        {
          action: 'create_routine',
          bot: 'reviewer',
          name: 'bad',
          prompt: 'x',
          triggerKind: 'cron',
          cron: '0 9 * * *',
        } as never,
        ctx,
        undefined,
      ),
    ).rejects.toThrow(/triggerKind/i);

    await expect(
      tool!.execute({ action: 'update_routine', routineId: 'r1', paused: false } as never, ctx, undefined),
    ).rejects.toThrow(/unpausing|human/i);

    for (const unsafe of ['/etc/passwd', '../secret', '.git/config', '.momonga/settings.json']) {
      await expect(
        tool!.execute(
          {
            action: 'create_routine',
            bot: 'reviewer',
            name: 'fw',
            prompt: 'x',
            triggerKind: 'file_watch',
            watchPaths: [unsafe],
          } as never,
          ctx,
          undefined,
        ),
      ).rejects.toThrow();
    }
  });

  it('uses server-derived currentBotId and currentHopCount for handoff', async () => {
    let seen: Record<string, unknown> | undefined;
    const [tool] = createBotTools({
      port: stubPort({ onHandoff: (req) => { seen = req; } }),
      currentBotId: 'server-bot-id',
      currentHopCount: 3,
    });
    const ctx = { signal: new AbortController().signal } as never;
    const res = await tool!.execute(
      { action: 'handoff', toBot: 'reviewer', prompt: 'continue', hopCount: 0 } as never,
      ctx,
      undefined,
    );
    if (res.status !== 'completed') throw new Error(`expected completed, got ${res.status}`);
    expect(seen?.['fromBotId']).toBe('server-bot-id');
    expect(seen?.['hopCount']).toBe(3);
  });
});
