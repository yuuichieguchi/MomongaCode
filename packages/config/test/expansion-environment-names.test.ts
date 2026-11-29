import { describe, expect, it } from 'vitest';
import { expansionEnvironmentOf } from '@momonga/config';
import { environmentValueOf } from '../src/expansion.ts';

const withOwnProto = (rest: Record<string, string>): Record<string, string> => ({ ...JSON.parse('{"__proto__":"from-session"}'), ...rest });

describe('an environment name __proto__ is an ordinary name (3.2)', () => {
  it('the input carries __proto__ as an own key', () => {
    expect(Object.hasOwn(withOwnProto({ HOME: '/h' }), '__proto__')).toBe(true);
  });

  it('a server that declares no names sees the own __proto__ of the session environment', () => {
    const environment = expansionEnvironmentOf([], withOwnProto({ HOME: '/h' }), {});
    expect(Object.getOwnPropertyDescriptor(environment, '__proto__')?.value).toBe('from-session');
    expect(Object.getPrototypeOf(environment)).toBe(Object.prototype);
    expect(environment.HOME).toBe('/h');
  });

  it('a declared name __proto__ gets the client value', () => {
    const client = JSON.parse('{"__proto__":"from-client"}') as Record<string, string>;
    const environment = expansionEnvironmentOf(['__proto__'], withOwnProto({ HOME: '/h' }), client);
    expect(Object.getOwnPropertyDescriptor(environment, '__proto__')?.value).toBe('from-client');
    expect(Object.getPrototypeOf(environment)).toBe(Object.prototype);
  });

  it('the lookup of ${__proto__} returns the string of an own __proto__', () => {
    expect(environmentValueOf(withOwnProto({}), { variable: '__proto__', fallback: undefined })).toBe('from-session');
  });
});
