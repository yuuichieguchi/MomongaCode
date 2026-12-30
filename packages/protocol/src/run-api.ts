import { INSPECTOR_REQUEST_SCHEMAS, inspectorMemorySearchResponseSchema, inspectorSnapshotSchema } from './inspector-schema.ts';
import type { Stored } from './stored-value.ts';
import { INTERRUPTED_COMMAND_SHOWN_CHARS, INTERRUPTED_WORK_LISTED } from './supervisor-api.ts';
import type { InterruptedWorkItem, RetentionStatusView } from './supervisor-api.ts';
import { anything, boolean, boundedInteger, closed, constant, enumOf, integer, nonNegativeInteger, nullable, root, storedEnumOf, string } from './schema-helpers.ts';
import type { JsonSchema } from './schema-helpers.ts';
import { UNKNOWN_VALUE } from './stored-value.ts';
import { AGENT_STATE_FACTS } from './agent-events.ts';
import { APPROVAL_RESOLVERS } from './vocabulary.ts';
import { OUTPUT_STYLES } from './output-style.ts';
import { CONDITION_SOURCES, CONDITION_STATES, CONDITION_WHENS, NOT_RUN_REASONS, QUIESCENT_BEHAVIOURS, REPORT_ANOMALY_CAUSES, RESIDUAL_RISK_CODES, VERIFICATION_OUTCOMES } from './completion.ts';
import { GOVERNING_ENFORCEMENT_BEHAVIORS, GOVERNING_KINDS } from './governance.ts';
import { GUIDELINE_TEXT_PATTERN } from './guideline-text.ts';
import { PLAN_LABEL_PATTERN } from './plan-account.ts';
import { HOOK_EVENTS, HOOK_OUTCOMES, HOOK_PRE_TOOL_DECISIONS, HOOK_RUN_MODES } from './hooks.ts';
import { CHARGE_VIEW_PURPOSES, CONTRIBUTION_KINDS, SUMMARY_SECTION_COVERAGES, SUMMARY_SOURCES } from './context-record.ts';
import { CACHE_MISS_CAUSES, PREFIX_EVENTS } from './prefix-events.ts';
import type { PrefixEvent } from './prefix-events.ts';
import { BILLING_CHANGE_REASONS } from './fallback-cause.ts';
import type { FallbackCause, SpanFallbackCause } from './fallback-cause.ts';
import { TARGET_BILLINGS } from './capabilities.ts';
import {
  LEDGER_VERIFICATION_STATUSES,
  MEMORY_AUTHORITIES,
  MEMORY_JUDGEMENT_OUTCOMES,
  MEMORY_KINDS,
  MEMORY_ORIGINS,
  MEMORY_SCOPES,
  MEMORY_SEAL_STATUSES,
  MEMORY_STATES,
  MEMORY_STATUSES,
  PROVENANCE_SEALS,
  REFLECTION_DROP_CAUSES,
  REFLECTION_JOB_STATES,
  VALIDITY_CLOSERS,
} from './memory.ts';
import type { ChargeViewPurpose, SummaryFidelity, SummarySource } from './context-record.ts';
import { AUTO_FIT_FAILED_BOUNDS, AUTO_FIT_MEASUREMENTS } from './auto-mode-gate.ts';
import { CLASSIFIER_CONFIDENCES, CLASSIFIER_VERDICTS } from './auto-mode.ts';
import { APPROVAL_BASES, PERMISSION_DENIAL_SOURCES } from './permission-denial.ts';
import { BUDGET_CAUSES, BUDGET_DIMENSIONS, HELD_OUTCOMES, MAX_COST_USD } from './budget.ts';
import { RECOVERY_CAUSES, RECOVERY_OUTCOMES, REPORT_PAGE_ROWS } from './reliability.ts';
import { FILE_ACCESSES } from './working-facts.ts';
import { APPROVAL_STATUSES, OPERATION_EFFECT_OUTCOMES, IMAGE_MEDIA_TYPES, INBOX_DELIVERIES, INBOX_MAX_PENDING, INBOX_STATES, JOB_STATUSES, isInheritedReference, TERMINAL_DIMENSION_MAX, MODEL_REJECTION_REASONS, PERMISSION_MODES, RUN_STATUSES, SIDE_EFFECTS, STOP_REASONS, TOOL_KINDS, AGENT_TOOL_END_STATUSES, AGENT_TOOL_OPEN_STATUSES, USAGE_CHARGE_PURPOSES, USER_SHELL_COMMAND_CHARS, PROMPT_TEXT_MAX_CHARS } from './run-types.ts';
import type { ImageMediaType, InboxDelivery, InboxRowView, MessageAttachment, UserShellRecord, RunEvent, RunEventEnvelope, RunEventPayload, SessionEvent, SessionEventPayload } from './run-types.ts';
import type { ReflectionJobView } from './memory.ts';
import { UNPRICED_CODES } from './token-anatomy.ts';
import type { BilledDetail, NewBilledDetail, TokenAnatomy, UnpricedCode } from './token-anatomy.ts';
import { SKILL_EVOLVE_PROPERTY_STATUSES, SKILL_GUARD_MODES, SKILL_POLICY_NETWORK_MODES } from './skill-policy.ts';
import {
  COMPUTER_USE_PERMISSION_STATES,
  COMPUTER_USE_SESSION_STATES,
  COMPUTER_USE_VIEWER_COMMANDS,
  GUI_E2E_STEP_STATUSES,
} from './computer-use.ts';
import {
  PEER_MESSAGE_DECISIONS,
  PEER_MESSAGE_MAX_BYTES,
  PEER_MESSAGE_STATES,
  SEND_MESSAGE_OUTCOMES,
  SESSION_INBOUND_POLICIES,
  SESSION_LIVE_STATES,
  SESSION_NAME_MAX_CHARS,
  SESSION_RELATIONS,
} from './session-messaging.ts';
import type { PeerSenderMetadata } from './session-messaging.ts';

const DAY_MS = 86_400_000;

export const MAX_RUN_TIMEOUT_MS = 7 * DAY_MS;

export const MAX_MANDATE_TIME_MS = MAX_RUN_TIMEOUT_MS;

export const MAX_APPROVAL_TTL_MS = MAX_RUN_TIMEOUT_MS;
const operationEffect: JsonSchema = closed({ operation: string, target: string, outcome: enumOf(OPERATION_EFFECT_OUTCOMES) }, ['operation', 'target', 'outcome']);
const appliedDiffFields = {
  hunks: { type: 'array', items: closed({ oldStart: integer, newStart: integer, lines: { type: 'array', items: string } }, ['oldStart', 'newStart', 'lines']) },
  added: integer,
  removed: integer,
  diffOmitted: string,
} as const satisfies Record<string, JsonSchema>;
const approvalShown: JsonSchema = closed({ title: string, input: anything, effect: string, claim: string, diff: closed(appliedDiffFields, []) }, ['title', 'input']);
const toolFiles: JsonSchema = { type: 'array', items: closed({ path: string, sha256: string, access: enumOf(FILE_ACCESSES) }, ['path', 'access']) };

const permissionMode = enumOf(PERMISSION_MODES);
const effortId: JsonSchema = { type: 'string', minLength: 1 };
const agentSessionView: JsonSchema = closed(
  {
    commands: { type: 'array', items: closed({ name: string, description: string, input: closed({ hint: string }, ['hint']) }, ['name', 'description']) },
    mode: string,
    pendingMode: string,
    configOptions: { type: 'array', items: { type: 'object' } },
    usage: closed({ used: nonNegativeInteger, size: nonNegativeInteger }, ['used', 'size']),
  },
  [],
);
const storedPermissionMode = storedEnumOf(PERMISSION_MODES);
const autoClassifierView = closed(
  {
    model: string,
    key: closed({ classifier: string, codeDigest: string, datasetDigest: string }, ['classifier', 'codeDigest', 'datasetDigest']),
    measurement: enumOf(AUTO_FIT_MEASUREMENTS),
    facts: closed(
      { recordedAt: string, falseAllows: nonNegativeInteger, total: nonNegativeInteger, upperBound: { type: 'number', minimum: 0, maximum: 1 }, failedBound: enumOf(AUTO_FIT_FAILED_BOUNDS) },
      ['recordedAt', 'falseAllows', 'total', 'upperBound'],
    ),
    refusal: closed({ file: string, reason: string }, ['file', 'reason']),
  },
  ['model', 'key', 'measurement'],
);
const sessionMcpServers: JsonSchema = { type: 'object', additionalProperties: { type: 'object' } };
const historyMode = enumOf(['inherit', 'fresh']);
const storedHistoryMode = storedEnumOf(['inherit', 'fresh']);

const permissionOption = closed(
  {
    optionId: string,
    name: string,
    kind: enumOf(['allow_once', 'allow_always', 'reject_once', 'reject_always']),
  },
  ['optionId', 'name', 'kind'],
);

const BASE64_PATTERN = '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=|[A-Za-z0-9+/]{4})$';

const BASE64_RULE = 'padded base64 (a length that is a multiple of 4)';

export const PATTERN_RULES: ReadonlyMap<string, string> = new Map([[BASE64_PATTERN, BASE64_RULE]]);

const imageAttachment = closed(
  { mediaType: enumOf(IMAGE_MEDIA_TYPES), data: { type: 'string', minLength: 1, pattern: BASE64_PATTERN } },
  ['mediaType', 'data'],
);

const imageSummary = closed({ mediaType: enumOf(IMAGE_MEDIA_TYPES), byteLength: nonNegativeInteger }, ['mediaType', 'byteLength']);

const PROMPT_TEXT: JsonSchema = { type: 'string', minLength: 1, maxLength: PROMPT_TEXT_MAX_CHARS };

const userShellRecord = closed({ command: string, exitCode: nullable(integer), output: string, include: boolean }, ['command', 'exitCode', 'output', 'include']);

const attachmentSummary: JsonSchema = {
  anyOf: [
    closed({ type: constant('attached_file'), path: string, lines: nonNegativeInteger }, ['type', 'path', 'lines']),
    closed({ type: constant('attachment_note'), path: string, shown: string }, ['type', 'path', 'shown']),
    closed({ type: constant('forge_issue'), issue: string }, ['type', 'issue']),
  ],
};

export type AttachmentSummary = { type: 'attached_file'; path: string; lines: number } | { type: 'attachment_note'; path: string; shown: string } | { type: 'forge_issue'; issue: string };

export const attachmentSummaryOf = (part: MessageAttachment): AttachmentSummary => {
  if (part.type === 'attached_file') return { type: 'attached_file', path: part.path, lines: part.content === '' ? 0 : part.content.split('\n').length };
  if (part.type === 'forge_issue') return { type: 'forge_issue', issue: part.issue };
  return { type: 'attachment_note', path: part.path, shown: part.shown };
};

const inboxRowView = closed(
  {
    id: string,
    sessionId: string,
    delivery: storedEnumOf(INBOX_DELIVERIES),
    text: PROMPT_TEXT,
    images: { type: 'array', items: imageSummary },
    seq: { type: 'integer', minimum: 1 },
    state: storedEnumOf(INBOX_STATES),
    createdAt: integer,
    settledAt: nullable(integer),
  },
  ['id', 'sessionId', 'delivery', 'text', 'seq', 'state', 'createdAt', 'settledAt'],
);

const inboxPending: JsonSchema = { type: 'array', items: inboxRowView, maxItems: INBOX_MAX_PENDING };

const inboxChangeRow = closed({ id: string, delivery: storedEnumOf(INBOX_DELIVERIES), state: storedEnumOf(INBOX_STATES), seq: { type: 'integer', minimum: 1 } }, ['id', 'delivery', 'state', 'seq']);

export const base64ByteLength = (data: string): number => {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor(((data.length - padding) * 3) / 4);
};

export const PROMPT_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

const JSON_ESCAPE_WIDTH = 6;

const PROMPT_ENVELOPE_BYTES = 64 * 1024;

const base64LengthOf = (bytes: number): number => Math.ceil(bytes / 3) * 4;

export const PROMPT_BODY_MAX_BYTES = PROMPT_TEXT_MAX_CHARS * JSON_ESCAPE_WIDTH + base64LengthOf(PROMPT_IMAGE_MAX_BYTES) + PROMPT_ENVELOPE_BYTES;

const elicitationRequest = {
  oneOf: [
    closed({ key: string, mode: constant('form'), message: string, requestedSchema: { type: 'object' } }, ['key', 'mode', 'message', 'requestedSchema']),
    closed({ key: string, mode: constant('url'), message: string, url: string }, ['key', 'mode', 'message', 'url']),
  ],
} as const satisfies JsonSchema;

const elicitationAnswer = {
  oneOf: [
    closed({ action: constant('accept'), content: { type: 'object' } }, ['action']),
    closed({ action: constant('decline') }, ['action']),
    closed({ action: constant('cancel') }, ['action']),
  ],
} as const satisfies JsonSchema;

const heldLink = closed({ approvalId: string }, ['approvalId']);

const heldCallView = closed({ callId: string, approvalId: string, tool: string, reason: string, sinceSeq: nonNegativeInteger }, ['callId', 'approvalId', 'tool', 'reason', 'sinceSeq']);

const usage = closed({ inputTokens: nonNegativeInteger, outputTokens: nonNegativeInteger, totalTokens: nonNegativeInteger, costNano: nonNegativeInteger, unpricedCalls: nonNegativeInteger }, [
  'inputTokens',
  'outputTokens',
  'totalTokens',
]);

const conditionDeclaration = closed(
  {
    id: { type: 'string', minLength: 1 },
    command: { type: 'string', minLength: 1 },
    timeoutMs: { type: 'integer', minimum: 1 },
    when: enumOf(CONDITION_WHENS),
  },
  ['command'],
);

export const COMPLETION_DECLARATION_SCHEMA: JsonSchema = closed(
  {
    conditions: { type: 'array', items: conditionDeclaration },
    requirements: { type: 'array', items: { type: 'string', minLength: 1 } },
    inherit: boolean,
  },
  [],
);

const ruleTexts = { type: 'array', items: { type: 'string', minLength: 1 } } as const;

export const MANDATE_SCOPE_SCHEMA: JsonSchema = closed({ allow: ruleTexts, ask: ruleTexts, deny: ruleTexts }, []);

export const MANDATE_BUDGET_SCHEMA: JsonSchema = closed(
  {
    steps: boundedInteger(1, 1000),
    tokens: boundedInteger(1, 100_000_000),
    costUsd: { type: 'number', minimum: 0, maximum: MAX_COST_USD },
    timeMs: boundedInteger(1000, MAX_MANDATE_TIME_MS),
    retries: boundedInteger(1, 100),
  },
  [],
);

const mandate = closed(
  {
    completion: COMPLETION_DECLARATION_SCHEMA,
    profile: { type: 'string', minLength: 1 },
    scope: MANDATE_SCOPE_SCHEMA,
    budget: MANDATE_BUDGET_SCHEMA,
    hold: closed({ onQuiescent: enumOf(QUIESCENT_BEHAVIOURS) }, []),
  },
  [],
);

const pinnedCondition = closed(
  { id: string, command: string, when: enumOf(CONDITION_WHENS), source: enumOf(CONDITION_SOURCES), timeoutMs: nonNegativeInteger },
  ['id', 'command', 'when', 'source'],
);

const runReport = closed(
  {
    runId: string,
    status: enumOf(RUN_STATUSES),
    stopReason: enumOf(STOP_REASONS),
    durationMs: nonNegativeInteger,
    declaration: nullable(
      closed({ conditions: { type: 'array', items: pinnedCondition }, requirements: { type: 'array', items: string } }, ['conditions', 'requirements']),
    ),
    changes: closed(
      {
        files: { type: 'array', items: closed({ path: string, sha256: string, lastSeq: nonNegativeInteger }, ['path', 'lastSeq']) },
        mutatingCalls: nonNegativeInteger,
      },
      ['files', 'mutatingCalls'],
    ),
    conditions: {
      type: 'array',
      items: closed(
        {
          id: string,
          command: string,
          state: enumOf(CONDITION_STATES),
          rounds: nonNegativeInteger,
          last: closed(
            { seq: nonNegativeInteger, exitCode: integer, durationMs: nonNegativeInteger, mutationSeq: nonNegativeInteger, handle: string },
            ['seq', 'durationMs', 'mutationSeq'],
          ),
        },
        ['id', 'command', 'state', 'rounds'],
      ),
    },
    notRun: { type: 'array', items: closed({ what: string, reason: enumOf(NOT_RUN_REASONS) }, ['what', 'reason']) },
    residualRisk: { type: 'array', items: closed({ code: enumOf(RESIDUAL_RISK_CODES), count: nonNegativeInteger }, ['code', 'count']) },
    modelChecks: { type: 'array', items: closed({ command: string, exitCode: integer, seq: nonNegativeInteger }, ['command', 'exitCode', 'seq']) },
    budget: closed(
      {
        limits: closed({ maxSteps: nonNegativeInteger, maxTotalTokens: nonNegativeInteger, maxCostNano: nonNegativeInteger, deadlineAt: nonNegativeInteger }, ['deadlineAt']),
        spent: closed({ steps: nonNegativeInteger, totalTokens: nonNegativeInteger, costNano: nonNegativeInteger, unpricedCalls: nonNegativeInteger }, ['steps', 'totalTokens', 'costNano', 'unpricedCalls']),
        reserved: closed({ tokens: nonNegativeInteger, costNano: nonNegativeInteger }, ['tokens', 'costNano']),
      },
      ['limits', 'spent', 'reserved'],
    ),
    stoppedBy: closed({ dimension: enumOf(BUDGET_DIMENSIONS), cause: enumOf(BUDGET_CAUSES), spent: nonNegativeInteger, limit: nonNegativeInteger }, ['dimension', 'cause', 'spent', 'limit']),
    delegation: closed(
      {
        held: {
          type: 'array',
          items: closed(
            { callId: string, tool: string, reason: string, heldSeq: nonNegativeInteger, outcome: enumOf(HELD_OUTCOMES), status: enumOf(['completed', 'failed']), resolvedSeq: nonNegativeInteger },
            ['callId', 'tool', 'reason', 'heldSeq'],
          ),
        },
        denied: { type: 'array', items: closed({ callId: string, tool: string, source: enumOf(['mandate', 'held']), reason: string }, ['callId', 'tool', 'source', 'reason']) },
        quiescent: { type: 'boolean' },
      },
      ['held', 'denied', 'quiescent'],
    ),
    operations: {
      type: 'array',
      items: closed({ callId: string, operation: string, target: string, effect: enumOf(OPERATION_EFFECT_OUTCOMES) }, ['callId', 'operation', 'target', 'effect']),
    },
    failedCalls: { type: 'array', items: closed({ callId: string, tool: string, seq: nonNegativeInteger }, ['callId', 'seq']) },
    anomalies: {
      type: 'array',
      items: closed({ seq: nonNegativeInteger, type: string, callId: string, cause: enumOf(REPORT_ANOMALY_CAUSES) }, ['seq', 'type', 'callId', 'cause']),
    },
  },
  ['runId', 'status', 'durationMs', 'declaration', 'changes', 'conditions', 'notRun', 'residualRisk', 'modelChecks'],
);

const runLimits = closed(
  {
    maxSteps: boundedInteger(1, 1000),
    maxTotalTokens: boundedInteger(1, 100_000_000),
    approvalTtlMs: boundedInteger(1000, MAX_APPROVAL_TTL_MS),
    loopThreshold: boundedInteger(2, 20),
    maxCostUsd: { type: 'number', minimum: 0, maximum: MAX_COST_USD },
    maxFailedAttempts: boundedInteger(1, 100),
  },
  [],
);

