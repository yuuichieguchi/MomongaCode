import { scopeToGeneration } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { reapToolMarkers } from './tool-markers.ts';
import type { ReapToolMarkersOptions } from './tool-markers.ts';

export const HOOK_HOST_MARKER_PREFIX = 'hook-host-';

export type ReapHookHostMarkersOptions = Omit<ReapToolMarkersOptions, 'dir'> & { sharedPaths: MomongaPaths; generation: number };

export const reapHookHostMarkers = async ({ sharedPaths, generation, ...options }: ReapHookHostMarkersOptions): Promise<void> => {
  const unreaped = await reapToolMarkers({ ...options, dir: scopeToGeneration(sharedPaths, generation).markers.tools, selects: (name) => name.startsWith(HOOK_HOST_MARKER_PREFIX) });
  if (unreaped.length > 0) throw new Error(`the hook commands of generation ${generation} could not be verified as stopped: ${unreaped.join(', ')}`);
};
