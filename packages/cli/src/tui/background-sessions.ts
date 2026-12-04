import type { PlanProfiles } from '@momonga/config';
import { isOpaqueEvent, unknownEffectTitle } from '@momonga/protocol';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunView } from '../client/views.ts';
import { endReasonLines } from '../run/headless.ts';
import type { FollowHandlers } from './backend.ts';
import { approvalHeading, elicitationHeading } from './screen/prompt-panel.tsx';
import type { SessionActivity, SessionSummary } from './session-list.ts';

export type BackgroundSessionState = {
  readonly sessionId: string;
  readonly runId: string;
  readonly activity: SessionActivity;
};

export type BackgroundNotice =
  | { readonly kind: 'waiting'; readonly sessionId: string; readonly heading: string }
  | { readonly kind: 'done'; readonly sessionId: string; readonly elapsedMs: number }
  | { readonly kind: 'error'; readonly sessionId: string; readonly reason: string | undefined };

export type BackgroundWatchOptions = {
  readonly initialActivity?: SessionActivity;
  readonly knownPromptIds?: ReadonlySet<string>;
  readonly seenThrough?: number;
};

export type BackgroundSessionsPorts = {
  readonly planProfiles: PlanProfiles;
  follow(runId: string, handlers: FollowHandlers, signal: AbortSignal): Promise<RunView>;
  successor(runId: string): Promise<RunView | undefined>;
  now(): number;
  onChange(states: ReadonlyMap<string, BackgroundSessionState>): void;
  onNotice(notice: BackgroundNotice): void;
  onSessionSettled(sessionId: string): void;
  onError(error: unknown): void;
};

export type BackgroundSessions = {
  watch(sessionId: string, runId: string, options?: BackgroundWatchOptions): void;
  unwatch(sessionId: string): void;
  syncFromList(listed: readonly SessionSummary[], foregroundSessionId: string | undefined): void;
  dispose(): void;
};

const isAbortedError = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

const qualifiedCallId = (runId: string, callId: string): string => `${runId}/${callId}`;

const permissionHeading = (runId: string, callId: string, toolTitles: ReadonlyMap<string, string>): string =>
  approvalHeading({}, toolTitles.get(qualifiedCallId(runId, callId)) ?? callId);

const unknownHeading = (runId: string, callIds: readonly string[], toolTitles: ReadonlyMap<string, string>): string =>
  unknownEffectTitle(callIds.map((callId) => ({ title: toolTitles.get(qualifiedCallId(runId, callId)) ?? callId })));

const promptTitleOf = (runId: string, server: string, callId: string, toolTitles: ReadonlyMap<string, string>): string =>
  elicitationHeading({ server }, toolTitles.get(qualifiedCallId(runId, callId)) ?? callId);

/**
 * Tracks active runs for sessions that are not currently in the foreground,
 * updating their sidebar activity (`running` vs `waiting`) and emitting
 * attention notices when they wait for approval/input, complete, or fail.
 */
