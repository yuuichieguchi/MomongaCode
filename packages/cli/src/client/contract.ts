import type { TrustItemsView } from '@momonga/protocol';
import { defineProductSchema, productErrorsText } from '@momonga/foundation';
import type { ProductValidator } from '@momonga/foundation';
import { REPORT_SCHEMAS, RUN_API_SCHEMAS, runApiSchemaName } from '@momonga/protocol';
import type { MarkWarningsShownResponse, ReportCostPage, ReviewPage, StartWarningsResponse, StoreReviewResponse, TraceContentPage } from '@momonga/protocol';
import type { ActiveSessionsResponse, AdvisorConsultResponse, AgentsResponse, AppProofResponse, CodeGraphResponse, ComputerUseActionResponse, ComputerUseDoctorView, ComputerUseStatusView, ComputerUseVerifyResponse, ContextChargeResponse, InboxAddResponse, InboxResponse, InboxWithdrawResponse, CostBreakdownView, CostReportView, GuidelineResponse, GuidelinesResponse, InspectorMemorySearchResponse, InspectorSnapshot, JobWatchResponse, JobsResponse, JsonSchema, MemoriesResponse, MemoryJudgementResponse, MemoryJudgementsResponse, MemoryResponse, MemoryVerificationReport, McpAuthorizationView, McpQuotaStatusResponse, McpReapResponse, McpServerView, OracleCheckResponse, OracleEvolveResponse, OracleListResponse, OracleMutateResponse, PeerMessagesResponse, PolicyGovernanceResponse, PolicyVerifyResponse, PromoteMemoryResponse, PublicRunEvent, PublicStreamEvent, ReflectionResponse, ReportPage, ReportRecomputePage, ResolvePeerMessageResponse, RuleAddResponse, RuleResponse, RulesResponse, RunAnsweredByView, RunHealth, RunReflectionView, RunSkillSourceResponse, RunTraceView, SendSessionMessageResult, SessionForkResponse, SessionSummariesResponse, SessionUndoResponse, SkillEvolveResponse, SkillsInspectResponse, SkillsResponse, ToolResultPage, TraceAttestationEvidence, TraceLedgerVerificationReport, UserShellFrame, UserShellPendingResponse, CloseTerminalResponse, OpenTerminalResponse, TerminalResponse, TerminalsResponse, WorkspaceChangesResponse, WorktreeActionResponse } from '@momonga/protocol';
import type { ApprovalView, ElicitationView, ErrorBody, RunView, SessionView, TrustView } from './views.ts';

export class ContractViolation extends Error {
  constructor(description: string, detail: string) {
    super(`${description} answered a body that does not match the Run API contract: ${detail}`);
    this.name = 'ContractViolation';
  }
}

const guard = <T>(schema: JsonSchema): ((value: unknown, description: string) => T) => {
  const validate: ProductValidator<T> = defineProductSchema(`run-api/${runApiSchemaName(schema)}`, schema);
  return (value, description) => {
    const verdict = validate(value);
    if (!verdict.valid) throw new ContractViolation(description, productErrorsText(verdict.errors, 'body'));
    return verdict.value;
  };
};