const location = closed({ path: string, line: nonNegativeInteger }, ['path']);

const agentToolShown = { title: string, locations: { type: 'array', items: location }, content: { type: 'array' } };

const SKILL_SCOPES = ['project', 'user'] as const;
const AGENT_FILE_SCOPES = ['project', 'user'] as const;
export const BUILT_IN_AGENT_SCOPE = 'builtin';

const toolAwait: JsonSchema = {
  oneOf: [
    closed({ kind: constant('run'), runId: string, sessionId: string, agent: string }, ['kind', 'runId', 'sessionId', 'agent']),
    closed({ kind: constant('job'), jobId: string }, ['kind', 'jobId']),
  ],
};

const jobView = closed(
  {
    id: string,
    sessionId: string,
    runId: string,
    callId: string,
    command: string,
    status: storedEnumOf(JOB_STATUSES),
    exitCode: integer,
    signal: string,
    startedAt: integer,
    endedAt: integer,
    outputIncomplete: { type: 'boolean', const: true },
  },
  ['id', 'sessionId', 'runId', 'callId', 'command', 'status', 'startedAt'],
);

const skillView = closed(
  { name: string, description: string, scope: enumOf(SKILL_SCOPES), location: string },
  ['name', 'description', 'scope', 'location'],
);

const vigilTraceConditionSchema: JsonSchema = {
  oneOf: [
    closed({ kind: constant('forbid_flow'), from: string, to: string, id: string, reason: string }, ['kind', 'from', 'to']),
    closed({ kind: constant('never_after'), trigger: string, forbid: string, id: string, reason: string }, ['kind', 'trigger', 'forbid']),
    closed({ kind: constant('require_before'), action: string, required: string, id: string, reason: string }, ['kind', 'action', 'required']),
  ],
};

const skillPolicySchema: JsonSchema = closed(
  {
    tools: { type: 'array', items: string },
    deny: { type: 'array', items: string },
    paths: closed({ read: { type: 'array', items: string }, write: { type: 'array', items: string } }, []),
    network: enumOf(SKILL_POLICY_NETWORK_MODES),
    trace: { type: 'array', items: vigilTraceConditionSchema },
  },
  [],
);

const skillInspectEntrySchema: JsonSchema = closed(
  {
    name: string,
    description: string,
    scope: enumOf(SKILL_SCOPES),
    location: string,
    hasPolicy: boolean,
    policy: skillPolicySchema,
    settingsPolicy: skillPolicySchema,
    warnings: { type: 'array', items: string },
    policyError: string,
    narrowingNotes: { type: 'array', items: string },
  },
  ['name', 'description', 'scope', 'location', 'hasPolicy', 'warnings', 'narrowingNotes'],
);

const agentView: JsonSchema = {
  oneOf: [
    closed({ name: string, description: string, scope: constant(BUILT_IN_AGENT_SCOPE) }, ['name', 'description', 'scope']),
    closed({ name: string, description: string, scope: enumOf(AGENT_FILE_SCOPES), location: string }, ['name', 'description', 'scope', 'location']),
  ],
};

const summaryFidelity = closed(
  {
    fabricated: { type: 'array', items: string },
    identifiers: nonNegativeInteger,
    retained: nonNegativeInteger,
    sections: enumOf(SUMMARY_SECTION_COVERAGES),
    ungroundedChecks: { type: 'array', items: string },
  },
  ['fabricated', 'identifiers', 'retained', 'sections'],
);

const tokenAnatomy = closed(
  {
    estimated: { type: 'boolean', const: true },
    total: nonNegativeInteger,
    layers: closed(
      {
        system: nonNegativeInteger,
        tools: nonNegativeInteger,
        instructions: nonNegativeInteger,
        skills: nonNegativeInteger,
        governing: nonNegativeInteger,
        memories: nonNegativeInteger,
        summary: nonNegativeInteger,
        workingState: nonNegativeInteger,
        history: closed(
          { user: nonNegativeInteger, assistant: nonNegativeInteger, toolCalls: nonNegativeInteger, toolOutputs: nonNegativeInteger },
          ['user', 'assistant', 'toolCalls', 'toolOutputs'],
        ),
        notices: nonNegativeInteger,
        framing: nonNegativeInteger,
      },
      ['system', 'tools', 'instructions', 'skills', 'governing', 'memories', 'summary', 'workingState', 'history', 'notices'],
    ),
    tools: { type: 'object', additionalProperties: nonNegativeInteger },
  },
  ['estimated', 'total', 'layers', 'tools'],
);

const costUnits: JsonSchema = { type: 'string', pattern: '^[0-9]+$' };

const modelCostProperties = { amount: { type: 'number', minimum: 0 }, currency: constant('USD'), priceVersion: string };

const modelCost = closed({ ...modelCostProperties, units: costUnits }, ['amount', 'units', 'currency', 'priceVersion']);

export const MODEL_COST_SCHEMA: JsonSchema = modelCost;

const recordedModelCost = closed({ ...modelCostProperties, units: nullable(costUnits) }, ['amount', 'units', 'currency', 'priceVersion']);

const unpricedOutcome = closed({ code: enumOf(UNPRICED_CODES), reason: string }, ['code', 'reason']);

const unpricedCounts = closed(Object.fromEntries(UNPRICED_CODES.map((code) => [code, { type: 'integer', minimum: 1 }])), []);

const atMostOneOf = (keys: readonly string[]): JsonSchema => ({ not: { properties: Object.fromEntries(keys.map((key) => [key, anything])), required: keys } });

const withOnePriceOutcome = (schema: JsonSchema): JsonSchema => ({ ...schema, ...atMostOneOf(['cost', 'unpriced']) });

const callTiming = closed({ firstEventMs: nonNegativeInteger, durationMs: nonNegativeInteger }, ['durationMs']);

const billedDetailOf = (cost: JsonSchema): JsonSchema =>
  withOnePriceOutcome(
    closed({ responseId: string, cachedInputTokens: nonNegativeInteger, cacheWriteInputTokens: nonNegativeInteger, cost, unpriced: unpricedOutcome, timing: callTiming }, []),
  );

const billedDetail = billedDetailOf(recordedModelCost);

const newBilledDetail = billedDetailOf(modelCost);

const recoveryEpisodeView = closed(
  {
    ordinal: nonNegativeInteger,
    cause: storedEnumOf(RECOVERY_CAUSES),
    failedAt: integer,
    progressAt: nullable(integer),
    outcome: storedEnumOf(RECOVERY_OUTCOMES),
    startedSeq: nonNegativeInteger,
    progressSeq: nullable(nonNegativeInteger),
  },
  ['ordinal', 'cause', 'failedAt', 'progressAt', 'outcome', 'startedSeq', 'progressSeq'],
);

const runFactsBasis = closed(
  { readOnly: nonNegativeInteger, rule: nonNegativeInteger, mode: nonNegativeInteger, hook: nonNegativeInteger, classifier: nonNegativeInteger, person: nonNegativeInteger },
  ['readOnly', 'rule', 'mode', 'hook', 'classifier', 'person'],
);

const runFactsViewProperties: Record<string, JsonSchema> = {
  runId: string,
  rootRunId: string,
  sessionId: string,
  definitionsVersion: nonNegativeInteger,
  model: string,
  mode: storedPermissionMode,
  agent: string,
  origin: string,
  status: storedEnumOf(RUN_STATUSES),
  stopReason: storedEnumOf(STOP_REASONS),
  createdAt: integer,
  endedAt: integer,
  elapsedMs: integer,
  humanWaitMs: nonNegativeInteger,
  tokensTotal: nonNegativeInteger,
  costNano: nonNegativeInteger,
  steps: nonNegativeInteger,
  limits: closed({ maxSteps: nonNegativeInteger, maxTotalTokens: nonNegativeInteger, maxCostNano: nonNegativeInteger }, []),
  delegation: closed(
    {
      held: nonNegativeInteger,
      resolvedByPerson: nonNegativeInteger,
      denied: nonNegativeInteger,
      waited: boolean,
      holdLatencyMs: nonNegativeInteger,
      workDuringHolds: closed({ modelSteps: nonNegativeInteger, toolCalls: nonNegativeInteger }, ['modelSteps', 'toolCalls']),
    },
    ['held', 'resolvedByPerson', 'denied', 'waited', 'holdLatencyMs', 'workDuringHolds'],
  ),
  deadlineAt: integer,
  asked: nonNegativeInteger,
  elicited: nonNegativeInteger,
  authorizationRequired: nonNegativeInteger,
  sideEffectingCalls: nonNegativeInteger,
  repeatedStarts: nonNegativeInteger,
  reconciledAlreadyApplied: nonNegativeInteger,
  reconciledNotApplied: nonNegativeInteger,
  reconciledUnknown: nonNegativeInteger,
  basis: runFactsBasis,
  answers: closed(
    { allowOnce: nonNegativeInteger, allowAlways: nonNegativeInteger, rejectOnce: nonNegativeInteger, rejectAlways: nonNegativeInteger },
    ['allowOnce', 'allowAlways', 'rejectOnce', 'rejectAlways'],
  ),
  denials: closed(Object.fromEntries(PERMISSION_DENIAL_SOURCES.map((source) => [source, nonNegativeInteger])), [...PERMISSION_DENIAL_SOURCES]),
  declared: boolean,
  met: boolean,
  mutated: boolean,
  owed: boolean,
  verification: closed(
    { rounds: nonNegativeInteger, firstRoundPassed: nullable(boolean), failedRounds: nonNegativeInteger, checkMs: nonNegativeInteger, fixRoundTokens: nonNegativeInteger },
    ['rounds', 'firstRoundPassed', 'failedRounds', 'checkMs', 'fixRoundTokens'],
  ),
  recoveries: { type: 'array', items: recoveryEpisodeView },
};

const runFactsView = closed(
  runFactsViewProperties,
  Object.keys(runFactsViewProperties).filter((key) => key !== 'stopReason' && key !== 'deadlineAt' && key !== 'delegation'),
);

type PublicPayloadKeys<Type> = Extract<PublicPayload | SessionEventPayload, { type: Type }> extends infer Payload ? (Payload extends unknown ? Exclude<keyof Payload, 'type'> : never) : never;

type EnvelopeKey = keyof PublicRunEnvelope;

type PayloadSchema<Type> = {
  properties: { [Key in Exclude<PublicPayloadKeys<Type>, EnvelopeKey>]: JsonSchema } & { [Key in Extract<PublicPayloadKeys<Type>, EnvelopeKey>]?: JsonSchema };
  required: readonly PublicPayloadKeys<Type>[];
  exclusive?: readonly PublicPayloadKeys<Type>[];
};

const fallbackCauseBase = { target: string, name: string, code: nullable(string), message: string };

const fallbackCauseSchema: JsonSchema = {
  oneOf: [
    closed({ ...fallbackCauseBase, fromBilling: enumOf(TARGET_BILLINGS), toBilling: enumOf(TARGET_BILLINGS), reason: enumOf(BILLING_CHANGE_REASONS) }, ['target', 'code', 'message', 'fromBilling', 'toBilling', 'reason']),
    closed(fallbackCauseBase, ['target', 'code', 'message']),
  ],
};

const peerSenderSchema = closed(
  { sessionId: string, name: nullable(string), cwd: string, runId: string, tainted: boolean, trusted: boolean },
  ['sessionId', 'name', 'cwd', 'tainted', 'trusted'],
);

