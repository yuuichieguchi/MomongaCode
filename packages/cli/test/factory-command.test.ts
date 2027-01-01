import { describe, expect, it } from 'vitest';
import {
  factoryAddCommand,
  factoryApproveCommand,
  factoryConfigCommand,
  factoryDispatchCommand,
  factoryListCommand,
  factoryRejectCommand,
  formatFactoryItem,
  formatFactoryStatus,
} from '../src/commands/factory.ts';
import type { CliPorts } from '../src/ports.ts';
import { DEFAULT_SLASH_COMMANDS } from '../src/tui/commands/index.ts';

const makePorts = (): CliPorts =>
  ({
    cwd: '/tmp/repo',
    interrupt: new AbortController().signal,
    stdout: { write: () => true },
    stderr: { write: () => true },
  }) as unknown as CliPorts;

describe('factory CLI & TUI command', () => {
  it('registers /factory slash command with all expected subcommands', () => {
    const cmd = DEFAULT_SLASH_COMMANDS.find((c) => c.name === 'factory');
    expect(cmd).toBeDefined();
    const names = cmd?.subcommands?.map((s) => s.name) ?? [];
    expect(names).toEqual(
      expect.arrayContaining(['status', 'list', 'add', 'mistake', 'dispatch', 'approve', 'reject', 'pause', 'resume', 'config']),
    );
  });

  it('validates CLI arguments before connecting to runtime', async () => {
    const ports = makePorts();
    const paths = {} as never;

    await expect(factoryAddCommand(ports, paths, { lane: 'build', title: '   ', dryRun: false, json: false })).rejects.toThrow(/empty/i);
    await expect(factoryAddCommand(ports, paths, { lane: 'improve', title: 'x', category: 'bogus', dryRun: false, json: false })).rejects.toThrow(/category/i);
    await expect(factoryListCommand(ports, paths, { lane: 'invalid', json: false })).rejects.toThrow(/lane/i);
    await expect(factoryDispatchCommand(ports, paths, '  ', { dryRun: false, json: false })).rejects.toThrow(/required/i);
    await expect(factoryApproveCommand(ports, paths, undefined, { all: false, json: false })).rejects.toThrow(/--all/);
    await expect(factoryApproveCommand(ports, paths, undefined, { all: true, lane: 'nope', json: false })).rejects.toThrow(/lane/i);
    await expect(factoryRejectCommand(ports, paths, '', { requeue: false, json: false })).rejects.toThrow(/required/i);
    await expect(factoryConfigCommand(ports, paths, { maxConcurrent: '0', json: false })).rejects.toThrow(/max-concurrent/i);
    await expect(factoryConfigCommand(ports, paths, { maxConcurrent: '13', json: false })).rejects.toThrow(/max-concurrent/i);
  });

  it('formats Factory status and item cleanly', () => {
    const item = {
      id: 'it-1',
      number: 101,
      lane: 'improve' as const,
      stage: 'review' as const,
      subStage: 'ready_for_approval' as const,
      title: 'Wrong time zone',
      description: 'Digest used UTC.',
      category: 'dates' as const,
      cwd: '/tmp/repo',
      assignedBotId: 'b1',
      assignedBotName: 'Scheduler',
      occurrences: 3,
      repeatsAfterLive: 0,
      sourceBotRunIds: [],
      draftRule: { kind: 'rule' as const, target: 'factory/dates', text: 'Use local TZ.', scope: 'project' as const },
      verificationPassed: true,
      verificationChecks: [{ kind: 'replay' as const, passed: true, summary: 'Passed on 3 runs.' }],
      hasConflict: false,
      progressPct: 100,
      retryCount: 0,
      createdAt: '2026-12-31T00:00:00.000Z',
      updatedAt: '2026-12-31T00:00:00.000Z',
    };

    const statusText = formatFactoryStatus({
      config: { autoDispatch: true, maxConcurrent: 3, paused: false, scheduleEnabled: true },
      pausedEffective: false,
      kpis: {
        repeatsPerHour: 4,
        rulesLiveToday: 2,
        shippedToday: 1,
        toApproveCount: 1,
        eligibleBatchApproveCount: 1,
        workingCount: 0,
        intakeCount: 0,
        liveTotal: 3,
      },
      team: [
        {
          botId: 'b1',
          botName: 'Scheduler',
          role: 'specialist',
          paused: false,
          busy: true,
          activeItemId: 'it-1',
          activeItemNumber: 101,
          progressPct: 65,
          completedCount: 2,
        },
      ],
      items: [item],
      trend: [],
      updatedAt: '2026-12-31T00:00:00.000Z',
    });

    expect(statusText).toContain('MomongaFactory');
    expect(statusText).toContain('Scheduler (specialist)');
    expect(statusText).toContain('#101');
    expect(statusText).toContain('[verified]');

    const itemText = formatFactoryItem(item);
    expect(itemText).toContain('draftRule: [project] factory/dates: Use local TZ.');
    expect(itemText).toContain('pass replay: Passed on 3 runs.');
  });
});