export const checkSession = guard<SessionView>(RUN_API_SCHEMAS.SessionView);
export const checkSessionSummaries = guard<SessionSummariesResponse>(RUN_API_SCHEMAS.SessionSummariesResponse);
export const checkRun = guard<RunView>(RUN_API_SCHEMAS.RunView);
export const checkApproval = guard<ApprovalView>(RUN_API_SCHEMAS.ApprovalView);
export const checkTrust = guard<TrustView>(RUN_API_SCHEMAS.TrustView);
export const checkTrustItems = guard<TrustItemsView>(RUN_API_SCHEMAS.TrustItemsResponse);
export const checkErrorBody = guard<ErrorBody>(RUN_API_SCHEMAS.ErrorBody);
export const checkHealth = guard<RunHealth>(RUN_API_SCHEMAS.Health);
export const checkRunEvent = guard<PublicStreamEvent>(RUN_API_SCHEMAS.PublicRunEvent);
export const checkTrace = guard<RunTraceView>(RUN_API_SCHEMAS.RunTrace);
export const checkToolResultPage = guard<ToolResultPage>(RUN_API_SCHEMAS.ToolResultPage);
export const checkSkills = guard<SkillsResponse>(RUN_API_SCHEMAS.SkillsResponse);
export const checkSkillsInspect = guard<SkillsInspectResponse>(RUN_API_SCHEMAS.SkillsInspectResponse);
export const checkRunSkillSource = guard<RunSkillSourceResponse>(RUN_API_SCHEMAS.RunSkillSourceResponse);
export const checkSkillEvolve = guard<SkillEvolveResponse>(RUN_API_SCHEMAS.SkillEvolveResponse);
export const checkAgents = guard<AgentsResponse>(RUN_API_SCHEMAS.AgentsResponse);
export const checkJobs = guard<JobsResponse>(RUN_API_SCHEMAS.JobsResponse);
export const checkElicitation = guard<ElicitationView>(RUN_API_SCHEMAS.ElicitationView);
export const checkMcpServers = guard<{ servers: McpServerView[] }>(RUN_API_SCHEMAS.McpServersResponse);
export const checkStartWarnings = guard<StartWarningsResponse>(RUN_API_SCHEMAS.StartWarningsResponse);
export const checkMarkWarningsShown = guard<MarkWarningsShownResponse>(RUN_API_SCHEMAS.MarkWarningsShownResponse);
export const checkMcpAuthorization = guard<McpAuthorizationView>(RUN_API_SCHEMAS.McpAuthorizationView);
export const checkMemories = guard<MemoriesResponse>(RUN_API_SCHEMAS.MemoriesResponse);
export const checkMemory = guard<MemoryResponse>(RUN_API_SCHEMAS.MemoryResponse);
export const checkMemoryVerification = guard<MemoryVerificationReport>(RUN_API_SCHEMAS.MemoryVerificationReport);
export const checkTraceLedgerVerification = guard<TraceLedgerVerificationReport>(RUN_API_SCHEMAS.TraceLedgerVerificationReport);
export const checkTraceAttestationEvidence = guard<TraceAttestationEvidence>(RUN_API_SCHEMAS.TraceAttestationEvidence);
export const checkMemoryJudgements = guard<MemoryJudgementsResponse>(RUN_API_SCHEMAS.MemoryJudgementsResponse);
export const checkMemoryJudgement = guard<MemoryJudgementResponse>(RUN_API_SCHEMAS.MemoryJudgementResponse);
export const checkReflection = guard<ReflectionResponse>(RUN_API_SCHEMAS.ReflectionResponse);
export const checkPromoted = guard<PromoteMemoryResponse>(RUN_API_SCHEMAS.PromoteMemoryResponse);
export const checkRuleAdd = guard<RuleAddResponse>(RUN_API_SCHEMAS.RuleAddResponse);
export const checkRule = guard<RuleResponse>(RUN_API_SCHEMAS.RuleResponse);
export const checkRules = guard<RulesResponse>(RUN_API_SCHEMAS.RulesResponse);
export const checkPolicyGovernance = guard<PolicyGovernanceResponse>(RUN_API_SCHEMAS.PolicyGovernanceResponse);
export const checkPolicyVerify = guard<PolicyVerifyResponse>(RUN_API_SCHEMAS.PolicyVerifyResponse);
export const checkReportPage = guard<ReportPage>(RUN_API_SCHEMAS.ReportPage);
export const checkReportRecompute = guard<ReportRecomputePage>(RUN_API_SCHEMAS.ReportRecomputePage);

const reportGuard = <T>(name: keyof typeof REPORT_SCHEMAS): ((value: unknown, description: string) => T) => {
  const validate: ProductValidator<T> = defineProductSchema(`report/${name}`, REPORT_SCHEMAS[name]);
  return (value, description) => {
    const verdict = validate(value);
    if (!verdict.valid) throw new ContractViolation(description, productErrorsText(verdict.errors, 'body'));
    return verdict.value;
  };
};

