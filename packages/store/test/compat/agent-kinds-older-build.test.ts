import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '@momonga/protocol';
import type { RunState } from '@momonga/protocol';
import { foldRunState, initialRunState } from '@momonga/store';
import { MIGRATIONS } from '../../src/schema.ts';
import { enqueue, harness, mustClaim, newSession, rawDb } from '../helpers.ts';
import { appendForeignRunEvent, appendForeignSessionEvent, recordNewerMigration } from './fixtures.ts';

const AGENT_KINDS = ['agent.tool.call', 'agent.tool.started', 'agent.tool.updated', 'agent.tool.completed'] as const;

const AGENT_TOOL_CALL = { callId: 'agy-1', kind: 'execute', title: 'echo hi', status: 'in_progress', rawInput: { CommandLine: 'echo hi' } };

const STAND_IN_OF_A_KIND_THIS_BUILD_DOES_NOT_KNOW = 'agent.tool.call.of.a.later.build';

describe("agy's tool rows, read by a build that does not know their kinds", () => {
  it('are kinds of their own, recorded first by migration 67, so no build before it reads them as its own tool rows', () => {
    for (const kind of AGENT_KINDS) expect(EVENT_TYPES as readonly string[]).toContain(kind);
    const recording = MIGRATIONS.find((migration) => migration.version === 67);
    for (const kind of [...AGENT_KINDS, 'agent.state', 'agent.session']) expect(recording?.name).toContain(kind);
    expect(MIGRATIONS.filter((migration) => migration.version < 67).some((migration) => AGENT_KINDS.some((kind) => migration.name.includes(kind)))).toBe(false);
  });

  it('with a newer database: an unknown kind carrying a tool call is left out of the fold and never becomes a pending call', async () => {
    const env = harness();
    const session = newSession(env.store);
    const run = await enqueue(env.store, session.id, 'task');
    mustClaim(env.store, 'w1');
    const db = rawDb(env.dbPath);
    recordNewerMigration(db);
    const seq = appendForeignRunEvent(db, run.id, STAND_IN_OF_A_KIND_THIS_BUILD_DOES_NOT_KNOW, AGENT_TOOL_CALL);
    appendForeignSessionEvent(db, session.id, 'agent.state.of.a.later.build', { fact: 'mode', mode: 'default' });
    const events = env.store.readRunEvents(run.id, 0, 100);
    expect(events.map((event) => event.seq)).not.toContain(seq);
    const state = events.reduce(foldRunState, initialRunState({ runId: run.id, sessionId: run.sessionId, fence: session.fenceNonce }) as RunState);
    expect(state.pendingCalls).toEqual({});
    expect(env.store.readSessionEvents(session.id, 0, 100).some((event) => (event.type as string) === 'agent.state.of.a.later.build')).toBe(false);
  });
});
