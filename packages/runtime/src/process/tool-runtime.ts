import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { credentialNamesOf, stopValuesOfSettings } from '@momonga/config';
import type { McpServerEntry, McpServerFailure } from '@momonga/config';
import {
  canonicalJson,
  createEncryptedCredentialStore,
  createExecWithStdin,
  givenCredentialSecretStore,
  givenSecretStoreChildEnv,
  minimalChildEnv,
  generationMarkerDirectories,
  inspectProcessLock,
  generationLayout,
  generationOfDirectoryName,
  nodeFileSystem,
  releaseSessionScratch,
  ruleEnforcementOf,
  sha256Hex,
  layoutProcessInspector,
  systemRandom,
} from '@momonga/foundation';
import type { Clock, CredentialSecretStore, HelperSelf, JsonLogger, KernelLockMechanism, LockCapabilityProbe, MomongaPaths, ProcessInspector, Timing, RolePort, RuleEnforcement, SandboxNetworkSetting, SecretStore, SessionScratch } from '@momonga/foundation';
import { createMcpPool, mcpCredentialDirectory, systemResolver } from '@momonga/mcp';
import type { McpAuthorizingPool, McpPool, McpPoolOptions, McpRemotePorts, StdioLaunch } from '@momonga/mcp';
import type { SandboxBindings } from '../ports.ts';
import type { RuntimeStore, Session } from '@momonga/store';
import { holdSandbox } from '../worker/held-sandbox.ts';
import { ToolExecutionError, createBuiltinTools, createComputerUseTools, createGitWorkTreeObserver, createHostRipgrepLocator, createLspManager, createMarkerOwners, createPolicyFilesystem, createToolExecutor, createToolRegistry, writerLaunchOf } from '@momonga/tools';
import type { AnyTool, ChildLaunch, LspManager, ToolContext, BuiltinToolOffer, BundledRipgrepResolver, ForgeAccess, ForgeFetch, MarkerOwners, ShellHost, ToolListOptions, ToolSet, ToolSource, ToolSourceListing, UserPolicy, WorkTreeObserver } from '@momonga/tools';
import type { PolicyHostFilesystem } from '@momonga/policy';
import type { ToolEnv, ToolRuntimePort } from '../ports.ts';
import type { LspAdminPort } from '../service/input-routes.ts';
import type { RunNotifier } from '../service/notifier.ts';
import type { ServiceTimers } from '../service/timers.ts';
import { createBackgroundJobs } from './background-jobs.ts';
import { createOperationToolSource } from './operation-tools.ts';
import type { UserSnapshot } from './settings-port.ts';
import { createNodeJobMarkerFiles } from './job-marker-files.ts';
import type { BackgroundJobRegistry } from './background-jobs.ts';
import { SANDBOX_KILL_GRACE_MS } from './constants.ts';
import { clientValuesOf, declaredValuesOf, poolKeyPartsOf } from './client-values.ts';
import { createHeadersHelper } from './mcp-headers-helper.ts';
import type { HeadersHelperHost } from './mcp-headers-helper.ts';
import { createMcpAdmin, loadSessionMcpServers } from './mcp-admin.ts';
import type { McpAdmin } from './mcp-admin.ts';
import { createMcpPoolCache } from './mcp-pool-cache.ts';
import type { NetworkOf } from './network-derivation.ts';
import type { ComputerUseManager } from './computer-use-manager.ts';
import type { McpPoolCache } from './mcp-pool-cache.ts';
import { createSessionStates } from './session-states.ts';
import type { SessionStates } from './session-states.ts';
import type { SettingsComposition } from './settings-port.ts';
import { createPolicyFor, createRecoveryContextFor } from './tool-policy.ts';
import type { EnforcedPolicyFor } from './tool-policy.ts';
import { fileFactsOf } from '../file-facts.ts';

export const observerStoreRoot = (paths: { state: string }): string => path.join(paths.state, 'observer');


