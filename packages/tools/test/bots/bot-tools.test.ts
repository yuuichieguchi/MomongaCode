import { describe, expect, it } from 'vitest';
import { BOT_MANAGE_ACTIONS, BOT_MANAGE_TOOL_NAME, createBotTools } from '../../src/bots/tools.ts';

const stubPort = () => ({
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
  handoff: async (req: Record<string, unknown>) => ({ accepted: true, dryRun: req['dryRun'] === true, status: 'dry_run', message: `would hand off to ${String(req['toBot'])}` }) as never,
});

describe('BotManage tool', () => {
  it('is optional, deferred by default, and excludes human-only governance actions', () => {
    const [tool] = createBotTools({ port: stubPort() });
    expect(tool?.name).toBe(BOT_MANAGE_TOOL_NAME);
    expect(tool?.tier).toBe('optional');
    expect(tool?.deferByDefault).toBe(true);
    expect(BOT_MANAGE_ACTIONS).not.toContain('approve');
    expect(BOT_MANAGE_ACTIONS).not.toContain('delete_bot');
    expect(BOT_MANAGE_ACTIONS).not.toContain('resume_all');
    expect(BOT_MANAGE_ACTIONS).not.toContain('set_permission_mode');
  });

  it('executes status and dryRun trigger_run/create_routine cleanly', async () => {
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
        triggerKind: 'cron',
        cron: '0 9 * * *',
        dryRun: true,
      } as never,
      ctx,
      undefined,
    );
    if (routineRes.status !== 'completed') throw new Error(`expected completed, got ${routineRes.status}`);
    expect(routineRes.output).toContain('"dryRun": true');
  });
});
