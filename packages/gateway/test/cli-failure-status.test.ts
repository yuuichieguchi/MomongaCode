import { describe, expect, it } from 'vitest';
import { cliFailureStatusOf, refusesRequests, retryAfterMsOfResetsAt } from '../src/adapters/cli-subprocess/cli-failure.ts';
import type { CliFailureFacts } from '../src/adapters/cli-subprocess/cli-failure.ts';

const NOW_MS = 1_800_000_000_000;

const NO_FACTS: CliFailureFacts = {
  assistantError: undefined,
  assistantApiError: undefined,
  resultApiError: undefined,
  resultApiStatus: undefined,
  refused: false,
  detail: '',
  spawnCode: undefined,
};

const facts = (overrides: Partial<CliFailureFacts>): CliFailureFacts => ({ ...NO_FACTS, ...overrides });

const USAGE_TEXT = "You've hit your session limit · resets 3:45pm";
const CAPACITY_TEXT = 'API Error: Request rejected (429) · this may be a temporary capacity issue.';

type StatusRow = [name: string, overrides: Partial<CliFailureFacts>, status: 429 | 401 | 403 | 503 | 'missing'];

const STATUS_ROWS: readonly StatusRow[] = [
  ['nothing at all', {}, 503],
  ['a missing program', { spawnCode: 'ENOENT' }, 'missing'],
  ['a missing program with every usage mark', { spawnCode: 'ENOENT', assistantError: 'rate_limit', assistantApiError: 'usage_limit_reached', resultApiError: 'usage_limit_reached', resultApiStatus: 429, refused: true, detail: USAGE_TEXT }, 'missing'],
  ['another spawn code', { spawnCode: 'EACCES' }, 503],
  ['assistant api_error usage_limit_reached', { assistantError: 'rate_limit', assistantApiError: 'usage_limit_reached' }, 429],
  ['assistant api_error usage_limit_reached with no assistant error', { assistantApiError: 'usage_limit_reached' }, 429],
  ['assistant api_error model_requires_usage_credits', { assistantError: 'rate_limit', assistantApiError: 'model_requires_usage_credits' }, 429],
  ['result api_error usage_limit_reached only', { resultApiError: 'usage_limit_reached' }, 429],
  ['result api_error model_requires_usage_credits only', { resultApiError: 'model_requires_usage_credits' }, 429],
  ['result api_error usage_limit_reached beside assistant error authentication_failed', { assistantError: 'authentication_failed', resultApiError: 'usage_limit_reached' }, 429],
  ['assistant api_error of another kind with error rate_limit', { assistantError: 'rate_limit', assistantApiError: 'overloaded' }, 503],
  ['assistant error authentication_failed', { assistantError: 'authentication_failed' }, 401],
  ['assistant error authentication_failed with a usage text', { assistantError: 'authentication_failed', detail: USAGE_TEXT }, 401],
  ['assistant error oauth_org_not_allowed', { assistantError: 'oauth_org_not_allowed' }, 403],
  ['assistant error account_on_hold', { assistantError: 'account_on_hold' }, 403],
  ['assistant error billing_error', { assistantError: 'billing_error', detail: 'Credit balance is too low' }, 403],
  ['assistant error rate_limit alone', { assistantError: 'rate_limit' }, 503],
  ['assistant error rate_limit with the capacity text and result status 429', { assistantError: 'rate_limit', resultApiStatus: 429, detail: CAPACITY_TEXT }, 503],
  ['assistant error rate_limit with a usage text', { assistantError: 'rate_limit', detail: USAGE_TEXT }, 503],
  ['assistant error rate_limit with a refusing event and status 429', { assistantError: 'rate_limit', refused: true, resultApiStatus: 429 }, 503],
  ['assistant error rate_limit with an auth text', { assistantError: 'rate_limit', detail: 'Not logged in. Please sign in' }, 503],
  ['assistant error unknown', { assistantError: 'server_error', detail: USAGE_TEXT }, 503],
  ['assistant error invalid_request with result status 401', { assistantError: 'invalid_request', resultApiStatus: 401 }, 503],
  ['a refusing event and result status 429', { refused: true, resultApiStatus: 429 }, 429],
  ['a refusing event and result status 500', { refused: true, resultApiStatus: 500 }, 503],
  ['a refusing event and no result status', { refused: true, detail: 'boom' }, 503],
  ['a refusing event with an auth text', { refused: true, detail: 'Not logged in. Please sign in' }, 401],
  ['result status 429 without a refusing event', { resultApiStatus: 429, detail: 'Something went wrong' }, 503],
  ['result status 429 without a refusing event and with the capacity text', { resultApiStatus: 429, detail: CAPACITY_TEXT }, 503],
  ['result status 401', { resultApiStatus: 401, detail: 'Something went wrong' }, 401],
  ['result status 403', { resultApiStatus: 403, detail: 'Something went wrong' }, 403],
  ['result status 401 over a usage text', { resultApiStatus: 401, detail: USAGE_TEXT }, 401],
  ['result status 403 over an auth text', { resultApiStatus: 403, detail: 'Not logged in. Please sign in' }, 403],
  ['result status 500', { resultApiStatus: 500, detail: 'Something went wrong' }, 503],
  ['the session limit text', { detail: USAGE_TEXT }, 429],
  ['the weekly limit text', { detail: "You've reached your weekly limit" }, 429],
  ['the extra usage text', { detail: "You're out of extra usage" }, 429],
  ['the org out of usage text', { detail: 'Your org is out of usage · contact your admin' }, 429],
  ['the Opus usage credits text', { detail: 'Opus 5 requires usage credits.' }, 429],
  ['the Sonnet usage credits text', { detail: 'Sonnet 5.5 requires usage credits.' }, 429],
  ['the session limit text after leading spaces', { detail: "  You've hit your session limit" }, 429],
  ['the older usage limit reached text', { detail: 'Claude AI usage limit reached|1700000000' }, 429],
  ['the older quota text', { detail: 'Monthly QUOTA exhausted' }, 429],
  ['the capacity text', { detail: CAPACITY_TEXT }, 503],
  ['rate limit exceeded', { detail: 'rate limit exceeded' }, 503],
  ['Too Many Requests', { detail: 'Too Many Requests' }, 503],
  ['HTTP 429', { detail: 'HTTP 429' }, 503],
  ['a usage credits text of an unlisted model', { detail: 'Gemini 3 requires usage credits.' }, 503],
  ['auth text', { detail: 'Not logged in. Please sign in' }, 401],
  ['eligibility text', { detail: '403 subscription not eligible' }, 403],
  ['other text', { detail: 'upstream overloaded' }, 503],
];

