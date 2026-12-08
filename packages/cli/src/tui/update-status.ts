import { orderVersions } from '@momonga/foundation';
import { escapeTerminalLine } from '@momonga/protocol';
import { downloadPercentOf } from '../update/progress.ts';
import type { UpdateProgress } from '../update/progress.ts';
import { every } from './screen/timers.ts';
import type { ScreenTimers } from './screen/timers.ts';
import { SPINNER_FRAMES } from './terminal/marks.ts';

export type TuiUpdateStatus =
  | { readonly kind: 'downloading'; readonly version: string; readonly percent: number | undefined }
  | { readonly kind: 'installing'; readonly version: string }
  | { readonly kind: 'ready'; readonly version: string };

export type UpdateStatusSource = {
  readonly current: () => TuiUpdateStatus | undefined;
  readonly subscribe: (listener: () => void) => () => void;
};

export const EMPTY_UPDATE_STATUS_SOURCE: UpdateStatusSource = {
  current: () => undefined,
  subscribe: () => () => undefined,
};

export const UPDATE_PROGRESS_LIVENESS_MS = 2000;

const statusFromProgress = (progress: UpdateProgress): TuiUpdateStatus =>
  progress.phase === 'downloading'
    ? { kind: 'downloading', version: progress.version, percent: downloadPercentOf(progress) }
    : { kind: 'installing', version: progress.version };

export const combineUpdateStatus = (
  currentVersion: string,
  progress: UpdateProgress | undefined,
  pendingVersion: string | undefined,
): TuiUpdateStatus | undefined => {
  if (pendingVersion !== undefined) {
    if (progress !== undefined && orderVersions(pendingVersion, progress.version) === 'older') {
      return statusFromProgress(progress);
    }
    return { kind: 'ready', version: pendingVersion };
  }
  if (progress !== undefined && orderVersions(currentVersion, progress.version) === 'older') {
    return statusFromProgress(progress);
  }
  return undefined;
};

const uniqueForms = (forms: readonly string[]): readonly string[] => [...new Set(forms)];

export const updateStatusForms = (status: TuiUpdateStatus, options: { tick: number; reducedMotion: boolean }): readonly string[] => {
  const version = escapeTerminalLine(status.version);
  const animated = !options.reducedMotion && (status.kind === 'downloading' || status.kind === 'installing');
  const prefix = animated ? `${SPINNER_FRAMES[options.tick % SPINNER_FRAMES.length]} ` : '';
  switch (status.kind) {
    case 'downloading':
      return uniqueForms(
        status.percent === undefined
          ? [`${prefix}updating v${version}`, `updating v${version}`, 'updating…']
          : [`${prefix}updating v${version} (${status.percent}%)`, `${prefix}updating v${version}`, `updating v${version}`, 'updating…'],
      );
    case 'installing':
      return uniqueForms([`${prefix}installing v${version}`, `installing v${version}`, 'installing…']);
    case 'ready':
      return [`v${version} ready · updating when idle`, `v${version} ready`, 'update ready'];
  }
};

export const updateStatusAnnouncement = (status: TuiUpdateStatus): { readonly key: string; readonly text: string } => {
  const version = escapeTerminalLine(status.version);
  switch (status.kind) {
    case 'downloading':
      return { key: `downloading:${version}`, text: `updating v${version}` };
    case 'installing':
      return { key: `installing:${version}`, text: `installing v${version}` };
    case 'ready':
      return { key: `ready:${version}`, text: `v${version} ready · updating when idle` };
  }
};

const sameUpdateStatus = (a: TuiUpdateStatus | undefined, b: TuiUpdateStatus | undefined): boolean => {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.kind !== b.kind || a.version !== b.version) return false;
  if (a.kind === 'downloading' && b.kind === 'downloading') return a.percent === b.percent;
  return true;
};

export type UpdateStatusTrackerOptions = {
  readProgress(): Promise<UpdateProgress | undefined>;
  currentVersion: string;
  subscribePending?: ((listener: (version: string | undefined) => void) => () => void) | undefined;
  timers: ScreenTimers;
  livenessMs?: number;
};

export type UpdateStatusTracker = {
  readonly source: UpdateStatusSource;
  refresh(): Promise<void>;
  stop(): void;
};

export const createUpdateStatusTracker = ({
  readProgress,
  currentVersion,
  subscribePending,
  timers,
  livenessMs = UPDATE_PROGRESS_LIVENESS_MS,
}: UpdateStatusTrackerOptions): UpdateStatusTracker => {
  let activeProgress: UpdateProgress | undefined;
  let pendingVersion: string | undefined;
  let status: TuiUpdateStatus | undefined;
  const listeners = new Set<() => void>();
  let stopped = false;
  let stopLiveness: (() => void) | undefined;
  let inFlight: Promise<void> | undefined;
  let refreshAgain = false;

  const recompute = (): void => {
    const next = combineUpdateStatus(currentVersion, activeProgress, pendingVersion);
    if (sameUpdateStatus(status, next)) return;
    status = next;
    for (const listener of [...listeners]) listener();
  };

  const syncLiveness = (): void => {
    if (stopped || activeProgress === undefined) {
      stopLiveness?.();
      stopLiveness = undefined;
      return;
    }
    if (stopLiveness === undefined) {
      stopLiveness = every(timers, livenessMs, () => {
        void refresh();
      });
    }
  };

  const runRefresh = async (): Promise<void> => {
    try {
      do {
        refreshAgain = false;
        let next: UpdateProgress | undefined;
        try {
          next = await readProgress();
        } catch {
          next = undefined;
        }
        if (stopped) return;
        activeProgress = next;
        recompute();
        syncLiveness();
      } while (refreshAgain && !stopped);
    } finally {
      inFlight = undefined;
    }
  };

  const refresh = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight !== undefined) {
      refreshAgain = true;
      return inFlight;
    }
    inFlight = runRefresh();
    return inFlight;
  };

  const unsubscribePending = subscribePending?.((version) => {
    if (stopped) return;
    pendingVersion = version;
    recompute();
  });

  return {
    source: {
      current: () => status,
      subscribe: (listener) => {
        if (stopped) return () => undefined;
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    refresh,
    stop: () => {
      if (stopped) return;
      stopped = true;
      stopLiveness?.();
      stopLiveness = undefined;
      unsubscribePending?.();
      listeners.clear();
    },
  };
};
