import path from 'node:path';
import { HOST_FLAVOUR, JsonDepthError, childEnvironmentOn, createOwnedDirectory, hostPaths, nodeFileSystem, parseOutsideJson, settledOrAborted, systemRandom } from '@momonga/foundation';
import type { Awaitable, KernelLockMechanism, OwnedDirectory, PathFlavour, ProcessGroupPort, Random, Timing } from '@momonga/foundation';
import { nodeFilesystemPort } from './bubblewrap.ts';
import { attemptAll, throwAll } from './every-step.ts';
import type { Step } from './every-step.ts';
import { planMxc } from './mxc-plan.ts';
import type { MxcFilesystemPort } from './mxc-plan.ts';
import { mxcRequestOf } from './mxc-request.ts';
import { launch } from './process.ts';
import type { LaunchOptions } from './process.ts';
import { validateSandboxPolicy } from './profile.ts';
import { assertExistingDirectory } from './scratch.ts';
import type { DirectoryPort } from './scratch.ts';
import type { Sandbox, SandboxCommand, SandboxDescriptors, SandboxExit, SandboxPolicy, SandboxedProcess } from './types.ts';

const MXC_EXIT_MINUS_ONE = 4294967295;

const CONTAINER_ID_BYTES = 6;

const REQUEST_FILE = 'request.json';

const REQUEST_FILE_MODE = 0o600;

const EXCLUSIVE_CREATE = 'wx';

const MXC_LAUNCH = { kind: 'sandboxed', backend: 'mxc' } as const;

const FAILURES_BEFORE_THE_COMMAND: ReadonlySet<string> = new Set(['malformed_request', 'policy_validation', 'unsupported_containment', 'backend_unavailable']);

const TEMPORARY_VARIABLES: ReadonlySet<string> = new Set(['TEMP', 'TMP']);

export type MxcFailure = { kind: string; message: string };

export class MxcFailureError extends Error {
  readonly kind: string;
  readonly mxcMessage: string;
  constructor(failure: MxcFailure) {
    super(`the Windows sandbox (MXC) failed with ${failure.kind}: ${failure.message}, so the command was not started`);
    this.name = 'MxcFailureError';
    this.kind = failure.kind;
    this.mxcMessage = failure.message;
  }
}

export type MxcLaunch = {
  file: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  pins: readonly string[];
  dispose: () => void | Promise<void>;
};

export type MxcReadRoots = (signal: AbortSignal) => Awaitable<readonly string[]>;

export type MxcPrepareInput = {
  file: string;
  command: SandboxCommand;
  policy: SandboxPolicy;
  signal: AbortSignal;
  tmpRoot: string;
  lock: KernelLockMechanism;
  readRoots: MxcReadRoots;
  protectedAreas: readonly string[];
  filesystem?: MxcFilesystemPort;
  flavour?: PathFlavour;
  random?: Random;
};

export type MxcRunOptions = {
  signal: AbortSignal;
  killGraceMs: number;
  markerFile?: string;
  markerFd?: number;
  stdin?: string;
  groupPort?: ProcessGroupPort;
  spawnProcess?: LaunchOptions['spawnProcess'];
  timing?: Timing;
};

export type MxcSandboxOptions = {
  executable: () => string;
  tmpRoot: string;
  lock: KernelLockMechanism;
  killGraceMs: number;
  readRoots: MxcReadRoots;
  protectedAreas: readonly string[];
  filesystem?: MxcFilesystemPort;
  flavour?: PathFlavour;
  random?: Random;
  groupPort?: ProcessGroupPort;
  spawnProcess?: LaunchOptions['spawnProcess'];
  timing?: Timing;
};

export const mxcArgumentsOf = (configFile: string): string[] => ['--config', configFile];

export const mxcEnvironmentOf = (env: Readonly<Record<string, string>>, tmpDir: string): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(childEnvironmentOn('win32', env)).filter(([name]) => !TEMPORARY_VARIABLES.has(name.toUpperCase()))),
  TEMP: tmpDir,
  TMP: tmpDir,
});

export const mxcContainerIdOf = (random: Random): string => `momonga-${random.hex(CONTAINER_ID_BYTES)}`;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

const parsedLine = (line: string): unknown => {
  try {
    return parseOutsideJson(line);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof JsonDepthError) return undefined;
    throw error;
  }
};

export const mxcFailureOf = (exit: SandboxExit, stderrTail: string): MxcFailure | undefined => {
  if (exit.killedBy !== undefined) return undefined;
  if (exit.code !== 1 && exit.code !== MXC_EXIT_MINUS_ONE) return undefined;
  const last = stderrTail
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter((line) => line.trim() !== '')
    .at(-1);
  if (last === undefined) return undefined;
  const answer = parsedLine(last);
  if (!isRecord(answer) || !isRecord(answer['error'])) return undefined;
  const { code, message } = answer['error'];
  if (typeof code !== 'string' || !FAILURES_BEFORE_THE_COMMAND.has(code) || typeof message !== 'string') return undefined;
  return { kind: code, message };
};

const disposalOf =
  (owned: readonly OwnedDirectory[]): Step =>
  async () =>
    throwAll(await attemptAll(owned.map((directory) => () => directory.dispose())));

const writeRequest = async (file: string, text: string): Promise<void> => {
  const handle = await nodeFileSystem.open(file, EXCLUSIVE_CREATE, REQUEST_FILE_MODE);
  try {
    await handle.writeFile(new TextEncoder().encode(text));
  } finally {
    await handle.close();
  }
};