const PAYLOAD_SCHEMAS: { [Type in RunEventPayload['type'] | SessionEvent['type']]: PayloadSchema<Type> } = {
  'user.message': {
    properties: { text: string, images: { type: 'array', items: imageSummary }, source: enumOf(INBOX_DELIVERIES), attachments: { type: 'array', items: attachmentSummary }, shell: { type: 'array', items: userShellRecord }, peerSender: peerSenderSchema },
    required: ['text'],
  },
  'run.started': { properties: { attempt: integer }, required: ['attempt'] },
  'attempt.failed': { properties: { attempt: integer, code: string, retryAt: integer, limit: integer }, required: ['attempt', 'code', 'retryAt', 'limit'] },
  'attempt.lost': { properties: { lastLiveAt: integer }, required: ['lastLiveAt'] },
  'run.status': {
    properties: { from: enumOf(RUN_STATUSES), to: enumOf(RUN_STATUSES), reason: string },
    required: ['from', 'to'],
  },
  'model.requested': {
    properties: {
      step: nonNegativeInteger,
      attempt: integer,
      digest: string,
      anatomy: tokenAnatomy,
      prefix: closed(
        { preservedItems: nonNegativeInteger, toolsChanged: boolean, causes: { type: 'array', items: enumOf(PREFIX_EVENTS) } },
        ['preservedItems', 'toolsChanged', 'causes'],
      ),
    },
    required: ['step', 'attempt', 'digest'],
  },
  'model.responded': {
    properties: {
      step: nonNegativeInteger,
      attempt: integer,
      response: closed(
        {
          id: string,
          status: enumOf(['completed', 'incomplete']),
          incompleteReason: string,
          output: { type: 'array' },
          usage: closed(
            {
              input_tokens: nonNegativeInteger,
              output_tokens: nonNegativeInteger,
              total_tokens: nonNegativeInteger,
              input_tokens_details: closed({ cached_tokens: nonNegativeInteger }, ['cached_tokens']),
              output_tokens_details: closed({ reasoning_tokens: nonNegativeInteger }, ['reasoning_tokens']),
            },
            ['input_tokens', 'output_tokens', 'total_tokens'],
          ),
          momonga: withOnePriceOutcome(closed({ cacheWriteInputTokens: nonNegativeInteger, cacheReadNotReported: { type: 'boolean', const: true }, cost: recordedModelCost, unpriced: unpricedOutcome, retryOf: nonNegativeInteger }, [])),
          timing: callTiming,
        },
        ['status', 'output', 'usage'],
      ),
      target: string,
    },
    required: ['step', 'attempt', 'response'],
  },
  'agent.message.delta': {
    properties: { step: nonNegativeInteger, attempt: integer, itemId: string, text: string },
    required: ['step', 'attempt', 'itemId', 'text'],
  },
  'agent.thought.delta': {
    properties: { step: nonNegativeInteger, attempt: integer, itemId: string, text: string },
    required: ['step', 'attempt', 'itemId', 'text'],
  },
  'model.stream.restarted': {
    properties: { step: nonNegativeInteger, attempt: integer, itemIds: { type: 'array', items: string } },
    required: ['step', 'attempt', 'itemIds'],
  },
  'tool.call': {
    properties: {
      callId: string,
      providerCallId: string,
      name: string,
      kind: enumOf(TOOL_KINDS),
      sideEffect: enumOf(SIDE_EFFECTS),
      title: string,
      rawInput: anything,
      locations: { type: 'array', items: location },
    },
    required: ['callId', 'providerCallId', 'name', 'kind', 'title'],
  },
  'tool.permission.requested': {
    properties: { approvalId: string, callId: string, options: { type: 'array', items: permissionOption }, subjectDigest: string, reason: string, suggestedRule: string, shown: approvalShown, hooksMayAnswer: boolean },
    required: ['approvalId', 'callId', 'options', 'subjectDigest', 'reason', 'shown'],
  },
  'tool.permission.hooks_ended': { properties: { approvalId: string }, required: ['approvalId'] },
  'tool.unclassified': { properties: { callId: string }, required: ['callId'] },
  'tool.permission.classified': {
    properties: {
      callId: string,
      subjectDigest: string,
      model: string,
      outcome: enumOf(['allow', 'ask']),
      verdict: enumOf(['safe', 'unsafe']),
      confidence: enumOf(['high', 'medium', 'low']),
      rationale: string,
      failure: string,
    },
    required: ['callId', 'subjectDigest', 'outcome'],
  },
  'tool.permission.classifying': { properties: { callId: string, subjectDigest: string }, required: ['callId', 'subjectDigest'] },
  'hook.started': { properties: { event: enumOf(HOOK_EVENTS), command: string, callId: string }, required: ['event', 'command'] },
  'hook.completed': {
    properties: {
      hookEvent: enumOf(HOOK_EVENTS),
      command: string,
      mode: enumOf(HOOK_RUN_MODES),
      outcome: enumOf(HOOK_OUTCOMES),
      exitCode: integer,
      callId: string,
      decision: enumOf([...HOOK_PRE_TOOL_DECISIONS, 'block']),
      message: string,
      systemMessage: string,
      updatedInput: { type: 'object' },
      stopReason: string,
      halted: boolean,
      durationMs: nonNegativeInteger,
    },
    required: ['hookEvent', 'command', 'outcome', 'durationMs'],
  },
  'tool.permission.resolved': {
    properties: { approvalId: string, optionId: string, rulePersisted: boolean, resolvedBy: enumOf(APPROVAL_RESOLVERS) },
    required: ['approvalId', 'optionId'],
  },
  'tool.permission.cancelled': {
    properties: { approvalId: string, reason: enumOf(['expired', 'withdrawn', 'superseded']) },
    required: ['approvalId', 'reason'],
  },
  'tool.unknown.requested': {
    properties: { approvalId: string, callIds: { type: 'array', items: string }, options: { type: 'array', items: permissionOption }, subjectDigest: string },
    required: ['approvalId', 'callIds', 'options', 'subjectDigest'],
  },
  'tool.unknown.resolved': {
    properties: { approvalId: string, optionId: string, resolvedBy: enumOf(APPROVAL_RESOLVERS) },
    required: ['approvalId', 'optionId'],
  },
  'tool.unknown.cancelled': {
    properties: { approvalId: string, reason: enumOf(['expired', 'withdrawn', 'superseded']) },
    required: ['approvalId', 'reason'],
  },
  'tool.elicitation.requested': {
    properties: { inputId: string, callId: string, server: string, requests: { type: 'array', items: elicitationRequest } },
    required: ['inputId', 'callId', 'server', 'requests'],
  },
  'tool.elicitation.resolved': {
    properties: { inputId: string, responses: { type: 'object', additionalProperties: elicitationAnswer } },
    required: ['inputId', 'responses'],
  },
  'tool.elicitation.cancelled': {
    properties: { inputId: string, reason: enumOf(['expired', 'withdrawn', 'superseded']) },
    required: ['inputId', 'reason'],
  },
  'mcp.authorization.required': { properties: { callId: string, server: string }, required: ['server'] },
  'tool.started': { properties: { callId: string, idemKey: string, basis: enumOf(APPROVAL_BASES) }, required: ['callId', 'idemKey'] },
  'tool.updated': { properties: { callId: string, content: { type: 'array' } }, required: ['callId', 'content'] },
  'agent.tool.call': {
    properties: { callId: string, kind: enumOf(TOOL_KINDS), status: enumOf([...AGENT_TOOL_OPEN_STATUSES, ...AGENT_TOOL_END_STATUSES]), rawInput: anything, ...agentToolShown },
    required: ['callId', 'title'],
  },
  'agent.tool.started': { properties: { callId: string, ...agentToolShown }, required: ['callId'] },
  'agent.tool.updated': { properties: { callId: string, status: enumOf(AGENT_TOOL_OPEN_STATUSES), ...agentToolShown }, required: ['callId'] },
  'agent.tool.completed': { properties: { callId: string, status: enumOf(AGENT_TOOL_END_STATUSES), output: string, ...agentToolShown }, required: ['callId', 'status', 'output'] },
  'tool.completed': {
    properties: {
      callId: string,
      status: enumOf(['completed', 'failed']),
      output: string,
      content: { type: 'array' },
      images: { type: 'array', items: imageSummary },
      truncated: boolean,
      handle: string,
      denial: closed({ source: enumOf(PERMISSION_DENIAL_SOURCES), reason: string }, ['source', 'reason']),
      files: toolFiles,
      mutated: { type: 'boolean', const: true },
      workspaceUnchanged: { type: 'boolean', const: true },
      command: string,
      windowShared: { type: 'boolean', const: true },
      filesComplete: boolean,
      observedTrees: closed({ from: string, to: string }, ['from', 'to']),
      outputIncomplete: constant('residue'),
      memories: { type: 'array', items: string },
      exitCode: integer,
      formatted: closed({ formatter: string, version: integer }, ['formatter', 'version']),
      ...appliedDiffFields,
      effect: operationEffect,
      held: heldLink,
    },
    required: ['callId', 'status', 'output'],
  },
  'verification.started': {
    properties: { round: nonNegativeInteger, conditionId: string, command: string, mutationSeq: nonNegativeInteger, attempt: integer },
    required: ['round', 'conditionId', 'command', 'mutationSeq', 'attempt'],
  },
  'verification.completed': {
    properties: {
      round: nonNegativeInteger,
      conditionId: string,
      command: string,
      outcome: enumOf(VERIFICATION_OUTCOMES),
      exitCode: integer,
      durationMs: nonNegativeInteger,
      output: string,
      truncated: boolean,
      handle: string,
      mutationSeq: nonNegativeInteger,
      screenshotSha256: string,
    },
    required: ['round', 'conditionId', 'command', 'outcome', 'durationMs', 'output', 'mutationSeq'],
  },
  'tool.loaded': { properties: { names: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } } }, required: ['names'] },
  'tool.offered': { properties: { names: { type: 'array', items: { type: 'string', minLength: 1 } } }, required: ['names'] },
  'loop.warned': { properties: { signature: string }, required: ['signature'] },
  'budget.exhausted': {
    properties: { dimension: enumOf(BUDGET_DIMENSIONS), cause: enumOf(BUDGET_CAUSES), spent: nonNegativeInteger, limit: nonNegativeInteger, admitsAt: nonNegativeInteger },
    required: ['dimension', 'cause', 'spent', 'limit'],
  },
  'tool.held': {
    properties: { callId: string, approvalId: string, reason: string, footprint: closed({ reads: { type: 'array', items: string }, writes: { type: 'array', items: string } }, ['reads', 'writes']) },
    required: ['callId', 'approvalId', 'reason', 'footprint'],
  },
  'tool.held.resolved': {
    properties: { callId: string, approvalId: string, outcome: enumOf(HELD_OUTCOMES), status: enumOf(['completed', 'failed']), output: string },
    required: ['callId', 'approvalId', 'outcome', 'status', 'output'],
  },
  'run.quiescent': { properties: { held: { type: 'array', items: heldCallView }, onQuiescent: enumOf(QUIESCENT_BEHAVIOURS) }, required: ['held'] },
  'model.rejected': {
    properties: { step: nonNegativeInteger, attempt: nonNegativeInteger, reason: enumOf(MODEL_REJECTION_REASONS), counter: string, meterCounter: string, target: string },
    required: ['step', 'attempt', 'reason'],
  },
  'meter.observed': {
    properties: {
      target: string,
      counter: string,
      fallback: boolean,
      inputDigest: string,
      itemCount: nonNegativeInteger,
      counted: nonNegativeInteger,
      reported: nonNegativeInteger,
      kept: nonNegativeInteger,
      known: nonNegativeInteger,
      uncounted: nonNegativeInteger,
      miss: nonNegativeInteger,
      contextWindow: nonNegativeInteger,
      tokenErrorRatio: { type: 'number', minimum: 0 },
      tokenCounting: enumOf(['exact', 'calibrated', 'estimated']),
    },
    required: ['target', 'counter', 'fallback', 'inputDigest', 'itemCount', 'counted', 'reported', 'kept', 'known', 'uncounted', 'miss', 'contextWindow', 'tokenCounting'],
  },
  'tool.reconciled': {
    properties: { callId: string, outcome: enumOf(['already_applied', 'not_applied', 'unknown']), output: string, interrupted: enumOf(['timeout', 'cancelled']), files: toolFiles, command: string, effect: operationEffect, held: heldLink, ...appliedDiffFields },
    required: ['callId', 'outcome', 'output'],
  },
  'tool.waiting': {
    properties: { callId: string, awaits: toolAwait, wakeAt: integer },
    required: ['callId', 'awaits'],
  },
  'job.finished': {
    properties: { jobId: string, status: enumOf(JOB_STATUSES.filter((status) => status !== 'running')), exitCode: integer, signal: string },
    required: ['jobId', 'status'],
  },
  'plan.updated': {
    properties: {
      entries: {
        type: 'array',
        items: closed(
          {
            content: string,
            priority: enumOf(['high', 'medium', 'low']),
            status: enumOf(['pending', 'in_progress', 'completed']),
          },
          ['content', 'priority', 'status'],
        ),
      },
    },
    required: ['entries'],
  },
  'mode.changed': { properties: { mode: storedPermissionMode }, required: ['mode'] },
  'model.changed': { properties: { model: { type: 'string', minLength: 1 }, previousModel: { type: 'string', minLength: 1 } }, required: ['model', 'previousModel'] },
  'inbox.changed': { properties: { pending: { type: 'array', items: inboxChangeRow, maxItems: INBOX_MAX_PENDING } }, required: ['pending'] },
  user_shell: { properties: { command: string, exitCode: nullable(integer), output: string, include: boolean }, required: ['command', 'exitCode', 'output', 'include'] },
  'memory.judged': { properties: { memoryId: string }, required: ['memoryId'] },
  'warnings.state': { properties: { messages: { type: 'array', items: string } }, required: ['messages'] },
  'agent.state': {
    properties: {
      fact: enumOf(AGENT_STATE_FACTS),
      commands: { type: 'array', items: closed({ name: string, description: string, input: closed({ hint: string }, ['hint']) }, ['name', 'description']) },
      mode: string,
      configOptions: { type: 'array', items: { type: 'object' } },
      used: nonNegativeInteger,
      size: nonNegativeInteger,
    },
    required: ['fact'],
  },
  'agent.session': { properties: { profile: string, agentSessionId: string, throughRunId: string }, required: ['profile', 'agentSessionId', 'throughRunId'] },
  'peer.message.held': {
    properties: { messageId: string, fromSessionId: string, fromName: nullable(string), fromCwd: string, preview: string, reason: string },
    required: ['messageId', 'fromSessionId', 'fromName', 'fromCwd', 'preview', 'reason'],
  },
  'peer.message.resolved': {
    properties: { messageId: string, decision: enumOf(PEER_MESSAGE_DECISIONS) },
    required: ['messageId', 'decision'],
  },
  'session.updated': {
    properties: { name: nullable(string), inbound: nullable(storedEnumOf(SESSION_INBOUND_POLICIES)) },
    required: [],
  },
  'usage.updated': {
    properties: { inputTokens: nonNegativeInteger, outputTokens: nonNegativeInteger, totalTokens: nonNegativeInteger },
    required: ['inputTokens', 'outputTokens', 'totalTokens'],
  },
  'usage.charged': {
    properties: {
      purpose: enumOf(USAGE_CHARGE_PURPOSES),
      inputTokens: nonNegativeInteger,
      outputTokens: nonNegativeInteger,
      totalTokens: nonNegativeInteger,
      responseId: string,
      cachedInputTokens: nonNegativeInteger,
      cacheWriteInputTokens: nonNegativeInteger,
      cost: recordedModelCost,
      unpriced: unpricedOutcome,
      timing: callTiming,
      target: string,
    },
    required: ['purpose', 'inputTokens', 'outputTokens', 'totalTokens'],
    exclusive: ['cost', 'unpriced'],
  },
  'context.compacted': {
    properties: {
      summary: string,
      replacedThroughSeq: nonNegativeInteger,
      source: enumOf(SUMMARY_SOURCES),
      fidelity: summaryFidelity,
      guidelineVersion: nonNegativeInteger,
      tokensBefore: nonNegativeInteger,
      tokensAfter: nonNegativeInteger,
      tokensAfterEstimated: { type: 'boolean', const: true },
    },
    required: ['summary', 'replacedThroughSeq'],
  },
  'context.inherited_compacted': {
    properties: {
      fromRunId: string,
      summary: string,
      replacedThroughSeq: nonNegativeInteger,
      tokensBefore: nonNegativeInteger,
      tokensAfter: nonNegativeInteger,
      tokensAfterEstimated: { type: 'boolean', const: true },
    },
    required: ['fromRunId', 'summary', 'replacedThroughSeq'],
  },
  'context.governing_loaded': {
    properties: {
      active: { type: 'array', items: closed({ id: string, textSha256: string }, ['id', 'textSha256']) },
      conflicts: { type: 'array', items: closed({ target: string, ids: { type: 'array', items: string } }, ['target', 'ids']) },
    },
    required: ['active', 'conflicts'],
  },
  'context.memories_loaded': {
    properties: {
      memories: {
        type: 'array',
        items: closed({ id: string, status: enumOf(MEMORY_STATUSES), files: { type: 'array', items: string }, commit: string }, ['id', 'status']),
      },
    },
    required: ['memories'],
  },
  'context.contribution': {
    properties: {
      items: { type: 'array', items: closed({ kind: enumOf(CONTRIBUTION_KINDS), id: string, contributed: boolean }, ['kind', 'id', 'contributed']) },
    },
    required: ['items'],
  },
  'context.compacting': { properties: { step: nonNegativeInteger, attempt: integer }, required: ['attempt'] },
  'context.compaction_rejected': { properties: { attempt: integer }, required: [] },
  'context.inherited': {
    properties: {
      fromRunId: string,
      fromLastSeq: nonNegativeInteger,
      itemCount: nonNegativeInteger,
      nextItemSeq: nonNegativeInteger,
      summaryThroughSeq: nonNegativeInteger,
      closures: {
        type: 'array',
        items: closed({ callId: string, effect: enumOf(['not_executed', 'unknown']), announced: boolean }, ['callId', 'effect', 'announced']),
      },
      partialMessage: boolean,
      markers: {
        type: 'array',
        items: closed({ kind: enumOf(['interrupted', 'unprocessed', 'dropped', 'mode_changed']) }, ['kind']),
      },
      digest: string,
    },
    required: ['fromRunId', 'fromLastSeq', 'itemCount', 'nextItemSeq', 'closures', 'partialMessage', 'markers', 'digest'],
  },
  'context.truncated': {
    properties: { callId: string, handle: string, kind: enumOf(['omitted', 'truncated', 'reference']), keptChars: nonNegativeInteger, tokens: nonNegativeInteger },
    required: ['callId', 'handle', 'kind'],
  },
  'instructions.loaded': { properties: { path: string }, required: ['path'] },
  'skill.activated': { properties: { name: string }, required: ['name'] },
  'approval.rule.persisted': {
    properties: { approvalId: string, effect: enumOf(['allow', 'deny']), rule: string },
    required: ['approvalId', 'effect', 'rule'],
  },
  'user.compact': { properties: { instructions: string }, required: [] },
  notice: {
    properties: {
      level: enumOf(['info', 'warning', 'error']),
      message: string,
      code: string,
      toolKey: string,
      key: string,
      reduction: closed({ turn: nonNegativeInteger, from: nonNegativeInteger, to: nonNegativeInteger }, ['turn', 'from', 'to']),
      fallback: closed({ target: string, causes: { type: 'array', items: fallbackCauseSchema } }, ['target', 'causes']),
    },
    required: ['level', 'message'],
  },
};

type SessionEventForm<Type extends SessionEventPayload['type']> = Type extends RunEventPayload['type'] ? 'run-or-session' : 'session';

const SESSION_EVENT_FORMS: { [Type in SessionEventPayload['type']]: SessionEventForm<Type> } = {
  'mode.changed': 'session',
  'model.changed': 'session',
  'inbox.changed': 'session',
  user_shell: 'session',
  'memory.judged': 'session',
  'peer.message.held': 'session',
  'peer.message.resolved': 'session',
  'session.updated': 'session',
  'hook.completed': 'run-or-session',
  'warnings.state': 'session',
  'agent.state': 'session',
  'agent.session': 'session',
  notice: 'run-or-session',
};

const isSessionEventType = (type: string): type is SessionEventPayload['type'] => Object.hasOwn(SESSION_EVENT_FORMS, type);

const publicEventVariant = (type: keyof typeof PAYLOAD_SCHEMAS): JsonSchema => {
  const schema: PayloadSchema<typeof type> = PAYLOAD_SCHEMAS[type];
  const { properties, required } = schema;
  const exclusive = schema.exclusive === undefined ? {} : atMostOneOf(schema.exclusive);
  const sessionForm: JsonSchema = {
    ...closed({ id: integer, sessionId: string, createdAt: integer, type: constant(type), ...properties }, ['id', 'sessionId', 'createdAt', 'type', ...required]),
    ...exclusive,
  };
  const runForm: JsonSchema = {
    ...closed(
      { id: integer, runId: string, sessionId: string, seq: integer, step: nonNegativeInteger, createdAt: integer, type: constant(type), ...properties },
      ['id', 'runId', 'sessionId', 'seq', 'createdAt', 'type', ...required],
    ),
    ...exclusive,
  };
  if (!isSessionEventType(type)) return runForm;
  return SESSION_EVENT_FORMS[type] === 'session' ? sessionForm : { oneOf: [runForm, sessionForm] };
};

export const EVENT_TYPES = Object.keys(PAYLOAD_SCHEMAS) as (keyof typeof PAYLOAD_SCHEMAS)[];

const publicOpaqueVariant = (): JsonSchema =>
  closed(
    {
      opaque: { const: true },
      id: integer,
      runId: string,
      sessionId: string,
      seq: integer,
      step: nonNegativeInteger,
      createdAt: integer,
      type: { type: 'string', not: { enum: EVENT_TYPES } },
      payload: { type: 'object' },
    },
    ['opaque', 'id', 'sessionId', 'createdAt', 'type', 'payload'],
  );

const trustView = closed(
  { path: string, decision: { anyOf: [storedEnumOf(['trusted', 'untrusted']), { type: 'null' }] }, inheritedFrom: string },
  ['path', 'decision'],
);

const trustItemChange: JsonSchema = { anyOf: [closed({ kind: constant('new') }, ['kind']), closed({ kind: constant('changed'), diff: closed(appliedDiffFields, []) }, ['kind', 'diff']), closed({ kind: constant('not-recorded') }, ['kind'])] };
const trustItemsView = closed(
  {
    items: {
      type: 'array',
      items: {
        anyOf: [
          closed({ kind: constant('hook'), event: string, group: anything, digest: string, source: string, change: trustItemChange }, ['kind', 'event', 'group', 'digest', 'source', 'change']),
          closed({ kind: constant('mandate'), document: anything, digest: string, source: string, change: trustItemChange }, ['kind', 'document', 'digest', 'source', 'change']),
          closed({ kind: constant('mcp'), name: string, config: anything, digest: string, source: string, change: trustItemChange }, ['kind', 'name', 'config', 'digest', 'source', 'change']),
          closed({ kind: constant('agent'), name: string, text: string, digest: string, source: string, change: trustItemChange }, ['kind', 'name', 'text', 'digest', 'source', 'change']),
        ],
      },
    },
    refused: { type: 'array', items: string },
  },
  ['items', 'refused'],
);

const costTotalsProperties: Record<string, JsonSchema> = {
  calls: nonNegativeInteger,
  retries: nonNegativeInteger,
  localCalls: nonNegativeInteger,
  unpricedCalls: nonNegativeInteger,
  unknownBillingCalls: nonNegativeInteger,
  cacheReadNotReportedCalls: nonNegativeInteger,
  cacheReadUnpricedCalls: nonNegativeInteger,
  planCalls: nonNegativeInteger,
  planInputTokens: nonNegativeInteger,
  planOutputTokens: nonNegativeInteger,
  inputTokens: nonNegativeInteger,
  outputTokens: nonNegativeInteger,
  cachedInputTokens: nullable(nonNegativeInteger),
  amount: nullable({ type: 'number', minimum: 0 }),
  currency: constant('USD'),
  priceVersions: { type: 'array', items: string },
  unpriced: unpricedCounts,
  priceNotRecordedCalls: nonNegativeInteger,
  legacyPrecisionCalls: nonNegativeInteger,
};
const roleCostRequired = Object.keys(costTotalsProperties);
const costTotalsRequired = [...roleCostRequired, 'roles'];

const runTracePrefix = closed(
  { preservedItems: nonNegativeInteger, toolsChanged: boolean, causes: { type: 'array', items: enumOf(PREFIX_EVENTS) } },
  ['preservedItems', 'toolsChanged', 'causes'],
);

const costFallbackProperties: Record<string, JsonSchema> = {
  fallbackCalls: nonNegativeInteger,
  fallbacks: {
    type: 'array',
    items: closed(
      { answeredBy: string, calls: nonNegativeInteger, failed: { type: 'array', items: fallbackCauseSchema } },
      ['answeredBy', 'calls', 'failed'],
    ),
  },
};

const roleCostSchemaProperties: Record<string, JsonSchema> = { ...costTotalsProperties, ...costFallbackProperties };

const costTotalsSchemaProperties: Record<string, JsonSchema> = {
  ...roleCostSchemaProperties,
  roles: { type: 'object', additionalProperties: closed(roleCostSchemaProperties, roleCostRequired) },
};

const contextChargeView = closed(
  {
    id: integer,
    purpose: storedEnumOf(CHARGE_VIEW_PURPOSES),
    runId: nullable(string),
    project: string,
    model: string,
    inputTokens: nonNegativeInteger,
    outputTokens: nonNegativeInteger,
    totalTokens: nonNegativeInteger,
    createdAt: integer,
    detail: billedDetail,
  },
  ['id', 'purpose', 'runId', 'project', 'model', 'inputTokens', 'outputTokens', 'totalTokens', 'createdAt'],
);

const guidelineView = closed(
  {
    version: { type: 'integer', minimum: 1 },
    text: string,
    parent: nullable({ type: 'integer', minimum: 1 }),
    createdAt: integer,
    adoptedAt: integer,
    report: { type: 'object' },
  },
  ['version', 'text', 'parent', 'createdAt', 'adoptedAt', 'report'],
);

const costReportView = closed(
  {
    runs: { type: 'array', items: closed({ runId: string, sessionId: string, ...costTotalsSchemaProperties }, ['runId', 'sessionId', ...costTotalsRequired]) },
    sessions: {
      type: 'array',
      items: closed({ sessionId: string, runIds: { type: 'array', items: string }, ...costTotalsSchemaProperties }, ['sessionId', 'runIds', ...costTotalsRequired]),
    },
    total: closed(costTotalsSchemaProperties, costTotalsRequired),
    contextCharges: closed({ charges: { type: 'array', items: contextChargeView }, totalTokens: nonNegativeInteger }, ['charges', 'totalTokens']),
  },
  ['runs', 'sessions', 'total', 'contextCharges'],
);

const numberMap: JsonSchema = { type: 'object', additionalProperties: { type: 'number' } };

const timingSummary = nullable(
  closed({ median: { type: 'number' }, p95: { type: 'number' }, n: nonNegativeInteger }, ['median', 'p95', 'n']),
);

const causeCounts = closed(
  Object.fromEntries(CACHE_MISS_CAUSES.map((cause) => [cause, nonNegativeInteger])),
  [],
);

