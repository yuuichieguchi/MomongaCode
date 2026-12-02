import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { RUN_API_SCHEMAS } from '@momonga/protocol';

const ajv = new Ajv2020.default({ strict: true, allErrors: true });
addFormats.default(ajv);
for (const schema of Object.values(RUN_API_SCHEMAS as Record<string, Record<string, unknown>>)) if (typeof schema['$id'] === 'string') ajv.addSchema(schema);

const accepts = (name: string, value: unknown): boolean => {
  const schema = (RUN_API_SCHEMAS as Record<string, Record<string, unknown>>)[name];
  if (schema === undefined) throw new Error(`RUN_API_SCHEMAS has no ${name}`);
  const validate = typeof schema['$id'] === 'string' ? ajv.getSchema(schema['$id']) : ajv.compile(schema);
  if (validate === undefined) throw new Error(`no validator for ${name}`);
  return validate(value) === true;
};

const BASE = { cwd: '/work/a', env: {} };
const OTHER_SESSION = 'ses_0123456789abcdef';

describe('the screen boundary on session requests (design 3.5)', () => {
  it('lets a session create carry the warning state of another session', () => {
    expect(accepts('CreateSessionRequest', { ...BASE, screen: { carry: OTHER_SESSION } })).toBe(true);
  });

  it('lets a session update start a new screen or carry another session', () => {
    expect(accepts('PatchSessionRequest', { screen: 'new' })).toBe(true);
    expect(accepts('PatchSessionRequest', { screen: { carry: OTHER_SESSION } })).toBe(true);
  });

  it.each([
    ['an empty object', {}],
    ['a carry that is not a string', { carry: 1 }],
    ['an empty carry', { carry: '' }],
    ['a carry with another key', { carry: OTHER_SESSION, extra: true }],
    ['another word', 'old'],
    ['null', null],
  ])('refuses %s as the screen of a session update, which takes the two valid forms', (_label, screen) => {
    expect([accepts('PatchSessionRequest', { screen: 'new' }), accepts('PatchSessionRequest', { screen: { carry: OTHER_SESSION } }), accepts('PatchSessionRequest', { screen })]).toEqual([true, true, false]);
  });

  it.each([
    ['an empty object', {}],
    ['a carry that is not a string', { carry: 1 }],
    ['a carry with another key', { carry: OTHER_SESSION, extra: true }],
  ])('refuses %s as the screen of a session create, which takes a carry', (_label, screen) => {
    expect([accepts('CreateSessionRequest', { ...BASE, screen: { carry: OTHER_SESSION } }), accepts('CreateSessionRequest', { ...BASE, screen })]).toEqual([true, false]);
  });
});
