import { withDownloadFetch } from '../network.ts';
import type { CliPorts } from '../ports.ts';

export type GuardProgress = {
  readonly phase: 'runtime' | 'model';
  readonly item: string;
  readonly downloadedBytes: number;
  readonly totalBytes: number | undefined;
};

export type LocalGuardStatus = 'ready' | 'missing' | 'unsupported';

export type LocalGuardPort = {
  readonly arch: string;
  inspect(modelId: string): Promise<LocalGuardStatus>;
  ensure(modelId: string, options: { signal: AbortSignal; onProgress?: (progress: GuardProgress) => void }): Promise<void>;
  remove(modelId: string): Promise<void>;
};

export type LocalGuardNetworkPorts = Pick<CliPorts, 'home' | 'env' | 'stderr' | 'files' | 'timers' | 'planProfiles'>;

export const createLocalGuardPort = (guardRoot: string, platform: NodeJS.Platform, arch: string, networkPorts: LocalGuardNetworkPorts): LocalGuardPort => ({
  arch,
  inspect: async (modelId) => {
    const { inspectGuardModel } = await import('@momonga/gateway');
    const result = await inspectGuardModel(guardRoot, modelId, { platform, arch });
    if (result.status === 'installed') return 'ready';
    if (result.status === 'unsupported') return 'unsupported';
    return 'missing';
  },
  ensure: async (modelId, { signal, onProgress }) => {
    await withDownloadFetch(networkPorts, signal, async (outbound) => {
      const { ensureGuardModel } = await import('@momonga/gateway');
      await ensureGuardModel({
        guardRoot,
        modelId,
        platform,
        arch,
        fetchFn: (input, init) => outbound(input, init as never) as never,
        signal,
        ...(onProgress === undefined ? {} : { onProgress }),
      });
    });
  },
  remove: async (modelId) => {
    const { removeGuardModel } = await import('@momonga/gateway');
    await removeGuardModel(guardRoot, modelId);
  },
});
