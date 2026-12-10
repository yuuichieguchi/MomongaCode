export { MAX_DATE_MS, computeBackoff, parseRetryAfter, safeDelay } from './backoff.ts';
export { TRANSIENT_REQUEST_STATUSES, isRetryableHttp, parseShouldRetry } from './http-retry.ts';
export { canonicalJson, sha256Hex } from './canonical-json.ts';
export { sessionRootsOf, verdictKey, verdictSubjectOf } from './rule-fingerprint.ts';
export type { VerdictSubject } from './rule-fingerprint.ts';
export { CREDENTIAL_PATHS, standardSecretLocations } from './secret-locations.ts';
export type { SecretLocation } from './secret-locations.ts';
export { capText, sanitizeServerText } from './untrusted-text.ts';
export { CircuitBreaker } from './circuit-breaker.ts';
export { codeDigestOf, codeDigestOfRunningProcess } from './code-digest.ts';
export type { Clock } from './clock.ts';
export { Deadline } from './deadline.ts';
export { isRecord, jsonValueOrText, parseBoundedJson, parseShippedManifest, spanValueOfJsonText } from './json.ts';
export { JsonDepthError, MAX_JSON_DEPTH, checkJsonDepth, parseOutsideJson, parseOutsideMessage, tooDeepReason } from './json-depth.ts';
export { UNTRUSTED_MESSAGE_MAX_BYTES, keptStderrTail, tooDeepRefusal, untrustedLineSplitter } from './untrusted-messages.ts';
export { describeFirstError, jsonReplyInstructions, readJsonReply } from './json-reply.ts';
export type { JsonReplyInput } from './json-reply.ts';
export { MAX_REDACTED_CHARS, MIN_CREDENTIAL_CHARS, REDACTED_MARKER, createRedactor } from './redaction.ts';
export type { Redactor, RedactorOptions } from './redaction.ts';
export { safeSlice } from './text-slice.ts';
export { HISTORY_OUTPUT_HEAD_CHARS, HISTORY_OUTPUT_TAIL_CHARS, cutToChars, keepingHeadAndTail } from './history-output.ts';
export { OUTPUT_READER_TOOL, TRUNCATION_MARKER_SOURCE, truncationMarker } from './output-marker.ts';
export { BUSY_WAIT_LIMIT_MS, busyTimeoutMs, highestAppliedMigration, immediateTx, joinedTx, migrate, openDatabase, openDatabaseWithIdentity, readTx } from './sqlite.ts';
export type { DatabaseFileIdentity, Migration } from './sqlite.ts';
export { SSE_EVENT_MAX_BYTES, SSE_RECONNECT_BASE_MS, SSE_RECONNECT_MAX_MS, SseEventTooLargeError, decodeSse, encodeSse } from './sse.ts';
export { URL_OPENER_PROGRAMS, createBrowserOpener, openCommandFor, urlOpenerFileFor } from './open-browser.ts';
export type { LaunchProgram, OpenUrl, ProgramEnd } from './open-browser.ts';
export { findProgramOnPath } from './program-search.ts';
export { FILE_CANDIDATE_LIMIT, directoryEntriesOf } from './file-candidates.ts';
export type { FileCandidates } from './file-candidates.ts';
export type { SseEvent } from './sse.ts';
export { createUdsClient, fixedSocket, isUnixSocketLive, listenUnix } from './uds.ts';
export type { SocketResolver, UdsClient, UdsResponse } from './uds.ts';
export { uuidv7 } from './uuidv7.ts';
export { CALL_ID_PREFIX, newCallId } from './call-id.ts';
export { DEFAULT_LOCK_TIMEOUT_MS, LockWaitTimeoutError, createKeyedSerializer, systemFileLockPorts, withFileLock } from './file-lock.ts';
export type { FileLockPorts } from './file-lock.ts';
export { AUTH_DOCUMENT_MAX_BYTES, createFileCredentialStore, createMemoryCredentialStore, credentialFileFor } from './credential-store.ts';
export type { CredentialEntry, CredentialStore, HoldsAfter, ListableCredentialStore } from './credential-store.ts';
export {
  CREDENTIAL_KEY_CREATION_STEPS,
  CREDENTIAL_KEY_LOCK_NAME,
  CREDENTIAL_KEY_MARKER_FILE,
  CREDENTIAL_KEY_OS_POINTS,
  CREDENTIAL_KEY_PREFIX,
  CredentialStoreError,
  createEncryptedCredentialStore,
} from './encrypted-credential-store.ts';
export type { CredentialSecretStore } from './encrypted-credential-store.ts';
export {
  computeChainMac,
  createProvenanceKeyProvider,
  createUnsealedProvenanceKeyProvider,
  verifyChainMac,
} from './provenance-key.ts';
export type { ProvenanceKeyProvider, ProvenanceKeyStatus } from './provenance-key.ts';
export { AUTHORIZATION_WAIT_MS } from './authorization-wait.ts';
export { OAuthAuthorizationError } from './oauth-authorization-error.ts';
export type { AuthorizationFailure } from './oauth-authorization-error.ts';
export { CLIENT_NAME, createOAuthProvider } from './oauth-provider.ts';
export type { OAuthProvider, OAuthProviderOptions } from './oauth-provider.ts';
export { startLoopbackRedirect } from './loopback-redirect.ts';
export { parseJwt, verifyEs256, verifyRs256 } from './oidc.ts';
export type { ParsedJwt } from './oidc.ts';
export type { LoopbackRedirect, LoopbackRedirectOptions } from './loopback-redirect.ts';
export { ATOMIC_WRITE_STEP_ACTIONS, atomicWriteSteps, isAtomicWriteTemporary, writeFileAtomically, writeFileAtomicallySync } from './atomic-file.ts';
export type {
  AtomicWriteStep,
  AtomicWriteFileHandle,
  AtomicWriteFileSystem,
  AtomicWriteFileSystemSync,
  FileContent,
  PublishMode,
} from './atomic-file.ts';
export { sleep } from './timing.ts';
export type { Timing } from './timing.ts';
export { POLL_INTERVAL_MS, waitUntil } from './wait-until.ts';
export type { Random } from './random.ts';
export { systemClock, systemTiming, systemWaitTiming } from './system-timing.ts';
export { systemRandom } from './system-random.ts';
export { OPEN_FLAGS, nodeDescriptorWriter, nodeFileSystem, nodeFileSystemSync, readRegularFileHead } from './node-file-system.ts';
export type { FileSystem, FileSystemSync, ReadHandle } from './node-file-system.ts';
export { forceKillGroup, groupAlive, groupTerminationBoundMs, signalGroup, signalGroupExceptLeader, terminateGroup, waitForGroupGone } from './process-group.ts';
export type { TerminateOutcome } from './process-group.ts';
export { procGroupMembers } from './platform/group-members.ts';
export type { GroupMembersReader } from './platform/group-members.ts';
export {
  LOCK_FD_ENV,
  LOCK_NONCE_ENV,
  LockAdoptionError,
  ProcessLockHeldError,
  UnadoptedEnv,
  acquireProcessLock,
  claimLockForChild,
  inspectProcessLock,
} from './process-lock.ts';
export type {
  InspectProcessLockOptions,
  LockHandoff,
  LockHandoffClaim,
  ProcessLock,
  ProcessLockInspection,
} from './process-lock.ts';
export { bsdFileLock, createFileLock, kernelLockNamed, nodeFileLockOps } from './platform/kernel-lock.ts';
export { EntryLockHeldError, LEFTOVER_LOCK_FORMS, claimNewEntrySync, claimPathOf, lockFormOf, lockPathNameOf, sidecarOf } from './platform/lock-form.ts';
export type { LockForm } from './platform/lock-form.ts';
export { HANDOVER_DIRECTORY, HANDOVER_RECORD_MAX_BYTES, HANDOVER_RECORD_SUFFIX, handoverDirectoryOf, handoverLeftovers, handoverRecordFields, handoverRecordOwner } from './handover-leftovers.ts';
export type { HandoverRecordParties } from './handover-leftovers.ts';
export { sweepLeftovers } from './leftover-sweep.ts';
export type { LeftoverDirectory, LeftoverFiles, Retention } from './leftover-sweep.ts';
export { createOwnedDirectory, createOwnedDirectorySync } from './owned-directory.ts';
export { createLockedEntry } from './locked-entry.ts';
export type { LockedEntry, LockedEntryFiles } from './locked-entry.ts';
export type { OwnedDirectory } from './owned-directory.ts';
export { createLockCapability, resolveLayoutLocks } from './platform/lock-capability.ts';
export type { LayoutLocks, LockCapability, LockCapabilityProbe } from './platform/lock-capability.ts';
export { UNMEASURED_CAPABILITY } from './platform/lock-capability.ts';
export type { MarkerMode, MarkerState } from './marker-state.ts';
export { UNNAMED_REASON, commandMayStillRun, refusedReason } from './command-liveness.ts';
export type { CommandLiveness, GroupLiveness, HolderListing } from './command-liveness.ts';
export { RETRY_KINDS, claimRetry, markIgnored, groupRecordOutcome, readAttemptRecord, readMarkerGroup, recordMarkerGroup, unreadableMarkerNotice } from './platform/marker-record.ts';
export type { AttemptRecord, RetryKind } from './platform/marker-record.ts';
export { closeMarkerDescriptor, createMarker } from './platform/marker-file.ts';
export type { MarkerHandle } from './platform/marker-file.ts';
export { LOCK_DATABASE_SUFFIX, probeRemovesOpenFiles, sqliteFileLock } from './platform/sqlite-lock.ts';
export type { SqliteLockOps, UnlinkOpenProbePorts } from './platform/sqlite-lock.ts';
export { removeFilesThenRelease } from './platform/holder-file.ts';
export type { LockFileIdentity } from './platform/file-identity.ts';
export { claimWithin } from './platform/claim-within.ts';
export type { ClaimOutcome, FileLockOps, HeldKernelLock, InheritedLockRequest, KernelLockMechanism } from './platform/kernel-lock.ts';
export { judgeProcessIdentity } from './process-identity.ts';
export {
  FIRST_GENERATION,
  GenerationDirectoryMissingError,
  MARKER_KINDS,
  MomongaDirectoryError,
  SessionTmpDirError,
  ensureMomongaDirs,
  ensureSessionTmpDir,
  releaseSessionScratch,
  generationLayout,
  endpointScopeOf,
  generationSockets,
  ENDPOINT_TOKEN_FILE,
  generationMarkerDirectories,
  generationMemberOf,
  generationOfDirectoryName,
  generationSpawnScratch,
  leftoverDirectories,
  managedInstancePaths,
  managedInstanceIn,
  layoutEnvOf,
  homeLayout,
  momongaLayout,
  momongaPaths,
  canonicalHomeOf,
  protectedAreasOf,
  refuseUnfitGenerationSocketsBeforeCreation,
  requireGenerationDirs,
  roleEndpoint,
  rotatedLogPath,
  scopeToGeneration,
  terminalHostPathsOf,
} from './momonga-paths.ts';
export type { GenerationLayout, GenerationProcessRole, ManagedInstance, ManagedInstancePaths, MarkerKind, RoleEndpoint } from './momonga-paths.ts';
export { GENERATION_ROLE_UNREADABLE_EVENT, createRolePort, fixedRolePort, readGenerationRole, roleOfGeneration } from './generation-role.ts';
export type { GenerationRole, RolePort } from './generation-role.ts';
export { GENERATION_RETIRED_CODE, GENERATION_RETIRED_STATUS, GENERATION_STARTING_CODE, MOVED_CODE } from './generation-codes.ts';
export { listHeldTerminalHosts } from './terminal-host-registry.ts';
export type { HeldTerminalHost } from './terminal-host-registry.ts';
export { formatStartRecord, generationIsLive, listGenerationNumbers, listGenerations, lockReadsHeld, probeGenerationLocks, readStartRecord } from './generation-registry.ts';
export {
  CurrentGenerationUnreadableError,
  GenerationCounterError,
  GenerationPrepareError,
  beginGenerationStart,
  claimGeneration,
  decideGenerationStart,
  nodeGenerationStartFiles,
  starterOutcome,
} from './generation-start.ts';
export type {
  AbandonReason,
  StartFailureReason,
  GenerationRef,
  GenerationStartFiles,
  HeldStart,
  StartOutcome,
  StartTrigger,
} from './generation-start.ts';
export {
  GENERATION_MARKER_LABELS,
  GENERATION_REAPER_OCCASION,
  GENERATION_REAPER_STEPS,
  GENERATION_REAPER_STEP_ACTIONS,
  nodeGenerationReaperFiles,
  reapDeadGenerations,
} from './generation-reaper.ts';
export type { GenerationMarkerReap, GenerationReaperFiles, GenerationReaperOptions, GenerationReaperResult } from './generation-reaper.ts';
export { compareVersions, orderVersions, tryParseVersion } from './version-order.ts';
export type { Version } from './version-order.ts';
export { hasSocketGuard } from './platform/socket-guard-platform.ts';
export { createBinaryHashCache, createHeldHostReadings, createHostExec, fileIdentityComponentOf, probeKeyComponentLabel, readProbeKeyComponents } from './host-identity.ts';
export type { BinaryHashCache, HeldHostReadings, HostExec, HostExecAnswer, ProbeKeyReading } from './host-identity.ts';
export { NoCurrentGenerationError, currentSocketResolver, publishCurrentGeneration, readCurrentGeneration, resolveGenerationFor, versionSocketResolver } from './current-generation.ts';
export type { CurrentGeneration } from './current-generation.ts';
export type { HomePaths, LayoutEnvironment, MomongaPaths, SessionScratch } from './momonga-paths.ts';
export { createExecWithStdin } from './exec-with-stdin.ts';
export { LONGEST_LIMIT_MS, OperationLimitError, operationLimit, settledOrAborted } from './operation-limit.ts';
export type { LimitTiming, OperationLimit } from './operation-limit.ts';
export { SecretStoreAbsentError, SecretStoreAnswerError, StoreCallEndedError, endedStoreCall, limitEndOf, limitEndText } from './secret-store-failures.ts';
export { createSecretKeyFile } from './secret-key-file.ts';
export {
  KEYCHAIN_SERVICE,
  SECRET_NAME_PATTERN,
  SECURITY_BINARY,
  SecretEmptyError,
  SecretUnavailableError,
  SecretWriteError,
  createKeychainSecretStore,
  credentialWriteScript,
  createPlatformSecretStore,
  secretStoreEnvFor,
  givenSecretStoreChildEnv,
  createGivenSecretStore,
  givenCredentialSecretStore,
  SECRET_BACKEND_ENV,
  SECRET_PROGRAM_ENV,
  SECRET_REFUSAL_ENV,
  SECRET_STORE_SEARCHED_PROGRAMS,
  createSecretServiceStore,
  createCredentialManagerStore,
  credentialReadScript,
  SECRET_TOOL_BINARY,
} from './secret-store.ts';
export type { SecretBackend, SecretProcessPort, SecretProcessResult, SecretStore } from './secret-store.ts';
export { isAcceptableAddress, isLoopbackAddress, isOwnNetworkAddress } from './global-address.ts';
export { claimsLoopback, normalizedHost, redactedUrl, transportUrlMessage, transportUrlProblem } from './loopback.ts';
export { matchesNoProxy, routeOf } from './network-route.ts';
export { EDITOR_ENV_NAMES, ENVIRONMENT_VARIABLES, HOOK_FOLDER_ENV, NETWORK_ENV_NAMES, NO_COLOR_ENV, NO_MOTION_ENV, SCREEN_READER_ENV, TOOL_ENVIRONMENT_MARKER_ENV } from './environment-variables.ts';
export type { EnvironmentVariableKind } from './environment-variables.ts';
export { HOST_READ_BOUND_MS, PLAN_OPERATION_LIMIT } from './host-read-bound.ts';
export { startSharedCall } from './shared-call.ts';
export type { SharedCall } from './shared-call.ts';
export { OutboundConnectionError, createOutboundDispatcher, loopbackCheckedLookup, findOutboundError, installTrust, openOutboundTunnel, outboundFetch, outboundPlan, proxyHopError, proxyPasswordsOf, proxyReplyError, trustFailureText } from './outbound.ts';
export type { OutboundFailure, OutboundFetch, OutboundNetwork, OutboundOptions, OutboundPlan, TrustReport } from './outbound.ts';
export type { NetworkConfig, NetworkEnvName, NetworkSource, Route, SourcedValue } from './network-route.ts';
export {
  EXIT_ALREADY_RUNNING,
  EXIT_CODES,
  EXIT_INTERRUPTED,
  EXIT_RETIRED,
  EXIT_SIGNAL_BASE,
  EXIT_USAGE,
  EXIT_WAITING_FOR_APPROVAL,
  SIGNATURE_REJECTED_EXIT_CODE,
  LINUX_SOCKET_GUARD_COMPILER_MISSING_EXIT,
  WINDOWS_KEEPER_COMPILER_MISSING_EXIT,
  withLogData,
  GENERATION_POLL_INTERVAL_MS,
  SWEEP_INTERVAL_MS,
  EXIT_CONFIG,
  EXIT_FAILURE,
  EXIT_OK,
  DAEMON_MARKER_FD,
  ENTRY_HARD_EXIT_MARGIN_MS,
  LOCK_FD,
  DEFAULT_STOP_VALUES,
  MAXIMUM_STOP_VALUES,
  ABORT_SETTLE_LIMIT_MS,
  SANDBOX_KILL_GRACE_MS,
  mcpPoolCloseBoundMs,
  runtimeTeardownBudgetMs,
  agentProgramsStepBoundMs,
  RUNTIME_STOP_SWEPT_MARKER_KINDS,
  runtimeAbortStopBudgetMs,
  STARTUP_TIMEOUT_MS,
  startDeadlineSignal,
  SHUTDOWN_SETTING_LIMITS,
  MCP_CONNECT_TIMEOUT_LIMITS,
  MCP_TOOL_IDLE_TIMEOUT_MS,
  MCP_TOOL_TIMEOUT_FLOOR_MS,
  MCP_TOOL_TOTAL_TIMEOUT_MS,
  mcpConnectTimeoutProblem,
  STOP_MESSAGE_MAX_BYTES,
  STOP_VALUE_NAMES,
  STOP_WAIT_WHEN_UNKNOWN_MS,
  daemonStopBoundMs,
  formatStopMessage,
  gatewayAbortBudgetMs,
  gatewayAbortCloseMs,
  gatewayMaxCloseMs,
  managedServerReapBoundMs,
  parseStopMessage,
  parseStopValues,
  stopValueProblem,
  stopWaitBoundMs,
  LIFELINE_FD,
  MINIMAL_CHILD_ENV_LC_PREFIX,
  MINIMAL_CHILD_ENV_NAMES,
  MINIMAL_CHILD_PATH,
  RUNTIME_ABORT_BUDGET_MS,
  RUNTIME_DEFAULT_DRAIN_TIMEOUT_MS,
  RUNTIME_TEARDOWN_BUDGET_MS,
  SHUTDOWN_MARGIN_MS,
  CONTROL_REQUEST_TIMEOUT_MS,
  LOCAL_REQUEST_HEADERS_TIMEOUT_MS,
  SUPERVISOR_RESPONSE_BOUND_MS,
  HEALTH_CHILD_COUNTS_BOUND_MS,
  STDIO_FLUSH_MS,
  KILL_CONFIRM_MS,
  DAEMON_MARKER_KILL_GRACE_MS,
  ABANDON_KILL_GRACE_MS,
  SHUTDOWN_DRAIN_BOUND_MS,
  SHUTDOWN_REAP_BOUND_MS,
  SHUTDOWN_RELEASE_BOUND_MS,
  gatewayStopBudgetMs,
  killedChildSettleMs,
  runtimeStopBudgetMs,
  announceReady,
  announceRetired,
  createJsonLogger,
  formatLogLine,
  minimalChildEnv,
  declaredChildEnv,
  parseReadyLine,
  parseRetiredLine,
  managedServerStopBoundMs,
  runtimeMaxCloseMs,
  supervisorMaxCloseMs,
  SOLVER_THREAD_STOP_BOUND_MS,
} from './process-contract.ts';
export type { EventPayload, JsonLogger, LogFields, LogLevel, LogValue, ReadyFields, ReservedLogKey, StopValueName, StopValues, TextStream } from './process-contract.ts';
export { parseProgressLine, startupSteps } from './startup-progress.ts';
export { findHolders, holderGroups, markerReapClockBoundMs, markerRemedyText, reapMarkedProcesses, reapMarkedProcessesWithReport, recallMarkerGroup, reapMarkerDirectory, outlivedNotes, reconcileProcessGroup, reportUninspectableOnce, stoppedCommandResult } from './process-markers.ts';
export type { ReapMarkerDirectoryResult } from './process-markers.ts';
export type { MarkerReconcileResult, ReapMarkedProcessesOptions, ReapMarkerDirectoryOptions, ReapReport } from './process-markers.ts';
export { createLiveIdentities } from './platform/live-identities.ts';
export { createUninspectableRegistry } from './uninspectable-registry.ts';
export type { UninspectableRegistry } from './uninspectable-registry.ts';
export { hostRunStateOf, isProcessAlive, pidNamespaceOf } from './process-alive.ts';
export type { SignalSender } from './process-alive.ts';
export type { ProcessPort } from './process-port.ts';
export { HELPER_COMMAND, helperCommandLine } from './executable-helper.ts';
export type { ExecutableHelper, ExecutableHelpers, HelperHost, HelperSelf } from './executable-helper.ts';
export { SocketPathUnmeasuredError, SocketPathUnsupportedError, assertSocketPathLength, assertUnixSocketPathFits, createSocketPathProbe, endpointFormsOfSocket, endpointHostOf, isPipePath, setSocketBind, socketBindRefusalOf, pipePathFor } from './socket-path.ts';
export type { EndpointScope } from './socket-path.ts';
export { MAX_SYMLINK_HOPS, comparableFromParts, containsByComponents, createPathResolver, createSyncPathResolver, hostPaths, setCaseSensitivityProbe, walkPath } from './path-compare.ts';
export { syncPaths } from './sync-paths.ts';
export { answeredLater, answeredNow, askedPaths } from './path-asking.ts';
export type { PathAsking } from './path-asking.ts';
export type { EndpointForm, EndpointHost } from './socket-path.ts';
export { createCapabilityProbe } from './capability-probe.ts';
export type { CapabilityResult } from './capability-probe.ts';
export type { LocatedParts, PathFileSystem, PathResolver, StepRead, SyncPathResolver, WalkEntry } from './path-compare.ts';
export { isTransientErrno } from './transient-errno.ts';
export { modeIsPrivate } from './platform/privacy.ts';
export { personCapabilityOf } from './platform/person-capability.ts';
export { BASE_ENTRY_FLAGS, CHILD_ENTRY_FLAGS, COMMON_ENTRY_FLAGS, EntryUsageError, parseFlags } from './entry-flags.ts';
export type { FlagSpec } from './entry-flags.ts';
export { watchLifeline } from './lifeline.ts';
export { LOG_KEEP, LOG_MAX_BYTES, createRotatingLogFile } from './rotating-log.ts';
export type { RotatingLogFile } from './rotating-log.ts';
export { rotatedLogsPurge } from './log-retention.ts';
export { StartupCancelled, exitCodeForStartError, hostUsername, nodeEntryIo, runDaemonEntry } from './daemon-entry.ts';
export { guardStandardStreams } from './standard-streams.ts';
export type { GuardedStandardStreams } from './standard-streams.ts';
export type { DaemonCloseResult, DaemonDefinition, DaemonHandle, DaemonStartContext, EntryIo, EntrySignal } from './daemon-entry.ts';
export { UNRESOLVABLE_ERRNO_CODES, resolveCanonicalPath, unresolvableReasonOf } from './path-resolution.ts';
export { everyAsync, filterAsync, findAsync, mapAsync, someAsync } from './sequential.ts';
export { SYSTEM_PROGRAM_DIRECTORIES, programOnSearchPath, systemProgramDirectories } from './program-search.ts';
export type { ProgramResolution, WritableCheck } from './program-search.ts';
export { displayToolPath, resolveToolPath } from './tool-path.ts';
export type { Awaitable, PathProbes, PathResolution, UnresolvableErrno, UnresolvableReason, Unresolved } from './path-resolution.ts';
export { gitlinksOfIndex } from './git-index.ts';
export type { GitlinkRead } from './git-index.ts';
export { programKeysOfConfig } from './git-config-programs.ts';
export type { ConfigPrograms } from './git-config-programs.ts';
export { EMPTY_PROTECTED_SET, GIT_DIRECTORY_ENTRIES, MAX_POINTER_FILE_BYTES, WORKSPACE_CONTROL_NAMES, commondirTarget, defaultProtectedPaths, gitFileTarget, isProtectedWrite, protectedSetFor } from './protected-set.ts';
export type { EntryRead, PlaceholderForm, ProtectedSet, ProtectedSetPorts } from './protected-set.ts';
export { anchorFormOf, checkExceptionGrammar, checkFilePatternGrammar, componentCountOf, fileMatcherOf, matchDepthOf, parseFilePattern, testFileMatcher } from './file-pattern.ts';
export type { Expression, FileMatcher, FilePatternContext } from './file-pattern.ts';
export { HOST_FLAVOUR, candidatePathOf, comparablePathOf, isPathBelow, isSamePath, nativePathOf, patternPathOf, specifierOf } from './path-flavour.ts';
export type { PathFlavour } from './path-flavour.ts';
export { DEFAULT_SANDBOX_NETWORK, NETWORK_SCOPE_KINDS, NO_NETWORK, OPEN_NETWORK, SANDBOX_NETWORK_SETTINGS, describeNetworkScope, enforcedNetworkScope, formatHostEntry, hostEntryCovers, hostEntryProblem, HOST_SUFFIX_PREFIX, hostPatternCovers, hostPatternMeets, parseHostPattern, meetNetworkScopes, networkScopeOfRequest, networkScopeWithin, normalizedHosts, parseHostEntry } from './network-scope.ts';
export type { CommandSyntax } from './command-syntax.ts';
export type { HostEntry, NetworkRequest, NetworkScope, NetworkScopeKind, SandboxNetworkSetting } from './network-scope.ts';
export type { RuleEnforcement } from './file-rules.ts';
export { EMPTY_FILE_RULES, FileRuleError, ruleEnforcementOf, compileFileRuleSet, inWritableArea, lexicallyWithin, writableAreaOf, writableCheckOf, fileRuleBlocks, fileRuleBlockingForm, fileRuleFingerprint } from './file-rules.ts';
export type { FileRuleAccess, FileRuleEntry, FileRuleProvenance, FileRuleSet, FileRuleSpec, WritableArea } from './file-rules.ts';
export { nodeBoundedCommandRunner, nodeCommandRunner } from './platform/command-runner.ts';
export { createGitConfigDiscovery } from './git-config-files.ts';
export type { BoundedCommandRunner, CommandOptions, CommandResult, CommandRunner, CommandTimedOut } from './platform/command-runner.ts';
export { ProbeFailedError, classifyProbeCause, failureOfError, isTransientFailure, probeFailed, valueOrThrow } from './platform/inspector-types.ts';
export type { ProbeOptions, ProbeResult, ProcessInspector, StartTime, UninspectableProcess } from './platform/inspector-types.ts';
export { createProcessInspector, hostInspectorPorts, hostProcessInspector, layoutProcessInspector } from './platform/process-inspector.ts';
export { createJobGroupPort, createPosixGroupPort, createProcessGroupPort, groupPortOf, groupSignalsOf, hostProcessGroupPort } from './platform/group-port.ts';
export { GroupContainmentError, createKeptGroupControl } from './platform/windows-kept-groups.ts';
export { launchApart, launchGroupLeader } from './platform/group-launch.ts';
export type { GroupLaunchHost } from './platform/group-launch.ts';
export type { GroupLaunch, GroupLaunchMarker, LaunchSlot, LeaderExit } from './platform/group-launch.ts';
export { canStillRun } from './platform/run-state.ts';
export type { ProcessGroupPort } from './platform/group-port.ts';
export { operationSignal } from './platform/probe-timing.ts';
export type { FileIdentity, ProcFs } from './platform/procfs.ts';
export { parseChecksumListing } from './checksum-listing.ts';
export {
  RELEASE_CHECKSUMS_ASSET,
  RELEASE_PUBLIC_KEY_PATTERN,
  RELEASE_SIGNATURE_ASSET,
  RELEASE_SIGNATURE_KNOWN_ANSWER,
  RELEASE_SIGNATURE_NAMESPACE,
  RELEASE_SIGNATURE_TOOL,
  verifyReleaseSignature,
} from './release-signature.ts';
export { RELEASE_ASSETS, releaseTargetOf } from './release-assets.ts';
export type { ReleaseTargetName } from './release-assets.ts';
export type { PlaceFile, ReleaseSignatureVerdict } from './release-signature.ts';
export {
  SchemaValidatorFailure,
  cleanFailureMessage,
  clearUntrustedSchemaCaches,
  compileUntrustedSchema,
  untrustedSchemaCacheSize,
  untrustedSchemaFailure,
} from './untrusted-schema.ts';
export type { UntrustedError } from './untrusted-schema.ts';
export { ataEngine } from './untrusted-engine.ts';
export type { Engine } from './untrusted-engine.ts';
export { createUntrustedBoundary, validateUntrusted } from './validate-untrusted.ts';
export { PATTERN_CHECK_LIMIT_MS, checkWithPatterns } from './pattern-check.ts';
export { compileGlob } from './glob-match.ts';
export { patternRefusal, renderInstancePath } from './pattern-refusal.ts';
export { defineProductSchema, productErrorsText, productSchemas } from './product-schema.ts';
export type { ProductSchema, ProductValidator } from './product-schema.ts';
export { SHORT_TEMP_BASE, shortTempBase } from './short-temp-base.ts';
export { readStopRecord, writeStopRecord } from './stop-record.ts';
export { CREDENTIAL_CAPABILITY_ENV, CREDENTIAL_CAPABILITY_HEADER, EXTERNAL_CLI_PATH_ENV } from './process-contract.ts';
export { externalCliEnv, planCommandEnv } from './external-cli-env.ts';
export { launchMarkedGroup, recordLaunchedGroup, settledWithin, stopMarkedGroup } from './marked-group.ts';
export type { MarkedGroupLaunch, MarkedGroupTerminate } from './marked-group.ts';
export { SETTINGS_APPLIED_ENV, SETTINGS_APPLIED_FILE } from './momonga-paths.ts';
export { replaceExecutable } from './platform/replace-executable.ts';
export type { BundledExecutableManifest } from './platform/bundled-executable.ts';
export {
  LINUX_SOCKET_GUARD_BINARY_ASSET,
  LINUX_SOCKET_GUARD_BINARY_NAME,
  LINUX_SOCKET_GUARD_MANIFEST_ASSET,
  LinuxSocketGuardDistributionError,
  checkedLinuxSocketGuard,
  ensureBundledLinuxSocketGuard,
  parseLinuxSocketGuardManifest,
} from './platform/linux-socket-guard-asset.ts';
export {
  PTY_RELAY_BINARY_ASSET,
  PTY_RELAY_BINARY_NAME,
  PTY_RELAY_MANIFEST_ASSET,
  PtyRelayDistributionError,
  checkedPtyRelay,
  ensureBundledPtyRelay,
  parsePtyRelayManifest,
} from './platform/pty-relay-asset.ts';
export {
  COMPUTER_USE_APP_ARCHIVE_ASSET,
  COMPUTER_USE_APP_ARCHIVE_NAME,
  COMPUTER_USE_APP_MANIFEST_ASSET,
  COMPUTER_USE_BINARY_ASSET,
  COMPUTER_USE_BINARY_NAME,
  COMPUTER_USE_MANIFEST_ASSET,
  LINUX_COMPUTER_USE_BINARY_ASSET,
  LINUX_COMPUTER_USE_BINARY_NAME,
  WINDOWS_COMPUTER_USE_BINARY_ASSET,
  WINDOWS_COMPUTER_USE_BINARY_NAME,
  ComputerUseDistributionError,
  checkedComputerUse,
  ensureBundledComputerUse,
  ensureBundledComputerUseAppArchive,
  parseComputerUseManifest,
} from './platform/computer-use-asset.ts';
export { WINDOWS_KEEPER_BINARY_ASSET, WINDOWS_KEEPER_MANIFEST_ASSET, WindowsKeeperDistributionError, checkedWindowsKeeper, ensureBundledWindowsKeeper, parseWindowsKeeperManifest } from './platform/windows-keeper-asset.ts';
export type { WindowsKeeperManifest } from './platform/windows-keeper-asset.ts';
export { MXC_EXECUTOR_BINARY_ASSET, MXC_EXECUTOR_MANIFEST_ASSET, MxcExecutorDistributionError, ensureBundledMxcExecutor, parseMxcExecutorManifest } from './platform/mxc-executor-asset.ts';
export type { MxcExecutorManifest } from './platform/mxc-executor-asset.ts';
export { hostCheckedMxcExecutor } from './platform/sandbox-executables-host.ts';
export { KEEPER_EXIT_CODES, KEEPER_JOB_PREFIX } from './process-contract.ts';
export { KeeperProtocolError, attachKept, confirmByAttach, launchKept, stopKeptGroup } from './platform/windows-keeper.ts';
export type {
  KeeperHost,
  KeeperRun,
  KeptCommand,
  KeptGroup,
  KeptLaunch,
} from './platform/windows-keeper.ts';
export { childEnvironmentOn } from './platform/child-environment.ts';
export { WindowsCommandLineError, windowsCommandLineOf } from './platform/windows-command-line.ts';
export { createNodeKeeperHost, hostCheckedWindowsKeeper, provideWindowsKeeper } from './platform/windows-keeper-host.ts';
export type { KeeperPreparation } from './platform/windows-keeper-host.ts';
export { CONTROL_PLANE_LAUNCH } from './child-protection.ts';
export type { ChildLaunch, ChildProtection, LaunchProtection } from './child-protection.ts';
export { unixSocketPolicyOf } from './unix-socket-policy.ts';
export type { UnixSocketPolicy } from './unix-socket-policy.ts';
export { signalsOf } from './platform/signals.ts';
export {
  ATTESTATION_SCHEMA_VERSION,
  PR_PROOF_BUNDLE_KIND,
  PR_PROOF_BUNDLE_SCHEMA_VERSION,
  attestationKeyIdOf,
  ensureAttestationKeyPair,
  extractPrProofZ3Summary,
  formatAttestationMarkdown,
  formatPrProofBundleMarkdown,
  generateAttestationKeyPair,
  isProofCarryingAttestation,
  isProofCarryingPrBundle,
  signAttestation,
  signPrProofBundle,
  verifyAttestation,
  verifyPrProofBundle,
} from './attestation.ts';
export type {
  AttestationGitSnapshot,
  AttestationKeyPair,
  AttestationPayload,
  AttestationVerificationResult,
  PrProofBundlePayload,
  PrProofVerificationResult,
  ProofCarryingAttestation,
  ProofCarryingPrBundle,
} from './attestation.ts';
