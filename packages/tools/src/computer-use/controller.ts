import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionState,
  ComputerUseSessionView,
} from '@momonga/protocol';
import { ToolExecutionError } from '../types.ts';
import { isFocusFallbackAction } from './risk.ts';
import type {
  ComputerUseActDriverResult,
  ComputerUseActInput,
  ComputerUseDriver,
  ComputerUseObserveDriverResult,
  ComputerUseObserveInput,
  ComputerUseWindowInfo,
} from './types.ts';

type SessionRecord = {
  sessionKey: string;
  label: string;
  appName: string;
  bundleId?: string;
  windowId?: number;
  windowTitle?: string;
  state: ComputerUseSessionState;
  resumeWaiters: Set<{ resolve: () => void; reject: (error: Error) => void }>;
  activeControllers: Set<AbortController>;
};

export type ComputerUseController = {
  readonly supported: boolean;
  readonly viewerOpen: boolean;
  doctor(signal: AbortSignal, options?: { prompt?: boolean }): Promise<ComputerUseDoctorView>;
  isAppApproved(appName: string): boolean;
  approveApp(appName: string): void;
  approvedApps(): string[];
  sessions(): ComputerUseSessionView[];
  sessionState(sessionKey: string): ComputerUseSessionState;
  observe(
    sessionKey: string,
    label: string,
    input: ComputerUseObserveInput,
    options: { allowScreenshot: boolean; signal: AbortSignal },
  ): Promise<ComputerUseObserveDriverResult>;
  act(
    sessionKey: string,
    label: string,
    input: ComputerUseActInput,
    options: { signal: AbortSignal },
  ): Promise<ComputerUseActDriverResult>;
  previewAction(preview: ComputerUseActionPreview, signal: AbortSignal): Promise<void>;
  clearPreview(sessionKey: string, signal: AbortSignal): Promise<void>;
  openViewer(signal: AbortSignal): Promise<void>;
  closeViewer(signal: AbortSignal): Promise<void>;
  takeControl(sessionKey?: string, signal?: AbortSignal): Promise<ComputerUseSessionView | undefined>;
  resumeControl(sessionKey?: string, signal?: AbortSignal): Promise<ComputerUseSessionView | undefined>;
  stopSession(sessionKey: string): Promise<void>;
  stopAll(): Promise<void>;
  onStopAll(listener: () => void): () => void;
  dispose(): Promise<void>;
};

const normalizeApp = (name: string): string => name.trim().toLowerCase();

