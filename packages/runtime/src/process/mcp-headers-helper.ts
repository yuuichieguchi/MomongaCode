import path from 'node:path';
import type { McpServerEntry } from '@momonga/config';
import { MCP_CONNECT_TIMEOUT_LIMITS, createOwnedDirectory, hostPaths, sessionRootsOf, uuidv7 } from '@momonga/foundation';
import type { Clock, KernelLockMechanism, MomongaPaths, OutboundNetwork, ProcessInspector, SandboxNetworkSetting } from '@momonga/foundation';
import type { McpHeadersHelper, McpHelperRun } from '@momonga/mcp';
import type { PolicyHostPorts } from '@momonga/policy';
import type { Sandbox, SandboxPolicy } from '@momonga/sandbox';
import { callNetworkOf, hookEnvOf, openGrantedNetwork, runSandboxedCommand, withNetwork } from '@momonga/tools';
import type { MarkerOwners, ShellHost } from '@momonga/tools';
import type { SandboxBindings } from '../ports.ts';
import { holdSandbox } from '../worker/held-sandbox.ts';
import { toolSandboxPolicyOf } from './tool-policy.ts';
import type { ToolSandboxPolicyInput } from './tool-policy.ts';
import type { UserSnapshot } from './settings-port.ts';

export type HeadersHelperHost = {
  paths: MomongaPaths;
  home: string;
  lock: KernelLockMechanism;
  fs: PolicyHostPorts;
  sandboxes: SandboxBindings;
  shellHost: ShellHost;
  clock: Clock;
  inspector: ProcessInspector;
  owners: MarkerOwners;
  drainIdleMs(): number;
  outboundNetwork(signal: AbortSignal): Promise<OutboundNetwork>;
  folderSettings(cwd: string, snapshot: UserSnapshot, signal: AbortSignal): Promise<Pick<HeadersHelperFolder, 'rules' | 'sandboxNetwork'>>;
};

export type HeadersHelperFolder = {
  cwd: string;
  env: Readonly<Record<string, string>>;
  values: Readonly<Record<string, string>>;
  rules: ToolSandboxPolicyInput['rules'];
  sandboxNetwork: SandboxNetworkSetting;
  servers: readonly McpServerEntry[];
  connectTimeoutMs: number | undefined;
};

type GrantedNetwork = Awaited<ReturnType<typeof openGrantedNetwork>>;

type HelperNetwork = { kind: 'refused'; reason: string } | { kind: 'granted'; granted: GrantedNetwork };

const helperNetworkOf = async (
  hosts: readonly string[] | undefined,
  sandbox: Sandbox['kind'],
  folder: Pick<HeadersHelperFolder, 'sandboxNetwork'>,
  policy: SandboxPolicy,
  env: Readonly<Record<string, string>>,
  outbound: () => Promise<OutboundNetwork>,
): Promise<HelperNetwork> => {
  if (hosts === undefined) return { kind: 'granted', granted: { sandboxPolicy: policy, env, settle: async () => [] } };
  const requested = { kind: 'hosts', hosts } as const;
  const admission = callNetworkOf({ requested, granted: requested, sandbox, unkeptHosts: folder.sandboxNetwork });
  if (admission.kind === 'refused') return { kind: 'refused', reason: admission.reason };
  return { kind: 'granted', granted: await openGrantedNetwork({ network: admission.scope, outboundNetwork: await outbound(), sandboxPolicy: withNetwork(policy, admission.sandboxNetwork), env }) };
};

const untilAborted = (signal: AbortSignal): Promise<never> =>
  new Promise<never>((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

export const createHeadersHelper = (host: HeadersHelperHost, folder: HeadersHelperFolder): McpHeadersHelper => ({
  run: async ({ server, command, signal }): Promise<McpHelperRun> => {
    const entry = folder.servers.find((candidate) => candidate.name === server);
    if (entry === undefined || !('url' in entry.config)) throw new Error(`MCP server "${server}" is not an http server of this pool`);
    const { keepEnv, hosts } = entry.config;
    const resolved = await sessionRootsOf(folder.cwd, [], hostPaths(signal));
    if (!resolved.ok) return { kind: 'not_started', reason: `root ${resolved.root} ${resolved.reason}` };
    const scratch = await createOwnedDirectory({ parent: host.paths.tmp.sessions, prefix: 'mcp-helper-', lock: host.lock });
    const tmpDir = scratch.path;
    try {
      const env = hookEnvOf(folder.env, keepEnv, folder.values);
      const held = await holdSandbox(host.sandboxes, env, signal);
      try {
        const policy = await toolSandboxPolicyOf(
          { paths: host.paths, home: host.home, fs: host.fs, ruleEnforcement: held.ruleEnforcement },
          { roots: resolved.roots, tmpDir, rules: folder.rules, gitConfigFiles: [], readableDirectories: [] },
          signal,
        );
        const network = await helperNetworkOf(hosts, held.sandbox.kind, folder, policy, env, () => host.outboundNetwork(signal));
        if (network.kind === 'refused') return { kind: 'not_started', reason: network.reason };
        const { granted } = network;
        let result: Awaited<ReturnType<typeof runSandboxedCommand>>;
        let refusals: string[] = [];
        try {
          result = await runSandboxedCommand({
            command,
            shell: await held.shell(),
            sandbox: held.sandbox,
            sandboxPolicy: granted.sandboxPolicy,
            env: granted.env,
            shellHost: host.shellHost,
            cwd: folder.cwd,
            markerFile: path.join(host.paths.markers.tools, `mcp-helper-${uuidv7()}`),
            clock: host.clock,
            signal,
            timeoutMs: folder.connectTimeoutMs ?? MCP_CONNECT_TIMEOUT_LIMITS.default,
            drainIdleMs: host.drainIdleMs(),
            stdin: '',
            tmpDir,
            inspector: host.inspector,
            owners: host.owners,
          });
        } finally {
          refusals = await granted.settle();
        }
        switch (result.kind) {
          case 'exited':
            return { kind: 'exited', code: result.exitCode, stdout: result.stdout, network: refusals };
          case 'signaled':
            return { kind: 'signalled', signal: result.signal, stdout: result.stdout, network: refusals };
          case 'spawn_error':
            return { kind: 'not_started', reason: result.message };
          case 'timed_out':
          case 'cancelled':
            return await untilAborted(signal);
        }
      } finally {
        held.done();
      }
    } finally {
      await scratch.dispose();
    }
  },
});
