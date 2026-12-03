import type { ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { ABANDON_KILL_GRACE_MS, GENERATION_MARKER_LABELS, hostProcessGroupPort, launchMarkedGroup, recordLaunchedGroup, settledWithin, stopMarkedGroup, systemTiming } from '@momonga/foundation';
import type { ChildProtection, FileSystem, GroupLaunchHost, LeaderExit, MarkedGroupTerminate, ProcessInspector, Timing } from '@momonga/foundation';

export type AgentProgramLaunch = { protection: ChildProtection; commandOf(argv: readonly string[]): { file: string; args: string[] } };

export type AgentProgramMarkers = { dir: string; inspector: ProcessInspector; onWarning(message: string): void };

export type AgentProgramHost = GroupLaunchHost & {
  files: Pick<FileSystem, 'open' | 'rm'>;
  launch: AgentProgramLaunch;
  markers: AgentProgramMarkers;
  env: Readonly<Record<string, string>>;
  timing?: Timing;
  terminate?: MarkedGroupTerminate;
};

export type AgentProgramCommand = { file: string; args: readonly string[]; cwd: string };

export type AgentProgram = {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly pgid: number;
  readonly marker: string;
  readonly exited: Promise<LeaderExit>;
  stderrFailure(): Error | undefined;
  stop(): Promise<void>;
};

const AGENT_GROUP_NAMES = { marker: 'acp agent marker', group: 'acp agent group' };

export const startAgentProgram = async (host: AgentProgramHost, command: AgentProgramCommand): Promise<AgentProgram> => {
  const port = host.port ?? hostProcessGroupPort();
  const timing = host.timing ?? systemTiming;
  const { file, args } = host.launch.commandOf([command.file, ...command.args]);
  const launch = await launchMarkedGroup({
    file,
    args,
    cwd: command.cwd,
    env: host.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    protection: host.launch.protection,
    port,
    markerDir: host.markers.dir,
    files: host.files,
    onExitWatchFailure: (error) => host.markers.onWarning(`the exit of the acp agent ${command.file} could not be watched: ${error.message}`),
    ...(host.spawnProcess === undefined ? {} : { spawnProcess: host.spawnProcess }),
  });
  const { launched, pgid, marker, exited } = launch;
  const child = launched.child as ChildProcessByStdio<Writable, Readable, Readable>;
  let stderrFailure: Error | undefined;
  child.stderr.once('error', (error) => {
    stderrFailure = error;
  });
  const stderrClosed = new Promise<void>((resolve) => {
    child.stderr.once('close', resolve);
  });
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      child.stdin.end();
      await stopMarkedGroup({
        group: pgid,
        exited: exited.then(() => undefined),
        graceMs: ABANDON_KILL_GRACE_MS,
        port,
        timing,
        names: AGENT_GROUP_NAMES,
        sweep: { marker, label: GENERATION_MARKER_LABELS.agents, inspector: host.markers.inspector, onWarning: host.markers.onWarning },
        settle: () => settledWithin(stderrClosed, ABANDON_KILL_GRACE_MS, timing),
        ...(host.terminate === undefined ? {} : { terminate: host.terminate }),
      });
    })();
    return stopping;
  };
  try {
    await recordLaunchedGroup(launch, port);
  } catch (error) {
    const stopped = await stop().then(
      () => undefined,
      (failure: unknown) => failure,
    );
    if (stopped !== undefined) throw new AggregateError([error, stopped], `the group of the acp agent ${command.file} could not be recorded in its marker, and stopping it failed`);
    throw error;
  }
  return { child, pgid, marker, exited, stderrFailure: () => stderrFailure, stop };
};