const costBreakdownView = closed(
  {
    calls: nonNegativeInteger,
    layers: closed(
      { estimated: { type: 'boolean', const: true }, shares: numberMap, tokens: numberMap, callsWithoutAnatomy: nonNegativeInteger },
      ['estimated', 'shares', 'tokens', 'callsWithoutAnatomy'],
    ),
    billed: closed(
      {
        inputTokens: nonNegativeInteger,
        reportedInputTokens: nullable(nonNegativeInteger),
        uncachedInputTokens: nullable(nonNegativeInteger),
        cacheReadTokens: nullable(nonNegativeInteger),
        cacheWriteTokens: nullable(nonNegativeInteger),
        outputTokens: nonNegativeInteger,
        reasoningTokens: nonNegativeInteger,
      },
      ['inputTokens', 'reportedInputTokens', 'uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens', 'reasoningTokens'],
    ),
    cacheHitRatio: nullable({ type: 'number' }),
    cacheBreaks: causeCounts,
    cacheMissCauses: causeCounts,
    timeToFirstToken: timingSummary,
    duration: timingSummary,
    roles: {
      type: 'object',
      additionalProperties: closed(
        { calls: nonNegativeInteger, timeToFirstToken: timingSummary, duration: timingSummary, totalDurationMs: nullable(nonNegativeInteger), timingNotRecorded: nonNegativeInteger },
        ['calls', 'timeToFirstToken', 'duration', 'totalDurationMs', 'timingNotRecorded'],
      ),
    },
    cost: closed(
      { amount: nullable({ type: 'number' }), currency: constant('USD'), unpricedCalls: nonNegativeInteger, unpriced: unpricedCounts, priceNotRecordedCalls: nonNegativeInteger, legacyPrecisionCalls: nonNegativeInteger, priceVersions: { type: 'array', items: string } },
      ['amount', 'currency', 'unpricedCalls', 'unpriced', 'priceNotRecordedCalls', 'legacyPrecisionCalls', 'priceVersions'],
    ),
    plan: closed({ calls: nonNegativeInteger, inputTokens: nonNegativeInteger, outputTokens: nonNegativeInteger }, ['calls', 'inputTokens', 'outputTokens']),
    unpriced: {
      type: 'array',
      items: closed({ runId: string, provider: string, model: string, step: nonNegativeInteger, code: enumOf(UNPRICED_CODES), reason: string }, ['runId', 'provider', 'model', 'code', 'reason']),
    },
    inconsistentUsage: {
      type: 'array',
      items: closed({ runId: string, provider: string, model: string, step: nonNegativeInteger, reason: string }, ['runId', 'provider', 'model', 'reason']),
    },
    cacheReadNotReported: nonNegativeInteger,
    callsWithoutResponseId: nonNegativeInteger,
    unjoined: { type: 'array', items: closed({ runId: string, step: nonNegativeInteger, reason: string }, ['runId', 'reason']) },
  },
  ['calls', 'layers', 'billed', 'cacheHitRatio', 'cacheBreaks', 'cacheMissCauses', 'timeToFirstToken', 'duration', 'roles', 'cost', 'plan', 'unpriced', 'inconsistentUsage', 'cacheReadNotReported', 'callsWithoutResponseId', 'unjoined'],
);

const memoryScope = enumOf(MEMORY_SCOPES);

const unknownKind = closed({ kind: constant(UNKNOWN_VALUE) }, ['kind']);

const memorySource: JsonSchema = {
  oneOf: [
    closed(
      { kind: constant('tool'), sessionId: string, runId: string, step: nonNegativeInteger, callId: string, seq: nonNegativeInteger },
      ['kind', 'sessionId', 'runId', 'step', 'callId', 'seq'],
    ),
    closed({ kind: constant('reflection'), sessionId: string, runId: string, ordinal: nonNegativeInteger }, ['kind', 'sessionId', 'runId', 'ordinal']),
    closed({ kind: constant('command'), at: integer }, ['kind', 'at']),
    unknownKind,
  ],
};

const memoryEvidence: JsonSchema = {
  oneOf: [
    closed({ kind: constant('file'), project: string, path: string, sha256: string }, ['kind', 'project', 'path', 'sha256']),
    closed({ kind: constant('commit'), sha: string }, ['kind', 'sha']),
    closed(
      {
        kind: constant('check'),
        runId: string,
        conditionId: string,
        seq: nonNegativeInteger,
        command: string,
        exitCode: integer,
        ledgerSeq: nonNegativeInteger,
        ledgerMac: string,
      },
      ['kind', 'runId', 'conditionId', 'seq', 'command', 'exitCode'],
    ),
    closed(
      {
        kind: constant('check'),
        runId: string,
        modelCallId: string,
        seq: nonNegativeInteger,
        command: string,
        exitCode: integer,
      },
      ['kind', 'runId', 'modelCallId', 'seq', 'command', 'exitCode'],
    ),
    unknownKind,
  ],
};

const governingEnforcement = closed({ behavior: enumOf(GOVERNING_ENFORCEMENT_BEHAVIORS), rule: { type: 'string', minLength: 1 } }, ['behavior', 'rule']);

const governingScopes = [
  closed({ level: constant('user') }, ['level']),
  closed({ level: constant('project'), project: { type: 'string', minLength: 1 }, paths: { type: 'array', items: { type: 'string', minLength: 1 } } }, ['level', 'project', 'paths']),
];

const governingScope: JsonSchema = { oneOf: governingScopes };

const storedGoverningScope: JsonSchema = { oneOf: [...governingScopes, closed({ level: constant(UNKNOWN_VALUE) }, ['level'])] };

const storedGoverningEnforcement = closed({ behavior: storedEnumOf(GOVERNING_ENFORCEMENT_BEHAVIORS), rule: { type: 'string', minLength: 1 } }, ['behavior', 'rule']);

const governingFactView = closed(
  {
    id: string,
    kind: storedEnumOf(GOVERNING_KINDS),
    target: string,
    text: string,
    scope: storedGoverningScope,
    validFrom: integer,
    validUntil: nullable(integer),
    retiredAt: nullable(integer),
    supersedes: { type: 'array', items: string },
    enforcement: nullable(storedGoverningEnforcement),
    source: {
      oneOf: [
        closed({ kind: constant('command'), at: integer }, ['kind', 'at']),
        closed({ kind: constant('proposal'), sessionId: string, runId: string, seq: nonNegativeInteger, callId: string }, ['kind', 'sessionId', 'runId', 'seq', 'callId']),
        unknownKind,
      ],
    },
  },
  ['id', 'kind', 'target', 'text', 'scope', 'validFrom', 'validUntil', 'retiredAt', 'supersedes', 'enforcement', 'source'],
);

const ruleSize = closed(
  { target: string, contextWindow: nonNegativeInteger, tokens: nonNegativeInteger, percent: { type: 'number', minimum: 0 } },
  ['target', 'contextWindow', 'tokens', 'percent'],
);

const memoryValidity = closed(
  {
    intervals: {
      type: 'array',
      items: closed(
        { status: storedEnumOf(MEMORY_STATUSES), from: integer, to: nullable(integer), closedBy: nullable(enumOf(VALIDITY_CLOSERS)) },
        ['status', 'from', 'to', 'closedBy'],
      ),
    },
    changes: {
      type: 'array',
      items: closed(
        { from: storedEnumOf(MEMORY_STATUSES), to: storedEnumOf(MEMORY_STATUSES), changedBetween: { type: 'array', items: integer, minItems: 2, maxItems: 2 } },
        ['from', 'to', 'changedBetween'],
      ),
    },
  },
  ['intervals', 'changes'],
);

const memoryView = closed(
  {
    id: string,
    scope: storedEnumOf(MEMORY_SCOPES),
    origin: storedEnumOf(MEMORY_ORIGINS),
    project: nullable(string),
    text: string,
    source: memorySource,
    createdAt: integer,
    keptAt: integer,
    kind: storedEnumOf(MEMORY_KINDS),
    state: storedEnumOf(MEMORY_STATES),
    duplicateOf: nullable(string),
    supersedes: { type: 'array', items: string },
    supersededBy: { type: 'array', items: string },
    retiredAt: nullable(integer),
    evidence: { type: 'array', items: memoryEvidence },
    status: enumOf(MEMORY_STATUSES),
    contributedAt: nullable(integer),
    keptByClassifier: nullable(string),
    observedStatus: nullable(storedEnumOf(MEMORY_STATUSES)),
    validity: memoryValidity,
    authority: storedEnumOf(MEMORY_AUTHORITIES),
    seal: storedEnumOf(PROVENANCE_SEALS),
    sealKeyId: nullable(string),
    sealMac: nullable(string),
    sealPrevMac: nullable(string),
    taintReason: nullable(string),
    corroboratedByRunId: nullable(string),
    sealStatus: enumOf(MEMORY_SEAL_STATUSES),
  },
  [
    'id',
    'scope',
    'origin',
    'project',
    'text',
    'source',
    'createdAt',
    'keptAt',
    'kind',
    'state',
    'duplicateOf',
    'supersedes',
    'supersededBy',
    'retiredAt',
    'evidence',
    'status',
    'contributedAt',
    'keptByClassifier',
  ],
);

const memoryJudgementView = closed(
  {
    memoryId: string,
    outcome: storedEnumOf(MEMORY_JUDGEMENT_OUTCOMES),
    classifier: string,
    verdict: storedEnumOf(CLASSIFIER_VERDICTS),
    confidence: storedEnumOf(CLASSIFIER_CONFIDENCES),
    failure: string,
    judgedAt: integer,
    owed: boolean,
    closed: boolean,
  },
  ['memoryId', 'outcome', 'judgedAt', 'owed', 'closed'],
);

const reflectionJobView = closed(
  {
    runId: string,
    state: storedEnumOf(REFLECTION_JOB_STATES),
    attempts: nonNegativeInteger,
    reason: nullable(string),
    dropped: {
      type: 'array',
      items: closed(
        { ordinal: nonNegativeInteger, text: nullable(string), cause: enumOf(REFLECTION_DROP_CAUSES), reason: string },
        ['ordinal', 'text', 'cause', 'reason'],
      ),
    },
    updatedAt: integer,
  },
  ['runId', 'state', 'attempts', 'reason', 'dropped', 'updatedAt'],
);

export type SkillScope = (typeof SKILL_SCOPES)[number];

export type SkillView = { name: string; description: string; scope: SkillScope; location: string };

export type SkillsResponse = { skills: SkillView[]; warnings: string[] };

export type AgentFileScope = (typeof AGENT_FILE_SCOPES)[number];

export type AgentScope = AgentFileScope | typeof BUILT_IN_AGENT_SCOPE;

export type AgentView = { name: string; description: string; scope: typeof BUILT_IN_AGENT_SCOPE } | { name: string; description: string; scope: AgentFileScope; location: string };

export type AgentsResponse = { agents: AgentView[]; warnings: string[] };

export type RunTraceSpan = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: 'INTERNAL' | 'SERVER' | 'CLIENT' | 'PRODUCER' | 'CONSUMER';
  startMs: number;
  endMs: number;
  status: 'UNSET' | 'OK' | 'ERROR';
  attributes: Record<string, unknown>;
};

export type RunTraceSummary = {
  steps: number;
  chatCalls: number;
  sideCalls: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | null;
  cacheReadNotReportedCalls: number;
  errorCount: number;
  durationMs: number;
  chatResults: { step: number; attempt: number; finishReasons: string[] }[];
};

export type RunTracePrefix = { preservedItems: number; toolsChanged: boolean; causes: PrefixEvent[] };

export type RunTraceCall = { step: number; attempt: number; anatomy?: TokenAnatomy; prefix?: RunTracePrefix };

export type RunTraceEvent = { step: number; type: 'tool.loaded'; names: string[] } | { step: number; type: 'loop.warned'; signature: string };

export type RunTraceView = { runId: string; summary: RunTraceSummary; spans: RunTraceSpan[]; calls?: RunTraceCall[]; events?: RunTraceEvent[] };

export const MCP_AUTH_STATES = ['not_applicable', 'static_header', 'headers_helper', 'not_required', 'authorized', 'required', 'refused', 'unreachable'] as const;

export const MCP_AUTHORIZATION_STATUSES = ['awaiting_user', 'completed', 'failed'] as const;

export type McpAuthState = (typeof MCP_AUTH_STATES)[number];

export type McpAuthorizationView = {
  server: string;
  status: (typeof MCP_AUTHORIZATION_STATUSES)[number];
  startedAt: number;
  expiresAt: number;
  url?: string;
  failure?: { code: string; message: string };
};

export type McpServerView = {
  name: string;
  scope: 'user' | 'project' | 'session';
  transport: 'stdio' | 'http';
  url?: string;
  auth: McpAuthState;
  detail?: string;
  authorization?: McpAuthorizationView;
  approval?: { digest: string; changed: boolean };
  stderrTail?: string;
  exit?: { code: number | null; signal: string | null };
  source?: string;
};

export type LspServerState = 'running' | 'detected' | 'missing' | 'disabled';

export type LspServerSource = 'user' | 'builtin';

export type LspServerStatusView = {
  readonly id: string;
  readonly state: LspServerState;
  readonly source: LspServerSource;
  readonly command: string;
  readonly extensions: readonly string[];
  readonly pid?: number;
  readonly workspaceRoot?: string;
  readonly detail?: string;
};

export type LspStatusView = {
  readonly enabled: boolean;
  readonly diagnosticsOnEdit: boolean;
  readonly trusted: boolean;
  readonly servers: readonly LspServerStatusView[];
};

export type JobView = {
  id: string;
  sessionId: string;
  runId: string;
  callId: string;
  command: string;
  status: (typeof JOB_STATUSES)[number];
  exitCode?: number;
  signal?: string;
  startedAt: number;
  endedAt?: number;
  outputIncomplete?: true;
};

export type JobsResponse = { jobs: JobView[] };

export const UNDO_SCOPES = ['messages', 'files', 'both'] as const;
export type UndoScope = (typeof UNDO_SCOPES)[number];
export const UNDO_FILE_ACTIONS = ['restored', 'removed', 'skipped'] as const;
export type UndoFileAction = (typeof UNDO_FILE_ACTIONS)[number];
export type UndoRevertedFile = { path: string; action: UndoFileAction; reason?: string };
export type SessionUndoRequest = { turns?: number; scope?: UndoScope; dryRun?: boolean; redo?: boolean };
export type SessionUndoResponse = {
  dryRun: boolean;
  scope: UndoScope;
  turns: number;
  targetRunIds: string[];
  preservedRunsCount: number;
  revertedFiles: UndoRevertedFile[];
  newSessionId: string | null;
  summary: string;
};

export type SessionForkRequest = {
  fromRunId?: string;
  keepTurns?: number;
  summarizeDropped?: boolean;
  restoreFiles?: boolean;
  name?: string;
  dryRun?: boolean;
};
export type SessionForkResponse = {
  dryRun: boolean;
  sourceSessionId: string;
  forkedSessionId: string | null;
  keptRunsCount: number;
  droppedRunsCount: number;
  branchSummary: string | null;
  revertedFiles?: UndoRevertedFile[];
  summary: string;
};

export const WORKTREE_ACTIONS = ['list', 'create', 'remove', 'prune', 'compare', 'apply', 'run'] as const;
export type WorktreeAction = (typeof WORKTREE_ACTIONS)[number];
export type WorktreePullRequestView = { number: number; state: string; title: string; url: string; checks?: string };
export type WorktreeEntryView = {
  path: string;
  branch: string | null;
  head: string;
  bare: boolean;
  detached: boolean;
  dirty: boolean;
  managed: boolean;
  activeSessionIds: string[];
  pr?: WorktreePullRequestView | null;
  changedFilesCount?: number;
  addedLines?: number;
  removedLines?: number;
  referencingCallersCount?: number;
  proofPassed?: boolean | null;
  proofSummary?: string | null;
  diffPreview?: string;
  activeRunStatus?: string | null;
};
export type WorktreeActionRequest = {
  action: WorktreeAction;
  name?: string;
  baseRef?: string;
  path?: string;
  prompt?: string;
  force?: boolean;
  dryRun?: boolean;
  includePullRequests?: boolean;
};
export type WorktreeActionResponse = {
  action: WorktreeAction;
  root: string;
  dryRun?: boolean;
  createdPath?: string;
  removedPath?: string;
  appliedBranch?: string;
  laneSessionId?: string;
  laneRunId?: string;
  conflictedFiles?: string[];
  prunedCount?: number;
  worktrees: WorktreeEntryView[];
  summary: string;
};

export type McpServerQuotaView = {
  name: string;
  poolSessionKey: string;
  transport: 'stdio' | 'http';
  connected: boolean;
  pid: number | null;
  rssMb: number | null;
  maxMemoryMb: number;
  overMemoryBound: boolean;
  idleMs: number | null;
  idleReapMs: number;
  idleEligible: boolean;
  lastActivityAt: number | null;
};
export type McpQuotaStatusResponse = {
  maxMemoryMb: number;
  idleReapMs: number;
  totalRssMb: number;
  servers: McpServerQuotaView[];
};
export const MCP_REAP_REASONS = ['manual', 'idle', 'memory', 'all'] as const;
export type McpReapReason = (typeof MCP_REAP_REASONS)[number];
export type McpReapRequest = { server?: string; reason?: McpReapReason };
export type McpReapResponse = {
  reaped: { name: string; poolSessionKey: string; reason: string; rssMb: number | null }[];
  remainingConnected: number;
  summary: string;
};

export const SOVEREIGN_PROOF_STATUSES = ['proved', 'refuted', 'unknown'] as const;
export type SovereignProofStatus = (typeof SOVEREIGN_PROOF_STATUSES)[number];
export type SovereignProofReceipt = {
  status: SovereignProofStatus;
  solver: string;
  payloadSha256: string;
  checkedConfidentialCount: number;
  redactedLiteralsCount: number;
  alphaRenamedSymbolsCount: number;
  anonymizedModulesCount: number;
  rawBytes: number;
  declassifiedBytes: number;
  tokenReductionRatio: number;
  leakedWitness?: string;
};

export const isSovereignProofReceipt = (value: unknown): value is SovereignProofReceipt => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['status'] === 'string' &&
    (SOVEREIGN_PROOF_STATUSES as readonly string[]).includes(candidate['status']) &&
    typeof candidate['solver'] === 'string' &&
    typeof candidate['payloadSha256'] === 'string' &&
    typeof candidate['checkedConfidentialCount'] === 'number' &&
    typeof candidate['redactedLiteralsCount'] === 'number' &&
    typeof candidate['alphaRenamedSymbolsCount'] === 'number' &&
    typeof candidate['anonymizedModulesCount'] === 'number' &&
    typeof candidate['rawBytes'] === 'number' &&
    typeof candidate['declassifiedBytes'] === 'number' &&
    typeof candidate['tokenReductionRatio'] === 'number' &&
    (candidate['leakedWitness'] === undefined || typeof candidate['leakedWitness'] === 'string')
  );
};

export type AdvisorConsultRequest = {
  question?: string;
  context?: string;
  runId?: string;
  focusFiles?: string[];
  fromStall?: boolean;
  sovereign?: boolean;
  dryRun?: boolean;
};
export type AdvisorConsultResponse = {
  model: string;
  advice: string;
  attachedFiles?: string[];
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number | null;
  sovereign?: boolean;
  dryRun?: boolean;
  sovereignReceipt?: SovereignProofReceipt;
};

export const JOB_WATCH_OUTCOMES = ['matched', 'exited', 'timeout'] as const;
export type JobWatchOutcome = (typeof JOB_WATCH_OUTCOMES)[number];
export type JobWatchRequest = {
  pattern?: string;
  timeoutMs?: number;
  maxMatches?: number;
  fromOffset?: number;
};
export type JobWatchResponse = {
  jobId: string;
  outcome: JobWatchOutcome;
  status: (typeof JOB_STATUSES)[number];
  exitCode?: number;
  signal?: string;
  matches: string[];
  nextOffset: number;
  totalBytes: number;
  summary: string;
};