export type ToolRuntimeOptions = {
  mcpLaunch: StdioLaunch;
  childLaunch: ChildLaunch;
  hostParallelism: number;
  lockCapability: LockCapabilityProbe;
  kernelLock: KernelLockMechanism;
  paths: MomongaPaths;
  sharedPaths: MomongaPaths;
  generation: number;
  role: Pick<RolePort, 'current'>;
  onJobSettled?: () => void;
  onAuthorizationEnded?: () => void;
  home: string;
  version: string;
  store: RuntimeStore;
  notifier: Pick<RunNotifier, 'watchRun'>;
  clock: Clock;
  timers: ServiceTimers;
  logger: JsonLogger;
  report(error: unknown): void;
  sandboxes: SandboxBindings;
  forgeSecretStore?: () => SecretStore;
  forgeFetch?: ForgeFetch;
  helperSelf: HelperSelf;
  shellHost: ShellHost;
  settings: Pick<SettingsComposition, 'envFor' | 'referenceEnvFor' | 'takeUserSnapshot' | 'userSnapshot' | 'admitUserSnapshot' | 'keptLayers' | 'loadSessionSettings' | 'trustOracle' | 'sandboxNetwork' | 'recordFlagApprovals' | 'planProfiles'>;
  reapTiming: Timing;
  leaseMs: number;
  heartbeatMs: number;
  createPool?: (options: McpPoolOptions) => McpPool;
  createAdminPool?: (options: McpPoolOptions) => McpAuthorizingPool;
  mcpRemote?: Omit<McpRemotePorts, 'network'>;
  network: NetworkOf;
  credentialSecretStore?: CredentialSecretStore;
  ensureSessionTmpDir?: (paths: MomongaPaths, sessionId: string) => Promise<SessionScratch>;
  policyFilesystem?: PolicyHostFilesystem;
  bundledRipgrep?: BundledRipgrepResolver;
  owners?: MarkerOwners;
  computerUse?: ComputerUseManager;
};

export type ToolRuntime = {
  port: ToolRuntimePort;
  userPolicy: UserPolicy;
  mcpPools: McpPoolCache;
  mcpAdmin: McpAdmin;
  lspManager: LspManager;
  lspAdmin: LspAdminPort;
  sessionStates: SessionStates;
  jobs: BackgroundJobRegistry;
  owners: MarkerOwners;
  inspector: ProcessInspector;
  computerUse?: ComputerUseManager;
  forgeOf(snapshot: UserSnapshot): ForgeAccess;
};

const dedupe = (notices: readonly string[]): string[] => [...new Set(notices)];

