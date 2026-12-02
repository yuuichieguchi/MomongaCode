import { describe, expect, it } from 'vitest';
import { externalCliEnv, hostUsername, minimalChildEnv } from '@momonga/foundation';

describe('environments not composed from the tool environment carry no marker (design §9.2 out of scope)', () => {
  it('gives the external CLI of a model profile no MOMONGACODE', () => {
    expect(externalCliEnv({ PATH: '/usr/bin', HOME: '/home/fixture-user', USER: 'fixture-user' }, hostUsername)['MOMONGACODE']).toBeUndefined();
  });

  it('gives a program a momonga command starts from its own environment no MOMONGACODE', () => {
    expect(minimalChildEnv({ PATH: '/usr/bin', HOME: '/home/fixture-user' })['MOMONGACODE']).toBeUndefined();
  });
});