export async function prepareMxcLaunch(input: MxcPrepareInput): Promise<MxcLaunch> {
  const { command, policy, signal, lock } = input;
  signal.throwIfAborted();
  const filesystem = input.filesystem ?? nodeFilesystemPort(lock);
  const flavour = input.flavour ?? HOST_FLAVOUR;
  const random = input.random ?? systemRandom;
  const ask = <T>(question: () => Awaitable<T>): Promise<T> => {
    signal.throwIfAborted();
    return settledOrAborted((async () => question())(), signal);
  };
  const directories: DirectoryPort = { isDirectory: async (target) => (await ask(() => filesystem.kindOf(target))) === 'directory' };
  for (const root of policy.writableRoots) await assertExistingDirectory(root, directories);
  await validateSandboxPolicy(policy, command.tmpDir === undefined ? {} : { tmpDir: command.tmpDir }, hostPaths(signal));
  if (command.tmpDir !== undefined) await assertExistingDirectory(command.tmpDir, directories);
  const tmpRoot = await ask(() => filesystem.realpath(input.tmpRoot));
  const owned: OwnedDirectory[] = [];
  try {
    let tmpDir: string;
    let temporary: { tmpDir: string } | { scratchDir: string };
    if (command.tmpDir === undefined) {
      const scratch = await createOwnedDirectory({ parent: tmpRoot, prefix: 'sandbox-', lock });
      owned.push(scratch);
      tmpDir = scratch.path;
      temporary = { scratchDir: tmpDir };
    } else {
      tmpDir = command.tmpDir;
      temporary = { tmpDir };
    }
    const configDirectory = await createOwnedDirectory({ parent: tmpRoot, prefix: 'mxc-', lock });
    owned.push(configDirectory);
    const plan = await planMxc(
      policy,
      { ...temporary, readRoots: await ask(() => input.readRoots(signal)), protectedAreas: input.protectedAreas },
      signal,
      filesystem,
      flavour,
    );
    const env = mxcEnvironmentOf(command.env, tmpDir);
    const request = mxcRequestOf(plan, { argv: command.argv, cwd: command.cwd, env }, mxcContainerIdOf(random));
    const configFile = path.join(configDirectory.path, REQUEST_FILE);
    await writeRequest(configFile, JSON.stringify(request));
    return { file: input.file, args: mxcArgumentsOf(configFile), cwd: command.cwd, env, pins: plan.pins, dispose: disposalOf([...owned].reverse()) };
  } catch (error) {
    throwAll([error, ...(await attemptAll([disposalOf([...owned].reverse())]))]);
  }
}

const mxcLaunchFailureOf = (exit: SandboxExit, stderrTail: string): Error | undefined => {
  const failure = mxcFailureOf(exit, stderrTail);
  return failure === undefined ? undefined : new MxcFailureError(failure);
};

export async function runMxcLaunch(prepared: MxcLaunch, run: MxcRunOptions): Promise<SandboxedProcess> {
  let child: SandboxedProcess;
  try {
    child = await launch({
      file: prepared.file,
      args: prepared.args,
      cwd: prepared.cwd,
      env: prepared.env,
      pins: prepared.pins,
      ...(run.markerFile === undefined ? {} : { markerFile: run.markerFile }),
      ...(run.markerFd === undefined ? {} : { markerFd: run.markerFd }),
      ...(run.stdin === undefined ? {} : { stdin: run.stdin }),
      signal: run.signal,
      killGraceMs: run.killGraceMs,
      protection: MXC_LAUNCH,
      afterExit: prepared.dispose,
      ...(run.groupPort === undefined ? {} : { groupPort: run.groupPort }),
      ...(run.spawnProcess === undefined ? {} : { spawnProcess: run.spawnProcess }),
      ...(run.timing === undefined ? {} : { timing: run.timing }),
    });
  } catch (error) {
    throwAll([error, ...(await attemptAll([prepared.dispose]))]);
  }
  return { ...child, launchFailureOf: mxcLaunchFailureOf };
}

export function createMxcSandbox(options: MxcSandboxOptions): Sandbox {
  return {
    kind: 'mxc',
    async spawn(command: SandboxCommand, policy: SandboxPolicy, signal: AbortSignal, descriptors?: SandboxDescriptors): Promise<SandboxedProcess> {
      const file = options.executable();
      const prepared = await prepareMxcLaunch({
        file,
        command,
        policy,
        signal,
        tmpRoot: options.tmpRoot,
        lock: options.lock,
        readRoots: options.readRoots,
        protectedAreas: options.protectedAreas,
        ...(options.filesystem === undefined ? {} : { filesystem: options.filesystem }),
        ...(options.flavour === undefined ? {} : { flavour: options.flavour }),
        ...(options.random === undefined ? {} : { random: options.random }),
      });
      return runMxcLaunch(prepared, {
        signal,
        killGraceMs: options.killGraceMs,
        ...(command.markerFile === undefined ? {} : { markerFile: command.markerFile }),
        ...(descriptors?.markerFd === undefined ? {} : { markerFd: descriptors.markerFd }),
        ...(command.stdin === undefined ? {} : { stdin: command.stdin }),
        ...(options.groupPort === undefined ? {} : { groupPort: options.groupPort }),
        ...(options.spawnProcess === undefined ? {} : { spawnProcess: options.spawnProcess }),
        ...(options.timing === undefined ? {} : { timing: options.timing }),
      });
    },
  };
}
