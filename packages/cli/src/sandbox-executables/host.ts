import { MXC_EXECUTOR_MANIFEST_ASSET, ensureBundledMxcExecutor, hostCheckedMxcExecutor, nodeFileSystem, parseMxcExecutorManifest, resolveLayoutLocks, systemRandom } from '@momonga/foundation';
import type { CliPorts } from '../ports.ts';
import { pathsOf } from '../paths.ts';
import { seaAssets } from '../sea-assets.ts';
import type { SeaAssets } from '../sea-assets.ts';

type RuntimeEntry = typeof import('@momonga/runtime/entry');

export type MxcExecutorSource = NonNullable<Parameters<RuntimeEntry['runRuntimeEntry']>[1]['mxcExecutor']>;

export type PreparedSandboxExecutables = { available: false } | { available: true; mxcExecutor(): string };

export const embeddedMxcExecutorSource = (assets: SeaAssets | undefined = seaAssets()): MxcExecutorSource | undefined => {
  if (assets === undefined || !assets.present(MXC_EXECUTOR_MANIFEST_ASSET)) return undefined;
  return async (paths, locks) => {
    const executor = await ensureBundledMxcExecutor({ asset: assets.raw, executablesRoot: paths.executables, random: systemRandom, files: nodeFileSystem, lock: locks.mechanism });
    const { sha256 } = parseMxcExecutorManifest(new TextDecoder().decode(assets.raw(MXC_EXECUTOR_MANIFEST_ASSET))).binary;
    return hostCheckedMxcExecutor(executor, sha256);
  };
};

export const prepareEmbeddedSandboxExecutables = async (
  ports: Pick<CliPorts, 'home' | 'platform' | 'env' | 'interrupt'>,
  assets: SeaAssets | undefined = seaAssets(),
): Promise<PreparedSandboxExecutables> => {
  const source = embeddedMxcExecutorSource(assets);
  if (source === undefined) return { available: false };
  const paths = await pathsOf(ports);
  return { available: true, mxcExecutor: await source(paths, resolveLayoutLocks(paths)) };
};
