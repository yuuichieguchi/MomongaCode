import { describe, expect, it } from 'vitest';
import { SESSION } from './fake-backend.ts';
import { INITIALIZE, startAgent } from './acp-harness.ts';

const LOAD = { sessionId: SESSION.id, cwd: SESSION.cwd, mcpServers: [] };

const patchBodiesOf = (calls: readonly string[], sessionId: string): unknown[] =>
  calls.filter((call) => call.startsWith(`PATCH ${sessionId} `)).map((call) => JSON.parse(call.slice(`PATCH ${sessionId} `.length)));

describe('ACP session/load opens a new screen (warnings once, design 3.5)', () => {
  it('patches the loaded session with its MCP servers and a new screen before its runs are replayed', async () => {
    const harness = startAgent();
    await harness.peer.request('initialize', INITIALIZE);

    await harness.peer.request('session/load', LOAD);

    const calls = harness.runtime.calls;
    const replayed = calls.indexOf(`listRuns ${SESSION.id}`);
    expect(replayed).toBeGreaterThan(-1);
    const beforeReplay = calls.slice(0, replayed);
    const patches = patchBodiesOf(beforeReplay, SESSION.id);
    expect(patches).toContainEqual(expect.objectContaining({ screen: 'new' }));
    expect(patches).toContainEqual(expect.objectContaining({ mcpServers: {} }));
    expect(patchBodiesOf(calls, SESSION.id).filter((body) => typeof body === 'object' && body !== null && 'screen' in body)).toEqual([expect.objectContaining({ screen: 'new' })]);
    await harness.peer.close();
  });
});
