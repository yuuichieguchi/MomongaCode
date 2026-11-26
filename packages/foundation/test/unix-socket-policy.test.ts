import { describe, expect, it } from 'vitest';
import { unixSocketPolicyOf } from '@momonga/foundation';

describe('unixSocketPolicyOf', () => {
  it.each(['seatbelt', 'bubblewrap'] as const)('limits the peers to the allowed sockets under %s', (kind) => {
    expect(unixSocketPolicyOf(kind, ['/run/a.sock'])).toEqual({ kind: 'limited', allowed: ['/run/a.sock'] });
  });

  it.each(['mxc', 'none'] as const)('does not limit the peers under %s', (kind) => {
    expect(unixSocketPolicyOf(kind, ['/run/a.sock'])).toEqual({ kind: 'not_limited' });
  });
});
