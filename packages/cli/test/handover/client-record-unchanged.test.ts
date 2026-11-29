import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { recordFileOf, recordNameOf } from '../../src/handover/record.ts';

const RUN = { run: '/home/u/.momonga/run' };

describe('a handover record name without a clientId is unchanged (design §3.3 (e))', () => {
  it('names a record by session and kind under run/handover', () => {
    const file = recordFileOf(RUN, 'tui', 'session-1');
    expect(file).toBe(path.join('/home/u/.momonga/run', 'handover', 'session-1.tui.json'));
    expect(recordNameOf(file)).toEqual({ session: 'session-1', kind: 'tui' });
  });
});

describe('the record of momonga attach, which has no client record, is unchanged (design §3.3 (e))', () => {
  it('names an attach record by session and kind only', () => {
    const file = recordFileOf(RUN, 'attach', 'session-1');
    expect(file).toBe(path.join('/home/u/.momonga/run', 'handover', 'session-1.attach.json'));
    expect(recordNameOf(file)).toEqual({ session: 'session-1', kind: 'attach' });
  });
});