export const CODE_GRAPH_SYMBOL_KINDS = ['function', 'class', 'interface', 'type', 'enum', 'struct', 'trait', 'const', 'method', 'module'] as const;
export type CodeGraphSymbolKind = (typeof CODE_GRAPH_SYMBOL_KINDS)[number];
export const CODE_GRAPH_SYMBOL_SOURCES = ['structural', 'lsp'] as const;
export type CodeGraphSymbolSource = (typeof CODE_GRAPH_SYMBOL_SOURCES)[number];
export const CODE_GRAPH_SYMBOL_CHANGES = ['added', 'removed', 'signature_changed', 'body_changed'] as const;
export type CodeGraphSymbolChange = (typeof CODE_GRAPH_SYMBOL_CHANGES)[number];

export const CODE_GRAPH_ORACLE_KINDS = ['co_change', 'forbid_edge', 'impact_verified'] as const;
export type CodeGraphOracleKind = (typeof CODE_GRAPH_ORACLE_KINDS)[number];
export const CODE_GRAPH_ORACLE_LIFECYCLES = ['candidate', 'active', 'demoted'] as const;
export type CodeGraphOracleLifecycle = (typeof CODE_GRAPH_ORACLE_LIFECYCLES)[number];
export const CODE_GRAPH_ORACLE_ORIGINS = ['git_history', 'failure_trace'] as const;
export type CodeGraphOracleOrigin = (typeof CODE_GRAPH_ORACLE_ORIGINS)[number];
export const CODE_GRAPH_ORACLE_ACTIONS = ['override', 'restore'] as const;
export type CodeGraphOracleAction = (typeof CODE_GRAPH_ORACLE_ACTIONS)[number];
export const CODE_GRAPH_ORACLE_STORE_FORMAT = 'momonga-codegraph-oracles/1' as const;

export type CodeGraphOracleRuleView = {
  id: string;
  kind: CodeGraphOracleKind;
  lifecycle: CodeGraphOracleLifecycle;
  origin: CodeGraphOracleOrigin;
  supportCount: number;
  falsePositiveCount: number;
  overrideCount: number;
  sourcePrefix?: string;
  targetPath?: string;
  requireExportedSignatureChange?: boolean;
  fromPrefix?: string;
  toPrefix?: string;
  scopePrefix?: string;
};

export type CodeGraphOracleViolationView = {
  ruleId: string;
  kind: CodeGraphOracleKind;
  message: string;
  affectedPaths: string[];
};

export type OracleListRequest = {
  cwd: string;
};

export type OracleListResponse = {
  root: string;
  storePath: string;
  rules: CodeGraphOracleRuleView[];
  activeCount: number;
  demotedCount: number;
  candidateCount: number;
  summary: string;
};

export type OracleEvolveRequest = {
  cwd: string;
  maxCommits?: number;
  maxFiles?: number;
  dryRun?: boolean;
};

export type OracleEvolveResponse = {
  root: string;
  storePath: string;
  dryRun: boolean;
  commitsScanned: number;
  candidatesMined: number;
  promotedCount: number;
  demotedCount: number;
  rules: CodeGraphOracleRuleView[];
  summary: string;
};

export type OracleCheckRequest = {
  cwd: string;
  sinceHead?: boolean;
  maxFiles?: number;
  includeInactive?: boolean;
};

export type OracleCheckResponse = {
  root: string;
  passed: boolean;
  activeRulesCount: number;
  violations: CodeGraphOracleViolationView[];
  delta: CodeGraphDeltaView | null;
  summary: string;
};

export type OracleMutateRequest = {
  cwd: string;
  ruleId: string;
  action: CodeGraphOracleAction;
};

export type OracleMutateResponse = {
  root: string;
  storePath: string;
  rule: CodeGraphOracleRuleView;
  summary: string;
};

export const APP_PROOF_ACTIONS = ['capture', 'list', 'get', 'changes', 'export'] as const;
export type AppProofAction = (typeof APP_PROOF_ACTIONS)[number];

export const APP_PROOF_STEP_ACTIONS = ['goto', 'click', 'type', 'waitFor', 'assertText'] as const;
export type AppProofStepAction = (typeof APP_PROOF_STEP_ACTIONS)[number];

export const WORKSPACE_FILE_STATUSES = ['modified', 'added', 'deleted', 'untracked'] as const;
export type WorkspaceFileStatus = (typeof WORKSPACE_FILE_STATUSES)[number];

export type AppProofStep =
  | { action: 'goto'; url: string }
  | { action: 'click'; selector?: string; text?: string }
  | { action: 'type'; selector: string; text: string; submit?: boolean }
  | { action: 'waitFor'; selector?: string; text?: string }
  | { action: 'assertText'; text: string; selector?: string };

export type AppProofViewport = {
  width?: number;
  height?: number;
};

export type AppProofRequest = {
  cwd: string;
  action?: AppProofAction;
  label?: string;
  url?: string;
  htmlFile?: string;
  steps?: AppProofStep[];
  viewport?: AppProofViewport;
  proofId?: string;
  lane?: string;
  out?: string;
  dryRun?: boolean;
};

export type AppProofFrameView = {
  index: number;
  label: string;
  imageDataUrl: string;
  title: string;
  url: string;
  width: number;
  height: number;
};

export type AppProofAssertionView = {
  text: string;
  selector?: string;
  passed: boolean;
  actualSample?: string;
};

export type AppProofRecordView = {
  id: string;
  createdAt: string;
  label: string;
  subjectUrl: string;
  passed: boolean;
  durationMs: number;
  summary: string;
  consoleErrors: string[];
  pageErrors: string[];
  networkFailures: string[];
  assertions: AppProofAssertionView[];
  frames: AppProofFrameView[];
  markdownSummary: string;
  autoSkillName?: string;
  autoSkillPath?: string;
};

export type WorkspaceAutoSkillView = {
  name: string;
  description: string;
  path: string;
  triggerSummary: string;
};

export const WORKSPACE_BRANCH_KINDS = ['root', 'fork', 'undo'] as const;
export type WorkspaceBranchKind = (typeof WORKSPACE_BRANCH_KINDS)[number];

export type WorkspaceBranchNodeView = {
  sessionId: string;
  parentSessionId: string | null;
  forkedAtTurn: number | null;
  kind: WorkspaceBranchKind;
  label: string;
  createdAt: string;
  depth: number;
};

export type WorkspaceBlastRadiusView = {
  mutatedSymbols: string[];
  referencingCallers: string[];
  coChangeTargets: string[];
  violations: string[];
};

export type WorkspaceChangedFileView = {
  path: string;
  status: WorkspaceFileStatus;
  addedLines: number;
  removedLines: number;
  diffText: string;
  blastRadius?: WorkspaceBlastRadiusView;
};

export type WorkspaceChangesRequest = {
  cwd: string;
};

export type WorkspaceChangesResponse = {
  root: string;
  summary: string;
  files: WorkspaceChangedFileView[];
  proofs: AppProofRecordView[];
  autoSkills?: WorkspaceAutoSkillView[];
  branchTree?: WorkspaceBranchNodeView[];
};

export type AppProofResponse = {
  root: string;
  dryRun?: boolean;
  passed: boolean;
  summary: string;
  proof?: AppProofRecordView;
  proofs?: AppProofRecordView[];
  changes?: WorkspaceChangesResponse;
  writtenPath?: string;
};

export type CodeGraphSymbolView = {
  id: string;
  name: string;
  kind: CodeGraphSymbolKind;
  exported: boolean;
  signature: string;
  startLine: number;
  endLine: number;
  signatureSha256: string;
  bodySha256: string;
  source: CodeGraphSymbolSource;
};

export type CodeGraphEdgeView = {
  from: string;
  to: string;
  specifier: string;
  resolved: boolean;
  symbols: string[];
};

export type CodeGraphModuleView = {
  path: string;
  language: string;
  sha256: string;
  rawBytes: number;
  skeletonBytes: number;
  imports: string[];
  importers: string[];
  symbols: CodeGraphSymbolView[];
};

export type CodeGraphMutatedSymbolView = {
  modulePath: string;
  symbolName: string;
  kind: CodeGraphSymbolKind;
  exported: boolean;
  change: CodeGraphSymbolChange;
};

export type CodeGraphDeltaView = {
  baselineLabel: string;
  addedModules: string[];
  removedModules: string[];
  modifiedModules: string[];
  unchangedModulesCount: number;
  mutatedSymbols: CodeGraphMutatedSymbolView[];
  impactedModules: string[];
  cachedSymbolsReusedCount: number;
};

export type CodeGraphRequest = {
  cwd: string;
  focusPaths?: string[];
  sinceHead?: boolean;
  maxFiles?: number;
  includeSkeleton?: boolean;
  useLsp?: boolean;
};

export type CodeGraphResponse = {
  root: string;
  graphDigest: string;
  scannedFilesCount: number;
  totalSymbolsCount: number;
  exportedSymbolsCount: number;
  edgesCount: number;
  rawBytes: number;
  skeletonBytes: number;
  estimatedRawTokens: number;
  estimatedSkeletonTokens: number;
  tokenReductionRatio: number;
  modules: CodeGraphModuleView[];
  edges: CodeGraphEdgeView[];
  delta: CodeGraphDeltaView | null;
  skeleton: string | null;
  summary: string;
};
export type CostFallbackView = { answeredBy: string; calls: number; failed: SpanFallbackCause[] };

export type RoleCostView = {
  fallbackCalls?: number;
  fallbacks?: CostFallbackView[];
  calls: number;
  retries: number;
  localCalls: number;
  unpricedCalls: number;
  unknownBillingCalls: number;
  cacheReadNotReportedCalls: number;
  cacheReadUnpricedCalls: number;
  planCalls: number;
  planInputTokens: number;
  planOutputTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number | null;
  amount: number | null;
  currency: 'USD';
  priceVersions: string[];
  unpriced: Partial<Record<UnpricedCode, number>>;
  priceNotRecordedCalls: number;
  legacyPrecisionCalls: number;
};

export type CostTotalsView = RoleCostView & { roles: Record<string, RoleCostView> };

export type GatewayCostReportView = {
  runs: (CostTotalsView & { runId: string; sessionId: string })[];
  sessions: (CostTotalsView & { sessionId: string; runIds: string[] })[];
  total: CostTotalsView;
};

export type ContextChargeView = {
  id: number;
  purpose: Stored<ChargeViewPurpose>;
  runId: string | null;
  project: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  createdAt: number;
  detail?: BilledDetail;
};

