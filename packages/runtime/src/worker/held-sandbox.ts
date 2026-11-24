import type { RuleEnforcement } from '@momonga/foundation';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import type { ToolSlot } from '@momonga/tools';
import type { SandboxBindings } from '../ports.ts';

export type HeldSandbox = { readonly sandbox: Sandbox; readonly ruleEnforcement: RuleEnforcement; readonly shell: CommandShell; readonly powershell?: ToolSlot; done(): void };

export const holdSandbox = async (bindings: SandboxBindings, env: Readonly<Record<string, string | undefined>>, signal: AbortSignal): Promise<HeldSandbox> => {
  const lease = await bindings.acquire(signal);
  const { sandbox: bound, ruleEnforcement, powershell: powershellSlot } = lease.value;
  let shell: CommandShell;
  try {
    shell = await lease.value.shellOf(env);
  } catch (error) {
    lease.release();
    throw error;
  }
  let holders = 1;
  const letGo = (): void => {
    holders -= 1;
    if (holders === 0) lease.release();
  };
  const counted = (inner: Sandbox): Sandbox => ({
    kind: inner.kind,
    spawn: async (command, policy, spawnSignal, descriptors) => {
      const child = await inner.spawn(command, policy, spawnSignal, descriptors);
      holders += 1;
      void child.exited.then(letGo, letGo);
      return child;
    },
  });
  let powershell: ToolSlot | undefined;
  if (powershellSlot !== undefined) {
    let resolved: Promise<CommandShell> | undefined;
    powershell = {
      sandbox: counted(powershellSlot.sandbox),
      shell: () => {
        resolved ??= Promise.resolve().then(() => powershellSlot.shellOf(env));
        return resolved;
      },
    };
  }
  let finished = false;
  return {
    sandbox: counted(bound),
    ruleEnforcement,
    shell,
    ...(powershell === undefined ? {} : { powershell }),
    done: () => {
      if (finished) return;
      finished = true;
      letGo();
    },
  };
};
