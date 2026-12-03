import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES, planProfileOf } from '@momonga/config';
import { createFakeClock, createFakeTimers } from '@momonga/testkit';
import type { AdapterContext, ClassifiedError, ProviderAdapter, StreamEvent } from '@momonga/protocol';
import { createCliSubprocessAdapter } from '../src/adapters/cli-subprocess/adapter.ts';
import type { CliChildProcess } from '../src/adapters/cli-subprocess/adapter.ts';

const CLAUDE_PROFILE = planProfileOf(PLAN_PROFILES, 'claude-code');
const CLAUDE_CLI = CLAUDE_PROFILE.externalCli!;
const NOW_MS = 1_800_000_000_000;
const USAGE_MESSAGE = 'Usage limit reached — Review your plan or usage in Claude settings.';
const NOT_ELIGIBLE_MESSAGE = 'Claude Code plan usage is unavailable for the selected account or subscription tier.';

type Script = { lines?: string[]; stderr?: string; code?: number };

const fakeChild = (script: Script): CliChildProcess => {
  const child = new EventEmitter() as unknown as CliChildProcess & EventEmitter;
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdin.resume();
  Object.assign(child, { stdin, stdout, stderr, exitCode: null, signalCode: null });
  child.kill = () => true;
  queueMicrotask(() => {
    if (script.stderr !== undefined) stderr.write(script.stderr);
    for (const line of script.lines ?? []) stdout.write(`${line}\n`);
    stdout.end();
    stderr.end();
    (child as { exitCode: number | null }).exitCode = script.code ?? 1;
    child.emit('close', script.code ?? 1);
    child.emit('exit', script.code ?? 1);
  });
  return child;
};

const context = (): AdapterContext => ({
  signal: new AbortController().signal,
  attempt: 1,
  reasoningOrigin: { own: () => undefined },
  target: { name: 'claude-code/sonnet', display: 'claude-code/sonnet', model: 'sonnet' },
  capabilities: {
    contextWindow: 200000,
    maxOutputTokens: 16384,
    toolCalling: 'native',
    structuredOutput: 'none',
    streaming: true,
    stopSequences: false,
    schemaDialect: 'json-schema-2020-12',
    tokenCounting: 'estimated',
    usageReported: true,
    maxConcurrency: 1,
    source: 'declared',
    imageInput: false,
  },
});

const adapterOf = (spawnProcess: (command: string, args: readonly string[]) => CliChildProcess): ProviderAdapter => {
  const clock = createFakeClock(NOW_MS);
  return createCliSubprocessAdapter({
    profile: CLAUDE_PROFILE,
    cli: CLAUDE_CLI,
    capabilities: async () => context().capabilities,
    clock,
    timers: createFakeTimers(clock),
    statusExec: async () => ({ kind: 'exited', code: 0, stdout: '{"loggedIn":true}', stderr: '' }),
    spawnProcess,
  });
};

const failureOf = async (adapter: ProviderAdapter): Promise<unknown> => {
  try {
    const events: StreamEvent[] = [];
    for await (const event of adapter.create({ model: 'sonnet', input: [{ type: 'message', role: 'user', content: 'hi' }] }, context())) events.push(event);
  } catch (error) {
    return error;
  }
  throw new Error('the CLI run ended without a failure');
};

const classifiedOf = async (script: Script): Promise<ClassifiedError> => {
  const adapter = adapterOf(() => fakeChild(script));
  return adapter.classify(await failureOf(adapter));
};

