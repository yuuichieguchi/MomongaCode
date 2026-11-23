import {
  BUSYBOX_MANIFEST_ASSET,
  MXC_EXECUTOR_MANIFEST_ASSET,
  ensureBundledBusybox,
  ensureBundledMxcExecutor,
  hostCheckedBusybox,
  hostCheckedMxcExecutor,
  nodeFileSystem,
  parseBusyboxManifest,
  parseMxcExecutorManifest,
  resolveLayoutLocks,
  systemRandom,
} from '@momonga/foundation';
import type { CliPorts } from '../ports.ts';
import { pathsOf } from '../paths.ts';
import { seaKeeperAssets } from '../keeper/host.ts';
import type { EmbeddedKeeperAssets } from '../keeper/host.ts';

export type PreparedSandboxExecutables = { available: false } | { available: true; mxcExecutor(): string; busybox(): string };

const manifestText = (assets: EmbeddedKeeperAssets, name: string): string => new TextDecoder().decode(assets.raw(name));

export const prepareEmbeddedSandboxExecutables = async (
  ports: Pick<CliPorts, 'home' | 'platform' | 'env' | 'interrupt'>,
  assets: EmbeddedKeeperAssets | undefined = seaKeeperAssets(),
): Promise<PreparedSandboxExecutables> => {
  if (assets === undefined) return { available: false };
  if (!assets.present(MXC_EXECUTOR_MANIFEST_ASSET) || !assets.present(BUSYBOX_MANIFEST_ASSET)) return { available: false };
  const paths = await pathsOf(ports);
  const extraction = { asset: assets.raw, executablesRoot: paths.executables, random: systemRandom, files: nodeFileSystem, lock: resolveLayoutLocks(paths).mechanism };
  const executor = await ensureBundledMxcExecutor(extraction);
  const busybox = await ensureBundledBusybox(extraction);
  return {
    available: true,
    mxcExecutor: hostCheckedMxcExecutor(executor, parseMxcExecutorManifest(manifestText(assets, MXC_EXECUTOR_MANIFEST_ASSET)).binary.sha256),
    busybox: hostCheckedBusybox(busybox, parseBusyboxManifest(manifestText(assets, BUSYBOX_MANIFEST_ASSET)).binary.sha256),
  };
};
