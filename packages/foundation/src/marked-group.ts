import type { ChildProcess } from 'node:child_process';
import path from 'node:path';
import { Deadline } from './deadline.ts';
import type { FileSystem } from './node-file-system.ts';
import { launchGroupLeader } from './platform/group-launch.ts';
import type { GroupLaunch, GroupLaunchRequest, LeaderExit } from './platform/group-launch.ts';
import type { ProcessGroupPort } from './platform/group-port.ts';
import type { ProcessInspector } from './platform/inspector-types.ts';
import { claimRetry, recordMarkerGroup } from './platform/marker-record.ts';
import type { RetryKind } from './platform/marker-record.ts';
import { operationSignal } from './platform/probe-timing.ts';
import { groupTerminationBoundMs, terminateGroup } from './process-group.ts';
import type { TerminateOutcome } from './process-group.ts';
import { reapMarkedProcesses } from './process-markers.ts';
import { systemRandom } from './system-random.ts';
import type { Timing } from './timing.ts';

export const MARKED_GROUP_SLOT = 3;

const MARKER_FILE_MODE = 0o600;

export const MARKED_GROUP_STOP_OCCASION: RetryKind = 'shutdown';

export type MarkedGroupFiles = Pick<FileSystem, 'open' | 'rm'>;

export type MarkedGroupLaunchRequest = Omit<GroupLaunchRequest, 'marker' | 'port'> & { port: ProcessGroupPort; markerDir: string | undefined; files: MarkedGroupFiles; onExitWatchFailure(error: Error): void };

export type MarkedGroupLaunch = { launched: GroupLaunch; pgid: number; marker: string | undefined; exited: Promise<LeaderExit> };

const UNWATCHED_EXIT: LeaderExit = { code: null, signal: null };

const exitOf = (launched: GroupLaunch, onExitWatchFailure: (error: Error) => void): Promise<LeaderExit> =>
  new Promise<LeaderExit>((resolve) => {
    launched.onExit(resolve, (error) => {
      onExitWatchFailure(error);
      resolve(UNWATCHED_EXIT);
    });
  });

const spawned = (child: ChildProcess): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => {
      child.off('error', reject);
      resolve();
    });
  });

const spawnedGroupOf = async (launched: GroupLaunch, file: string): Promise<number> => {
  await spawned(launched.child);
  if (launched.pgid === undefined) throw new Error(`${file} was spawned without a process id`);
  return launched.pgid;
};

export function launchMarkedGroup(request: MarkedGroupLaunchRequest & { markerDir: string }): Promise<MarkedGroupLaunch & { marker: string }>;
export function launchMarkedGroup(request: MarkedGroupLaunchRequest): Promise<MarkedGroupLaunch>;
export async function launchMarkedGroup({ markerDir, files, onExitWatchFailure, ...request }: MarkedGroupLaunchRequest): Promise<MarkedGroupLaunch> {
  if (markerDir === undefined) {
    const launched = await launchGroupLeader(request);
    const pgid = await spawnedGroupOf(launched, request.file);
    return { launched, pgid, marker: undefined, exited: exitOf(launched, onExitWatchFailure) };
  }
  const marker = path.join(markerDir, systemRandom.uuid());
  await (await files.open(marker, 'wx', MARKER_FILE_MODE)).close();
  let launched: GroupLaunch;
  let pgid: number;
  try {
    launched = await launchGroupLeader({ ...request, marker: { slot: MARKED_GROUP_SLOT, file: marker } });
    pgid = await spawnedGroupOf(launched, request.file);
  } catch (error) {
    await files.rm(marker);
    throw error;
  }
  return { launched, pgid, marker, exited: exitOf(launched, onExitWatchFailure) };
}

export const recordLaunchedGroup = async ({ pgid, marker }: MarkedGroupLaunch, port: ProcessGroupPort): Promise<void> => {
  if (marker !== undefined) await recordMarkerGroup(marker, pgid, { names: port.names });
};

export const settledWithin = async (promise: Promise<void>, ms: number, timing: Timing): Promise<void> => {
  let timer: unknown;
  const bound = new Promise<void>((resolve) => {
    timer = timing.setTimeout(resolve, ms);
  });
  try {
    await Promise.race([promise, bound]);
  } finally {
    timing.clearTimeout(timer);
  }
};

export type MarkedGroupTerminate = (pgid: number, options: { graceMs: number; signal?: AbortSignal; timing?: Timing }) => Promise<TerminateOutcome>;

export type MarkedGroupSweep = { marker: string; label: string; inspector: ProcessInspector; onWarning(message: string): void };

export type MarkedGroupStop = {
  group: number;
  exited: Promise<void>;
  graceMs: number;
  port: ProcessGroupPort;
  timing: Timing;
  names: { marker: string; group: string };
  sweep: MarkedGroupSweep | undefined;
  terminate?: MarkedGroupTerminate;
  settle?: () => Promise<void>;
};

const sweepMarker = async ({ marker, label, inspector, onWarning }: MarkedGroupSweep, stop: MarkedGroupStop): Promise<void> => {
  const sweep = operationSignal(undefined);
  try {
    const claim = await claimRetry(marker, MARKED_GROUP_STOP_OCCASION, { signal: sweep.signal });
    if (claim === 'failed') throw new Error(`the ${MARKED_GROUP_STOP_OCCASION} retry of the ${stop.names.marker} ${marker} could not be recorded, so its processes were not reaped`);
    if (claim === 'claimed') {
      await reapMarkedProcesses({ marker, pgid: stop.group, killGraceMs: stop.graceMs, label, groupPort: stop.port, inspector, onWarning, timing: stop.timing, signal: sweep.signal });
    }
  } finally {
    sweep.end();
  }
};

export const stopMarkedGroup = async (stop: MarkedGroupStop): Promise<void> => {
  const { group, exited, graceMs, port, timing } = stop;
  await settledWithin(exited, graceMs, timing);
  const stopBound = Deadline.after(groupTerminationBoundMs(graceMs), timing);
  let terminateFailure: { error: unknown } | undefined;
  try {
    const outcome = await (stop.terminate ?? ((pgid, options) => terminateGroup(pgid, { ...options, port })))(group, { graceMs, signal: stopBound.signal, timing });
    if (outcome !== 'unconfirmed') await exited;
  } catch (error) {
    terminateFailure = { error };
  } finally {
    stopBound.dispose();
  }
  if (stop.settle !== undefined) await stop.settle();
  let sweepFailure: { error: unknown } | undefined;
  if (stop.sweep !== undefined) {
    try {
      await sweepMarker(stop.sweep, stop);
    } catch (error) {
      sweepFailure = { error };
    }
  }
  if (terminateFailure !== undefined && sweepFailure !== undefined) {
    throw new AggregateError([terminateFailure.error, sweepFailure.error], `terminating the ${stop.names.group} and sweeping its marker both failed`);
  }
  if (terminateFailure !== undefined) throw terminateFailure.error;
  if (sweepFailure !== undefined) throw sweepFailure.error;
};
