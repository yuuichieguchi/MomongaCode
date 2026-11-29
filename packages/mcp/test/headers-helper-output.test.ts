import { describe, expect, it } from 'vitest';
import { headersHelperOutcome } from '@momonga/mcp';

const SERVER = 'remote';
const MALFORMED = `headersHelper of MCP server "${SERVER}" printed no JSON object of string values.`;
const SECRET = 'sk-secret-value';

const printed = (headers: Record<string, string>) => headersHelperOutcome(SERVER, { kind: 'exited', code: 0, stdout: JSON.stringify(headers), network: [] });

describe('a helper output that is not HTTP headers is a malformed helper output (10.1)', () => {
  it.each([
    ['a name with a space', { 'X Token': SECRET }],
    ['an empty name', { '': SECRET }],
    ['a name outside ASCII', { 'Tökén': SECRET }],
    ['a name with a colon', { 'X-Token:': SECRET }],
    ['a value with LF', { 'X-Token': `${SECRET}\nInjected: 1` }],
    ['a value with CR', { 'X-Token': `${SECRET}\rx` }],
    ['a value with NUL', { 'X-Token': `${SECRET}\u0000x` }],
    ['a value beyond one byte per character', { 'X-Token': `${SECRET}Ā` }],
  ])('fails for %s with the malformed-output text and never quotes the value', (_case, headers) => {
    const outcome = printed(headers);
    expect(outcome).toEqual({ kind: 'failed', message: MALFORMED });
    expect(JSON.stringify(outcome)).not.toContain(SECRET);
  });

  it('accepts token names and values with tabs, spaces and Latin-1 characters', () => {
    const headers = { Authorization: 'Bearer a\tb', "X-!#$%&'*+-.^_`|~9": ' é ' };
    expect(printed(headers)).toEqual({ kind: 'headers', headers });
  });

  it('accepts exactly what new Headers accepts for those values', () => {
    expect(() => new Headers({ Authorization: 'Bearer a\tb', "X-!#$%&'*+-.^_`|~9": ' é ' })).not.toThrow();
  });
});