export const createToolRuntime = (options: ToolRuntimeOptions): ToolRuntime => {
  const { paths, home, store, notifier, clock, timers, logger, report, sandboxes, settings, reapTiming } = options;
  if (!path.isAbsolute(home)) throw new TypeError(`home must be an absolute path, got ${home}`);
  const createPool = options.createPool ?? createMcpPool;
  const mcpRemote: Omit<McpRemotePorts, 'network'> = options.mcpRemote ?? {
    credentials: createEncryptedCredentialStore({
      directory: mcpCredentialDirectory(paths),
      stateDirectory: paths.state,
      secretStore: options.credentialSecretStore ?? givenCredentialSecretStore(createExecWithStdin({ ...minimalChildEnv(process.env), ...givenSecretStoreChildEnv(process.env) }), process.env),
      plaintextTokenFiles: () => settings.takeUserSnapshot().settings.credentials.plaintextTokenFiles,
      lock: options.kernelLock,
    }),
    randomToken: () => randomBytes(32).toString('base64url'),
    openAuthorizationUrl: () => Promise.reject(new Error('the daemon never opens a browser; authorization URLs are handed to the client through the Run API')),
    resolver: systemResolver,
  };

  const policyFilesystem = options.policyFilesystem ?? createPolicyFilesystem();
  const { lockCapability, kernelLock } = options;
  const inspector = layoutProcessInspector(lockCapability);
  const owners = options.owners ?? createMarkerOwners();
  const jobs = createBackgroundJobs({
    store,
    owners,
    clock,
    timers,
    markerDir: paths.markers.tools,
    generation: options.generation,
    jobsDir: paths.jobs,
    role: options.role,
    ...(options.onJobSettled === undefined ? {} : { onSettled: options.onJobSettled }),
    markerDirOf: (ownerGeneration) => generationMarkerDirectories(options.sharedPaths, ownerGeneration).tools,
    ownerAlive: async (ownerGeneration) =>
      (await inspectProcessLock(generationLayout(home, ownerGeneration).locks.runtime, { mechanism: kernelLock })).state !== 'free',
    markerFiles: createNodeJobMarkerFiles(lockCapability),
    files: nodeFileSystem,
    inspector,
    killGraceMs: SANDBOX_KILL_GRACE_MS,
    reapTiming,
    onWarning: (message) => logger.warn(message),
    report,
  });
  const executor = createToolExecutor({
    writerLaunch: writerLaunchOf(options.helperSelf),
    jobs,
    hostParallelism: options.hostParallelism,
    outboundNetwork: async (signal) => (await options.network(signal)).outbound,
    fs: policyFilesystem,
    leaseMs: options.leaseMs,
    heartbeatMs: options.heartbeatMs,
    idempotency: store.idempotency,
    blobs: store.blobs,
    clock,
    shellHost: options.shellHost,
    random: systemRandom,
    files: nodeFileSystem,
    processMarkerDir: paths.markers.tools,
    earlierMarkerDirs: async () =>
      (await nodeFileSystem.readdir(options.sharedPaths.markers.root))
        .map(generationOfDirectoryName)
        .filter((generation): generation is number => generation !== undefined)
        .map((generation) => generationMarkerDirectories(options.sharedPaths, generation).tools),
    owners,
    callLockDir: paths.callLocks,
    layout: paths,
    kernelLock,
    onWarning: (message) => logger.warn(message),
    reap: { timing: reapTiming, inspector },
  });
  const readCloseGraceMs = (): number => stopValuesOfSettings(settings.takeUserSnapshot().settings).mcpCloseGraceMs;
  const helperHost: HeadersHelperHost = {
    paths,
    home,
    lock: kernelLock,
    fs: policyFilesystem,
    sandboxes,
    shellHost: options.shellHost,
    clock,
    inspector,
    owners,
    drainIdleMs: () => settings.takeUserSnapshot().settings.tools.bash.drainIdleMs,
    outboundNetwork: async (signal) => (await options.network(signal)).outbound,
    folderSettings: async (cwd, snapshot, signal) => {
      const folder = await settings.loadSessionSettings(cwd, snapshot, signal);
      return { rules: folder.rules, sandboxNetwork: folder.settings.sandboxNetwork };
    },
  };
  const valuesOf = clientValuesOf(store.clients);
  const mcpAdmin = createMcpAdmin({
    helper: helperHost,
    home,
    store,
    clock,
    timers,
    logger,
    report,
    settings,
    remote: mcpRemote,
    network: options.network,
    createPool: options.createAdminPool ?? createMcpPool,
    clientVersion: options.version,
    readCloseGraceMs,
    readConnectTimeoutMs: () => settings.takeUserSnapshot().settings.mcp.connectTimeoutMs,
    markers: { dir: paths.markers.mcp, inspector, onWarning: (message) => logger.warn(message) },
    launch: options.mcpLaunch,
    ...(options.onAuthorizationEnded === undefined ? {} : { onAuthorizationEnded: options.onAuthorizationEnded }),
  });
  const mcpPools = createMcpPoolCache({ store, notifier, timers, logger, report, readCloseGraceMs });
  const sessionStates = createSessionStates({ clock, store, logger, releaseScratch: (sessionId) => releaseSessionScratch(path.join(paths.tmp.sessions, sessionId)) });
  const policyOptions = { paths, home, fs: policyFilesystem, sessionStates, lock: kernelLock, ...(options.ensureSessionTmpDir === undefined ? {} : { ensureSessionTmpDir: options.ensureSessionTmpDir }) };
  const policyBuilders = new Map<RuleEnforcement, EnforcedPolicyFor>();
  const policyFor: ToolRuntimePort['policyFor'] = async (session, request) => {
    const builder = policyBuilders.get(request.ruleEnforcement) ?? createPolicyFor({ ...policyOptions, ruleEnforcement: request.ruleEnforcement });
    policyBuilders.set(request.ruleEnforcement, builder);
    const { sandboxUnixSockets } = settings.takeUserSnapshot().settings;
    return { ...(await builder(session, { ...request, unixSocketAllow: sandboxUnixSockets.allow })), sandboxNetwork: await settings.sandboxNetwork(session, request.signal) };
  };
  const recoveryContextFor = createRecoveryContextFor(policyOptions);
  const operationTools = createOperationToolSource({
    drainIdleMs: () => settings.takeUserSnapshot().settings.tools.bash.drainIdleMs,
    paths,
    home,
    sandboxes,
    fs: policyFilesystem,
    network: options.network,
    shellHost: options.shellHost,
    owners,
    inspector,
    ...(options.forgeSecretStore === undefined ? {} : { secretStore: options.forgeSecretStore }),
    ...(options.forgeFetch === undefined ? {} : { forgeFetch: options.forgeFetch }),
    helperSelf: options.helperSelf,
  });

  const builtinOfferOf = async (
    session: Session,
    env: ToolEnv,
    snapshot: UserSnapshot,
    signal: AbortSignal,
    planModeTools = true,
  ): Promise<BuiltinToolOffer> => {
    const held = await holdSandbox(sandboxes, env, signal);
    const { sandbox, powershell } = held;
    const shell = await held.shell().finally(() => held.done());
    const userSettings = snapshot.settings;
    const runtimeEnv = { ...session.env, ...userSettings.env };
    return {
      sandbox: sandbox.kind,
      sandboxNetwork: await settings.sandboxNetwork(session, signal),
      shell,
      ...(powershell === undefined ? {} : { powershell: { sandbox: powershell.sandbox.kind } }),
      ...(planModeTools ? {} : { planModeTools: false }),
      webSearch: {
        provider: userSettings.webSearch.provider,
        ...(userSettings.webSearch.searxngUrl === undefined ? {} : { searxngUrl: userSettings.webSearch.searxngUrl }),
        ...(runtimeEnv['BRAVE_SEARCH_API_KEY'] === undefined ? {} : { braveApiKey: runtimeEnv['BRAVE_SEARCH_API_KEY'] }),
        ...(runtimeEnv['TAVILY_API_KEY'] === undefined ? {} : { tavilyApiKey: runtimeEnv['TAVILY_API_KEY'] }),
        ...(runtimeEnv['SEARXNG_URL'] === undefined ? {} : { searxngUrlEnv: runtimeEnv['SEARXNG_URL'] }),
      },
    };
  };

  const toolSet: ToolRuntimePort['toolSet'] = async (runId, { signal, env, additionalTools, only, runStart }) => {
    const run = store.getRun(runId);
    if (run === undefined) throw new Error(`run ${runId} does not exist`);
    const session = store.getSession(run.sessionId);
    if (session === undefined) throw new Error(`session ${run.sessionId} does not exist`);
    const snapshot = await settings.userSnapshot(signal);
    const trust = (await store.trust.decisionAsked(session.cwd, signal)).decision;
    const network = await options.network(signal);

    let acquiredHere = false;
    try {
      const loaded = await settings.loadSessionSettings(session.cwd, snapshot, signal);
      const { toolIdleTimeoutNetworkMs, toolIdleTimeoutStdioMs, toolTotalTimeoutMs, connectTimeoutMs } = loaded.settings.mcp;
      const callBounds = {
        ...(toolIdleTimeoutNetworkMs === undefined ? {} : { toolIdleTimeoutNetworkMs }),
        ...(toolIdleTimeoutStdioMs === undefined ? {} : { toolIdleTimeoutStdioMs }),
        ...(toolTotalTimeoutMs === undefined ? {} : { toolTotalTimeoutMs }),
        ...(connectTimeoutMs === undefined ? {} : { connectTimeoutMs }),
      };
      const { credentials } = loaded.settings;
      const credentialNames = credentialNamesOf(loaded.settings);
      const poolSpecOf = (servers: McpServerEntry[], values: Readonly<Record<string, string>>): { key: string; create(): McpPool } => ({
        key: sha256Hex(
          canonicalJson({
            project: session.cwd,
            ...poolKeyPartsOf(servers, values, env),
            trust: trust ?? 'unset',
            credentials,
            credentialNames,
            network: network.identity,
            ...(Object.keys(callBounds).length === 0 ? {} : { callBounds }),
          }),
        ),
        create: () =>
          createPool({
            servers,
            projectDir: session.cwd,
            baseEnv: env,
            files: nodeFileSystem,
            launch: options.mcpLaunch,
            clock,
            clientVersion: options.version,
            credentials,
            credentialNames,
            timers,
            remote: { ...mcpRemote, network: network.outbound },
            markers: { dir: paths.markers.mcp, inspector, onWarning: (message) => logger.warn(message) },
            closeGraceMs: readCloseGraceMs,
            headersHelper: createHeadersHelper(helperHost, { cwd: session.cwd, env, values, rules: loaded.rules, sandboxNetwork: loaded.settings.sandboxNetwork, servers, connectTimeoutMs }),
            ...callBounds,
          }),
      });
      const serversFor = (values: Readonly<Record<string, string>>, using: AbortSignal) => loadSessionMcpServers({ home, settings }, session, env, snapshot, 'read', using, values);
      const listedValues = valuesOf(run.clientId);
      const mcp = await serversFor(listedValues, signal);
      const sources: ToolSource[] = [];
      if (mcp.enabled.length > 0) {
        const listedSpec = poolSpecOf(mcp.enabled, listedValues);
        const acquired = mcpPools.acquire(runId, listedSpec);
        acquiredHere = acquired.changed;
        const poolAtCall = async (values: Readonly<Record<string, string>>, using: AbortSignal): Promise<{ key: string; servers: readonly McpServerEntry[]; failed: readonly McpServerFailure[]; pool: McpPool | undefined }> => {
          const reloaded = await serversFor(values, using);
          const spec = poolSpecOf(reloaded.enabled, values);
          return { key: spec.key, servers: reloaded.enabled, failed: reloaded.failed, pool: reloaded.enabled.length === 0 ? undefined : mcpPools.hold(runId, spec) };
        };
        const listedAtCall = new Map<string, Promise<readonly AnyTool[]>>();
        const toolAtCall = async (server: string, listed: AnyTool, using: AbortSignal): Promise<AnyTool> => {
          const values = valuesOf(run.clientId);
          if (canonicalJson(declaredValuesOf(mcp.enabled, values)) === canonicalJson(declaredValuesOf(mcp.enabled, listedValues))) return listed;
          const current = await poolAtCall(values, using);
          if (current.key === listedSpec.key) return listed;
          const index = current.servers.findIndex((entry) => entry.name === server);
          const source = index === -1 ? undefined : current.pool?.sources[index];
          if (source === undefined) {
            const failure = current.failed.find((entry) => entry.name === server);
            if (failure === undefined) throw new Error(`MCP server ${server} left the configuration of run ${runId}`);
            throw new ToolExecutionError(`MCP server ${server} was skipped: ${failure.reason}`);
          }
          const listingKey = canonicalJson([current.key, server]);
          const listing = listedAtCall.get(listingKey) ?? source.list({ signal: using });
          listedAtCall.set(listingKey, listing);
          let tools: readonly AnyTool[];
          try {
            tools = await listing;
          } catch (error) {
            listedAtCall.delete(listingKey);
            if (using.aborted) throw using.reason;
            throw new ToolExecutionError(error instanceof Error ? error.message : String(error));
          }
          const tool = tools.find((candidate) => candidate.name === listed.name);
          if (tool === undefined) throw source.unknownTool(listed);
          return tool;
        };
        const calledAtCall = (server: string, tool: AnyTool): AnyTool => {
          const { releaseCheckpoint, stopText } = tool;
          const ranBy = new WeakMap<ToolContext, AnyTool>();
          return {
            ...tool,
            execute: async (input, ctx, prepared) => {
              const current = await toolAtCall(server, tool, ctx.signal);
              ranBy.set(ctx, current);
              return current.execute(input, ctx, prepared);
            },
            ...(releaseCheckpoint === undefined
              ? {}
              : {
                  releaseCheckpoint: async (checkpoint, ctx) => {
                    const current = await toolAtCall(server, tool, ctx.signal);
                    if (current.releaseCheckpoint === undefined) throw new Error(`${tool.name} on its current connection has no releaseCheckpoint`);
                    return current.releaseCheckpoint(checkpoint, ctx);
                  },
                }),
            ...(stopText === undefined
              ? {}
              : {
                  stopText: async (stop) => {
                    const ran = ranBy.get(stop.ctx) ?? tool;
                    if (ran.stopText === undefined) throw new Error(`${tool.name} on the connection that ran the call has no stopText`);
                    return ran.stopText(stop);
                  },
                }),
          };
        };
        const listOnce = async (server: string, source: ToolSource, listOptions: ToolListOptions | undefined): Promise<ToolSourceListing> => {
          try {
            return source.listWithNotices === undefined ? { tools: await source.list(listOptions), notices: [] } : await source.listWithNotices(listOptions);
          } catch (error) {
            if (listOptions?.signal?.aborted === true || store.sessionFacts.warnUnreachable(session.id, server)) throw error;
            return { tools: [], notices: [] };
          }
        };
        acquired.pool.sources.forEach((source, index) => {
          const server = mcp.enabled[index]?.name;
          if (server === undefined) throw new Error(`the MCP pool has more sources than servers`);
          const listWithNotices = async (listOptions?: ToolListOptions): Promise<ToolSourceListing> => {
            const listing = await listOnce(server, source, listOptions);
            return { ...listing, tools: listing.tools.map((tool) => calledAtCall(server, tool)) };
          };
          sources.push({ id: source.id, list: async (listOptions) => (await listWithNotices(listOptions)).tools, listWithNotices });
        });
      } else {
        mcpPools.release(runId);
      }

      const registry = createToolRegistry();
      for (const tool of createBuiltinTools(await builtinOfferOf(session, env, snapshot, signal, run.parentRunId === null))) registry.register(tool);
      if (trust === 'trusted') for (const tool of operationTools.tools(snapshot)) registry.register(tool);
      if (options.computerUse !== undefined && options.computerUse.supported) {
        let rootRun = run;
        while (rootRun.parentRunId !== null) {
          const parent = store.getRun(rootRun.parentRunId);
          if (parent === undefined) break;
          rootRun = parent;
        }
        const clientKind = rootRun.clientId === null ? undefined : store.clients.get(rootRun.clientId)?.kind;
        const interactive = clientKind !== 'print' && clientKind !== 'command';
        const rootSessionId = store.rootSessionId(session.id);
        if (interactive && options.computerUse.isEnabled(rootSessionId)) {
          const label = run.parentRunId === null ? 'Main agent' : `Subagent ${run.id.slice(0, 8)}`;
          for (const tool of createComputerUseTools(options.computerUse.hostForRun({ rootSessionId, runId, label }))) {
            registry.register(tool);
          }
        }
      }
      for (const tool of additionalTools ?? []) registry.register(tool);
      for (const source of sources) registry.addSource(source);
      const set = await registry.snapshot({ signal, ...(runStart === undefined ? {} : { runStart }), ...(only === undefined ? {} : { only }) });

      const notices = dedupe([...mcp.failed.map((failure) => `MCP server ${failure.name} was skipped: ${failure.reason}`), ...set.notices]);
      const fileWarnings = fileFactsOf({ settings: loaded.warnings, mcp: mcp.warnings, pendingServers: mcp.pendingApproval, skills: [], agents: [] }).map((fact) => fact.message);
      return { ...set, notices: Object.freeze(notices), fileWarnings: Object.freeze(fileWarnings) } satisfies ToolSet;
    } catch (error) {
      if (acquiredHere) mcpPools.release(runId);
      throw signal.aborted ? signal.reason : error;
    }
  };

  const recoveryToolSet: ToolRuntimePort['recoveryToolSet'] = async ({ signal, session, env, additionalTools }) => {
    const snapshot = await settings.userSnapshot(signal);
    const registry = createToolRegistry();
    for (const tool of createBuiltinTools(await builtinOfferOf(session, env, snapshot, signal))) registry.register(tool);
    for (const tool of operationTools.tools(snapshot)) registry.register(tool);
    for (const tool of additionalTools ?? []) registry.register(tool);
    return registry.snapshot({ signal });
  };

  const observers = new Map<string, WorkTreeObserver>();

  const lspManager = createLspManager({
    readConfig: () => settings.takeUserSnapshot().settings.lsp,
    files: nodeFileSystem,
    launch: options.mcpLaunch,
    clock,
    logger,
  });

  const lspAdmin: LspAdminPort = {
    status: async (folder, signal) => {
      const trusted = (await store.trust.decisionAsked(folder.cwd, signal)).decision === 'trusted';
      return lspManager.status(folder.cwd, folder.env, trusted);
    },
    restart: async (folder, server) => lspManager.restart(folder.cwd, server),
    stop: async (folder, server) => lspManager.stop(folder.cwd, server),
  };

  const port: ToolRuntimePort = {
    envFor: settings.envFor,
    toolSet,
    recoveryToolSet,
    policyFor,
    recoveryContextFor,
    executor,
    sandboxes,
    ripgrepLocator: (env) =>
      createHostRipgrepLocator({
        setting: settings.takeUserSnapshot().settings.tools.ripgrep,
        env,
        ...(options.bundledRipgrep === undefined ? {} : { bundled: options.bundledRipgrep }),
      }),
    shellHost: options.shellHost,
    markerDir: paths.markers.tools,
    owners,
    lockCapability,
    inspector,
    sessionState: (session) => sessionStates.get(session),
    workTreeObserver: (session, trusted, manifests) => {
      const key = `${trusted ? 'trusted' : 'untrusted'}\n${session.cwd}\n${manifests.join('\n')}`;
      const known = observers.get(key);
      if (known !== undefined) return known;
      const created = createGitWorkTreeObserver({ storeRoot: observerStoreRoot(paths), cwd: session.cwd, trusted, manifests }, options.childLaunch);
      observers.set(key, created);
      return created;
    },
    lspHost: (session, env, trusted) =>
      lspManager.forWorkspace({ cwd: session.cwd, env, isTrusted: () => trusted }),
    ...(options.computerUse === undefined ? {} : { computerUse: options.computerUse }),
  };

  return { port, userPolicy: executor, mcpPools, mcpAdmin, lspManager, lspAdmin, sessionStates, jobs, owners, inspector, ...(options.computerUse === undefined ? {} : { computerUse: options.computerUse }), forgeOf: operationTools.forge };
};
