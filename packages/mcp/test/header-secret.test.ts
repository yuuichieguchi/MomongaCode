import { describe, expect, it } from 'vitest';
import { secretHeaderOf } from '../src/header-secret.ts';

const UUID = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';

describe('secretHeaderOf decides a header secret by its name alone', () => {
  it.each([
    ['Authorization', 'Bearer static-fake-token-0123456789', ['Bearer static-fake-token-0123456789', 'Bearer', 'static-fake-token-0123456789'], 'static-fake-token-0123456789'],
    ['authorization', 'Zq7#vK2', ['Zq7#vK2', 'Zq7#vK2'], 'Zq7#vK2'],
    ['X-Api-Key', 'key-value-12345', ['key-value-12345', 'key-value-12345'], 'key-value-12345'],
    ['X-API-KEY', 'abc', ['abc', 'abc'], 'abc'],
    ['x-auth-token', 'one two three', ['one two three', 'one', 'two', 'three'], 'three'],
    ['Cookie', 'session=abcdef0123456789', ['session=abcdef0123456789', 'session=abcdef0123456789'], 'session=abcdef0123456789'],
    ['X-Client-Secret', '  padded-secret-value  ', ['  padded-secret-value  ', 'padded-secret-value'], 'padded-secret-value'],
    ['Proxy-Password', 'password', ['password', 'password'], 'password'],
    ['TOKEN', 'a\tb\nc', ['a\tb\nc', 'a', 'b', 'c'], 'c'],
  ])('%s: %j is a secret', (name, value, values, judged) => {
    expect(secretHeaderOf(name, value)).toEqual({ values, judged });
  });

  it('judges the whole value when it has no non-empty part', () => {
    expect(secretHeaderOf('X-Api-Key', '   ')).toEqual({ values: ['   '], judged: '   ' });
    expect(secretHeaderOf('X-Api-Key', '')).toEqual({ values: [''], judged: '' });
  });

  it.each([
    ['X-Stub-Surface-ID', UUID],
    ['X-Stub-Session-ID', 'session-0123456789abcdef'],
    ['X-Request-Id', 'req-0123456789'],
    ['X-Workspace', 'password'],
    ['X-Workspace', '12345678'],
    ['X-Team', 'red'],
    ['Accept', 'application/json'],
    ['Content-Type', 'application/json'],
    ['User-Agent', 'stub-agent/1.2.3 (long value here)'],
    ['Cache-Control', 'no-cache, no-store, must-revalidate'],
  ])('%s: %j is not a secret', (name, value) => {
    expect(secretHeaderOf(name, value)).toBeUndefined();
  });
});