export type AnsweredByView = { target: string; adapter?: string; upstreamModel?: string; answers: 'model' | 'script' | 'unknown' };
export const MODEL_KINDS = ['fake', 'real', 'unknown'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

export const modelKindOf = (answeredBy: readonly AnsweredByView[], unrecordedAnswers: number): ModelKind => {
  if (answeredBy.some((answerer) => answerer.answers === 'script')) return 'fake';
  if (unrecordedAnswers > 0 || answeredBy.length === 0 || answeredBy.some((answerer) => answerer.answers === 'unknown')) return 'unknown';
  return 'real';
};

export type RunAnsweredByView = { answeredBy: AnsweredByView[] };
export type RunReflectionView = { job: ReflectionJobView | null; charges: ContextChargeView[]; queuedAhead: number };

export type ContextChargesView = { charges: ContextChargeView[]; totalTokens: number };

export type RecordContextChargeRequest = {
  purpose: 'guideline';
  project: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  detail?: NewBilledDetail;
};

export type ContextChargeResponse = { charge: ContextChargeView };

export type GuidelineView = {
  version: number;
  text: string;
  parent: number | null;
  createdAt: number;
  adoptedAt: number;
  report: Record<string, unknown>;
};

export type GuidelinesResponse = { current: GuidelineView | null; guidelines: GuidelineView[] };

export type GuidelineResponse = { guideline: GuidelineView };

export type AdoptGuidelineRequest = { text: string; parent: number | null; report: Record<string, unknown> };

export type CostReportView = GatewayCostReportView & { contextCharges: ContextChargesView };

export type RunHealth = {
  retention: RetentionStatusView;
  status: 'ok';
  version: string;
  apiVersion: 1;
  pid: number;
  startedAt: string;
  state: 'running' | 'retiring' | 'draining';
  role: 'starting' | 'serving' | 'retiring';
  steps: number;
  jobs: number;
  interrupts: InterruptedWorkItem[];
  sandbox: 'seatbelt' | 'bubblewrap' | 'mxc' | 'none';
};

export const DAEMON_CURRENT_EVENT = 'daemon.current';

export const DAEMON_STOPPING_EVENT = 'daemon.stopping';

export const CLIENT_ATTACHED_EVENT = 'client.attached';

export type ClientAttachedFrame = { clientId: string };

export type DaemonCurrentFrame = { generation: number; version: string };

export const STREAM_FAILED_EVENT = 'stream.failed';

export type StreamFailedFrame = { code: string; message: string };

const planLabel: JsonSchema = { type: 'string', pattern: PLAN_LABEL_PATTERN };

const planAccountRef = closed({ profile: planLabel, account: planLabel }, ['profile']);

const runView = closed(
  {
    id: string,
    sessionId: string,
    ordinal: integer,
    status: storedEnumOf(RUN_STATUSES),
    stopReason: storedEnumOf(STOP_REASONS),
    error: closed({ code: string, message: string, plan: planAccountRef, resetsAt: integer }, ['code', 'message']),
    usage,
    step: nonNegativeInteger,
    limits: runLimits,
    createdAt: integer,
    deadlineAt: integer,
    cancelRequested: boolean,
    lastSeq: nonNegativeInteger,
    previousRunId: nullable(string),
    history: storedHistoryMode,
    parentRunId: nullable(string),
    parentCallId: nullable(string),
    origin: storedEnumOf(MEMORY_ORIGINS),
    agent: string,
    report: runReport,
    modelSwitch: closed({ from: string, to: string }, ['from', 'to']),
  },
  [
    'id',
    'sessionId',
    'ordinal',
    'status',
    'usage',
    'step',
    'limits',
    'createdAt',
    'deadlineAt',
    'cancelRequested',
    'lastSeq',
    'previousRunId',
    'history',
    'parentRunId',
    'parentCallId',
    'origin',
  ],
);

export const INBOX_WITHDRAW_OUTCOMES = ['withdrawn', 'already_delivered'] as const;

export type InboxWithdrawOutcome = (typeof INBOX_WITHDRAW_OUTCOMES)[number];

export type InboxResponse = { pending: InboxRowView[] };

export type UserShellRequest = { command: string; include: boolean };

export type CompactSessionRequest = { instructions?: string };

export type TerminalView = { terminalId: string; socket: string; version: string };

export type OpenTerminalRequest = { cols: number; rows: number };

export type TerminalResponse = { terminal: TerminalView | null };

export type OpenTerminalResponse = { terminal: TerminalView; notices?: { rules: true; unprotected?: string } };

export type CloseTerminalResponse = { closed: boolean };

export type TerminalsResponse = { terminals: Array<TerminalView & { sessionId: string }> };

export type UserShellPendingResponse = { pending: UserShellRecord[] };

export type UserShellFrame = { type: 'unprotected'; reason: string } | { type: 'output'; text: string } | { type: 'refused'; reason: string } | { type: 'exit'; record: UserShellRecord };

export type InboxAddResponse = { row: InboxRowView; pending: InboxRowView[] };

export type InboxWithdrawResponse = { outcome: InboxWithdrawOutcome; row: InboxRowView; pending: InboxRowView[] };

export const SESSION_SANDBOX_NETWORKS = ['deny', 'ask', 'allow'] as const;

export const CLIENT_ID_HEADER = 'momonga-client-id';

export const CLIENT_KINDS = ['tui', 'print', 'acp', 'command'] as const;

export type ClientKind = (typeof CLIENT_KINDS)[number];

export const CLIENT_SOURCES = ['startup', 'resume', 'clear', 'reconnect', 'command'] as const;

export type ClientSource = (typeof CLIENT_SOURCES)[number];

export const SESSION_END_REASONS = ['clear', 'resume', 'prompt_input_exit', 'other'] as const;

export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

export const CLIENT_STARTED_AT_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$';

export type AttachClientRequest = {
  sessionId?: string;
  kind: ClientKind;
  source: ClientSource;
  follows: boolean;
  values: Record<string, string>;
  pid: number;
  startedAt: string;
  clientId?: string;
  replaces?: string;
};

export type DetachClientRequest = { reason: SessionEndReason };

export type MoveClientRequest = { moving: true };

const clientIdText: JsonSchema = { type: 'string', minLength: 1 };

const terminalViewFields = { terminalId: string, socket: string, version: string };

const terminalView = closed(terminalViewFields, ['terminalId', 'socket', 'version']);

const computerUseDoctorView = closed(
  {
    supported: boolean,
    platform: string,
    helperAvailable: boolean,
    accessibility: enumOf(COMPUTER_USE_PERMISSION_STATES),
    screenRecording: enumOf(COMPUTER_USE_PERMISSION_STATES),
    appPath: string,
    reason: string,
    guidance: string,
  },
  ['supported', 'platform', 'helperAvailable', 'accessibility', 'screenRecording'],
);

const computerUseSessionView = closed(
  {
    sessionKey: string,
    label: string,
    appName: string,
    bundleId: string,
    windowId: integer,
    windowTitle: string,
    state: enumOf(COMPUTER_USE_SESSION_STATES),
    approvedForSession: boolean,
  },
  ['sessionKey', 'label', 'appName', 'state', 'approvedForSession'],
);

const computerUseStatusView = closed(
  {
    enabled: boolean,
    configuredEnabled: boolean,
    supported: boolean,
    viewerOpen: boolean,
    doctor: computerUseDoctorView,
    sessions: { type: 'array', items: computerUseSessionView },
    approvedApps: { type: 'array', items: string },
  },
  ['enabled', 'configuredEnabled', 'supported', 'viewerOpen', 'doctor', 'sessions', 'approvedApps'],
);

const guiE2eStepReport = closed(
  {
    index: nonNegativeInteger,
    kind: string,
    status: enumOf(GUI_E2E_STEP_STATUSES),
    durationMs: nonNegativeInteger,
    detail: string,
    matchedNodePath: string,
    screenshotSha256: string,
  },
  ['index', 'kind', 'status', 'durationMs', 'detail'],
);

const guiE2eReport = closed(
  {
    ok: boolean,
    name: string,
    specPath: string,
    platform: string,
    appName: string,
    windowTitle: string,
    durationMs: nonNegativeInteger,
    passedSteps: nonNegativeInteger,
    failedSteps: nonNegativeInteger,
    steps: { type: 'array', items: guiE2eStepReport },
    finalScreenshotSha256: string,
    summary: string,
  },
  ['ok', 'name', 'platform', 'appName', 'durationMs', 'passedSteps', 'failedSteps', 'steps', 'summary'],
);

export type CarriedScreen = { carry: string };

export type SessionScreen = 'new' | CarriedScreen;

export type MarkWarningsShownRequest = { messages: string[] };

export type MarkWarningsShownResponse = { shown: string[] };

export type StartWarningsResponse = { shown: { message: string; asked: boolean }[] };

const carriedScreen = closed({ carry: { type: 'string', minLength: 1 } }, ['carry']);

const codeGraphDeltaViewSchema = nullable(
  closed(
    {
      baselineLabel: string,
      addedModules: { type: 'array', items: string },
      removedModules: { type: 'array', items: string },
      modifiedModules: { type: 'array', items: string },
      unchangedModulesCount: nonNegativeInteger,
      mutatedSymbols: {
        type: 'array',
        items: closed(
          {
            modulePath: string,
            symbolName: string,
            kind: enumOf(CODE_GRAPH_SYMBOL_KINDS),
            exported: boolean,
            change: enumOf(CODE_GRAPH_SYMBOL_CHANGES),
          },
          ['modulePath', 'symbolName', 'kind', 'exported', 'change'],
        ),
      },
      impactedModules: { type: 'array', items: string },
      cachedSymbolsReusedCount: nonNegativeInteger,
    },
    ['baselineLabel', 'addedModules', 'removedModules', 'modifiedModules', 'unchangedModulesCount', 'mutatedSymbols', 'impactedModules', 'cachedSymbolsReusedCount'],
  ),
);

const codeGraphOracleRuleViewSchema = closed(
  {
    id: string,
    kind: enumOf(CODE_GRAPH_ORACLE_KINDS),
    lifecycle: enumOf(CODE_GRAPH_ORACLE_LIFECYCLES),
    origin: enumOf(CODE_GRAPH_ORACLE_ORIGINS),
    supportCount: nonNegativeInteger,
    falsePositiveCount: nonNegativeInteger,
    overrideCount: nonNegativeInteger,
    sourcePrefix: string,
    targetPath: string,
    requireExportedSignatureChange: boolean,
    fromPrefix: string,
    toPrefix: string,
    scopePrefix: string,
  },
  ['id', 'kind', 'lifecycle', 'origin', 'supportCount', 'falsePositiveCount', 'overrideCount'],
);

const codeGraphOracleViolationViewSchema = closed(
  {
    ruleId: string,
    kind: enumOf(CODE_GRAPH_ORACLE_KINDS),
    message: string,
    affectedPaths: { type: 'array', items: string },
  },
  ['ruleId', 'kind', 'message', 'affectedPaths'],
);

const appProofStepSchema = closed(
  {
    action: enumOf(APP_PROOF_STEP_ACTIONS),
    url: string,
    selector: string,
    text: string,
    submit: boolean,
  },
  ['action'],
);

const appProofFrameViewSchema = closed(
  {
    index: nonNegativeInteger,
    label: string,
    imageDataUrl: string,
    title: string,
    url: string,
    width: nonNegativeInteger,
    height: nonNegativeInteger,
  },
  ['index', 'label', 'imageDataUrl', 'title', 'url', 'width', 'height'],
);

const appProofAssertionViewSchema = closed(
  {
    text: string,
    selector: string,
    passed: boolean,
    actualSample: string,
  },
  ['text', 'passed'],
);

const appProofRecordViewSchema = closed(
  {
    id: string,
    createdAt: string,
    label: string,
    subjectUrl: string,
    passed: boolean,
    durationMs: nonNegativeInteger,
    summary: string,
    consoleErrors: { type: 'array', items: string },
    pageErrors: { type: 'array', items: string },
    networkFailures: { type: 'array', items: string },
    assertions: { type: 'array', items: appProofAssertionViewSchema },
    frames: { type: 'array', items: appProofFrameViewSchema },
    markdownSummary: string,
    autoSkillName: string,
    autoSkillPath: string,
  },
  ['id', 'createdAt', 'label', 'subjectUrl', 'passed', 'durationMs', 'summary', 'consoleErrors', 'pageErrors', 'networkFailures', 'assertions', 'frames', 'markdownSummary'],
);

const workspaceAutoSkillViewSchema = closed(
  {
    name: string,
    description: string,
    path: string,
    triggerSummary: string,
  },
  ['name', 'description', 'path', 'triggerSummary'],
);

const workspaceBranchNodeViewSchema = closed(
  {
    sessionId: string,
    parentSessionId: nullable(string),
    forkedAtTurn: nullable(nonNegativeInteger),
    kind: enumOf(WORKSPACE_BRANCH_KINDS),
    label: string,
    createdAt: string,
    depth: nonNegativeInteger,
  },
  ['sessionId', 'parentSessionId', 'forkedAtTurn', 'kind', 'label', 'createdAt', 'depth'],
);

const workspaceBlastRadiusViewSchema = closed(
  {
    mutatedSymbols: { type: 'array', items: string },
    referencingCallers: { type: 'array', items: string },
    coChangeTargets: { type: 'array', items: string },
    violations: { type: 'array', items: string },
  },
  ['mutatedSymbols', 'referencingCallers', 'coChangeTargets', 'violations'],
);

const workspaceChangedFileViewSchema = closed(
  {
    path: string,
    status: enumOf(WORKSPACE_FILE_STATUSES),
    addedLines: nonNegativeInteger,
    removedLines: nonNegativeInteger,
    diffText: string,
    blastRadius: workspaceBlastRadiusViewSchema,
  },
  ['path', 'status', 'addedLines', 'removedLines', 'diffText'],
);

const workspaceChangesResponseBodySchema = closed(
  {
    root: string,
    summary: string,
    files: { type: 'array', items: workspaceChangedFileViewSchema },
    proofs: { type: 'array', items: appProofRecordViewSchema },
    autoSkills: { type: 'array', items: workspaceAutoSkillViewSchema },
    branchTree: { type: 'array', items: workspaceBranchNodeViewSchema },
  },
  ['root', 'summary', 'files', 'proofs'],
);

export const RUN_API_SCHEMAS = {
  AttachClientRequest: root(
    closed(
      {
        sessionId: clientIdText,
        kind: enumOf(CLIENT_KINDS),
        source: enumOf(CLIENT_SOURCES),
        follows: boolean,
        values: { type: 'object', additionalProperties: string },
        pid: integer,
        startedAt: { type: 'string', pattern: CLIENT_STARTED_AT_PATTERN },
        clientId: clientIdText,
        replaces: clientIdText,
      },
      ['kind', 'source', 'follows', 'values', 'pid', 'startedAt'],
    ),
  ),
  DetachClientRequest: root(closed({ reason: enumOf(SESSION_END_REASONS) }, ['reason'])),
  MoveClientRequest: root(closed({ moving: { type: 'boolean', const: true } }, ['moving'])),
  CreateSessionRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
        env: { type: 'object', additionalProperties: string },
        permissionMode,
        model: { type: 'string', minLength: 1 },
        bypassAllowed: boolean,
        sandboxNetwork: enumOf(SESSION_SANDBOX_NETWORKS),
        mcpServers: sessionMcpServers,
        terminalUi: boolean,
        effort: effortId,
        agentMode: effortId,
        outputStyle: enumOf(OUTPUT_STYLES),
        screen: carriedScreen,
      },
      ['cwd', 'env'],
    ),
  ),
  PatchSessionRequest: root({
    ...closed(
      {
        permissionMode,
        model: { type: 'string', minLength: 1 },
        mcpServers: sessionMcpServers,
        effort: nullable(effortId),
        agentMode: effortId,
        outputStyle: nullable(enumOf(OUTPUT_STYLES)),
        name: nullable({ type: 'string', minLength: 1, maxLength: SESSION_NAME_MAX_CHARS }),
        inbound: nullable(enumOf(SESSION_INBOUND_POLICIES)),
        screen: { anyOf: [constant('new'), carriedScreen] },
      },
      [],
    ),
    minProperties: 1,
  }),
  MarkWarningsShownRequest: root(closed({ messages: { type: 'array', items: string } }, ['messages'])),
  MarkWarningsShownResponse: root(closed({ shown: { type: 'array', items: string } }, ['shown'])),
  StartWarningsResponse: root(closed({ shown: { type: 'array', items: closed({ message: string, asked: boolean }, ['message', 'asked']) } }, ['shown'])),
  CreateRunRequest: root(
    closed(
      {
        input: PROMPT_TEXT,
        limits: runLimits,
        timeoutMs: boundedInteger(1000, MAX_RUN_TIMEOUT_MS),
        history: historyMode,
        skill: { type: 'string', minLength: 1 },
        images: { type: 'array', items: imageAttachment },
        attachMentions: boolean,
        mandate,
        issue: closed({ url: { type: 'string', minLength: 1, pattern: '^https://' }, once: boolean }, ['url']),
        synthetic: constant('command_prompt'),
      },
      ['input'],
    ),
  ),
  CompactSessionRequest: root(closed({ instructions: PROMPT_TEXT }, [])),
  UserShellRequest: root(closed({ command: { type: 'string', minLength: 1, maxLength: USER_SHELL_COMMAND_CHARS }, include: boolean }, ['command', 'include'])),
  UserShellPendingResponse: root(closed({ pending: { type: 'array', items: userShellRecord } }, ['pending'])),
  OpenTerminalRequest: root(closed({ cols: boundedInteger(1, TERMINAL_DIMENSION_MAX), rows: boundedInteger(1, TERMINAL_DIMENSION_MAX) }, ['cols', 'rows'])),
  TerminalResponse: root(closed({ terminal: nullable(terminalView) }, ['terminal'])),
  OpenTerminalResponse: root(closed({ terminal: terminalView, notices: closed({ rules: { type: 'boolean', const: true }, unprotected: string }, ['rules']) }, ['terminal'])),
  CloseTerminalResponse: root(closed({ closed: boolean }, ['closed'])),
  TerminalsResponse: root(closed({ terminals: { type: 'array', items: closed({ ...terminalViewFields, sessionId: string }, ['terminalId', 'socket', 'version', 'sessionId']) } }, ['terminals'])),
  ComputerUseDoctorView: root(computerUseDoctorView),
  ComputerUseStatusView: root(computerUseStatusView),
  ComputerUseToggleRequest: root(closed({ enabled: boolean, persist: boolean }, ['enabled'])),
  ComputerUseViewerRequest: root(closed({ action: enumOf(COMPUTER_USE_VIEWER_COMMANDS) }, ['action'])),
  ComputerUseSessionControlRequest: root(closed({ sessionKey: { type: 'string', minLength: 1 } }, [])),
  ComputerUseActionResponse: root(closed({ ok: boolean, status: computerUseStatusView, message: string }, ['ok', 'status'])),
  ComputerUseVerifyRequest: root(closed({ specPath: { type: 'string', minLength: 1 } }, ['specPath'])),
  ComputerUseVerifyResponse: root(closed({ ok: boolean, report: guiE2eReport, message: string }, ['ok'])),
  UserShellFrame: root({
    anyOf: [
      closed({ type: constant('unprotected'), reason: string }, ['type', 'reason']),
      closed({ type: constant('output'), text: string }, ['type', 'text']),
      closed({ type: constant('refused'), reason: string }, ['type', 'reason']),
      closed({ type: constant('exit'), record: userShellRecord }, ['type', 'record']),
    ],
  }),
  ResolveApprovalRequest: root(closed({ optionId: { type: 'string', minLength: 1 } }, ['optionId'])),
  AddInboxRequest: root(closed({ delivery: enumOf(INBOX_DELIVERIES), text: PROMPT_TEXT, images: { type: 'array', items: imageAttachment }, attachMentions: boolean }, ['delivery', 'text'])),
  InboxRowView: root(inboxRowView),
  InboxResponse: root(closed({ pending: inboxPending }, ['pending'])),
  InboxAddResponse: root(closed({ row: inboxRowView, pending: inboxPending }, ['row', 'pending'])),
  InboxWithdrawResponse: root(closed({ outcome: enumOf(INBOX_WITHDRAW_OUTCOMES), row: inboxRowView, pending: inboxPending }, ['outcome', 'row', 'pending'])),
  RunSuccessorResponse: root(closed({ successor: nullable(runView) }, ['successor'])),
  McpAuthorizationView: root(
    closed(
      {
        server: string,
        status: enumOf(MCP_AUTHORIZATION_STATUSES),
        startedAt: integer,
        expiresAt: integer,
        url: string,
        failure: closed({ code: string, message: string }, ['code', 'message']),
      },
      ['server', 'status', 'startedAt', 'expiresAt'],
    ),
  ),
  McpServersResponse: root(
    closed(
      {
        servers: {
          type: 'array',
          items: closed(
            {
              name: string,
              scope: enumOf(['user', 'project', 'session']),
              transport: enumOf(['stdio', 'http']),
              url: string,
              auth: enumOf(MCP_AUTH_STATES),
              detail: string,
              authorization: { type: 'object' },
              approval: closed({ digest: string, changed: { type: 'boolean' } }, ['digest', 'changed']),
              stderrTail: string,
              exit: closed({ code: nullable(integer), signal: nullable(string) }, ['code', 'signal']),
              source: string,
            },
            ['name', 'scope', 'transport', 'auth'],
          ),
        },
      },
      ['servers'],
    ),
  ),
  ResolveElicitationRequest: root(closed({ responses: { type: 'object', additionalProperties: elicitationAnswer } }, ['responses'])),
  ElicitationView: root(
    closed(
      {
        id: string,
        runId: string,
        callId: string,
        status: storedEnumOf(APPROVAL_STATUSES),
        server: string,
        requests: { type: 'array', items: elicitationRequest },
        expiresAt: integer,
        createdAt: integer,
        toolCall: closed({ callId: string, name: string, title: string }, ['callId', 'name', 'title']),
      },
      ['id', 'runId', 'callId', 'status', 'server', 'requests', 'expiresAt', 'createdAt', 'toolCall'],
    ),
  ),
  Health: root(
    closed(
      {
        status: constant('ok'),
        version: string,
        apiVersion: { type: 'integer', const: 1 },
        pid: integer,
        startedAt: string,
        state: enumOf(['running', 'retiring', 'draining']),
        role: enumOf(['starting', 'serving', 'retiring']),
        steps: integer,
        jobs: integer,
        interrupts: {
          type: 'array',
          maxItems: INTERRUPTED_WORK_LISTED,
          items: {
            oneOf: [
              closed({ kind: constant('run'), id: string }, ['kind', 'id']),
              closed({ kind: constant('job'), id: string, command: { type: 'string', maxLength: INTERRUPTED_COMMAND_SHOWN_CHARS } }, ['kind', 'id', 'command']),
            ],
          },
        },
        retention: closed(
          { days: integer, lastSweep: nullable(closed({ at: string, sessionsDeleted: integer, runsPurged: integer, blobsCollected: integer }, ['at', 'sessionsDeleted', 'runsPurged', 'blobsCollected'])) },
          ['days', 'lastSweep'],
        ),
        sandbox: enumOf(['seatbelt', 'bubblewrap', 'mxc', 'none']),
      },
      ['status', 'version', 'apiVersion', 'pid', 'startedAt', 'state', 'role', 'steps', 'jobs', 'interrupts', 'retention', 'sandbox'],
    ),
  ),
  SessionView: root(
    closed(
      {
        id: string,
        name: nullable(string),
        inbound: nullable(storedEnumOf(SESSION_INBOUND_POLICIES)),
        cwd: string,
        permissionMode: storedPermissionMode,
        model: string,
        effort: string,
        outputStyle: storedEnumOf(OUTPUT_STYLES),
        bypassAllowed: boolean,
        createdAt: integer,
        envKeys: { type: 'array', items: string },
        activeRunId: nullable(string),
        activeRunAt: nullable(integer),
        latestRunId: nullable(string),
        latestRunAt: nullable(integer),
        additionalDirectories: { type: 'array', items: string },
        lastEventId: nonNegativeInteger,
        autoClassifier: autoClassifierView,
        agent: agentSessionView,
      },
      ['id', 'cwd', 'permissionMode', 'model', 'bypassAllowed', 'createdAt', 'envKeys', 'activeRunId', 'activeRunAt', 'latestRunId', 'latestRunAt', 'additionalDirectories', 'lastEventId'],
    ),
  ),
  SessionSummariesResponse: root(
    closed(
      {
        sessions: {
          type: 'array',
          items: closed(
            {
              id: string,
              createdAt: integer,
              runs: nonNegativeInteger,
              firstPrompt: string,
              activeRunId: string,
              activity: enumOf(['running', 'waiting']),
              activeRunLastSeq: nonNegativeInteger,
            },
            ['id', 'createdAt', 'runs', 'firstPrompt'],
          ),
        },
      },
      ['sessions'],
    ),
  ),
  ActiveSessionsResponse: root(
    closed(
      {
        sessions: {
          type: 'array',
          items: closed(
            {
              id: string,
              name: nullable(string),
              summary: string,
              cwd: string,
              state: enumOf(SESSION_LIVE_STATES),
              relation: enumOf(SESSION_RELATIONS),
              inbound: enumOf(SESSION_INBOUND_POLICIES),
              permissionMode: storedPermissionMode,
              createdAt: integer,
              updatedAt: integer,
            },
            ['id', 'name', 'summary', 'cwd', 'state', 'relation', 'inbound', 'permissionMode', 'createdAt', 'updatedAt'],
          ),
        },
      },
      ['sessions'],
    ),
  ),
  SendSessionMessageRequest: root(
    closed(
      {
        to: { type: 'string', minLength: 1 },
        text: { type: 'string', minLength: 1, maxLength: PEER_MESSAGE_MAX_BYTES },
        delivery: enumOf(INBOX_DELIVERIES),
        fromSessionId: { type: 'string', minLength: 1 },
      },
      ['to', 'text'],
    ),
  ),
  SendSessionMessageResponse: root(
    closed(
      {
        id: string,
        outcome: enumOf(SEND_MESSAGE_OUTCOMES),
        toSessionId: string,
        toName: nullable(string),
        reason: string,
      },
      ['id', 'outcome', 'toSessionId', 'toName'],
    ),
  ),
  PeerMessagesResponse: root(
    closed(
      {
        messages: {
          type: 'array',
          items: closed(
            {
              id: string,
              fromSessionId: nullable(string),
              fromName: nullable(string),
              fromCwd: string,
              fromRunId: nullable(string),
              toSessionId: string,
              delivery: storedEnumOf(INBOX_DELIVERIES),
              text: string,
              state: storedEnumOf(PEER_MESSAGE_STATES),
              tainted: boolean,
              trusted: boolean,
              reason: nullable(string),
              createdAt: integer,
              settledAt: nullable(integer),
            },
            ['id', 'fromSessionId', 'fromName', 'fromCwd', 'fromRunId', 'toSessionId', 'delivery', 'text', 'state', 'tainted', 'trusted', 'reason', 'createdAt', 'settledAt'],
          ),
        },
      },
      ['messages'],
    ),
  ),
  ResolvePeerMessageRequest: root(closed({ decision: enumOf(PEER_MESSAGE_DECISIONS) }, ['decision'])),
  ResolvePeerMessageResponse: root(
    closed(
      {
        message: closed(
          {
            id: string,
            fromSessionId: nullable(string),
            fromName: nullable(string),
            fromCwd: string,
            fromRunId: nullable(string),
            toSessionId: string,
            delivery: storedEnumOf(INBOX_DELIVERIES),
            text: string,
            state: storedEnumOf(PEER_MESSAGE_STATES),
            tainted: boolean,
            trusted: boolean,
            reason: nullable(string),
            createdAt: integer,
            settledAt: nullable(integer),
          },
          ['id', 'fromSessionId', 'fromName', 'fromCwd', 'fromRunId', 'toSessionId', 'delivery', 'text', 'state', 'tainted', 'trusted', 'reason', 'createdAt', 'settledAt'],
        ),
      },
      ['message'],
    ),
  ),
  TrustView: root(trustView),
  TrustResponse: root(closed({ trust: trustView }, ['trust'])),
  TrustItemsResponse: root(trustItemsView),
  PutTrustRequest: root(closed({ path: { type: 'string', minLength: 1 }, decision: enumOf(['trusted', 'untrusted']) }, ['path', 'decision'])),
  McpFolderRequest: root(closed({ cwd: { type: 'string', minLength: 1 }, env: { type: 'object', additionalProperties: string } }, ['cwd', 'env'])),
  LspFolderRequest: root(closed({ cwd: { type: 'string', minLength: 1 }, env: { type: 'object', additionalProperties: string }, server: { type: 'string', minLength: 1 } }, ['cwd', 'env'])),
  RunView: root(runView),
  ApprovalView: root(
    closed(
      {
        id: string,
        kind: enumOf(['permission', 'unknown_effect']),
        runId: string,
        callId: string,
        status: storedEnumOf(APPROVAL_STATUSES),
        options: { type: 'array', items: permissionOption },
        createdAt: integer,
        optionId: string,
        resolvedAt: integer,
        resolvedBy: storedEnumOf(APPROVAL_RESOLVERS),
        suggestedRule: string,
        reason: string,
        shown: approvalShown,
        toolCall: closed(
          {
            callId: string,
            name: string,
            title: string,
            kind: enumOf(TOOL_KINDS),
            rawInput: anything,
            locations: { type: 'array', items: location },
          },
          ['callId', 'name', 'title', 'kind', 'rawInput'],
        ),
      },
      ['id', 'kind', 'runId', 'callId', 'status', 'options', 'createdAt', 'reason', 'toolCall'],
    ),
  ),
  JobView: root(jobView),
  JobsResponse: root(closed({ jobs: { type: 'array', items: jobView } }, ['jobs'])),
  ToolResultPage: root(closed({ text: string, offset: nonNegativeInteger, next: nullable(nonNegativeInteger), totalBytes: nonNegativeInteger }, ['text', 'offset', 'next', 'totalBytes'])),
  ChildRunsResponse: root(closed({ runs: { type: 'array', items: runView } }, ['runs'])),
  SkillsResponse: root(closed({ skills: { type: 'array', items: skillView }, warnings: { type: 'array', items: string } }, ['skills', 'warnings'])),
  SkillsInspectResponse: root(
    closed(
      {
        project: string,
        security: closed({ vigil: boolean, skillGuard: enumOf(SKILL_GUARD_MODES) }, ['vigil', 'skillGuard']),
        tracePolicies: { type: 'array', items: vigilTraceConditionSchema },
        skills: { type: 'array', items: skillInspectEntrySchema },
      },
      ['project', 'security', 'tracePolicies', 'skills'],
    ),
  ),
  RunSkillSourceResponse: root(
    closed(
      {
        runId: string,
        userPrompt: string,
        ledgerStatus: enumOf(LEDGER_VERIFICATION_STATUSES),
        ledgerFindingsCount: nonNegativeInteger,
        tainted: boolean,
        taintReasons: { type: 'array', items: string },
        steps: {
          type: 'array',
          items: closed(
            {
              seq: nonNegativeInteger,
              tool: string,
              summary: string,
              status: enumOf(['completed', 'failed']),
              readPaths: { type: 'array', items: string },
              writePaths: { type: 'array', items: string },
              usesNetwork: boolean,
            },
            ['seq', 'tool', 'summary', 'status', 'readPaths', 'writePaths', 'usesNetwork'],
          ),
        },
        verifiedChecks: {
          type: 'array',
          items: closed(
            {
              command: string,
              exitCode: integer,
              outcome: string,
            },
            ['command', 'outcome'],
          ),
        },
      },
      ['runId', 'userPrompt', 'ledgerStatus', 'ledgerFindingsCount', 'tainted', 'taintReasons', 'steps', 'verifiedChecks'],
    ),
  ),
  SkillEvolveRequest: root(
    closed(
      {
        project: { type: 'string', minLength: 1 },
        name: { type: 'string', minLength: 1 },
        description: string,
      },
      ['project', 'name'],
    ),
  ),
  SkillEvolveResponse: root({
    oneOf: [
      closed(
        {
          ok: { type: 'boolean', const: true },
          runId: string,
          name: string,
          description: string,
          policy: skillPolicySchema,
          policySha256: string,
          markdown: string,
          ledgerStatus: enumOf(LEDGER_VERIFICATION_STATUSES),
          verifiedChecksCount: nonNegativeInteger,
          z3: {
            type: 'array',
            items: closed({ id: string, status: enumOf(SKILL_EVOLVE_PROPERTY_STATUSES) }, ['id', 'status']),
          },
          warnings: { type: 'array', items: string },
        },
        ['ok', 'runId', 'name', 'description', 'policy', 'policySha256', 'markdown', 'ledgerStatus', 'verifiedChecksCount', 'z3', 'warnings'],
      ),
      closed(
        {
          ok: { type: 'boolean', const: false },
          stage: enumOf(['distill', 'z3']),
          runId: string,
          name: string,
          reasons: { type: 'array', items: string },
          findings: { type: 'array', items: string },
          z3: {
            type: 'array',
            items: closed({ id: string, status: enumOf(SKILL_EVOLVE_PROPERTY_STATUSES) }, ['id', 'status']),
          },
        },
        ['ok', 'stage', 'runId', 'name'],
      ),
    ],
  }),
  AgentsResponse: root(closed({ agents: { type: 'array', items: agentView }, warnings: { type: 'array', items: string } }, ['agents', 'warnings'])),
  RunTrace: root(
    closed(
      {
        runId: string,
        summary: closed(
          {
            steps: nonNegativeInteger,
            chatCalls: nonNegativeInteger,
            sideCalls: nonNegativeInteger,
            toolCalls: nonNegativeInteger,
            inputTokens: nonNegativeInteger,
            outputTokens: nonNegativeInteger,
            cachedInputTokens: nullable(nonNegativeInteger),
            cacheReadNotReportedCalls: nonNegativeInteger,
            errorCount: nonNegativeInteger,
            durationMs: nonNegativeInteger,
            chatResults: {
              type: 'array',
              items: closed({ step: nonNegativeInteger, attempt: integer, finishReasons: { type: 'array', items: string } }, ['step', 'attempt', 'finishReasons']),
            },
          },
          ['steps', 'chatCalls', 'sideCalls', 'toolCalls', 'inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheReadNotReportedCalls', 'errorCount', 'durationMs', 'chatResults'],
        ),
        spans: {
          type: 'array',
          items: closed(
            {
              traceId: string,
              spanId: string,
              parentSpanId: nullable(string),
              name: string,
              kind: enumOf(['INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER']),
              startMs: integer,
              endMs: integer,
              status: enumOf(['UNSET', 'OK', 'ERROR']),
              attributes: { type: 'object' },
            },
            ['traceId', 'spanId', 'parentSpanId', 'name', 'kind', 'startMs', 'endMs', 'status', 'attributes'],
          ),
        },
        calls: {
          type: 'array',
          items: closed({ step: nonNegativeInteger, attempt: integer, anatomy: tokenAnatomy, prefix: runTracePrefix }, ['step', 'attempt']),
        },
        events: {
          type: 'array',
          items: {
            oneOf: [
              closed({ step: nonNegativeInteger, type: { const: 'tool.loaded' }, names: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } } }, ['step', 'type', 'names']),
              closed({ step: nonNegativeInteger, type: { const: 'loop.warned' }, signature: string }, ['step', 'type', 'signature']),
            ],
          },
        },
      },
      ['runId', 'summary', 'spans'],
    ),
  ),
  CostReport: root(costReportView),
  CostBreakdown: root(costBreakdownView),
  MemoryView: root(memoryView),
  MemoriesResponse: root(closed({ memories: { type: 'array', items: memoryView }, next: nullable(string) }, ['memories'])),
  MemoryResponse: root(closed({ memory: memoryView }, ['memory'])),
  MemoryVerificationReport: root(
    closed(
      {
        status: enumOf(MEMORY_SEAL_STATUSES),
        total: nonNegativeInteger,
        valid: nonNegativeInteger,
        unsealed: nonNegativeInteger,
        legacy: nonNegativeInteger,
        tampered: nonNegativeInteger,
        keyMissing: nonNegativeInteger,
        findings: {
          type: 'array',
          items: closed({ memoryId: string, status: enumOf(['tampered', 'key_missing']), reason: string }, ['memoryId', 'status', 'reason']),
        },
      },
      ['status', 'total', 'valid', 'unsealed', 'legacy', 'tampered', 'keyMissing', 'findings'],
    ),
  ),
  TraceLedgerVerificationReport: root(
    closed(
      {
        runId: string,
        status: enumOf(LEDGER_VERIFICATION_STATUSES),
        entries: nonNegativeInteger,
        findings: {
          type: 'array',
          items: closed({ entrySeq: nullable(integer), eventSeq: nullable(integer), reason: string }, ['entrySeq', 'eventSeq', 'reason']),
        },
      },
      ['runId', 'status', 'entries', 'findings'],
    ),
  ),
  TraceAttestationEvidence: root(
    closed(
      {
        runId: string,
        ledger: closed(
          {
            status: enumOf(LEDGER_VERIFICATION_STATUSES),
            entries: nonNegativeInteger,
            lastMutationSeq: nonNegativeInteger,
            tailMac: nullable(string),
            findingsCount: nonNegativeInteger,
          },
          ['status', 'entries', 'lastMutationSeq', 'tailMac', 'findingsCount'],
        ),
        verifiedChecks: {
          type: 'array',
          items: closed(
            {
              conditionId: string,
              command: string,
              exitCode: integer,
              outcome: string,
              eventSeq: nonNegativeInteger,
              mutationSeq: nonNegativeInteger,
              ledgerSeq: nonNegativeInteger,
              ledgerMac: nullable(string),
              screenshotSha256: string,
            },
            ['conditionId', 'command', 'outcome', 'eventSeq', 'mutationSeq', 'ledgerSeq', 'ledgerMac'],
          ),
        },
        boundary: closed(
          {
            sandbox: string,
            sandboxNetwork: string,
            permissionMode: string,
            policyDigest: string,
          },
          ['sandbox', 'sandboxNetwork', 'permissionMode', 'policyDigest'],
        ),
        sovereignConsultations: {
          type: 'array',
          items: closed({ payloadSha256: string, detail: string }, ['payloadSha256', 'detail']),
        },
      },
      ['runId', 'ledger', 'verifiedChecks', 'boundary'],
    ),
  ),
  ReflectionResponse: root(closed({ job: nullable(reflectionJobView) }, ['job'])),
  RunAnsweredBy: root(
    closed(
      {
        answeredBy: {
          type: 'array',
          items: closed({ target: string, adapter: { type: 'string' }, upstreamModel: { type: 'string' }, answers: { enum: ['model', 'script', 'unknown'] } }, ['target', 'answers']),
        },
      },
      ['answeredBy'],
    ),
  ),
  RunReflection: root(closed({ job: nullable(reflectionJobView), charges: { type: 'array', items: contextChargeView }, queuedAhead: nonNegativeInteger }, ['job', 'charges', 'queuedAhead'])),
  MemoryJudgementsResponse: root(closed({ judgements: { type: 'array', items: memoryJudgementView } }, ['judgements'])),
  MemoryJudgementResponse: root(closed({ judgement: memoryJudgementView }, ['judgement'])),
  MarkMemoryJudgementsShownRequest: root(closed({ memoryIds: { type: 'array', items: string } }, ['memoryIds'])),
  PromoteMemoryRequest: root(closed({ skill: string }, ['skill'])),
  PromoteMemoryResponse: root(closed({ path: string }, ['path'])),
  AddMemoryRequest: root(
    closed(
      {
        text: { type: 'string', minLength: 1 },
        scope: memoryScope,
        project: { type: 'string', minLength: 1 },
        kind: enumOf(MEMORY_KINDS),
        paths: { type: 'array', items: { type: 'string', minLength: 1 } },
      },
      ['text', 'scope'],
    ),
  ),
  GuidelineView: root(guidelineView),
  GuidelinesResponse: root(closed({ current: nullable(guidelineView), guidelines: { type: 'array', items: guidelineView } }, ['current', 'guidelines'])),
  GuidelineResponse: root(closed({ guideline: guidelineView }, ['guideline'])),
  AdoptGuidelineRequest: root(
    closed({ text: { type: 'string', minLength: 1, pattern: GUIDELINE_TEXT_PATTERN }, parent: nullable({ type: 'integer', minimum: 1 }), report: { type: 'object' } }, ['text', 'parent', 'report']),
  ),
  RecordContextChargeRequest: root(
    closed(
      {
        purpose: constant('guideline'),
        project: { type: 'string', minLength: 1 },
        model: { type: 'string', minLength: 1 },
        inputTokens: nonNegativeInteger,
        outputTokens: nonNegativeInteger,
        totalTokens: nonNegativeInteger,
        detail: newBilledDetail,
      },
      ['purpose', 'project', 'model', 'inputTokens', 'outputTokens', 'totalTokens'],
    ),
  ),
  ContextChargeResponse: root(closed({ charge: contextChargeView }, ['charge'])),
  SuggestionRequest: root(closed({ runId: { type: 'string', minLength: 1 } }, ['runId'])),
  SuggestionResponse: root(closed({ suggestion: nullable(string) }, ['suggestion'])),
  GoverningFactView: root(governingFactView),
  AddRuleRequest: root(
    closed(
      {
        kind: enumOf(GOVERNING_KINDS),
        target: { type: 'string', minLength: 1 },
        text: { type: 'string', minLength: 1 },
        scope: governingScope,
        validUntil: nullable(integer),
        supersedes: { type: 'array', items: string },
        enforcement: nullable(governingEnforcement),
      },
      ['kind', 'target', 'text', 'scope'],
    ),
  ),
  RuleAddResponse: root(closed({ fact: governingFactView, size: { type: 'array', items: ruleSize }, warnings: { type: 'array', items: string } }, ['fact', 'size', 'warnings'])),
  RuleResponse: root(closed({ fact: governingFactView }, ['fact'])),
  RulesResponse: root(closed({ facts: { type: 'array', items: governingFactView } }, ['facts'])),
  PolicyVerifyRequest: root(closed({ project: string, mode: permissionMode, secrets: { type: 'array', items: string }, mandate: string }, ['project', 'secrets'])),
  PolicyVerifyResponse: root(
    closed({ fingerprint: string, stored: boolean, exitCode: integer, text: string, findings: { type: 'object', properties: { exitCode: integer }, required: ['exitCode'] } }, ['fingerprint', 'stored', 'exitCode', 'text', 'findings']),
  ),
  PolicyGovernanceResponse: root(
    closed(
      {
        rules: { type: 'array', items: closed({ id: string, behavior: enumOf(GOVERNING_ENFORCEMENT_BEHAVIORS), rule: string }, ['id', 'behavior', 'rule']) },
        textOnly: { type: 'array', items: governingFactView },
      },
      ['rules', 'textOnly'],
    ),
  ),
  ErrorBody: root(
    closed(
      {
        error: closed(
          {
            type: string,
            code: string,
            message: string,
            param: string,
            measuring: closed({ fields: { type: 'array', items: string }, step: nullable(string), elapsed_seconds: nonNegativeInteger, declaration: string }, ['fields', 'step', 'elapsed_seconds', 'declaration']),
          },
          ['type', 'code', 'message'],
        ),
      },
      ['error'],
    ),
  ),
  PublicRunEvent: root({ type: 'object', oneOf: [...EVENT_TYPES.map(publicEventVariant), publicOpaqueVariant()] }),
  ReportPage: root(
    closed(
      {
        rows: { type: 'array', items: runFactsView, maxItems: REPORT_PAGE_ROWS },
        unavailable: { type: 'array', items: closed({ runId: string, rootRunId: string }, ['runId', 'rootRunId']), maxItems: REPORT_PAGE_ROWS },
        nextCursor: nullable(string),
      },
      ['rows', 'unavailable', 'nextCursor'],
    ),
  ),
  ReportRecomputePage: root(
    closed(
      {
        rows: { type: 'array', items: runFactsView, maxItems: REPORT_PAGE_ROWS },
        refused: { type: 'array', items: string, maxItems: REPORT_PAGE_ROWS },
      },
      ['rows', 'refused'],
    ),
  ),
  SessionUndoRequest: root(
    closed({ turns: boundedInteger(1, 100), scope: enumOf(UNDO_SCOPES), dryRun: boolean, redo: boolean }, []),
  ),
  SessionUndoResponse: root(
    closed(
      {
        dryRun: boolean,
        scope: enumOf(UNDO_SCOPES),
        turns: boundedInteger(1, 100),
        targetRunIds: { type: 'array', items: string },
        preservedRunsCount: nonNegativeInteger,
        revertedFiles: {
          type: 'array',
          items: closed({ path: string, action: enumOf(UNDO_FILE_ACTIONS), reason: string }, ['path', 'action']),
        },
        newSessionId: nullable(string),
        summary: string,
      },
      ['dryRun', 'scope', 'turns', 'targetRunIds', 'preservedRunsCount', 'revertedFiles', 'newSessionId', 'summary'],
    ),
  ),
  SessionForkRequest: root(
    closed(
      {
        fromRunId: { type: 'string', minLength: 1 },
        keepTurns: nonNegativeInteger,
        summarizeDropped: boolean,
        restoreFiles: boolean,
        name: { type: 'string', minLength: 1, maxLength: SESSION_NAME_MAX_CHARS },
        dryRun: boolean,
      },
      [],
    ),
  ),
  SessionForkResponse: root(
    closed(
      {
        dryRun: boolean,
        sourceSessionId: string,
        forkedSessionId: nullable(string),
        keptRunsCount: nonNegativeInteger,
        droppedRunsCount: nonNegativeInteger,
        branchSummary: nullable(string),
        revertedFiles: {
          type: 'array',
          items: closed({ path: string, action: enumOf(UNDO_FILE_ACTIONS), reason: string }, ['path', 'action']),
        },
        summary: string,
      },
      ['dryRun', 'sourceSessionId', 'forkedSessionId', 'keptRunsCount', 'droppedRunsCount', 'branchSummary', 'summary'],
    ),
  ),
  WorktreeActionRequest: root(
    closed(
      {
        action: enumOf(WORKTREE_ACTIONS),
        name: { type: 'string', minLength: 1 },
        baseRef: { type: 'string', minLength: 1 },
        path: { type: 'string', minLength: 1 },
        prompt: { type: 'string', minLength: 1 },
        force: boolean,
        dryRun: boolean,
        includePullRequests: boolean,
      },
      ['action'],
    ),
  ),
  WorktreeActionResponse: root(
    closed(
      {
        action: enumOf(WORKTREE_ACTIONS),
        root: string,
        dryRun: boolean,
        createdPath: string,
        removedPath: string,
        appliedBranch: string,
        laneSessionId: string,
        laneRunId: string,
        conflictedFiles: { type: 'array', items: string },
        prunedCount: nonNegativeInteger,
        worktrees: {
          type: 'array',
          items: closed(
            {
              path: string,
              branch: nullable(string),
              head: string,
              bare: boolean,
              detached: boolean,
              dirty: boolean,
              managed: boolean,
              activeSessionIds: { type: 'array', items: string },
              pr: nullable(
                closed({ number: nonNegativeInteger, state: string, title: string, url: string, checks: string }, ['number', 'state', 'title', 'url']),
              ),
              changedFilesCount: nonNegativeInteger,
              addedLines: nonNegativeInteger,
              removedLines: nonNegativeInteger,
              referencingCallersCount: nonNegativeInteger,
              proofPassed: nullable(boolean),
              proofSummary: nullable(string),
              diffPreview: string,
              activeRunStatus: nullable(string),
            },
            ['path', 'branch', 'head', 'bare', 'detached', 'dirty', 'managed', 'activeSessionIds'],
          ),
        },
        summary: string,
      },
      ['action', 'root', 'worktrees', 'summary'],
    ),
  ),
  McpQuotaStatusResponse: root(
    closed(
      {
        maxMemoryMb: nonNegativeInteger,
        idleReapMs: nonNegativeInteger,
        totalRssMb: { type: 'number', minimum: 0 },
        servers: {
          type: 'array',
          items: closed(
            {
              name: string,
              poolSessionKey: string,
              transport: enumOf(['stdio', 'http']),
              connected: boolean,
              pid: nullable(integer),
              rssMb: nullable({ type: 'number', minimum: 0 }),
              maxMemoryMb: nonNegativeInteger,
              overMemoryBound: boolean,
              idleMs: nullable(nonNegativeInteger),
              idleReapMs: nonNegativeInteger,
              idleEligible: boolean,
              lastActivityAt: nullable(integer),
            },
            ['name', 'poolSessionKey', 'transport', 'connected', 'pid', 'rssMb', 'maxMemoryMb', 'overMemoryBound', 'idleMs', 'idleReapMs', 'idleEligible', 'lastActivityAt'],
          ),
        },
      },
      ['maxMemoryMb', 'idleReapMs', 'totalRssMb', 'servers'],
    ),
  ),
  McpReapRequest: root(
    closed({ server: { type: 'string', minLength: 1 }, reason: enumOf(MCP_REAP_REASONS) }, []),
  ),
  McpReapResponse: root(
    closed(
      {
        reaped: {
          type: 'array',
          items: closed(
            { name: string, poolSessionKey: string, reason: string, rssMb: nullable({ type: 'number', minimum: 0 }) },
            ['name', 'poolSessionKey', 'reason', 'rssMb'],
          ),
        },
        remainingConnected: nonNegativeInteger,
        summary: string,
      },
      ['reaped', 'remainingConnected', 'summary'],
    ),
  ),
  AdvisorConsultRequest: root(
    closed(
      {
        question: PROMPT_TEXT,
        context: { type: 'string', maxLength: PROMPT_TEXT_MAX_CHARS },
        runId: { type: 'string', minLength: 1 },
        focusFiles: { type: 'array', maxItems: 5, items: { type: 'string', minLength: 1 } },
        fromStall: boolean,
        sovereign: boolean,
        dryRun: boolean,
      },
      [],
    ),
  ),
  AdvisorConsultResponse: root(
    closed(
      {
        model: string,
        advice: string,
        attachedFiles: { type: 'array', items: string },
        inputTokens: nonNegativeInteger,
        outputTokens: nonNegativeInteger,
        totalTokens: nonNegativeInteger,
        costUsd: nullable({ type: 'number', minimum: 0 }),
        sovereign: boolean,
        dryRun: boolean,
        sovereignReceipt: closed(
          {
            status: enumOf(SOVEREIGN_PROOF_STATUSES),
            solver: string,
            payloadSha256: string,
            checkedConfidentialCount: nonNegativeInteger,
            redactedLiteralsCount: nonNegativeInteger,
            alphaRenamedSymbolsCount: nonNegativeInteger,
            anonymizedModulesCount: nonNegativeInteger,
            rawBytes: nonNegativeInteger,
            declassifiedBytes: nonNegativeInteger,
            tokenReductionRatio: { type: 'number', minimum: 0, maximum: 1 },
            leakedWitness: string,
          },
          [
            'status',
            'solver',
            'payloadSha256',
            'checkedConfidentialCount',
            'redactedLiteralsCount',
            'alphaRenamedSymbolsCount',
            'anonymizedModulesCount',
            'rawBytes',
            'declassifiedBytes',
            'tokenReductionRatio',
          ],
        ),
      },
      ['model', 'advice', 'inputTokens', 'outputTokens', 'totalTokens', 'costUsd'],
    ),
  ),
  JobWatchRequest: root(
    closed(
      {
        pattern: { type: 'string', minLength: 1 },
        timeoutMs: boundedInteger(100, 120_000),
        maxMatches: boundedInteger(1, 200),
        fromOffset: nonNegativeInteger,
      },
      [],
    ),
  ),
  JobWatchResponse: root(
    closed(
      {
        jobId: string,
        outcome: enumOf(JOB_WATCH_OUTCOMES),
        status: storedEnumOf(JOB_STATUSES),
        exitCode: integer,
        signal: string,
        matches: { type: 'array', items: string },
        nextOffset: nonNegativeInteger,
        totalBytes: nonNegativeInteger,
        summary: string,
      },
      ['jobId', 'outcome', 'status', 'matches', 'nextOffset', 'totalBytes', 'summary'],
    ),
  ),
  CodeGraphRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
        focusPaths: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1 } },
        sinceHead: boolean,
        maxFiles: boundedInteger(1, 2000),
        includeSkeleton: boolean,
        useLsp: boolean,
      },
      ['cwd'],
    ),
  ),
  CodeGraphResponse: root(
    closed(
      {
        root: string,
        graphDigest: string,
        scannedFilesCount: nonNegativeInteger,
        totalSymbolsCount: nonNegativeInteger,
        exportedSymbolsCount: nonNegativeInteger,
        edgesCount: nonNegativeInteger,
        rawBytes: nonNegativeInteger,
        skeletonBytes: nonNegativeInteger,
        estimatedRawTokens: nonNegativeInteger,
        estimatedSkeletonTokens: nonNegativeInteger,
        tokenReductionRatio: { type: 'number', minimum: 0, maximum: 1 },
        modules: {
          type: 'array',
          items: closed(
            {
              path: string,
              language: string,
              sha256: string,
              rawBytes: nonNegativeInteger,
              skeletonBytes: nonNegativeInteger,
              imports: { type: 'array', items: string },
              importers: { type: 'array', items: string },
              symbols: {
                type: 'array',
                items: closed(
                  {
                    id: string,
                    name: string,
                    kind: enumOf(CODE_GRAPH_SYMBOL_KINDS),
                    exported: boolean,
                    signature: string,
                    startLine: { type: 'integer', minimum: 1 },
                    endLine: { type: 'integer', minimum: 1 },
                    signatureSha256: string,
                    bodySha256: string,
                    source: enumOf(CODE_GRAPH_SYMBOL_SOURCES),
                  },
                  ['id', 'name', 'kind', 'exported', 'signature', 'startLine', 'endLine', 'signatureSha256', 'bodySha256', 'source'],
                ),
              },
            },
            ['path', 'language', 'sha256', 'rawBytes', 'skeletonBytes', 'imports', 'importers', 'symbols'],
          ),
        },
        edges: {
          type: 'array',
          items: closed(
            {
              from: string,
              to: string,
              specifier: string,
              resolved: boolean,
              symbols: { type: 'array', items: string },
            },
            ['from', 'to', 'specifier', 'resolved', 'symbols'],
          ),
        },
        delta: codeGraphDeltaViewSchema,
        skeleton: nullable(string),
        summary: string,
      },
      ['root', 'graphDigest', 'scannedFilesCount', 'totalSymbolsCount', 'exportedSymbolsCount', 'edgesCount', 'rawBytes', 'skeletonBytes', 'estimatedRawTokens', 'estimatedSkeletonTokens', 'tokenReductionRatio', 'modules', 'edges', 'delta', 'skeleton', 'summary'],
    ),
  ),
  OracleListRequest: root(closed({ cwd: { type: 'string', minLength: 1 } }, ['cwd'])),
  OracleListResponse: root(
    closed(
      {
        root: string,
        storePath: string,
        rules: { type: 'array', items: codeGraphOracleRuleViewSchema },
        activeCount: nonNegativeInteger,
        demotedCount: nonNegativeInteger,
        candidateCount: nonNegativeInteger,
        summary: string,
      },
      ['root', 'storePath', 'rules', 'activeCount', 'demotedCount', 'candidateCount', 'summary'],
    ),
  ),
  OracleEvolveRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
        maxCommits: boundedInteger(2, 100),
        maxFiles: boundedInteger(1, 2000),
        dryRun: boolean,
      },
      ['cwd'],
    ),
  ),
  OracleEvolveResponse: root(
    closed(
      {
        root: string,
        storePath: string,
        dryRun: boolean,
        commitsScanned: nonNegativeInteger,
        candidatesMined: nonNegativeInteger,
        promotedCount: nonNegativeInteger,
        demotedCount: nonNegativeInteger,
        rules: { type: 'array', items: codeGraphOracleRuleViewSchema },
        summary: string,
      },
      ['root', 'storePath', 'dryRun', 'commitsScanned', 'candidatesMined', 'promotedCount', 'demotedCount', 'rules', 'summary'],
    ),
  ),
  OracleCheckRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
        sinceHead: boolean,
        maxFiles: boundedInteger(1, 2000),
        includeInactive: boolean,
      },
      ['cwd'],
    ),
  ),
  OracleCheckResponse: root(
    closed(
      {
        root: string,
        passed: boolean,
        activeRulesCount: nonNegativeInteger,
        violations: { type: 'array', items: codeGraphOracleViolationViewSchema },
        delta: codeGraphDeltaViewSchema,
        summary: string,
      },
      ['root', 'passed', 'activeRulesCount', 'violations', 'delta', 'summary'],
    ),
  ),
  OracleMutateRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
        ruleId: { type: 'string', minLength: 1 },
        action: enumOf(CODE_GRAPH_ORACLE_ACTIONS),
      },
      ['cwd', 'ruleId', 'action'],
    ),
  ),
  OracleMutateResponse: root(
    closed(
      {
        root: string,
        storePath: string,
        rule: codeGraphOracleRuleViewSchema,
        summary: string,
      },
      ['root', 'storePath', 'rule', 'summary'],
    ),
  ),
  AppProofRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
        action: enumOf(APP_PROOF_ACTIONS),
        label: string,
        url: string,
        htmlFile: string,
        steps: { type: 'array', items: appProofStepSchema },
        viewport: closed(
          {
            width: boundedInteger(320, 2560),
            height: boundedInteger(240, 2000),
          },
          [],
        ),
        proofId: string,
        lane: { type: 'string', minLength: 1 },
        out: string,
        dryRun: boolean,
      },
      ['cwd'],
    ),
  ),
  AppProofResponse: root(
    closed(
      {
        root: string,
        dryRun: boolean,
        passed: boolean,
        summary: string,
        proof: appProofRecordViewSchema,
        proofs: { type: 'array', items: appProofRecordViewSchema },
        changes: workspaceChangesResponseBodySchema,
        writtenPath: string,
      },
      ['root', 'passed', 'summary'],
    ),
  ),
  WorkspaceChangesRequest: root(
    closed(
      {
        cwd: { type: 'string', minLength: 1 },
      },
      ['cwd'],
    ),
  ),
  WorkspaceChangesResponse: root(workspaceChangesResponseBodySchema),
  ...INSPECTOR_REQUEST_SCHEMAS,
  InspectorSnapshot: inspectorSnapshotSchema(memoryView, tokenAnatomy, summaryFidelity),
  InspectorMemorySearchResponse: inspectorMemorySearchResponseSchema(),
} as const satisfies Record<string, JsonSchema>;

