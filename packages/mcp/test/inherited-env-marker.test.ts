import { describe, expect, it } from 'vitest';
import { inheritedEnvOf } from '@momonga/mcp';

describe('a stdio MCP server carries the marker of the tool environment (design §9.2)', () => {
  it('lets MOMONGACODE through beside the names main lets through', () => {
    expect(inheritedEnvOf({ PATH: '/usr/bin:/bin', MOMONGACODE: '1', LANG: 'C' })).toEqual({ PATH: '/usr/bin:/bin', MOMONGACODE: '1' });
  });
});