const rateLimitEvent = (info: Record<string, unknown>): string => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'u-1', session_id: 's-1' });
const rejected = (resetsAt?: unknown): string => rateLimitEvent({ status: 'rejected', ...(resetsAt === undefined ? {} : { resetsAt }), rateLimitType: 'five_hour' });
const errorResult = (result: string): string => JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result });
const assistantError = (error: string, text: string): string => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, error, uuid: 'u-2', session_id: 's-1' });
const USAGE_TEXT = "You've hit your session limit · resets 3:45pm";
const CAPACITY_TEXT = 'API Error: Request rejected (429) · this may be a temporary capacity issue.';
const SIGN_IN_REJECTED: ClassifiedError = {
  retryable: false,
  verdict: 'failure',
  fallback: 'stop',
  credential: 'rejected',
  cause: 'Claude Code CLI reported an authentication failure; run claude auth login',
  error: { type: 'invalid_request', code: 'plan_credential_rejected', message: 'Claude Code sign-in required', param: null },
};
const NOT_ELIGIBLE: ClassifiedError = {
  retryable: false,
  verdict: 'failure',
  fallback: 'stop',
  credential: 'keep',
  error: { type: 'invalid_request', code: 'plan_not_eligible', message: NOT_ELIGIBLE_MESSAGE, param: null },
};
type AssistantLine = { error?: string; apiError?: string; resetsAt?: number; text?: string; parent?: string | null };
const assistantLine = ({ error, apiError, resetsAt, text = USAGE_TEXT, parent = null }: AssistantLine): string =>
  JSON.stringify({
    type: 'assistant',
    parent_tool_use_id: parent,
    message: { id: 'msg-1', role: 'assistant', model: 'claude-sonnet', content: [{ type: 'text', text }] },
    ...(error === undefined ? {} : { error }),
    ...(apiError === undefined ? {} : { api_error: apiError }),
    ...(resetsAt === undefined ? {} : { api_error_params: { rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour' } } }),
    uuid: 'u-3',
    session_id: 's-1',
  });
type ResultLine = { text: string; status?: number; apiError?: string };
const resultLine = ({ text, status, apiError }: ResultLine): string =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: true,
    result: text,
    ...(status === undefined ? {} : { api_error_status: status }),
    ...(apiError === undefined ? {} : { api_error: apiError }),
  });
const overageEvent = (resetsAt: number): string => rateLimitEvent({ status: 'rejected', resetsAt, rateLimitType: 'five_hour', isUsingOverage: true, overageStatus: 'allowed' });

const usageLimit = (retryAfterMs?: number): ClassifiedError => ({
  retryable: false,
  verdict: 'neutral',
  fallback: 'stop',
  credential: 'pause',
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  error: { type: 'too_many_requests', code: 'plan_usage_limit', message: USAGE_MESSAGE, param: null },
});

const routeUnavailable = (message: string): ClassifiedError => ({
  retryable: true,
  verdict: 'failure',
  fallback: 'next',
  credential: 'keep',
  error: { type: 'server_error', code: 'plan_route_unavailable', message, param: null },
});

describe('a usage limit on the claude CLI route is read from the program marks, not from a rejected window or rate_limit alone (sign-in.md 13.9)', () => {
  it('classifies an assistant api_error usage_limit_reached as a usage limit with the reset of its api_error_params', async () => {
    const classified = await classifiedOf({
      lines: [assistantLine({ error: 'rate_limit', apiError: 'usage_limit_reached', resetsAt: 1_800_003_600 }), resultLine({ text: USAGE_TEXT, status: 429, apiError: 'usage_limit_reached' })],
    });
    expect(classified).toEqual(usageLimit(3_600_000));
  });

  it('classifies a result whose only mark is api_error usage_limit_reached as a usage limit', async () => {
    expect(await classifiedOf({ lines: [resultLine({ text: 'Something went wrong', apiError: 'usage_limit_reached' })] })).toEqual(usageLimit());
  });

  it('classifies api_error model_requires_usage_credits as a usage limit', async () => {
    const classified = await classifiedOf({
      lines: [assistantLine({ error: 'rate_limit', apiError: 'model_requires_usage_credits', text: 'API Error' }), resultLine({ text: 'API Error', status: 429, apiError: 'model_requires_usage_credits' })],
    });
    expect(classified).toEqual(usageLimit());
  });

  it('classifies a temporary capacity 429 with assistant error rate_limit and no api_error as a retryable route failure', async () => {
    const classified = await classifiedOf({ lines: [assistantLine({ error: 'rate_limit', text: CAPACITY_TEXT }), resultLine({ text: CAPACITY_TEXT, status: 429 })] });
    expect(classified).toEqual(routeUnavailable(CAPACITY_TEXT));
  });

  it('classifies a failure after a rejected window that overage serves as a route failure, not a usage limit', async () => {
    const classified = await classifiedOf({ lines: [overageEvent(1_800_003_600), resultLine({ text: 'Something went wrong', status: 500 })] });
    expect(classified).toEqual(routeUnavailable('Something went wrong'));
  });

  it('does not keep a rejected window whose overageStatus is allowed', async () => {
    const classified = await classifiedOf({
      lines: [rateLimitEvent({ status: 'rejected', resetsAt: 1_800_003_600, rateLimitType: 'five_hour', overageStatus: 'allowed' }), resultLine({ text: 'Something went wrong', status: 429 })],
    });
    expect(classified).toEqual(routeUnavailable('Something went wrong'));
  });

  it('classifies a refusing window and a result api_error_status 429 with no assistant error as a usage limit with the window reset', async () => {
    expect(await classifiedOf({ lines: [rejected(1_800_003_600), resultLine({ text: 'Something went wrong', status: 429 })] })).toEqual(usageLimit(3_600_000));
  });

  it('classifies a refusing window and a nonzero exit with no result line as a route failure', async () => {
    expect(await classifiedOf({ lines: [rejected(1_800_003_600)], stderr: 'boom', code: 1 })).toEqual(routeUnavailable('boom'));
  });

  it('classifies a refusing window and a result without api_error_status as a route failure', async () => {
    expect(await classifiedOf({ lines: [rejected(1_800_003_600), errorResult('Something went wrong')] })).toEqual(routeUnavailable('Something went wrong'));
  });

  it('classifies an assistant error rate_limit alone as a route failure', async () => {
    expect(await classifiedOf({ lines: [assistantError('rate_limit', 'API Error'), errorResult('API Error')] })).toEqual(routeUnavailable('API Error'));
  });

  it('classifies assistant error authentication_failed as a rejected sign-in', async () => {
    expect(await classifiedOf({ lines: [assistantLine({ error: 'authentication_failed', text: 'API Error' }), resultLine({ text: 'API Error', status: 401 })] })).toEqual(SIGN_IN_REJECTED);
  });

  it.each(['oauth_org_not_allowed', 'account_on_hold', 'billing_error'])('classifies assistant error %s as not eligible', async (error) => {
    expect(await classifiedOf({ lines: [assistantLine({ error, text: 'API Error' }), resultLine({ text: 'API Error', status: 400 })] })).toEqual(NOT_ELIGIBLE);
  });

  it('ignores the marks of a subagent assistant line', async () => {
    const classified = await classifiedOf({
      lines: [assistantLine({ error: 'rate_limit', apiError: 'usage_limit_reached', resetsAt: 1_800_003_600, parent: 'toolu-1' }), resultLine({ text: 'Something went wrong' })],
    });
    expect(classified).toEqual(routeUnavailable('Something went wrong'));
  });

  it('classifies a result api_error_status 401 with no assistant error as a rejected sign-in', async () => {
    expect(await classifiedOf({ lines: [resultLine({ text: 'Something went wrong', status: 401 })] })).toEqual(SIGN_IN_REJECTED);
  });

  it('classifies a result api_error_status 403 with no assistant error as not eligible', async () => {
    expect(await classifiedOf({ lines: [resultLine({ text: 'Something went wrong', status: 403 })] })).toEqual(NOT_ELIGIBLE);
  });

  it('takes the reset of the assistant api_error_params over the reset of a refusing window', async () => {
    const classified = await classifiedOf({
      lines: [rejected(1_800_007_200), assistantLine({ error: 'rate_limit', apiError: 'usage_limit_reached', resetsAt: 1_800_003_600 }), resultLine({ text: USAGE_TEXT, status: 429, apiError: 'usage_limit_reached' })],
    });
    expect(classified).toEqual(usageLimit(3_600_000));
  });

  it('takes the reset of a refusing window when the marked assistant line has no api_error_params', async () => {
    const classified = await classifiedOf({
      lines: [rejected(1_800_007_200), assistantLine({ error: 'rate_limit', apiError: 'usage_limit_reached' }), resultLine({ text: USAGE_TEXT, status: 429, apiError: 'usage_limit_reached' })],
    });
    expect(classified).toEqual(usageLimit(7_200_000));
  });

  it('forgets a refusing window when a later rate_limit_event does not refuse', async () => {
    const classified = await classifiedOf({
      lines: [rejected(1_800_003_600), rateLimitEvent({ status: 'allowed', resetsAt: 1_800_003_600, rateLimitType: 'five_hour' }), resultLine({ text: 'Something went wrong', status: 429 })],
    });
    expect(classified).toEqual(routeUnavailable('Something went wrong'));
  });

  it('forgets a refusing window when a later rejected event is served by overage', async () => {
    const classified = await classifiedOf({ lines: [rejected(1_800_003_600), overageEvent(1_800_003_600), resultLine({ text: 'Something went wrong', status: 429 })] });
    expect(classified).toEqual(routeUnavailable('Something went wrong'));
  });

  it('keeps the last refusing reset when several refusing events arrive', async () => {
    expect(await classifiedOf({ lines: [rejected(1_800_003_600), rejected(1_800_007_200), resultLine({ text: 'Something went wrong', status: 429 })] })).toEqual(usageLimit(7_200_000));
  });

  it('classifies an unmarked result whose text is the program session limit refusal as a usage limit with no reset', async () => {
    expect(await classifiedOf({ lines: [errorResult(USAGE_TEXT)] })).toEqual(usageLimit());
  });

  it('classifies an unmarked result whose text only says rate limit and 429 as a route failure', async () => {
    expect(await classifiedOf({ lines: [errorResult('Rate limit exceeded (429)')] })).toEqual(routeUnavailable('Rate limit exceeded (429)'));
  });

  it('lets a past assistant resetsAt win over a later refusing window reset, so the usage limit has no reset', async () => {
    const classified = await classifiedOf({
      lines: [rejected(1_800_007_200), assistantLine({ error: 'rate_limit', apiError: 'usage_limit_reached', resetsAt: 1_799_999_990 }), resultLine({ text: USAGE_TEXT, status: 429, apiError: 'usage_limit_reached' })],
    });
    expect(classified).toEqual(usageLimit());
  });

  it('takes the refusing window reset when the assistant resetsAt is a string', async () => {
    const assistant = JSON.stringify({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: USAGE_TEXT }] },
      error: 'rate_limit',
      api_error: 'usage_limit_reached',
      api_error_params: { rate_limit_info: { status: 'rejected', resetsAt: '1800003600', rateLimitType: 'five_hour' } },
    });
    const classified = await classifiedOf({ lines: [rejected(1_800_007_200), assistant, resultLine({ text: USAGE_TEXT, status: 429, apiError: 'usage_limit_reached' })] });
    expect(classified).toEqual(usageLimit(7_200_000));
  });

  it.each([
    ['without rate_limit_info', JSON.stringify({ type: 'rate_limit_event' })],
    ['with rate_limit_info null', JSON.stringify({ type: 'rate_limit_event', rate_limit_info: null })],
  ])('forgets a refusing window when a later rate_limit_event comes %s', async (_name, line) => {
    const classified = await classifiedOf({ lines: [rejected(1_800_003_600), line, resultLine({ text: 'Something went wrong', status: 429 })] });
    expect(classified).toEqual(routeUnavailable('Something went wrong'));
  });

  it.each([
    ['in the past', 1_799_999_000],
    ['equal to now', 1_800_000_000],
    ['not a number', 'soon'],
    ['absent', undefined],
  ])('carries no retryAfterMs when the refusing resetsAt is %s', async (_name, resetsAt) => {
    expect(await classifiedOf({ lines: [rejected(resetsAt), resultLine({ text: 'Something went wrong', status: 429 })] })).toEqual(usageLimit());
  });
});

