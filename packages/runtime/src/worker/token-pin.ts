import { APP_PROOF_TOOL_NAME, CODE_GRAPH_TOOL_NAME, ORACLE_CHECK_TOOL_NAME } from '@momonga/protocol';
import { deferredSetOf } from '@momonga/memory';
import type { Run, RuntimeStore, Session } from '@momonga/store';
import type { ToolSet } from '@momonga/tools';
import type { SettingsPort } from '../ports.ts';
import { readTokenPin } from './pins.ts';
import { toolUsageWindowOf } from './tool-usage-window.ts';
import type { TokenPin } from './pins.ts';

export type { TokenPin } from './pins.ts';

export type TokenPolicy = Required<Omit<TokenPin, 'deferred'>> & { deferred: readonly string[] | undefined };

export const tokenPolicyOf = (pin: TokenPin | undefined): TokenPolicy => ({
  cachePrefix: pin?.cachePrefix === true,
  conciseDescriptions: pin?.conciseDescriptions === true,
  loopGuidance: pin?.loopGuidance === true,
  observedCapacity: pin?.observedCapacity === true,
  outputFormatters: pin?.outputFormatters ?? [],
  deferred: pin?.deferred,
});

const pinOfParent = (store: Pick<RuntimeStore, 'readRunEventsOfTypes'>, parentRunId: string): TokenPin => {
  const started = store.readRunEventsOfTypes(parentRunId, ['run.started'])[0];
  if (started === undefined || started.type !== 'run.started') throw new Error(`run ${parentRunId} has not recorded run.started, so it has pinned no token settings`);
  const token = started.pins['token'];
  return token === undefined ? {} : readTokenPin(token);
};

export const tokenPinFor = async (input: {
  store: Pick<RuntimeStore, 'readRunEventsOfTypes'>;
  settings: Pick<SettingsPort, 'context' | 'tools'>;
  session: Session;
  run: Run;
  signal: AbortSignal;
}): Promise<TokenPin> => {
  const { store, settings, session, run, signal } = input;
  if (run.parentRunId !== null) return pinOfParent(store, run.parentRunId);
  const [context, tools] = await Promise.all([settings.context(session, signal), settings.tools(session, signal)]);
  return {
    ...(context.cachePrefix ? { cachePrefix: true } : {}),
    ...(tools.conciseDescriptions ? { conciseDescriptions: true } : {}),
    ...(context.outputFormatters.length === 0 ? {} : { outputFormatters: [...context.outputFormatters] }),
    ...(context.loopGuidance ? { loopGuidance: true } : {}),
    ...(context.observedCapacity ? { observedCapacity: true } : {}),
  };
};

export const deferredPinFor = async (input: {
  store: RuntimeStore;
  settings: Pick<SettingsPort, 'tools'>;
  session: Session;
  run: Run;
  signal: AbortSignal;
}): Promise<Pick<TokenPin, 'deferred'>> => {
  const { store, settings, session, run, signal } = input;
  if (run.parentRunId !== null || !(await settings.tools(session, signal)).deferral) return {};
  return { deferred: deferredSetOf({ runs: await toolUsageWindowOf(store, session.cwd) }) };
};

export const LARGE_WINDOW_EAGER_CODE_INTEL_TOKENS = 65_536;

const LARGE_WINDOW_EAGER_TOOLS: ReadonlySet<string> = new Set([CODE_GRAPH_TOOL_NAME, ORACLE_CHECK_TOOL_NAME, APP_PROOF_TOOL_NAME]);

export const claimDeferredOf = (
  pinned: readonly string[] | undefined,
  toolSet: Pick<ToolSet, 'tools' | 'get'>,
  contextWindow?: number,
): readonly string[] | undefined => {
  if (pinned === undefined) return undefined;
  const eagerCodeIntel = contextWindow !== undefined && contextWindow >= LARGE_WINDOW_EAGER_CODE_INTEL_TOKENS;
  const isExempt = (name: string): boolean => toolSet.get(name)?.alwaysLoad === true || (eagerCodeIntel && LARGE_WINDOW_EAGER_TOOLS.has(name));
  const defaultDeferred = toolSet.tools
    .filter((tool) => (tool.server !== undefined || tool.deferByDefault === true) && !isExempt(tool.name))
    .map((tool) => tool.name);
  return [...new Set([...pinned.filter((name) => !isExempt(name)), ...defaultDeferred])].sort();
};
