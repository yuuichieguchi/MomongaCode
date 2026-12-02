import { RequestError } from '@agentclientprotocol/sdk';
import { describe, expect, it } from 'vitest';
import { RUN_STOPPED_CODE, stopReasonOf } from '../src/acp/stop-reason.ts';
import { runView } from './fake-backend.ts';

describe('ACP reports a usage stop as stopped: usage_limit (P3c, M7)', () => {
  it('fails the prompt with the stop reason usage_limit, as it does timeout and loop', () => {
    const run = runView({ id: 'run-7', status: 'STOPPED', stopReason: 'usage_limit' as never });
    let failure: unknown;
    try {
      stopReasonOf(run);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(RequestError);
    expect(failure).toMatchObject({ code: RUN_STOPPED_CODE, data: { runId: 'run-7', status: 'STOPPED', stopReason: 'usage_limit' } });
    expect((failure as Error).message).toContain('stopped: usage_limit');
  });

  it('passes error.resetsAt through in the error data when the stopped run recorded one', () => {
    const resetsAt = 1_796_140_860_000;
    const plan = { profile: 'claude-code', account: 'claude-code' };
    const run = runView({
      id: 'run-8',
      status: 'STOPPED',
      stopReason: 'usage_limit' as never,
      error: { code: 'plan_usage_limit', message: 'Usage limit reached', plan, resetsAt } as never,
    });
    let failure: unknown;
    try {
      stopReasonOf(run);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(RequestError);
    expect(failure).toMatchObject({
      code: RUN_STOPPED_CODE,
      data: { runId: 'run-8', status: 'STOPPED', stopReason: 'usage_limit', error: { code: 'plan_usage_limit', message: 'Usage limit reached', plan, resetsAt } },
    });
  });
});

describe('ACP reports the usage stop of a service that is not a plan the same way (gemini-api.md 3.9)', () => {
  it('fails the prompt with stopped: usage_limit and passes the error with its code, message and resetsAt through', () => {
    const resetsAt = 1_796_140_860_000;
    const run = runView({ id: 'run-9', status: 'STOPPED', stopReason: 'usage_limit' as never, error: { code: 'provider_rate_limited', message: 'Resource has been exhausted', resetsAt } as never });
    let failure: unknown;
    try {
      stopReasonOf(run);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(RequestError);
    expect(failure).toMatchObject({
      code: RUN_STOPPED_CODE,
      data: { runId: 'run-9', status: 'STOPPED', stopReason: 'usage_limit', error: { code: 'provider_rate_limited', message: 'Resource has been exhausted', resetsAt } },
    });
    expect((failure as Error).message).toBe('run run-9 stopped: usage_limit');
  });
});