type ReducedEventType =
  | 'user.message'
  | 'model.requested'
  | 'run.started'
  | 'context.compacted'
  | 'context.compaction_rejected'
  | 'context.inherited_compacted'
  | 'context.inherited'
  | 'instructions.loaded'
  | 'skill.activated'
  | 'tool.completed';

type PublicPayload =
  | Exclude<RunEventPayload, { type: ReducedEventType }>
  | { type: 'user.message'; text: string; images?: { mediaType: ImageMediaType; byteLength: number }[]; source?: InboxDelivery; attachments?: AttachmentSummary[]; shell?: UserShellRecord[]; peerSender?: PeerSenderMetadata }
  | (Omit<Extract<RunEventPayload, { type: 'tool.completed' }>, 'images'> & { images?: { mediaType: ImageMediaType; byteLength: number }[] })
  | { type: 'model.requested'; step: number; attempt: number; digest: string; anatomy?: TokenAnatomy; prefix?: Extract<RunEventPayload, { type: 'model.requested' }>['prefix'] }
  | { type: 'run.started'; attempt: number }
  | { type: 'context.compacted'; summary: string; replacedThroughSeq: number; source?: SummarySource; fidelity?: SummaryFidelity; guidelineVersion?: number; tokensBefore?: number; tokensAfter?: number; tokensAfterEstimated?: true }
  | { type: 'context.compaction_rejected'; step?: number; attempt?: number }
  | { type: 'context.inherited_compacted'; fromRunId: string; summary: string; replacedThroughSeq: number; tokensBefore?: number; tokensAfter?: number; tokensAfterEstimated?: true }
  | {
      type: 'context.inherited';
      fromRunId: string;
      fromLastSeq: number;
      itemCount: number;
      nextItemSeq: number;
      summaryThroughSeq?: number;
      closures: { callId: string; effect: 'not_executed' | 'unknown'; announced: boolean }[];
      partialMessage: boolean;
      markers: { kind: 'interrupted' | 'unprocessed' | 'dropped' | 'mode_changed' }[];
      digest: string;
    }
  | { type: 'instructions.loaded'; path: string }
  | { type: 'skill.activated'; name: string };

