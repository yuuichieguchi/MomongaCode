import { pollUntil } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import { INITIALIZE, errorOf, startAgent } from '../acp-harness.ts';
import { SESSION } from '../fake-backend.ts';

const LOAD = { sessionId: SESSION.id, cwd: SESSION.cwd, mcpServers: [] };

describe('a record attached for a session/load that did not finish is detached (design §3.3)', () => {
  it('detaches the record with other when the load fails after the attach, and the connection end detaches nothing more', async () => {
    const harness = startAgent();
    const setMcpServers = harness.runtime.setMcpServers.bind(harness.runtime);
    let refusals = 1;
    harness.runtime.setMcpServers = async (...given) => {
      if (refusals > 0) {
        refusals -= 1;
        throw new Error('the daemon answered 500');
      }
      return setMcpServers(...given);
    };
    await harness.peer.request('initialize', INITIALIZE);
    errorOf(await harness.peer.request('session/load', LOAD));
    expect(harness.clientRecordLog).toEqual([`attach:resume:${SESSION.id}`, `detach:other:${SESSION.id}`]);
    await harness.peer.request('session/load', LOAD);
    await harness.peer.close();
    await pollUntil(() => harness.clientRecordLog.length === 4, { description: 'the detach at the connection end', boundMs: 3000 });
    await harness.bridge.released();
    expect(harness.clientRecordLog).toEqual([`attach:resume:${SESSION.id}`, `detach:other:${SESSION.id}`, `attach:resume:${SESSION.id}`, `detach:other:${SESSION.id}`]);
  });
});
