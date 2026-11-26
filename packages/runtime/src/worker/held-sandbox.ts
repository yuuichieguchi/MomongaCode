import type { RuleEnforcement } from '@momonga/foundation';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import type { ToolSlot } from '@momonga/tools';
import type { SandboxBindings } from '../ports.ts';

export type HeldSandbox = { readonly sandbox: Sandbox; readonly ruleEnforcement: RuleEnforcement; shell(): Promise<CommandShell>; readonly powershell?: ToolSlot; done(): void };

const memoizedShell = (shellOf: () => CommandShell | Promise<CommandShell>): (() => Promise<CommandShell>) => {
  let resolved: Promise<CommandShell> | undefined;
  return () => {
    resolved ??= Promise.resolve().then(shellOf);
    return resolved;
  };
};

export const holdSandbox = async (bindings: SandboxBindings, env: Readonly<Record<string, string | undefined>>, signal: AbortSignal): Promise<HeldSandbox> => {
  const lease = await bindings.acquire(signal);
  const { sandbox: bound, ruleEnforcement, powershell: powershellSlot } = lease.value;
  let holders = 1;
  const letGo = (): void => {
    holders -= 1;
    if (holders === 0) lease.release();
  };
  const counted = (inner: Sandbox): Sandbox => ({
    kind: inner.kind,
    spawn: async (command, policy, spawnSignal, descriptors) => {
      holders += 1;
      let child: Awaited<ReturnType<Sandbox['spawn']>>;
      try {
        child = await inner.spawn(command, policy, spawnSignal, descriptors);
      } catch (error) {
        letGo();
        throw error;
      }
      void child.exited.then(letGo, letGo);
      return child;
    },
  });
  const powershell: ToolSlot | undefined =
    powershellSlot === undefined ? undefined : { sandbox: counted(powershellSlot.sandbox), shell: memoizedShell(() => powershellSlot.shellOf(env)) };
  let finished = false;
  return {
    sandbox: counted(bound),
    ruleEnforcement,
    shell: memoizedShell(() => lease.value.shellOf(env)),
    ...(powershell === undefined ? {} : { powershell }),
    done: () => {
      if (finished) return;
      finished = true;
      letGo();
    },
  };
};