type PublicRunEnvelope = Omit<RunEventEnvelope, 'leaseToken'>;

export type PublicRunEvent =
  | (PublicPayload extends infer Payload ? (Payload extends unknown ? Payload & PublicRunEnvelope : never) : never)
  | SessionEvent;

const inheritedCountsOf = (event: Extract<RunEvent, { type: 'context.inherited' }>): { itemCount: number; summaryThroughSeq?: number } => {
  if (isInheritedReference(event)) return { itemCount: event.itemCount };
  const { history, summary } = event;
  return { itemCount: history.length, ...(summary === undefined ? {} : { summaryThroughSeq: summary.replacedThroughSeq }) };
};

export type OpaqueEvent = {
  opaque: true;
  type: string;
  id: number;
  runId: string | null;
  sessionId: string;
  seq: number | null;
  step: number | null;
  createdAt: number;
  payload: Record<string, unknown>;
};

export type PublicOpaqueEvent = {
  opaque: true;
  type: string;
  id: number;
  runId?: string;
  sessionId: string;
  seq?: number;
  step?: number;
  createdAt: number;
  payload: Record<string, unknown>;
};

export type PublicStreamEvent = PublicRunEvent | PublicOpaqueEvent;

export const isOpaqueEvent = (event: PublicStreamEvent): event is PublicOpaqueEvent => 'opaque' in event;

const toPublicOpaqueEvent = (event: OpaqueEvent): PublicOpaqueEvent => {
  const { opaque, type, id, runId, sessionId, seq, step, createdAt, payload } = event;
  return { opaque, type, id, ...(runId === null ? {} : { runId }), sessionId, ...(seq === null ? {} : { seq }), ...(step === null ? {} : { step }), createdAt, payload };
};

export type PublicEventOf<E extends RunEvent | SessionEvent | OpaqueEvent> = E extends OpaqueEvent ? PublicOpaqueEvent : PublicRunEvent;

export const toPublicRunEvent = <E extends RunEvent | SessionEvent | OpaqueEvent>(event: E): PublicEventOf<E> => {
  const stored: RunEvent | SessionEvent | OpaqueEvent = event;
  const visible = 'opaque' in stored ? toPublicOpaqueEvent(stored) : toPublicKnownEvent(stored);
  return visible as PublicEventOf<E>;
};

const toPublicKnownEvent = (event: RunEvent | SessionEvent): PublicRunEvent => {
  if (!('runId' in event)) return event;
  const { id, runId, sessionId, seq, step, createdAt } = event;
  const envelope = { id, runId, sessionId, seq, step, createdAt };
  switch (event.type) {
    case 'user.message':
      return {
        ...envelope,
        type: event.type,
        text: event.text,
        ...(event.images === undefined ? {} : { images: event.images.map((image) => ({ mediaType: image.mediaType, byteLength: base64ByteLength(image.data) })) }),
        ...(event.source === undefined ? {} : { source: event.source }),
        ...(event.attachments === undefined ? {} : { attachments: event.attachments.map(attachmentSummaryOf) }),
        ...(event.shell === undefined ? {} : { shell: event.shell }),
        ...(event.peerSender === undefined ? {} : { peerSender: event.peerSender }),
      };
    case 'model.requested':
      return {
        ...envelope,
        type: event.type,
        step: event.step,
        attempt: event.attempt,
        digest: event.digest,
        ...(event.anatomy === undefined ? {} : { anatomy: event.anatomy }),
        ...(event.prefix === undefined ? {} : { prefix: event.prefix }),
      };
    case 'run.started':
      return { ...envelope, type: event.type, attempt: event.attempt };
    case 'context.compacted':
      return {
        ...envelope,
        type: event.type,
        summary: event.summary,
        replacedThroughSeq: event.replacedThroughSeq,
        ...(event.source === undefined ? {} : { source: event.source }),
        ...(event.fidelity === undefined ? {} : { fidelity: event.fidelity }),
        ...(event.guidelineVersion === undefined ? {} : { guidelineVersion: event.guidelineVersion }),
        ...(event.tokensBefore === undefined ? {} : { tokensBefore: event.tokensBefore }),
        ...(event.tokensAfter === undefined ? {} : { tokensAfter: event.tokensAfter }),
        ...(event.tokensAfterEstimated === undefined ? {} : { tokensAfterEstimated: event.tokensAfterEstimated }),
      };
    case 'context.compaction_rejected':
      return { ...envelope, type: event.type, ...(event.attempt === undefined ? {} : { attempt: event.attempt }) };
    case 'context.inherited_compacted':
      return {
        ...envelope,
        type: event.type,
        fromRunId: event.fromRunId,
        summary: event.summary,
        replacedThroughSeq: event.replacedThroughSeq,
        ...(event.tokensBefore === undefined ? {} : { tokensBefore: event.tokensBefore }),
        ...(event.tokensAfter === undefined ? {} : { tokensAfter: event.tokensAfter }),
        ...(event.tokensAfterEstimated === undefined ? {} : { tokensAfterEstimated: event.tokensAfterEstimated }),
      };
    case 'context.inherited':
      return {
        ...envelope,
        type: event.type,
        fromRunId: event.fromRunId,
        fromLastSeq: event.fromLastSeq,
        ...inheritedCountsOf(event),
        nextItemSeq: event.nextItemSeq,
        closures: event.closures.map(({ callId, effect, announced }) => ({ callId, effect, announced })),
        partialMessage: event.partial !== undefined,
        markers: event.markers.map(({ kind }) => ({ kind })),
        digest: event.digest,
      };
    case 'instructions.loaded':
      return { ...envelope, type: event.type, path: event.path };
    case 'skill.activated':
      return { ...envelope, type: event.type, name: event.name };
    case 'tool.completed': {
      const { leaseToken: _leaseToken, images, ...visible } = event;
      return {
        ...visible,
        ...(images === undefined ? {} : { images: images.map((image) => ({ mediaType: image.mediaType, byteLength: base64ByteLength(image.data) })) }),
      };
    }
    default: {
      const { leaseToken: _leaseToken, ...visible } = event;
      return visible;
    }
  }
};

export const runApiSchemaName = (schema: JsonSchema): string => {
  const entry = Object.entries(RUN_API_SCHEMAS).find(([, candidate]) => candidate === schema);
  if (entry === undefined) throw new Error('the schema is not one of RUN_API_SCHEMAS');
  return entry[0];
};

export type SessionSummaryActivity = 'running' | 'waiting';

export type SessionSummaryView = {
  id: string;
  createdAt: number;
  runs: number;
  firstPrompt: string;
  activeRunId?: string;
  activity?: SessionSummaryActivity;
  activeRunLastSeq?: number;
};

export type SessionSummariesResponse = { sessions: SessionSummaryView[] };

export const PERSON_CAPABILITY_HEADER = 'momonga-person-capability';

export const SURFACE_HEADER = 'momonga-surface';
