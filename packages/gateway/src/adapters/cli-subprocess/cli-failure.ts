export type CliFailureStatus = 429 | 401 | 403 | 503 | 'missing';

export type CliFailureFacts = {
  assistantError: string | undefined;
  assistantApiError: string | undefined;
  resultApiError: string | undefined;
  resultApiStatus: number | undefined;
  refused: boolean;
  detail: string;
  spawnCode: string | undefined;
};

const AUTH_ERROR_PATTERN = /not\s+logged\s+in|authentication|unauthorized|invalid\s+api\s+key|expired|oauth|401|sign\s+in/i;
const USAGE_REFUSAL_STARTS: readonly string[] = [
  "You've hit your",
  "You've reached your",
  "You're out of usage credits",
  'Your org is out of usage \u00b7 add funds to continue',
  'Your org is out of usage \u00b7 contact your admin',
  "Your seat type doesn't include usage credits",
  "Your seat type doesn't include usage",
  'Your usage allocation has been disabled by your admin',
  "Your group's usage limit is set to $0",
  'Fable 5 requires usage credits',
  "You're out of extra usage",
  "Your seat type doesn't include extra usage",
];
const MODEL_CREDITS_PATTERN = /^(?:Fable|Haiku|Mythos|Opus|Sonnet)(?: [^\u00b7\n]{1,40})? requires usage credits\./;
const OLDER_USAGE_PATTERN = /usage\s*limit|limit\s+reached|quota/i;
const ELIGIBILITY_PATTERN = /not\s+eligible|forbidden|subscription|billing|403|access\s+denied/i;
const MISSING_PROGRAM_CODE = 'ENOENT';
const MS_PER_SECOND = 1000;
const USAGE_LIMIT_MARKS: ReadonlySet<string> = new Set(['usage_limit_reached', 'model_requires_usage_credits']);
const SIGN_IN_ASSISTANT_ERRORS: ReadonlySet<string> = new Set(['authentication_failed']);
const NOT_ELIGIBLE_ASSISTANT_ERRORS: ReadonlySet<string> = new Set(['oauth_org_not_allowed', 'account_on_hold', 'billing_error']);
const OVERAGE_SERVING_STATUSES: ReadonlySet<unknown> = new Set(['allowed', 'allowed_warning']);
const REFUSING_STATUS = 'rejected';

export const refusesRequests = (info: Record<string, unknown>): boolean =>
  info['status'] === REFUSING_STATUS && !OVERAGE_SERVING_STATUSES.has(info['overageStatus']) && info['isUsingOverage'] !== true && info['overageInUse'] !== true;

const isUsageMark = (mark: string | undefined): boolean => mark !== undefined && USAGE_LIMIT_MARKS.has(mark);

const statusOfAssistantError = (assistantError: string): 401 | 403 | 503 => {
  if (SIGN_IN_ASSISTANT_ERRORS.has(assistantError)) return 401;
  if (NOT_ELIGIBLE_ASSISTANT_ERRORS.has(assistantError)) return 403;
  return 503;
};

const statusOfText = (detail: string): 429 | 401 | 403 | 503 => {
  const text = detail.trim();
  if (USAGE_REFUSAL_STARTS.some((start) => text.startsWith(start)) || MODEL_CREDITS_PATTERN.test(text) || OLDER_USAGE_PATTERN.test(text)) return 429;
  if (AUTH_ERROR_PATTERN.test(detail)) return 401;
  if (ELIGIBILITY_PATTERN.test(detail)) return 403;
  return 503;
};

export const cliFailureStatusOf = (facts: CliFailureFacts): CliFailureStatus => {
  if (facts.spawnCode === MISSING_PROGRAM_CODE) return 'missing';
  if (isUsageMark(facts.assistantApiError) || isUsageMark(facts.resultApiError)) return 429;
  if (facts.assistantError !== undefined) return statusOfAssistantError(facts.assistantError);
  if (facts.refused && facts.resultApiStatus === 429) return 429;
  if (facts.resultApiStatus === 401) return 401;
  if (facts.resultApiStatus === 403) return 403;
  return statusOfText(facts.detail);
};

export const retryAfterMsOfResetsAt = (resetsAt: unknown, nowMs: number): number | undefined => {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return undefined;
  const endMs = resetsAt * MS_PER_SECOND;
  if (Number.isNaN(new Date(endMs).getTime())) return undefined;
  const waitMs = endMs - nowMs;
  return waitMs > 0 ? waitMs : undefined;
};
