import { describe, expect, it } from 'vitest';
import { withHelperHeaders } from '@momonga/mcp';

const KELVIN_SIGN = 'K';
const DOTTED_CAPITAL_I = 'İ';
const SMALL_I_WITH_COMBINING_DOT = 'i̇';

describe('header names compare case-insensitively in ASCII only (10.1)', () => {
  it('keeps a configured k beside a helper KELVIN SIGN', () => {
    expect(withHelperHeaders({ k: 'c' }, { [KELVIN_SIGN]: 'h' })).toEqual({ k: 'c', [KELVIN_SIGN]: 'h' });
  });

  it('keeps a configured i with a combining dot beside a helper dotted capital I', () => {
    expect(withHelperHeaders({ [SMALL_I_WITH_COMBINING_DOT]: 'c' }, { [DOTTED_CAPITAL_I]: 'h' })).toEqual({ [SMALL_I_WITH_COMBINING_DOT]: 'c', [DOTTED_CAPITAL_I]: 'h' });
  });

  it('lets a helper Authorization override a configured authorization', () => {
    expect(withHelperHeaders({ authorization: 'c', Accept: 'a' }, { Authorization: 'h' })).toEqual({ Accept: 'a', Authorization: 'h' });
  });
});
