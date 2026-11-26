import { ruleEnforcementOf } from '@momonga/foundation';
import type { Sandbox } from '@momonga/sandbox';
import { hostBashShell, nodeShellHost } from '@momonga/tools';
import type { SandboxBinding, SandboxBindings } from '../ports.ts';

export const fixedSandboxBindings = (sandbox: Sandbox): SandboxBindings => {
  const shellHost = nodeShellHost();
  const binding: SandboxBinding = { sandbox, ruleEnforcement: ruleEnforcementOf(sandbox.kind), shellOf: (env) => hostBashShell(shellHost, env) };
  return { acquire: async () => ({ value: binding, release: () => undefined }) };
};
