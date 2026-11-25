import { settledOrAborted } from '@momonga/foundation';
import type { Awaitable } from '@momonga/foundation';
import { installPowerShellAnalysis, loadPowerShellGrammar } from '@momonga/tools';
import type { PowerShellGrammarBytes } from '@momonga/tools';
import { hasPowerShellSlot } from './powershell-slot-platforms.ts';

export type PowerShellGrammarSource = () => Awaitable<PowerShellGrammarBytes>;

export type PowerShellGrammarStart = { platform: NodeJS.Platform; grammar?: PowerShellGrammarSource; warn(text: string): void; signal: AbortSignal };

export const installPowerShellGrammarAtStart = async ({ platform, grammar, warn, signal }: PowerShellGrammarStart): Promise<void> => {
  if (!hasPowerShellSlot(platform) || grammar === undefined) return;
  let loaded: Awaited<ReturnType<typeof loadPowerShellGrammar>>;
  try {
    const bytes = await settledOrAborted(Promise.resolve().then(grammar), signal);
    loaded = await settledOrAborted(loadPowerShellGrammar(bytes), signal);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    warn(error instanceof Error ? error.message : String(error));
    return;
  }
  installPowerShellAnalysis(loaded);
};
