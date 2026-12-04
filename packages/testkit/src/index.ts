export {
  FAKE_DETERMINISTIC_REPLY,
  FAKE_REASONING_WORD,
  FAKE_GUARDRAIL_ERROR,
  FM_CONTEXT_OVERFLOW_ERROR,
  FM_GUARDRAIL_ERROR,
  FM_UNSUPPORTED_GUIDE_ERROR,
  FAKE_PAYLOAD_TOO_LARGE_ERROR,
  IMAGE_UNSUPPORTED_MESSAGE,
  JSON_OBJECT_UNSUPPORTED_MESSAGE,
  JSON_SCHEMA_UNSUPPORTED_MESSAGE,
  STOP_UNSUPPORTED_MESSAGE,
  TOOLS_UNSUPPORTED_MESSAGE,
  countFakeRequestTokens,
  fakeUsageOfRequest,
  countFakeTokens,
  isValidAtIndex,
  startFakeChatCompletions,
} from './fake-chat-completions.ts';
export type {
  FakeChatCompletionsOptions,
  FakeChatCompletionsServer,
  FakeFixedUsage,
  FakeUsageOfRequest,
  FakeRoute,
  FakeScenario,
  FakeResponseHold,
  FakeScriptedReply,
  FakeDeferredReply,
  FakeScriptEntry,
  FakeStreamChunk,
  RecordedRequest,
} from './fake-chat-completions.ts';
export { inlinedSubsetRefusalOf, strictClosedRefusalOf } from './dialect-checkers.ts';
export { UNCONFIGURED_NETWORK, UNDICI_DEFAULT_LIVENESS, hostTimers, unconfiguredDerivedNetworkOf, unconfiguredNetworkOf } from './outbound-network.ts';
export { generateInstance, collectAllowedNames, findUsedKeywords } from './schema-instance.ts';
export type { JsonSchema, InstancePreferences } from './schema-instance.ts';
export { CLAIM_HOLDER_MAIN, LOCK_HOLDER_MAIN, startClaimHolder, startLockHolder } from './lock-holder.ts';
export { LSOF_PATH } from './lsof.ts';
export { EMPTY_SYMLINK_SUPPORTED } from './empty-symlink.ts';
export { createFakeKernelLock } from './fake-kernel-lock.ts';
export { LOCK_PROOF_ENV, expectedKernelLockOn, fixedLockCapability, leaveHolderRecord, leaveLockFile, lockFileOf, testKernelLock, testLocks, testProcessInspector, watchedKernelLock, writeLeftoverEntry } from './test-locks.ts';
export type { WatchedKernelLock } from './test-locks.ts';
export type { FakeKernelLock, FakeKernelLockOptions } from './fake-kernel-lock.ts';
export { createFakeClock } from './fake-clock.ts';
export { createFakeRandom } from './fake-random.ts';
export { TEST_FENCE, fenceBoundaryIn } from './test-fence.ts';
export { createFakeFileSystem } from './fake-file-system.ts';
export type { FakeFileSystem } from './fake-file-system.ts';
export type { FakeClock } from './fake-clock.ts';
export {
  FIXTURE_RUN_ID,
  FIXTURE_SESSION_ID,
  RECORDED_RUNS,
  approvalWaitResumeRun,
  cancelRun,
  compactionRejectedAtBuildRun,
  compactionRejectedAtStreamRun,
  compactionRun,
  evictionAndRejectionRun,
  inheritedRun,
  fixtureCompactionContent,
  fixtureCompactionItem,
  fixtureSubjectDigest,
  finalAnswerRun,
  materializeEvents,
  toolRoundTripRun,
  usageChargedRun,
} from './run-event-fixtures.ts';
export type { RecordedRun } from './run-event-fixtures.ts';
export { HOLD_UNTIL_SIGNALLED, HOLD_UNTIL_SIGNALLED_ARGV, drivenReapTiming, fakeReapTiming, pacedReapTiming, sleepDrivenTiming } from './fake-reap-timing.ts';
export type { PacedReapTiming, SleepSource } from './fake-reap-timing.ts';
export { createFakeTimers } from './fake-timers.ts';
export { createSteppingTiming } from './stepping-timing.ts';
export type { SteppingTiming } from './stepping-timing.ts';
export { driveFakeTime } from './drive-fake-time.ts';
export type { DriveFakeTimeOptions } from './drive-fake-time.ts';
export type { FakeTimers, PendingTimer } from './fake-timers.ts';
export { HARNESS_WAIT_MS, afterMicrotasks, pollUntil, waitFor, waitForFile } from './wait-for.ts';
export { createRealWorkScope, quiesce, settleRealWork, waitForRealWork } from './real-work.ts';
export type { RealWorkScope } from './real-work.ts';
export type { FileWaitOptions, PollUntilOptions, WaitForOptions } from './wait-for.ts';
export { OPEN_RESPONSES_SPEC_URL, createOpenResponsesValidator, loadOpenResponsesSpec } from './open-responses-schema.ts';
export type { OpenResponsesSpec, OpenResponsesValidator, SchemaCheck } from './open-responses-schema.ts';
export { responseResource, textResponseEvents, usageOf } from './open-responses-fixtures.ts';
export type { ResponseResourceInput, TextResponseScript } from './open-responses-fixtures.ts';
export { DEFAULT_SCRIPTED_CAPABILITIES, ScriptedUpstreamError, createScriptedAdapter } from './scripted-adapter.ts';
export type {
  RecordedAdapterCall,
  RecordedCompactCall,
  RecordedCountCall,
  ScriptedAdapter,
  ScriptedAdapterOptions,
  ScriptedCallPlan,
  ScriptedFailure,
} from './scripted-adapter.ts';
export {
  LEGACY_FIXTURE_PROTOCOL_VERSION,
  LEGACY_FIXTURE_TOOL_NAMES,
  MCP_LEGACY_SERVER_PATH,
  MCP_MODERN_SERVER_PATH,
  MCP_RAW_STDIO_SERVER_PATH,
  MODERN_FIXTURE_GRANDCHILD_ENV,
  MODERN_FIXTURE_AUDIO_BYTES,
  MODERN_FIXTURE_BLOB_BYTES,
  MODERN_FIXTURE_HOSTILE_DESCRIPTION,
  MODERN_FIXTURE_IMAGE_BYTES,
  MODERN_FIXTURE_LIST_TTL_ENV,
  MODERN_FIXTURE_LONG_TOOL_NAME,
  MODERN_FIXTURE_OVERSIZED_DESCRIPTION_CHARS,
  MODERN_FIXTURE_PAGE_SIZE,
  MODERN_FIXTURE_PROTOCOL_VERSION,
  MODERN_FIXTURE_RECORD_ENV,
  MODERN_FIXTURE_SETSID_GRANDCHILD_ENV,
  MODERN_FIXTURE_STDERR_ENV,
  MODERN_FIXTURE_TOOL_NAMES,
} from './mcp-fixtures.ts';
export {
  FIXTURE_EXTRA_TOOLS_ENV,
  FIXTURE_HOSTILE_TITLE,
  FIXTURE_HOSTILE_TITLE_DESCRIPTION,
  FIXTURE_ID_INPUT_SCHEMA_ID,
  FIXTURE_ID_OUTPUT_SCHEMA_ID,
  nestedNotSchema,
} from './mcp-fixtures.ts';
export type { ModernFixtureRecord } from './mcp-fixtures.ts';
export { CLEANUP_KILL_DEADLINE_MS, killGroupsForCleanup, killPidsForCleanup, stopSupervisorHolders, stopTerminalHostHolders } from './process-groups.ts';
export { FAKE_OS_BUILD, FM_HOST, createFakeFm, fakeExec } from './fake-fm.ts';
export type { CreateFakeFmOptions, FakeExecResult, FakeFm, FakeFmConfig } from './fake-fm.ts';
export { FAKE_SERVER, FAKE_SERVER_ID, FAKE_SERVER_KEY_MISSING_EXIT, FAKE_SERVER_MODEL, FAKE_SERVER_REFUSAL, FAKE_SERVER_REMEDY, createFakeManagedServer } from './fake-managed-server.ts';
export type { FakeManagedServer, FakeManagedServerConfig } from './fake-managed-server.ts';
export {
  REAL_PROCESS_TEST_TIMEOUT_MS,
  REAL_PROCESS_WAIT_MS,
  SOURCE_SCAN_TEST_TIMEOUT_MS,
  SOLVER_ENCODING_SWEEP_TEST_TIMEOUT_MS,
  DOCUMENT_VALUE_CHECK_TEST_TIMEOUT_MS,
  SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
  SOLVER_SINGLE_QUERY_TEST_TIMEOUT_MS,
  TEMP_DIR_PREFIX,
  TEST_HEARTBEAT_MS,
  TEST_RUN_ENV,
  assertHomeSocketBudget,
  firstRefusedSocketPathBytes,
  isUnderTestTempBase,
  registerCleanup,
  spawnTracked,
  createTempDir,
  registerOwned,
  removeTempDir,
  systemTempRoot,
  testTempBases,
  tempDirPrefixFor,
  testRunToken,
  withTempDir,
  realProcessTestSignal,
} from './test-support.ts';
export type { CleanupContext, CleanupOwner, CleanupRegistrar, SettledBeforeCleanup, TempDirOptions, TrackedChild } from './test-support.ts';
export { hostBuiltSocketGuard } from './linux-socket-guard.ts';
export { hostBuiltPtyRelay } from './pty-relay.ts';
export { createFakeEntryIo, parseJsonLines } from './fake-entry-io.ts';
export type { FakeEntryIo, FakeEntryIoOptions, JsonLine } from './fake-entry-io.ts';
export { DAEMON_BIN_EXIT_DEADLINE_MS, DAEMON_BIN_READY_DEADLINE_MS, readJsonLinesFile, startDaemonBin } from './daemon-bin.ts';
export type { DaemonBin } from './daemon-bin.ts';
export { APPLE_PROGRAMS, FAKE_LEASE, NEVER_CANCELLED, TEST_SEARCH_PATH, UndeclaredGlobError, fakePolicyFilesystem, hostFilesystemOf, isWritableFor, protectedSetWith, testPaths, testProbes } from './fake-policy-filesystem.ts';
export { canonicalPathSync } from './canonical-path-sync.ts';
export { UNBOUNDED_OUTPUT_FIT } from './fake-output-fit.ts';
export type { FakeGlobDeadline, FakeGlobExpansion, FakePolicyFilesystem, FakePolicyFilesystemLayout, FakeProgramResolution, FakeResolveCall, HostOf, RecordingPolicyFilesystem } from './fake-policy-filesystem.ts';
export { OTLP_SPAN_KIND, decodeOtlpSpans, otlpAttributes, startOtlpCollector } from './otlp-collector.ts';
export type { CollectedOtlpRequest, DecodedOtlpSpan, OtlpCollector, OtlpCollectorResponse } from './otlp-collector.ts';
export { startFakeSseUpstream } from './fake-sse-upstream.ts';
export type {
  FakeSseFrame,
  FakeUpstreamOptions,
  FakeUpstreamReply,
  FakeUpstreamServer,
  RecordedUpstreamRequest,
} from './fake-sse-upstream.ts';
export {
  FAKE_ANTHROPIC_PATH,
  FAKE_ANTHROPIC_VERSION,
  anthropicErrorBody,
  anthropicErrorEvent,
  anthropicErrorReply,
  anthropicMessageEnd,
  anthropicMessageStart,
  anthropicPing,
  anthropicStream,
  anthropicTextBlock,
  anthropicTextReply,
  anthropicToolUseBlock,
  anthropicToolUseReply,
  anthropicCountTokensReply,
  anthropicBlockStart,
  anthropicBlockDelta,
  anthropicBlockStop,
  FAKE_ANTHROPIC_COUNT_TOKENS_PATH,
  startFakeAnthropic,
} from './fake-anthropic.ts';
export type { AnthropicUsage, FakeAnthropicOptions } from './fake-anthropic.ts';
export {
  FAKE_GEMINI_API_PREFIX,
  FAKE_GEMINI_KEY_HEADER,
  GEMINI_FAKE_USAGE,
  GEMINI_INVALID_KEY_MESSAGE,
  GEMINI_MISSING_SIGNATURE_MESSAGE,
  GEMINI_SPLIT_RESPONSES_MESSAGE,
  geminiCallPart,
  geminiCallReply,
  geminiChunk,
  geminiErrorBody,
  geminiErrorInfo,
  geminiErrorReply,
  geminiInvalidKeyReply,
  geminiRetryInfo,
  geminiStream,
  geminiTextReply,
  startFakeGemini,
} from './fake-gemini.ts';
export type { FakeGeminiModel, FakeGeminiOptions, FakeGeminiServer, GeminiChunkExtras, GeminiScriptedCall, GeminiUsageMetadata, RecordedGeminiRequest } from './fake-gemini.ts';
export {
  DONE_FRAME,
  FAKE_OPEN_RESPONSES_PATH,
  functionCallEvents,
  messageEvents,
  numberedFrames,
  openResponsesErrorBody,
  openResponsesErrorFrame,
  openResponsesErrorReply,
  openResponsesStream,
  openResponsesTextReply,
  openResponsesToolCallReply,
  openingEvents,
  refusalEvents,
  startFakeOpenResponses,
  terminalEvent,
} from './fake-open-responses.ts';
export type { FakeOpenResponsesOptions, TerminalSpec } from './fake-open-responses.ts';
export { createCanary, findCanaries } from './canary-tokens.ts';
export {
  SIWC_CALLBACK_PATH,
  SIWC_DYNAMIC_CLIENT_ID,
  SIWC_FULL_SCOPE,
  SIWC_REFRESH_ERRORS,
  SIWC_RESOURCE,
  siwcBrowse,
  startFakeSiwcAuth,
} from './fake-siwc-auth.ts';
export type {
  SiwcAccessTokenForm,
  SiwcEarliestRefreshAtForm,
  SiwcAuth,
  SiwcAuthOptions,
  SiwcAuthorizeMode,
  SiwcCalls,
  SiwcGrant,
  SiwcIdTokenFlaw,
  SiwcIdentity,
  SiwcJwk,
  SiwcRecord,
  SiwcRegistration,
  SiwcJwksStep,
  SiwcRevokeStep,
  SiwcNullableTokenField,
  SiwcTokenStep,
} from './fake-siwc-auth.ts';
export {
  PLAN_ERROR_CODES,
  PLAN_HIDDEN_MODELS,
  PLAN_MODELS_PATH,
  PLAN_RESPONSES_PATH,
  PLAN_OVERSIZED_REPLY,
  PLAN_UNCOMPRESSED_BODY_LIMIT,
  PLAN_UNSUPPORTED_FIELDS,
  PLAN_UNSUPPORTED_TOOL_TYPES,
  planAdmissionReply,
  planErrorHttpReply,
  planErrorStreamReply,
  planErrorEventReply,
  planFailedWithoutErrorReply,
  planModelLongTexts,
  planReasoningReply,
  startFakePlanResponses,
  withoutOutputIndex,
} from './fake-plan-responses.ts';
export type { BearerVerdict, FakePlanResponses, PlanErrorEventShape, PlanRecordedRequest, PlanResponsesOptions } from './fake-plan-responses.ts';
export { FAKE_KEYCHAIN_PATH, READY_CONTROL, createFakeSecretFiles, createFakeSecretStore, createFakeSecurityPort, fakeReadinessAnswer } from './fake-secrets.ts';
export type { FakePrograms, OpenerCall } from './fake-programs.ts';
export type { FakeCallMode, FakeControl, FakeReadiness, FakeSecretStore, FakeSecretStoreOptions, FakeSecurityPort, FakeSecurityPortOptions } from './fake-secrets.ts';
export { readBody, sendJson, startLoopbackServer } from './loopback-http.ts';
export type { LoopbackHandler, LoopbackServer } from './loopback-http.ts';
export { FAKE_FORGE_DEFAULT_PAGE, FAKE_FORGE_LARGEST_PAGE, LAB_DESCRIPTOR, REPOSITORY_PATH, startFakeForge } from './fake-forge.ts';
export { GITHUB_CONTRACT, GITHUB_REFUSALS } from './forge-contract.ts';
export type { ForgeContractCase } from './forge-contract.ts';
export type { FakeCheck, FakeForge, FakeForgeRequest, FakeIssue, FakePullRequest, FakeReviewComment, Fault, ForgeShape } from './fake-forge.ts';
export { startFakeGitHttp } from './fake-git-http.ts';
export type { FakeGitHttp, FakeGitHttpOptions } from './fake-git-http.ts';
export { startMcpOauthFixture } from './mcp-oauth-fixture.ts';
export type { AuthorizeMode, McpOauthFixture, OauthFixtureRecord, TokenVerdict } from './mcp-oauth-fixture.ts';
export {
  HTTP_FIXTURE_LEGACY_VERSION,
  HTTP_FIXTURE_MODERN_VERSION,
  HTTP_FIXTURE_RECONNECT_DELAY_MS,
  HTTP_FIXTURE_TASKS_EXTENSION,
  nestedArraysJsonText,
  nestedNotJsonText,
  startMcpHttpFixture,
} from './mcp-http-fixture.ts';
export type { FixtureNote, McpHttpFixture, McpHttpFixtureEra, McpHttpFixtureOptions, RecordedHttpRequest } from './mcp-http-fixture.ts';
export { ENGINE_FAILURE_KEY, ENGINE_FAILURE_MESSAGE, engineFailureSchema, injectEngineFailure } from './engine-failure.ts';
export { firstGeneration, prepareGenerationForTest, startGenerationForTest } from './first-generation.ts';
export type { StartedGenerationForTest } from './first-generation.ts';
export { PROPERTY_TIMEOUT_MS } from './property-timeout.ts';
export {
  TEST_OPENER_RECORD_ENV,
  TEST_SECRET_PROGRAMS_ENV,
  createFakePrograms,
  fakeBrowserOf,
  fakeOpenerRecordOf,
  writeFakeSecretItem,
  fakeSecretProgramsBin,
  getFakeSecretEnded,
  getFakeSecretHanging,
  installFakePrograms,
  posixEnvLine,
  readOpenerRecord,
  removeFakePrograms,
  resetFakeSecretControl,
  setFakeSecretControl,
  testHostPath,
} from './fake-programs.ts';
export { assertFakeSecretStoreEnv } from './secret-store-env-check.ts';
export { PLAN_PROFILE_COMMANDS } from './plan-profile-commands.ts';
export type { PlanProfileCommand } from './plan-profile-commands.ts';
export { productTestEnv, standInEnv } from './product-spawn.ts';
export { SCRIPTED_MODEL, SCRIPTED_MODEL_ID, SCRIPTED_PROVIDER, modelSettings } from './model-settings.ts';
export type { ModelSettings, ModelSettingsConnection, ModelSettingsSpec, ModelSpec } from './model-settings.ts';
export { testSecretLocations } from './secret-locations.ts';
export { TEST_CHILD_UNPROTECTED, TEST_STDIO_LAUNCH } from './child-protection.ts';
export { testEndpointScope } from './endpoint-scope.ts';
export { BUILTIN_OFFER_ORDER, TEST_BUILTIN_TOOL_OFFER, TEST_TOOL_LIMITS } from './tool-limits.ts';
export { TEST_UNPROTECTED_LAUNCH } from './test-launch.ts';
export { PropertyFailure, forEachSeed, seededGenerator, seedsFrom } from './property.ts';
export type { Generator } from './property.ts';
export { fileSystemWithFault } from './file-system-fault.ts';
export type { FileSystemFault } from './file-system-fault.ts';
export { startFakeGitHttps } from './fake-git-https.ts';
export type { FakeGitHttps, FakeGitHttpsOptions, FakeGitHttpsRequest } from './fake-git-https.ts';
export { DOCUMENT_FOLDERS, DOCUMENT_VARIABLES, documentFolderDigestOf, documentFolderOf } from './document-folders.ts';
export type { DocumentFolder, DocumentVariable } from './document-folders.ts';
export { itWithDocuments } from './document-tests.ts';
export { HOST_SANDBOX_KIND } from './host-sandbox-kind.ts';
export { TEST_AGENT_PROFILE_ID, testAgentProfileData } from './acp-agent-profile.ts';
