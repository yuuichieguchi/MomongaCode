import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES } from '@momonga/config';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import type { RunView } from '../../src/client/views.ts';
import type { FollowHandlers } from '../../src/tui/backend.ts';
import { createBackgroundSessions } from '../../src/tui/background-sessions.ts';
import type { BackgroundNotice, BackgroundSessionState } from '../../src/tui/background-sessions.ts';
import { runView } from '../fake-backend.ts';

const frameOf = (id: number, event: PublicRunEvent): RunEventFrame => ({ id, event: event.type, data: event });

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const setup = () => {
  let clock = 1000;
  const followers = new Map<string, { handlers: FollowHandlers; signal: AbortSignal; resolve(run: RunView): void; reject(err: unknown): void }>();
  const successors = new Map<string, RunView>();
  const changes: ReadonlyMap<string, BackgroundSessionState>[] = [];
  const notices: BackgroundNotice[] = [];
  const settled: string[] = [];
  const errors: unknown[] = [];

  const tracker = createBackgroundSessions({
    planProfiles: PLAN_PROFILES,
    follow: (runId, handlers, signal) =>
      new Promise<RunView>((resolve, reject) => {
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const entry = { handlers, signal, resolve, reject };
        followers.set(runId, entry);
        signal.addEventListener(
          'abort',
          () => {
            if (followers.get(runId) === entry) followers.delete(runId);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      }),
    successor: async (runId) => successors.get(runId),
    now: () => clock,
    onChange: (states) => void changes.push(states),
    onNotice: (notice) => void notices.push(notice),
    onSessionSettled: (sessionId) => void settled.push(sessionId),
    onError: (error) => void errors.push(error),
  });

  const emit = (runId: string, id: number, data: Record<string, unknown>): void => {
    const entry = followers.get(runId);
    if (entry === undefined) throw new Error(`run ${runId} is not watched`);
    entry.handlers.onEvent(frameOf(id, data as PublicRunEvent));
  };

  const emitChild = (runId: string, id: number, data: Record<string, unknown>, agent = 'explore'): void => {
    const entry = followers.get(runId);
    if (entry === undefined) throw new Error(`run ${runId} is not watched`);
    entry.handlers.onChildEvent(frameOf(id, data as PublicRunEvent), agent);
  };

  const finish = (runId: string, run: RunView): void => {
    const entry = followers.get(runId);
    if (entry === undefined) throw new Error(`run ${runId} is not watched`);
    followers.delete(runId);
    entry.resolve(run);
  };

  return { tracker, followers, successors, changes, notices, settled, errors, setClock: (v: number) => void (clock = v), emit, emitChild, finish };
};

describe('createBackgroundSessions', () => {
  it('tracks running -> waiting -> running -> completed and emits notices once per prompt', async () => {
    const { tracker, changes, notices, settled, errors, setClock, emit, finish } = setup();

    tracker.watch('s1', 'r1');
    expect(changes.at(-1)?.get('s1')).toEqual({ sessionId: 's1', runId: 'r1', activity: 'running' });

    emit('r1', 1, { type: 'tool.call', runId: 'r1', sessionId: 's1', step: 1, createdAt: 1000, id: 1, seq: 1, callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash npm test', rawInput: {} });
    emit('r1', 2, { type: 'tool.permission.requested', runId: 'r1', sessionId: 's1', step: 1, createdAt: 1001, id: 2, seq: 2, approvalId: 'ap-1', callId: 'c1', options: [], reason: 'Needs approval' });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('waiting');
    expect(notices).toEqual([{ kind: 'waiting', sessionId: 's1', heading: 'Permission requested: Bash npm test' }]);

    emit('r1', 3, { type: 'tool.permission.resolved', runId: 'r1', sessionId: 's1', step: 1, createdAt: 1002, id: 3, seq: 3, approvalId: 'ap-1', callId: 'c1', optionId: 'o1', resolvedBy: { kind: 'person' } });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('running');

    setClock(4500);
    finish('r1', runView({ id: 'r1', sessionId: 's1', status: 'COMPLETED' }));
    await flushMicrotasks();

    expect(changes.at(-1)?.has('s1')).toBe(false);
    expect(settled).toEqual(['s1']);
    expect(notices).toEqual([
      { kind: 'waiting', sessionId: 's1', heading: 'Permission requested: Bash npm test' },
      { kind: 'done', sessionId: 's1', elapsedMs: 3500 },
    ]);
    expect(errors).toEqual([]);
  });

  it('tracks child subagent approvals and MCP elicitations without colliding on callId', async () => {
    const { tracker, changes, notices, emit, emitChild, finish } = setup();

    tracker.watch('s1', 'r1');
    emitChild('r1', 1, { type: 'tool.call', runId: 'child-1', sessionId: 'child-sess', step: 1, createdAt: 10, id: 1, seq: 1, callId: 'c1', providerCallId: 'p1', name: 'Read', kind: 'read', title: 'Read secret.txt', rawInput: {} });
    emitChild('r1', 2, { type: 'tool.permission.requested', runId: 'child-1', sessionId: 'child-sess', step: 1, createdAt: 11, id: 2, seq: 2, approvalId: 'ap-child', callId: 'c1', options: [], reason: 'Needs approval' });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('waiting');
    expect(notices).toEqual([{ kind: 'waiting', sessionId: 's1', heading: 'Permission requested: Read secret.txt' }]);

    emitChild('r1', 3, { type: 'run.status', runId: 'child-2', sessionId: 'child-sess-2', step: 1, createdAt: 12, id: 3, seq: 3, from: 'QUEUED', to: 'RUNNING' });
    // Child status must not clear pending approval waiting state.
    expect(changes.at(-1)?.get('s1')?.activity).toBe('waiting');

    emitChild('r1', 4, { type: 'tool.permission.resolved', runId: 'child-1', sessionId: 'child-sess', step: 1, createdAt: 13, id: 4, seq: 4, approvalId: 'ap-child', callId: 'c1', optionId: 'o1', resolvedBy: { kind: 'person' } });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('running');

    emit('r1', 4, { type: 'tool.call', runId: 'r1', sessionId: 's1', step: 2, createdAt: 14, id: 4, seq: 4, callId: 'c1', providerCallId: 'p2', name: 'McpTool', kind: 'other', title: 'Ask user', rawInput: {} });
    emit('r1', 5, { type: 'tool.elicitation.requested', runId: 'r1', sessionId: 's1', step: 2, createdAt: 15, id: 5, seq: 5, inputId: 'in-1', callId: 'c1', server: 'jira', requests: [], expiresAt: 9999 });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('waiting');
    expect(notices.at(-1)).toEqual({ kind: 'waiting', sessionId: 's1', heading: 'MCP server jira asks for input (Ask user)' });

    emit('r1', 6, { type: 'tool.elicitation.cancelled', runId: 'r1', sessionId: 's1', step: 2, createdAt: 16, id: 6, seq: 6, inputId: 'in-1', reason: 'withdrawn' });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('running');

    finish('r1', runView({ id: 'r1', sessionId: 's1', status: 'FAILED', error: { code: 'boom', message: 'Network error' } }));
    await flushMicrotasks();
    expect(notices.at(-1)).toEqual({ kind: 'error', sessionId: 's1', reason: 'boom: Network error' });
  });

  it('suppresses duplicate waiting notices for replayed events and knownPromptIds on handoff', async () => {
    const { tracker, changes, notices, emit, finish } = setup();

    tracker.watch('s1', 'r1', {
      initialActivity: 'waiting',
      knownPromptIds: new Set(['ap-1']),
      seenThrough: 3,
    });
    expect(changes.at(-1)?.get('s1')?.activity).toBe('waiting');

    // Replay seq 1..3 including a historical resolved approval and the currently pending ap-1.
    emit('r1', 1, { type: 'tool.permission.requested', runId: 'r1', sessionId: 's1', step: 1, createdAt: 1, id: 1, seq: 1, approvalId: 'ap-old', callId: 'c0', options: [], reason: 'old' });
    emit('r1', 2, { type: 'tool.permission.resolved', runId: 'r1', sessionId: 's1', step: 1, createdAt: 2, id: 2, seq: 2, approvalId: 'ap-old', callId: 'c0', optionId: 'o1', resolvedBy: { kind: 'person' } });
    emit('r1', 3, { type: 'tool.permission.requested', runId: 'r1', sessionId: 's1', step: 1, createdAt: 3, id: 3, seq: 3, approvalId: 'ap-1', callId: 'c1', options: [], reason: 'current' });
    expect(notices).toEqual([]);
    expect(changes.at(-1)?.get('s1')?.activity).toBe('waiting');

    // A genuinely new approval after seenThrough DOES notify.
    emit('r1', 4, { type: 'tool.permission.requested', runId: 'r1', sessionId: 's1', step: 2, createdAt: 4, id: 4, seq: 4, approvalId: 'ap-2', callId: 'c2', options: [], reason: 'new' });
    expect(notices).toEqual([{ kind: 'waiting', sessionId: 's1', heading: 'Permission requested: c2' }]);

    finish('r1', runView({ id: 'r1', sessionId: 's1', status: 'CANCELLED' }));
    await flushMicrotasks();
    // Cancelled runs do not emit a done/error notice.
    expect(notices).toHaveLength(1);
  });

  it('follows queued successor runs before settling', async () => {
    const { tracker, successors, changes, notices, settled, finish } = setup();
    successors.set('r1', runView({ id: 'r2', sessionId: 's1', ordinal: 2, status: 'QUEUED', previousRunId: 'r1' }));

    tracker.watch('s1', 'r1');
    finish('r1', runView({ id: 'r1', sessionId: 's1', status: 'COMPLETED' }));
    await flushMicrotasks();

    expect(changes.at(-1)?.get('s1')).toEqual({ sessionId: 's1', runId: 'r2', activity: 'running' });
    expect(settled).toEqual([]);
    expect(notices).toEqual([]);

    finish('r2', runView({ id: 'r2', sessionId: 's1', ordinal: 2, status: 'COMPLETED' }));
    await flushMicrotasks();

    expect(changes.at(-1)?.has('s1')).toBe(false);
    expect(settled).toEqual(['s1']);
    expect(notices).toEqual([{ kind: 'done', sessionId: 's1', elapsedMs: 0 }]);
  });

  it('unwatch and dispose abort without firing done/error notices, and syncFromList ignores foreground session', async () => {
    const { tracker, followers, changes, notices, errors } = setup();

    tracker.syncFromList(
      [
        { id: 'fg', createdAt: 20, runs: 1, firstPrompt: 'fg', activeRunId: 'r-fg', activity: 'running', activeRunLastSeq: 2 },
        { id: 'bg', createdAt: 10, runs: 1, firstPrompt: 'bg', activeRunId: 'r-bg', activity: 'waiting', activeRunLastSeq: 5 },
      ],
      'fg',
    );
    expect(followers.has('r-fg')).toBe(false);
    expect(followers.has('r-bg')).toBe(true);
    expect(changes.at(-1)?.get('bg')).toEqual({ sessionId: 'bg', runId: 'r-bg', activity: 'waiting' });

    tracker.unwatch('bg');
    await flushMicrotasks();
    expect(followers.has('r-bg')).toBe(false);
    expect(changes.at(-1)?.has('bg')).toBe(false);
    expect(notices).toEqual([]);
    expect(errors).toEqual([]);

    tracker.watch('bg2', 'r-bg2');
    tracker.dispose();
    await flushMicrotasks();
    expect(followers.size).toBe(0);
    expect(notices).toEqual([]);
    expect(errors).toEqual([]);
  });
});
