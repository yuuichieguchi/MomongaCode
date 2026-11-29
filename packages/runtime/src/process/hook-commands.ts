import path from 'node:path';
import { uuidv7 } from '@momonga/foundation';
import type { Clock, OutboundNetwork } from '@momonga/foundation';
import type { RuntimeStore, Session } from '@momonga/store';
import { openGrantedNetwork, runSandboxedCommand, withNetwork } from '@momonga/tools';
import type { MarkerOwners, ShellHost } from '@momonga/tools';
import type { ProcessInspector } from '@momonga/foundation';
import type { SettingsPort, SkillsPort, ToolRuntimePort } from '../ports.ts';
import type { HostCommandEnding, HostCommandRequest, HostToolEnvironment } from '../service/hook-host.ts';
import { hookCommandPolicyFor } from '../worker/hook-command-policy.ts';
import { holdSandbox } from '../worker/held-sandbox.ts';
import { HOOK_HOST_MARKER_PREFIX } from './hook-host-markers.ts';

export type HookCommandHost = {
  store: Pick<RuntimeStore, 'getSession' | 'hookHost' | 'governing'>;
  tools: Pick<ToolRuntimePort, 'envFor' | 'policyFor' | 'recoveryContextFor' | 'sandboxes' | 'sessionState'>;
  settings: Pick<SettingsPort, 'rules' | 'sandboxNetwork'>;
  skills: SkillsPort;
  home: string;
  markerDir: string;
  shellHost: ShellHost;
  clock: Clock;
  inspector: ProcessInspector;
  owners: MarkerOwners;
  drainIdleMs(): number;
  outboundNetwork(signal: AbortSignal): Promise<OutboundNetwork>;
  signal: AbortSignal;
};

const sessionNamed = (host: HookCommandHost, sessionId: string): Session => {
  const session = host.store.getSession(sessionId);
  if (session === undefined) throw new Error(`session ${sessionId} does not exist`);
  return session;
};

export const createHookCommands = (host: HookCommandHost) => {
  const toolEnvironmentOf = async (sessionId: string): Promise<HostToolEnvironment> => {
    const { signal } = host;
    const session = sessionNamed(host, sessionId);
    const env = await host.tools.envFor(session, signal);
    const held = await holdSandbox(host.tools.sandboxes, env, signal);
    try {
      const policy = await hookCommandPolicyFor(host, session, { env, readableDirectories: (await host.skills.load(session, signal)).readDirectories, ruleEnforcement: held.ruleEnforcement, signal });
      return {
        env,
        projectDir: session.cwd,
        sandboxPolicy: policy.sandboxPolicy,
        sandboxKind: held.sandbox.kind,
        sandboxNetwork: await host.settings.sandboxNetwork(session, signal),
      };
    } finally {
      held.done();
    }
  };

  const runCommand = async (request: HostCommandRequest): Promise<HostCommandEnding> => {
    const row = host.store.hookHost.get(request.rowId);
    if (row === undefined) throw new Error(`host row ${request.rowId} does not exist`);
    const session = sessionNamed(host, row.sessionId);
    const { tmpDir } = await host.tools.recoveryContextFor(session, { env: request.env, signal: request.signal });
    const held = await holdSandbox(host.tools.sandboxes, request.env, request.signal);
    try {
      const granted =
        request.network.kind === 'hosts'
          ? await openGrantedNetwork({ network: { kind: 'hosts', hosts: request.network.hosts }, outboundNetwork: await host.outboundNetwork(request.signal), sandboxPolicy: request.sandboxPolicy, env: request.env })
          : { sandboxPolicy: request.network.kind === 'open' ? withNetwork(request.sandboxPolicy, 'allow') : request.sandboxPolicy, env: request.env, settle: async (): Promise<string[]> => [] };
      let result: Awaited<ReturnType<typeof runSandboxedCommand>>;
      let refusals: string[] = [];
      try {
        result = await runSandboxedCommand({
          command: request.command,
          shell: await held.shell(),
          sandbox: held.sandbox,
          sandboxPolicy: granted.sandboxPolicy,
          env: granted.env,
          shellHost: host.shellHost,
          cwd: request.cwd,
          markerFile: path.join(host.markerDir, `${HOOK_HOST_MARKER_PREFIX}${uuidv7()}`),
          clock: host.clock,
          signal: request.signal,
          timeoutMs: request.timeoutMs,
          drainIdleMs: host.drainIdleMs(),
          stdin: request.stdin,
          tmpDir,
          inspector: host.inspector,
          owners: host.owners,
        });
      } finally {
        refusals = await granted.settle();
      }
      return { ...result, refusals };
    } finally {
      held.done();
    }
  };

  const shellFolderOf = (sessionId: string): string => host.tools.sessionState(sessionNamed(host, sessionId)).cwd;

  return { toolEnvironmentOf, shellFolderOf, runCommand };
};
