import { MXC_EXECUTOR_MANIFEST_ASSET, ensureBundledMxcExecutor, hostCheckedMxcExecutor, nodeFileSystem, parseMxcExecutorManifest, resolveLayoutLocks, systemRandom } from '@momonga/foundation';
import type { CliPorts } from '../ports.ts';
import { pathsOf } from '../paths.ts';
import { seaKeeperAssets } from '../keeper/host.ts';
import type { EmbeddedKeeperAssets } from '../keeper/host.ts';

export type PreparedSandboxExecutables = { available: false } | { available: true; mxcExecutor(): string };

export const prepareEmbeddedSandboxExecutables = async (
  ports: Pick<CliPorts, 'home' | 'platform' | 'env' | 'interrupt'>,
  assets: EmbeddedKeeperAssets | undefined = seaKeeperAssets(),
): Promise<PreparedSandboxExecutables> => {
  if (assets === undefined || !assets.present(MXC_EXECUTOR_MANIFEST_ASSET)) return { available: false };
  const paths = await pathsOf(ports);
  const executor = await ensureBundledMxcExecutor({ asset: assets.raw, executablesRoot: paths.executables, random: systemRandom, files: nodeFileSystem, lock: resolveLayoutLocks(paths).mechanism });
  const { sha256 } = parseMxcExecutorManifest(new TextDecoder().decode(assets.raw(MXC_EXECUTOR_MANIFEST_ASSET))).binary;
  return { available: true, mxcExecutor: hostCheckedMxcExecutor(executor, sha256) };
};