describe('a claude CLI failure carries its status, so the claude-code rules decide it and keep the adapter text (sign-in.md 13.9)', () => {
  it('decides every kind of CLI failure by the claude-code rules with the texts the route showed before', async () => {
    const missing = adapterOf(() => {
      throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
    });
    const rows: Array<[string, ClassifiedError]> = [
      [
        'not signed in',
        await classifiedOf({ lines: [errorResult('Not logged in. Please sign in')] }),
      ],
      [
        'not eligible',
        await classifiedOf({ lines: [errorResult('403 subscription not eligible')] }),
      ],
      ['overloaded', await classifiedOf({ lines: [errorResult('upstream overloaded')] })],
      ['silent', await classifiedOf({ lines: [JSON.stringify({ type: 'result', is_error: true })] })],
      ['missing program', missing.classify(await failureOf(missing))],
    ];
    expect(Object.fromEntries(rows)).toEqual({
      'not signed in': {
        retryable: false,
        verdict: 'failure',
        fallback: 'stop',
        credential: 'rejected',
        cause: 'Claude Code CLI reported an authentication failure; run claude auth login',
        error: { type: 'invalid_request', code: 'plan_credential_rejected', message: 'Claude Code sign-in required', param: null },
      },
      'not eligible': {
        retryable: false,
        verdict: 'failure',
        fallback: 'stop',
        credential: 'keep',
        error: { type: 'invalid_request', code: 'plan_not_eligible', message: NOT_ELIGIBLE_MESSAGE, param: null },
      },
      overloaded: routeUnavailable('upstream overloaded'),
      silent: routeUnavailable('Claude Code CLI failed'),
      'missing program': {
        retryable: false,
        error: {
          type: 'invalid_request',
          code: 'sign_in_required',
          message: 'Claude Code CLI (claude) was not found. Install Claude Code (https://code.claude.com/docs) and run claude auth login',
          param: null,
        },
      },
    });
  });

  it('decides a nonzero exit with no result line by the stderr text, as a 503 the next chain member may answer', async () => {
    expect(await classifiedOf({ stderr: 'socket hang up\n', code: 2 })).toEqual(routeUnavailable('socket hang up'));
  });
});

describe('the claude CLI route reports the account it serves (sign-in.md 13.9 Account)', () => {
  it('names the profile id as both profile and account', () => {
    const adapter = adapterOf(() => fakeChild({}));
    expect(adapter.servedAccount?.({ name: 'claude-code/sonnet', display: 'claude-code/sonnet', model: 'sonnet' })).toEqual({ profile: 'claude-code', account: 'claude-code' });
  });
});