export const createBackgroundSessions = (ports: BackgroundSessionsPorts): BackgroundSessions => {
  const watched = new Map<string, { runId: string; controller: AbortController }>();
  const states = new Map<string, BackgroundSessionState>();

  const emitChange = (): void => {
    ports.onChange(new Map(states));
  };

  const setActivity = (sessionId: string, runId: string, activity: SessionActivity): void => {
    const current = states.get(sessionId);
    if (current !== undefined && current.runId === runId && current.activity === activity) return;
    states.set(sessionId, { sessionId, runId, activity });
    emitChange();
  };

  const removeSession = (sessionId: string, controller: AbortController): void => {
    if (watched.get(sessionId)?.controller !== controller) return;
    watched.delete(sessionId);
    if (states.delete(sessionId)) emitChange();
  };

  const trackRunChain = async (
    sessionId: string,
    initialRunId: string,
    controller: AbortController,
    options: BackgroundWatchOptions,
  ): Promise<void> => {
    const { signal } = controller;
    let currentRunId = initialRunId;
    let seenThrough = options.seenThrough ?? 0;
    const notifiedIds = new Set<string>(options.knownPromptIds);
    const startedAt = ports.now();

    try {
      for (;;) {
        const pendingIds = new Set<string>();
        const toolTitles = new Map<string, string>();
        const replayedChildRuns = new Set<string>();
        const childBacklogs = new Map<string, number>();
        let runStatusWaiting = false;

        const updateWaitingActivity = (): void => {
          if (signal.aborted) return;
          setActivity(sessionId, currentRunId, pendingIds.size > 0 || runStatusWaiting ? 'waiting' : 'running');
        };

        const handleEvent = (event: PublicRunEvent, isReplay: boolean, syncActivity: boolean, isChild: boolean): void => {
          if (signal.aborted) return;
          switch (event.type) {
            case 'tool.call':
              toolTitles.set(qualifiedCallId(event.runId, event.callId), event.title);
              return;
            case 'tool.waiting':
              if (!isChild && isReplay && event.awaits.kind === 'run') replayedChildRuns.add(event.awaits.runId);
              if (syncActivity) updateWaitingActivity();
              return;
            case 'tool.permission.requested':
              pendingIds.add(event.approvalId);
              if (syncActivity) updateWaitingActivity();
              if (!isReplay && !notifiedIds.has(event.approvalId)) {
                notifiedIds.add(event.approvalId);
                ports.onNotice({ kind: 'waiting', sessionId, heading: permissionHeading(event.runId, event.callId, toolTitles) });
              }
              return;
            case 'tool.unknown.requested':
              pendingIds.add(event.approvalId);
              if (syncActivity) updateWaitingActivity();
              if (!isReplay && !notifiedIds.has(event.approvalId)) {
                notifiedIds.add(event.approvalId);
                ports.onNotice({ kind: 'waiting', sessionId, heading: unknownHeading(event.runId, event.callIds, toolTitles) });
              }
              return;
            case 'tool.elicitation.requested':
              pendingIds.add(event.inputId);
              if (syncActivity) updateWaitingActivity();
              if (!isReplay && !notifiedIds.has(event.inputId)) {
                notifiedIds.add(event.inputId);
                ports.onNotice({ kind: 'waiting', sessionId, heading: promptTitleOf(event.runId, event.server, event.callId, toolTitles) });
              }
              return;
            case 'tool.permission.resolved':
            case 'tool.permission.cancelled':
            case 'tool.unknown.resolved':
            case 'tool.unknown.cancelled':
              pendingIds.delete(event.approvalId);
              if (syncActivity) updateWaitingActivity();
              return;
            case 'tool.elicitation.resolved':
            case 'tool.elicitation.cancelled':
              pendingIds.delete(event.inputId);
              if (syncActivity) updateWaitingActivity();
              return;
            case 'run.status':
              if (!isChild) {
                if (event.to === 'WAITING_HUMAN') runStatusWaiting = true;
                else if (event.to === 'RUNNING' || event.to === 'QUEUED' || event.to === 'WAITING_TOOL') runStatusWaiting = false;
              }
              if (syncActivity) updateWaitingActivity();
              return;
            default:
              if (syncActivity) updateWaitingActivity();
              return;
          }
        };

        const run = await ports.follow(
          currentRunId,
          {
            onEvent: (frame) => {
              if (isOpaqueEvent(frame.data)) return;
              handleEvent(frame.data, frame.id <= seenThrough, frame.id >= seenThrough, false);
            },
            onChildEvent: (frame) => {
              if (isOpaqueEvent(frame.data)) return;
              const childRunId = 'runId' in frame.data ? frame.data.runId : undefined;
              const backlog = childRunId === undefined ? 0 : (childBacklogs.get(childRunId) ?? 0);
              const isReplayedChild = childRunId !== undefined && replayedChildRuns.has(childRunId);
              const isChildReplay = isReplayedChild && frame.id <= backlog;
              const syncActivity = !isReplayedChild || frame.id >= backlog;
              handleEvent(frame.data, isChildReplay, syncActivity, true);
            },
            onChildStarted: (_agent, childRunId, backlog) => {
              if (replayedChildRuns.has(childRunId)) childBacklogs.set(childRunId, backlog);
            },
            onChildEnded: () => undefined,
            onReconnecting: () => undefined,
            onDaemonStopping: () => undefined,
          },
          signal,
        );

        if (signal.aborted) return;
        const next = await ports.successor(currentRunId);
        if (signal.aborted) return;
        if (next !== undefined) {
          currentRunId = next.id;
          seenThrough = 0;
          notifiedIds.clear();
          setActivity(sessionId, currentRunId, 'running');
          continue;
        }

        removeSession(sessionId, controller);
        ports.onSessionSettled(sessionId);
        if (run.status === 'COMPLETED') {
          ports.onNotice({ kind: 'done', sessionId, elapsedMs: ports.now() - startedAt });
        } else if (run.status === 'FAILED') {
          ports.onNotice({ kind: 'error', sessionId, reason: endReasonLines(run, 'tui', ports.planProfiles)[0] });
        }
        return;
      }
    } catch (error) {
      if (isAbortedError(error, signal)) return;
      removeSession(sessionId, controller);
      ports.onError(error);
    }
  };

  const watch = (sessionId: string, runId: string, options: BackgroundWatchOptions = {}): void => {
    const existing = watched.get(sessionId);
    if (existing !== undefined) {
      if (existing.runId === runId) return;
      existing.controller.abort();
    }
    const controller = new AbortController();
    watched.set(sessionId, { runId, controller });
    setActivity(sessionId, runId, options.initialActivity ?? 'running');
    void trackRunChain(sessionId, runId, controller, options);
  };

  const unwatch = (sessionId: string): void => {
    const existing = watched.get(sessionId);
    if (existing === undefined) return;
    existing.controller.abort();
    removeSession(sessionId, existing.controller);
  };

  const syncFromList = (listed: readonly SessionSummary[], foregroundSessionId: string | undefined): void => {
    for (const session of listed) {
      if (session.id === foregroundSessionId || session.activeRunId === undefined) continue;
      watch(session.id, session.activeRunId, {
        initialActivity: session.activity ?? 'running',
        ...(session.activeRunLastSeq === undefined ? {} : { seenThrough: session.activeRunLastSeq }),
      });
    }
  };

  const dispose = (): void => {
    for (const entry of watched.values()) entry.controller.abort();
    watched.clear();
    if (states.size > 0) {
      states.clear();
      emitChange();
    }
  };

  return { watch, unwatch, syncFromList, dispose };
};
