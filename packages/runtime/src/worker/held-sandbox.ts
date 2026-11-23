import type { RuleEnforcement } from '@momonga/foundation';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import type { SandboxBindings } from '../ports.ts';

export type HeldSandbox = { readonly sandbox: Sandbox; readonly ruleEnforcement: RuleEnforcement; readonly shell: CommandShell; done(): void };

export const holdSandbox = async (bindings: SandboxBindings, env: Readonly<Record<string, string | undefined>>, signal: AbortSignal): Promise<HeldSandbox> => {
  const lease = await bindings.acquire(signal);
  const { sandbox: bound, ruleEnforcement } = lease.value;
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
  const sandbox: Sandbox = {
    kind: bound.kind,
    spawn: async (command, policy, spawnSignal, descriptors) => {
      const child = await bound.spawn(command, policy, spawnSignal, descriptors);
      holders += 1;
      void child.exited.then(letGo, letGo);
      return child;
    },
  };
  let finished = false;
  return {
    sandbox,
    ruleEnforcement,
    shell,
    done: () => {
      if (finished) return;
      finished = true;
      letGo();
    },
  };
};