export const checkReviewPage = reportGuard<ReviewPage>('ReviewPage');
export const checkStoreReview = reportGuard<StoreReviewResponse>('StoreReviewResponse');
export const checkReportCost = reportGuard<ReportCostPage>('ReportCostPage');
export const checkTraceContent = reportGuard<TraceContentPage>('TraceContentPage');
export const checkCostReport = guard<CostReportView>(RUN_API_SCHEMAS.CostReport);
export const checkRunAnsweredBy = guard<RunAnsweredByView>(RUN_API_SCHEMAS.RunAnsweredBy);
export const checkRunReflection = guard<RunReflectionView>(RUN_API_SCHEMAS.RunReflection);
export const checkSuggestion = guard<{ suggestion: string | null }>(RUN_API_SCHEMAS.SuggestionResponse);
export const checkCostBreakdown = guard<CostBreakdownView>(RUN_API_SCHEMAS.CostBreakdown);
export const checkGuidelines = guard<GuidelinesResponse>(RUN_API_SCHEMAS.GuidelinesResponse);
export const checkGuideline = guard<GuidelineResponse>(RUN_API_SCHEMAS.GuidelineResponse);
export const checkContextCharge = guard<ContextChargeResponse>(RUN_API_SCHEMAS.ContextChargeResponse);
export const checkInbox = guard<InboxResponse>(RUN_API_SCHEMAS.InboxResponse);
export const checkInboxAdd = guard<InboxAddResponse>(RUN_API_SCHEMAS.InboxAddResponse);
export const checkInboxWithdraw = guard<InboxWithdrawResponse>(RUN_API_SCHEMAS.InboxWithdrawResponse);
export const checkUserShellPending = guard<UserShellPendingResponse>(RUN_API_SCHEMAS.UserShellPendingResponse);
export const checkTerminal = guard<TerminalResponse>(RUN_API_SCHEMAS.TerminalResponse);
export const checkOpenTerminal = guard<OpenTerminalResponse>(RUN_API_SCHEMAS.OpenTerminalResponse);
export const checkCloseTerminal = guard<CloseTerminalResponse>(RUN_API_SCHEMAS.CloseTerminalResponse);
export const checkTerminals = guard<TerminalsResponse>(RUN_API_SCHEMAS.TerminalsResponse);
export const checkComputerUseDoctor = guard<ComputerUseDoctorView>(RUN_API_SCHEMAS.ComputerUseDoctorView);
export const checkComputerUseStatus = guard<ComputerUseStatusView>(RUN_API_SCHEMAS.ComputerUseStatusView);
export const checkComputerUseAction = guard<ComputerUseActionResponse>(RUN_API_SCHEMAS.ComputerUseActionResponse);
export const checkComputerUseVerify = guard<ComputerUseVerifyResponse>(RUN_API_SCHEMAS.ComputerUseVerifyResponse);
export const checkUserShellFrame = guard<UserShellFrame>(RUN_API_SCHEMAS.UserShellFrame);
export const checkRunSuccessor = guard<{ successor: RunView | null }>(RUN_API_SCHEMAS.RunSuccessorResponse);
export const checkInspectorSnapshot = guard<InspectorSnapshot>(RUN_API_SCHEMAS.InspectorSnapshot);
export const checkInspectorMemorySearch = guard<InspectorMemorySearchResponse>(RUN_API_SCHEMAS.InspectorMemorySearchResponse);
export const checkActiveSessions = guard<ActiveSessionsResponse>(RUN_API_SCHEMAS.ActiveSessionsResponse);
export const checkSendSessionMessage = guard<SendSessionMessageResult>(RUN_API_SCHEMAS.SendSessionMessageResponse);
export const checkPeerMessages = guard<PeerMessagesResponse>(RUN_API_SCHEMAS.PeerMessagesResponse);
export const checkResolvePeerMessage = guard<ResolvePeerMessageResponse>(RUN_API_SCHEMAS.ResolvePeerMessageResponse);
export const checkSessionUndo = guard<SessionUndoResponse>(RUN_API_SCHEMAS.SessionUndoResponse);
export const checkSessionFork = guard<SessionForkResponse>(RUN_API_SCHEMAS.SessionForkResponse);
export const checkWorktreeAction = guard<WorktreeActionResponse>(RUN_API_SCHEMAS.WorktreeActionResponse);
export const checkMcpQuotaStatus = guard<McpQuotaStatusResponse>(RUN_API_SCHEMAS.McpQuotaStatusResponse);
export const checkMcpReap = guard<McpReapResponse>(RUN_API_SCHEMAS.McpReapResponse);
export const checkAdvisorConsult = guard<AdvisorConsultResponse>(RUN_API_SCHEMAS.AdvisorConsultResponse);
export const checkJobWatch = guard<JobWatchResponse>(RUN_API_SCHEMAS.JobWatchResponse);
export const checkCodeGraph = guard<CodeGraphResponse>(RUN_API_SCHEMAS.CodeGraphResponse);
export const checkOracleList = guard<OracleListResponse>(RUN_API_SCHEMAS.OracleListResponse);
export const checkOracleEvolve = guard<OracleEvolveResponse>(RUN_API_SCHEMAS.OracleEvolveResponse);
export const checkOracleCheck = guard<OracleCheckResponse>(RUN_API_SCHEMAS.OracleCheckResponse);
export const checkOracleMutate = guard<OracleMutateResponse>(RUN_API_SCHEMAS.OracleMutateResponse);
export const checkAppProof = guard<AppProofResponse>(RUN_API_SCHEMAS.AppProofResponse);
export const checkWorkspaceChanges = guard<WorkspaceChangesResponse>(RUN_API_SCHEMAS.WorkspaceChangesResponse);