export const createComputerUseController = (driver: ComputerUseDriver): ComputerUseController => {
  const sessions = new Map<string, SessionRecord>();
  const approvedApps = new Map<string, string>();
  const stopAllListeners = new Set<() => void>();
  let viewerOpen = false;
  let viewerExplicitlyClosed = false;
  let openingViewer: Promise<void> | undefined;
  let focusQueue: Promise<void> = Promise.resolve();

  const sessionViewOf = (record: SessionRecord): ComputerUseSessionView => ({
    sessionKey: record.sessionKey,
    label: record.label,
    appName: record.appName,
    ...(record.bundleId === undefined ? {} : { bundleId: record.bundleId }),
    ...(record.windowId === undefined ? {} : { windowId: record.windowId }),
    ...(record.windowTitle === undefined ? {} : { windowTitle: record.windowTitle }),
    state: record.state,
    approvedForSession: record.appName !== '' && approvedApps.has(normalizeApp(record.appName)),
  });

  const ensureSession = (sessionKey: string, label: string, appName = ''): SessionRecord => {
    const existing = sessions.get(sessionKey);
    if (existing !== undefined) {
      if (label !== '' && existing.label !== label) existing.label = label;
      if (appName !== '' && existing.appName === '') existing.appName = appName;
      return existing;
    }
    const created: SessionRecord = {
      sessionKey,
      label,
      appName,
      state: 'active',
      resumeWaiters: new Set(),
      activeControllers: new Set(),
    };
    sessions.set(sessionKey, created);
    return created;
  };

  const syncSessionToDriver = async (record: SessionRecord, signal: AbortSignal): Promise<void> => {
    if (!viewerOpen) return;
    try {
      await driver.updateSession(sessionViewOf(record), signal);
    } catch {
      // Viewer update failures should not mask primary operation errors.
    }
  };

  const ensureViewerAutoOpen = async (signal: AbortSignal): Promise<void> => {
    if (viewerOpen || viewerExplicitlyClosed || !driver.supported) return;
    if (openingViewer !== undefined) {
      await openingViewer;
      return;
    }
    const opening = driver.openViewer(signal).then(() => {
      viewerOpen = true;
    });
    openingViewer = opening;
    try {
      await opening;
    } finally {
      if (openingViewer === opening) openingViewer = undefined;
    }
  };

  const waitIfTakenOver = async (record: SessionRecord, signal: AbortSignal): Promise<void> => {
    while (record.state === 'taken_over') {
      if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new ToolExecutionError('Computer Use action was cancelled');
      await new Promise<void>((resolve, reject) => {
        const entry = {
          resolve: () => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          },
          reject: (error: Error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        };
        const onAbort = (): void => {
          record.resumeWaiters.delete(entry);
          reject(new ToolExecutionError('Computer Use action was cancelled while waiting for Resume'));
        };
        record.resumeWaiters.add(entry);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (record.state === 'stopped') {
      throw new ToolExecutionError('Computer Use was stopped by the user.');
    }
  };

  const runWithSessionSignal = async <T>(
    record: SessionRecord,
    signal: AbortSignal,
    work: (combinedSignal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    if (record.state === 'stopped') throw new ToolExecutionError('Computer Use was stopped by the user.');
    await waitIfTakenOver(record, signal);
    const controller = new AbortController();
    record.activeControllers.add(controller);
    const onParentAbort = (): void => controller.abort(signal.reason);
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onParentAbort, { once: true });
    try {
      return await work(controller.signal);
    } finally {
      signal.removeEventListener('abort', onParentAbort);
      record.activeControllers.delete(controller);
    }
  };

  const runInFocusQueue = <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> => {
    const task = focusQueue.then(async () => {
      if (signal.aborted) throw new ToolExecutionError('Computer Use action was cancelled while waiting for focus lock');
      return work();
    });
    focusQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };

  const verifyWindowAlive = async (
    windowId: number,
    appName: string | undefined,
    signal: AbortSignal,
  ): Promise<ComputerUseWindowInfo> => {
    const windows = await driver.listWindows(signal);
    const match = windows.find((candidate) => candidate.windowId === windowId);
    if (match === undefined) {
      throw new ToolExecutionError(
        `Window ${windowId}${appName ? ` (${appName})` : ''} is no longer open; stopped without touching another app.`,
      );
    }
    if (match.minimized) {
      throw new ToolExecutionError(
        `Window ${windowId} (${match.appName}) is minimized; restore it before acting on it.`,
      );
    }
    return match;
  };

  const targetSessionForControl = (sessionKey?: string): SessionRecord | undefined => {
    if (sessionKey !== undefined) return sessions.get(sessionKey);
    const all = [...sessions.values()];
    return all.at(-1);
  };

  const takeControl = async (sessionKey?: string, signal: AbortSignal = new AbortController().signal): Promise<ComputerUseSessionView | undefined> => {
    const record = targetSessionForControl(sessionKey);
    if (record === undefined) return undefined;
    record.state = 'taken_over';
    if (record.windowId !== undefined) {
      try {
        await driver.focusWindow(record.windowId, signal);
      } catch {
        // Focusing is best-effort if the window was closed concurrently.
      }
    }
    await syncSessionToDriver(record, signal);
    return sessionViewOf(record);
  };

  const resumeControl = async (sessionKey?: string, signal: AbortSignal = new AbortController().signal): Promise<ComputerUseSessionView | undefined> => {
    const targets = sessionKey !== undefined
      ? [sessions.get(sessionKey)].filter((entry): entry is SessionRecord => entry !== undefined)
      : [...sessions.values()].filter((entry) => entry.state === 'taken_over');
    if (targets.length === 0) return undefined;
    for (const record of targets) {
      record.state = 'active';
      for (const waiter of [...record.resumeWaiters]) {
        record.resumeWaiters.delete(waiter);
        waiter.resolve();
      }
      await syncSessionToDriver(record, signal);
    }
    return sessionViewOf(targets[0]!);
  };

  const stopSession = async (sessionKey: string): Promise<void> => {
    const record = sessions.get(sessionKey);
    if (record === undefined) return;
    record.state = 'stopped';
    for (const controller of [...record.activeControllers]) controller.abort(new ToolExecutionError('Computer Use stopped'));
    for (const waiter of [...record.resumeWaiters]) {
      record.resumeWaiters.delete(waiter);
      waiter.reject(new ToolExecutionError('Computer Use was stopped'));
    }
    if (viewerOpen) {
      try {
        await driver.updateSession(sessionViewOf(record), new AbortController().signal);
      } catch {
        // Ignore viewer update failures during stop.
      }
    }
  };

  const stopAll = async (): Promise<void> => {
    for (const key of sessions.keys()) await stopSession(key);
    for (const listener of stopAllListeners) listener();
  };

  const unsubscribe = driver.onEvent((event) => {
    switch (event.type) {
      case 'takeover':
        void takeControl(event.sessionKey);
        break;
      case 'resume':
        void resumeControl(event.sessionKey);
        break;
      case 'stop_all':
        void stopAll();
        break;
      case 'viewer_closed':
        viewerOpen = false;
        viewerExplicitlyClosed = true;
        break;
      case 'exit':
        viewerOpen = false;
        for (const record of sessions.values()) {
          for (const waiter of [...record.resumeWaiters]) {
            record.resumeWaiters.delete(waiter);
            waiter.reject(new ToolExecutionError(event.message ?? 'Computer Use helper exited unexpectedly'));
          }
        }
        break;
    }
  });

  return {
    get supported() {
      return driver.supported;
    },
    get viewerOpen() {
      return viewerOpen;
    },
    doctor: (signal, opts) => driver.doctor(signal, opts),
    isAppApproved: (appName) => approvedApps.has(normalizeApp(appName)),
    approveApp: (appName) => {
      const key = normalizeApp(appName);
      if (key !== '' && !approvedApps.has(key)) approvedApps.set(key, appName.trim());
    },
    approvedApps: () => [...approvedApps.values()],
    sessions: () => [...sessions.values()].map(sessionViewOf),
    sessionState: (sessionKey) => sessions.get(sessionKey)?.state ?? 'active',
    observe: async (sessionKey, label, input, options) => {
      const record = ensureSession(sessionKey, label, input.appName ?? '');
      if (record.state === 'stopped') record.state = 'active';
      await ensureViewerAutoOpen(options.signal);
      return runWithSessionSignal(record, options.signal, async (combinedSignal) => {
        if (input.mode === 'list_windows') {
          const windows = await driver.listWindows(combinedSignal);
          await syncSessionToDriver(record, combinedSignal);
          return { windows };
        }
        const windowId = input.windowId ?? record.windowId;
        if (windowId !== undefined) {
          const win = await verifyWindowAlive(windowId, input.appName ?? record.appName, combinedSignal);
          record.appName = win.appName;
          if (win.bundleId !== undefined) record.bundleId = win.bundleId;
          record.windowId = win.windowId;
          record.windowTitle = win.title;
        }
        const result = await driver.observe(
          {
            sessionKey,
            label: record.label,
            ...(windowId === undefined ? {} : { windowId }),
            ...(input.appName === undefined ? {} : { appName: input.appName }),
            includeScreenshot: options.allowScreenshot && input.includeScreenshot !== false,
            ...(input.maxDepth === undefined ? {} : { maxDepth: input.maxDepth }),
          },
          combinedSignal,
        );
        if (result.window !== undefined) {
          record.appName = result.window.appName;
          if (result.window.bundleId !== undefined) record.bundleId = result.window.bundleId;
          record.windowId = result.window.windowId;
          record.windowTitle = result.window.title;
        }
        await syncSessionToDriver(record, combinedSignal);
        return result;
      });
    },
    act: async (sessionKey, label, input, options) => {
      const record = ensureSession(sessionKey, label, input.appName ?? '');
      if (record.state === 'stopped') record.state = 'active';
      await ensureViewerAutoOpen(options.signal);
      return runWithSessionSignal(record, options.signal, async (combinedSignal) => {
        const executeAct = async (): Promise<ComputerUseActDriverResult> => {
          const windowId = input.windowId ?? (input.action === 'launch_app' ? undefined : record.windowId);
          if (windowId !== undefined) {
            const win = await verifyWindowAlive(windowId, input.appName ?? record.appName, combinedSignal);
            record.appName = win.appName;
            if (win.bundleId !== undefined) record.bundleId = win.bundleId;
            record.windowId = win.windowId;
            record.windowTitle = win.title;
          }
          const result = await driver.act(
            {
              sessionKey,
              label: record.label,
              input: windowId === undefined ? input : { ...input, windowId },
            },
            combinedSignal,
          );
          record.appName = result.appName;
          if (result.windowId !== undefined) record.windowId = result.windowId;
          if (result.windowTitle !== undefined) record.windowTitle = result.windowTitle;
          await syncSessionToDriver(record, combinedSignal);
          return result;
        };
        return isFocusFallbackAction(input.action) ? runInFocusQueue(combinedSignal, executeAct) : executeAct();
      });
    },
    previewAction: async (preview, signal) => {
      const record = ensureSession(preview.sessionKey, preview.label, preview.appName);
      record.state = 'awaiting_approval';
      record.windowId = preview.windowId;
      await ensureViewerAutoOpen(signal);
      await syncSessionToDriver(record, signal);
      await driver.previewAction(preview, signal);
    },
    clearPreview: async (sessionKey, signal) => {
      const record = sessions.get(sessionKey);
      if (record !== undefined && record.state === 'awaiting_approval') {
        record.state = 'active';
        await syncSessionToDriver(record, signal);
      }
      await driver.clearPreview(sessionKey, signal);
    },
    openViewer: async (signal) => {
      viewerExplicitlyClosed = false;
      await driver.openViewer(signal);
      viewerOpen = true;
      for (const record of sessions.values()) await syncSessionToDriver(record, signal);
    },
    closeViewer: async (signal) => {
      viewerExplicitlyClosed = true;
      await driver.closeViewer(signal);
      viewerOpen = false;
    },
    takeControl,
    resumeControl,
    stopSession,
    stopAll,
    onStopAll: (listener) => {
      stopAllListeners.add(listener);
      return () => stopAllListeners.delete(listener);
    },
    dispose: async () => {
      unsubscribe();
      await stopAll();
      sessions.clear();
      approvedApps.clear();
      viewerOpen = false;
      await driver.dispose();
    },
  };
};
