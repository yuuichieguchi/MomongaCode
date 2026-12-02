import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { RUN_API_SCHEMAS } from '@momonga/protocol';

const schemas = RUN_API_SCHEMAS as unknown as Record<string, Record<string, unknown>>;

const ajv = new Ajv2020.default({ strict: true, allErrors: true });
addFormats.default(ajv);
for (const schema of Object.values(schemas)) if (typeof schema['$id'] === 'string') ajv.addSchema(schema);

const runView = (): ValidateFunction => {
  const schema = schemas['RunView'];
  if (schema === undefined) throw new Error('RUN_API_SCHEMAS has no RunView');
  return typeof schema['$id'] === 'string' ? (ajv.getSchema(schema['$id']) as ValidateFunction) : ajv.compile(schema);
};

const accepts = (value: unknown): boolean => runView()(value) === true;

const VIEW = {
  id: 'run-2',
  sessionId: 'sess-1',
  ordinal: 2,
  status: 'STOPPED',
  stopReason: 'usage_limit',
  usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
  step: 1,
  limits: { maxSteps: 50 },
  createdAt: 1_800_000_000_000,
  deadlineAt: 1_800_021_600_000,
  cancelRequested: false,
  lastSeq: 4,
  previousRunId: 'run-1',
  history: 'inherit',
  parentRunId: null,
  parentCallId: null,
  origin: 'trusted',
};

const USAGE_ERROR = { code: 'plan_usage_limit', message: 'Usage limit reached', plan: { profile: 'claude-code', account: 'claude-code' } };

describe('the RunView carries the reset of a usage stop (sign-in.md 7.2)', () => {
  it('accepts an integer error.resetsAt and refuses any other resetsAt or extra error key', () => {
    expect(accepts({ ...VIEW, error: { ...USAGE_ERROR, resetsAt: 1_800_003_600_000 } })).toBe(true);
    expect(accepts({ ...VIEW, error: { ...USAGE_ERROR, resetsAt: 1.5 } })).toBe(false);
    expect(accepts({ ...VIEW, error: { ...USAGE_ERROR, resetsAt: '1800003600000' } })).toBe(false);
    expect(accepts({ ...VIEW, error: { ...USAGE_ERROR, retryAfterMs: 3_600_000 } })).toBe(false);
  });
});

describe('the RunView carries the model switch before its prompt (cli-tui.md 6.4 Hand-over line)', () => {
  it('accepts modelSwitch with from and to, and refuses an incomplete, open or mistyped one and other extra keys', () => {
    expect(accepts({ ...VIEW, modelSwitch: { from: 'openai/gpt-5', to: 'claude-code/sonnet' } })).toBe(true);
    expect(accepts(VIEW)).toBe(true);
    expect(accepts({ ...VIEW, modelSwitch: { from: 'openai/gpt-5' } })).toBe(false);
    expect(accepts({ ...VIEW, modelSwitch: { to: 'claude-code/sonnet' } })).toBe(false);
    expect(accepts({ ...VIEW, modelSwitch: { from: 'openai/gpt-5', to: 'claude-code/sonnet', at: 7 } })).toBe(false);
    expect(accepts({ ...VIEW, modelSwitch: { from: 'openai/gpt-5', to: 3 } })).toBe(false);
    expect(accepts({ ...VIEW, modelSwitch: null })).toBe(false);
    expect(accepts({ ...VIEW, handOver: { from: 'a', to: 'b' } })).toBe(false);
    expect(accepts({ ...VIEW, leaseOwner: 'w1' })).toBe(false);
  });
});
