import { canonicalHomeOf, ensureSessionTmpDir, hostPaths, momongaPaths, nodeFileSystem, releaseSessionScratch, resolveLayoutLocks, ruleEnforcementOf, systemRandom } from '@momonga/foundation';
import type { BoundedCommandRunner, LayoutEnvironment, SandboxNetworkSetting } from '@momonga/foundation';
import { DEFAULT_BWRAP_PATH, bubblewrapPresent, childProtectionFor } from '@momonga/sandbox';
import type { SandboxSetting } from '@momonga/sandbox';
import { createPolicyFilesystem, nodeShellHost } from '@momonga/tools';
import { createSandboxOf, mxcProbeOnce, placeholderJournalDirectoryOf } from './sandbox-of.ts';
import type { MxcExecutorSource } from './start-runtime-process.ts';
import { toolCommandEnvOf } from './tool-command-env.ts';
import type { ToolCommandCredentials } from './tool-command-env.ts';
import { toolSandboxPolicyOf } from './tool-policy.ts';

export type WorkspaceCommandSandboxInput = {
  home: string;
  platform: NodeJS.Platform;
  env: LayoutEnvironment;
  signal: AbortSignal;
  sandbox: SandboxSetting;
  network: SandboxNetworkSetting;
  warn(text: string): void;
  credentialNaming: ToolCommandCredentials;
  mxcExecutor?: MxcExecutorSource;
  mxcProbeRunner?: BoundedCommandRunner;
};

export type WorkspaceCommandRun = { pgid: number; exited: Promise<{ code: number | null }> };

export type WorkspaceCommandSandbox = { start(command: string, workspace: string, env: Readonly<Record<string, string>>, signal: AbortSignal): Promise<WorkspaceCommandRun> };

const ORACLE_SCRATCH_PREFIX = 'oracle-';

const drained = async (stream: AsyncIterable<Uint8Array>): Promise<void> => {
  for await (const _chunk of stream);
};

export const workspaceCommandSandbox = async (input: WorkspaceCommandSandboxInput, sandboxOf: typeof createSandboxOf = createSandboxOf): Promise<WorkspaceCommandSandbox> => {
  const resolver = hostPaths(input.signal);
  const home = await canonicalHomeOf(input.home, resolver);
  const paths = momongaPaths(home, input.platform, input.env);
  const shellHost = nodeShellHost();
  const bubblewrap = input.platform === 'linux' && (await bubblewrapPresent(DEFAULT_BWRAP_PATH, (file) => nodeFileSystem.access(file, 'execute')));
  const locks = resolveLayoutLocks(paths);
  const kernelLock = locks.mechanism;
  const { mxcExecutor } = input;
  const { sandbox, shellOf } = await sandboxOf({
    platform: input.platform,
    paths,
    env: input.env,
    shellHost,
    kernelLock,
    journalDirectory: placeholderJournalDirectoryOf(paths),
    noneProtection: childProtectionFor({ sandbox: 'none', home, platform: input.platform, env: input.env, bubblewrap }),
    warn: input.warn,
    mxcProbe: mxcProbeOnce({
      ...(mxcExecutor === undefined ? {} : { executable: () => mxcExecutor(paths, locks) }),
      signal: input.signal,
      ...(input.mxcProbeRunner === undefined ? {} : { run: input.mxcProbeRunner }),
    }),
  })(input.sandbox, input.signal);
  const shell = await shellOf(input.env);
  const ruleEnforcement = ruleEnforcementOf(sandbox.kind);
  const network = input.network === 'allow' ? 'allow' : 'deny';
  return {
    start: async (command, workspace, env, signal) => {
      const root = await resolver.canonicalPath(workspace);
      const scratch = await ensureSessionTmpDir(paths, `${ORACLE_SCRATCH_PREFIX}${systemRandom.uuid()}`, { lock: locks.mechanismOf(paths.tmp.sessions) });
      const removeScratch = async (): Promise<void> => {
        releaseSessionScratch(scratch.dir);
        await nodeFileSystem.rm(scratch.dir, { recursive: true });
      };
      try {
        const policy = await toolSandboxPolicyOf({ paths, home, fs: createPolicyFilesystem(), ruleEnforcement }, { roots: [root], tmpDir: scratch.dir, rules: [], gitConfigFiles: [], readableDirectories: [] }, signal);
        const child = await sandbox.spawn({ argv: await shell.argvOf(command, input.env), cwd: root, env: shell.envOf(toolCommandEnvOf(env, input.credentialNaming)), tmpDir: scratch.dir }, { ...policy, network }, signal);
        const output = Promise.all([drained(child.stdout), drained(child.stderr)]);
        const exited = Promise.all([child.exited, output]).then(
          async ([exit]) => {
            await removeScratch();
            return { code: exit.code };
          },
          async (error: unknown) => {
            await removeScratch();
            throw error;
          },
        );
        return { pgid: child.pgid, exited };
      } catch (error) {
        await removeScratch();
        throw error;
      }
    },
  };
};