describe('cliFailureStatusOf gives a claude CLI failure the HTTP status it stands for (sign-in.md 13.9 Classification)', () => {
  it.each(STATUS_ROWS)('%s is %s', (_name, overrides, status) => {
    expect(cliFailureStatusOf(facts(overrides))).toBe(status);
  });
});

describe('refusesRequests is true only for a rejected window that no overage serves (sign-in.md 13.9 Reading)', () => {
  it.each([
    ['rejected with no overage fields', { status: 'rejected', resetsAt: 1_800_003_600, rateLimitType: 'five_hour' }, true],
    ['rejected with overageStatus rejected', { status: 'rejected', overageStatus: 'rejected' }, true],
    ['rejected with isUsingOverage false', { status: 'rejected', isUsingOverage: false, overageStatus: 'rejected' }, true],
    ['rejected with overageInUse false', { status: 'rejected', overageInUse: false }, true],
    ['rejected with isUsingOverage the string true', { status: 'rejected', isUsingOverage: 'true' }, true],
    ['rejected with overageStatus allowed', { status: 'rejected', overageStatus: 'allowed' }, false],
    ['rejected with overageStatus allowed_warning', { status: 'rejected', overageStatus: 'allowed_warning' }, false],
    ['rejected with isUsingOverage true', { status: 'rejected', isUsingOverage: true }, false],
    ['rejected with overageInUse true', { status: 'rejected', overageInUse: true }, false],
    ['rejected with the overage of the 2.1.333 program', { status: 'rejected', resetsAt: 1_800_003_600, rateLimitType: 'five_hour', isUsingOverage: true, overageStatus: 'allowed' }, false],
    ['allowed', { status: 'allowed' }, false],
    ['allowed_warning', { status: 'allowed_warning' }, false],
    ['no status', {}, false],
  ] as Array<[string, Record<string, unknown>, boolean]>)('%s is %s', (_name, info, expected) => {
    expect(refusesRequests(info)).toBe(expected);
  });
});

describe('retryAfterMsOfResetsAt turns the unix-seconds resetsAt of a rejected rate_limit_event into a wait (sign-in.md 13.9 Reset)', () => {
  it.each([
    [1_800_003_600, 3_600_000],
    [1_800_000_001, 1000],
    [1_800_086_400, 86_400_000],
  ])('resetsAt %s at now 1_800_000_000_000 is %s ms', (resetsAt, expected) => {
    expect(retryAfterMsOfResetsAt(resetsAt, NOW_MS)).toBe(expected);
  });

  it.each([
    ['the same second as now', 1_800_000_000],
    ['a second in the past', 1_799_999_999],
    ['zero', 0],
    ['a negative number', -1],
    ['absent', undefined],
    ['null', null],
    ['a numeric string', '1800003600'],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['beyond the last valid date', 9_000_000_000_000],
    ['an object', { seconds: 1_800_003_600 }],
  ])('gives no wait for resetsAt %s', (_name, resetsAt) => {
    expect(retryAfterMsOfResetsAt(resetsAt, NOW_MS)).toBeUndefined();
  });
});
