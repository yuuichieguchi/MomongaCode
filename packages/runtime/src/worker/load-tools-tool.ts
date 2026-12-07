import { canonicalJson } from '@momonga/foundation';
import { MAX_TOOL_PARAMETERS_BYTES } from '@momonga/protocol';
import { defineTool, ToolExecutionError } from '@momonga/tools';
import type { AnyTool, ToolSet } from '@momonga/tools';
import { LOAD_TOOLS_TOOL_NAME } from './tool-offer.ts';
import type { ToolLoading } from './tool-admission.ts';

type LoadToolsInput = { names: string[] };

const LOAD_TOOLS_TIMEOUT_MS = 30_000;

export type LoaderTier = 'common' | 'optional';

const hasOversizedSchema = (tool: AnyTool): boolean => Buffer.byteLength(canonicalJson(tool.inputSchema)) > MAX_TOOL_PARAMETERS_BYTES;

export const loaderTierFor = (deferred: readonly string[] | undefined, toolSet: Pick<ToolSet, 'tools' | 'get' | 'companions'>): LoaderTier => {
  if (deferred === undefined) return 'optional';
  const candidates = new Set([...deferred, ...toolSet.tools.filter(hasOversizedSchema).map((tool) => tool.name)]);
  for (const name of candidates) {
    if (name === LOAD_TOOLS_TOOL_NAME || toolSet.companions.has(name)) continue;
    const tool = toolSet.get(name);
    if (tool === undefined || tool.tier === 'essential') continue;
    if ((tool.tier ?? 'common') === 'common') return 'common';
  }
  return 'optional';
};

export const createLoadToolsTool = (loading: ToolLoading, tier: LoaderTier = 'optional'): AnyTool => {
  return defineTool<LoadToolsInput>({
    name: LOAD_TOOLS_TOOL_NAME,
    tier,
    description: 'Loads the full definitions of deferred tools from the catalog.',
    kind: 'read',
    sideEffect: 'read_only',
    inputSchema: {
      type: 'object',
      properties: { names: { type: 'array', minItems: 1, items: { type: 'string' }, description: 'Names of the tools to load' } },
      required: ['names'],
      additionalProperties: false,
    },
    timeoutMs: LOAD_TOOLS_TIMEOUT_MS,
    title: (input) => `Load ${input.names.join(', ')}`,
    subject: () => ({ kind: 'none', tool: LOAD_TOOLS_TOOL_NAME }),
    execute: async (input) => {
      const catalog = loading.catalog();
      const unknown = input.names.filter((name) => !catalog.includes(name));
      if (unknown.length > 0) throw new ToolExecutionError(`${unknown.join(', ')} is not in the catalog of ${LOAD_TOOLS_TOOL_NAME}`);
      const fresh = [...new Set(input.names)].filter((name) => !loading.isLoaded(name) && !loading.isClaimed(name));
      if (fresh.length === 0) return { status: 'completed', output: `${input.names.join(', ')} already loaded; the definitions are already available.` };
      loading.claim(fresh);
      try {
        const admission = await loading.admit(fresh);
        if (!admission.admitted) throw new ToolExecutionError(admission.reason);
      } catch (error) {
        loading.release(fresh);
        throw error;
      }
      return { status: 'completed', output: `Loaded ${fresh.join(', ')}; the definitions are available from the next request.`, toolsLoaded: fresh };
    },
  });
};
