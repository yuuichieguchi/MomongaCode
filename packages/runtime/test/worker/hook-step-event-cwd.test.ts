import { describe, expect, it } from 'vitest';
import { nodeChildPorts } from '@momonga/tools';
import type { CommandShell } from '@momonga/sandbox';
import { hookRunContextFor } from '../../src/worker/hook-step.ts';
import type { ClaimContext } from '../../src/worker/claim-context.ts';

const contextOverState = (state: { cwd: string }) => {
  const written: unknown[] = [];
  const run = { id: 'r1', sessionId: 's1', parentRunId: null, clientId: null, deadlineAt: 1 };
  const ctx = {
    options: {
      tools: { shellHost: { platform: 'linux', isExecutable: () => true, child: nodeChildPorts() }, markerDir: '/markers', sessionState: () => state },
      clock: { now: () => 0 },
      store: {
        getRun: () => undefined,
        clients: { get: () => undefined },
        hookHost: {
          write: (_session: string, rows: unknown[]) => {
            written.push(...rows);
            return { dropped: [] };
          },
        },
      },
    },
    run,
    journal: { append: () => undefined },
    control: { signal: new AbortController().signal },
  } as unknown as ClaimContext;
  const shell: CommandShell = { description: 'fake-shell', argvOf: (script) => ['/fake/sh', '-c', script], envOf: (env) => ({ ...env }), builtins: new Set<string>() };
  const session = { id: 's1', cwd: '/work', permissionMode: 'manual' };
  const context = hookRunContextFor(ctx, session as never, {} as never, { sandboxPolicy: {}, env: {}, tmpDir: '/tmp/x' } as never, {} as never, shell, 1000, () => undefined, {});
  return { context, written };
};

describe('tool-event hooks take the cwd of the event, not of the batch start (6.5)', () => {
  it('gives an awaited hook the folder the session is in when the event happens', () => {
    const state = { cwd: '/work' };
    const { context } = contextOverState(state);
    expect(context.cwd).toBe('/work');
    state.cwd = '/work/sub';
    expect(context.cwd).toBe('/work/sub');
  });

  it('writes an async row with the folder the session is in when the event happens', async () => {
    const state = { cwd: '/work' };
    const { context, written } = contextOverState(state);
    state.cwd = '/work/sub';
    await context.defer({ event: 'PostToolUse', commands: [{ type: 'command', command: 'echo', async: true }], payload: {}, callId: 'c1', eventId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' });
    expect(written).toEqual([expect.objectContaining({ cwd: '/work/sub', permissionMode: 'manual' })]);
  });
});
