import { describe, expect, it } from 'vitest';
import { CLIENT_ID_HEADER, FILE_WARNING_CODE, SESSION_NAME_MAX_CHARS } from '@momonga/protocol';
import type { RuntimeStore, Session } from '@momonga/store';
import { OTHER_MODEL_ID, startService } from './helpers.ts';

const PENDING = 'MCP server waiting needs approval before it can run';
const SETTINGS_WARNING = '/work/p/.momonga/settings.json: unknown setting "x" ignored';
const SKILL_WARNING = '/work/p/.momonga/skills/bad/SKILL.md was skipped: the frontmatter is not valid YAML';

const FILE_FACTS = [
  { message: SETTINGS_WARNING, asked: false },
  { message: PENDING, asked: true },
  { message: SKILL_WARNING, asked: false },
];

const seedState = (store: RuntimeStore, sessionId: string, messages: readonly string[]): void => {
  store.warnings.show({ stateSession: sessionId, target: { kind: 'session', sessionId }, code: FILE_WARNING_CODE, candidates: messages });
};

const factsWith = (facts: readonly { message: string; asked: boolean }[]) => {
  const asked: string[] = [];
  return {
    asked,
    fileFacts: async (session: Session) => {
      asked.push(session.id);
      return facts;
    },
  };
};

describe('the screen boundary on a session create (design 3.5)', () => {
  it('creates a session with the state of the session it carries', async () => {
    const env = await startService();
    const left = await env.createSession();
    seedState(env.store, left.id, ['a', 'b']);

    const carried = await env.createSession({ screen: { carry: left.id } });

    expect(env.store.warnings.stateOf(carried.id)).toEqual(['a', 'b']);
    expect(env.store.warnings.stateOf(left.id)).toEqual(['a', 'b']);
  });

  it('creates a session with an empty state when no screen is given', async () => {
    const env = await startService();
    const left = await env.createSession();
    seedState(env.store, left.id, ['a']);

    const fresh = await env.createSession();

    expect(env.store.warnings.stateOf(fresh.id)).toEqual([]);
    const carried = await env.createSession({ screen: { carry: left.id } });
    expect(env.store.warnings.stateOf(carried.id)).toEqual(['a']);
  });
});

describe('the screen boundary on a session update (design 3.5)', () => {
  it('empties the state for a new screen', async () => {
    const env = await startService();
    const session = await env.createSession();
    seedState(env.store, session.id, ['a', 'b']);

    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { screen: 'new' } });

    expect(response.status).toBe(200);
    expect(env.store.warnings.stateOf(session.id)).toEqual([]);
  });

  it('replaces the state with the state of the carried session', async () => {
    const env = await startService();
    const session = await env.createSession();
    const left = await env.createSession();
    seedState(env.store, session.id, ['mine']);
    seedState(env.store, left.id, ['theirs', 'also']);

    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { screen: { carry: left.id } } });

    expect(response.status).toBe(200);
    expect(env.store.warnings.stateOf(session.id)).toEqual(['theirs', 'also']);
  });
});

describe('a session update the service refuses', () => {
  it('leaves the state as it was when the name is blank', async () => {
    const env = await startService();
    const session = await env.createSession();
    seedState(env.store, session.id, ['a', 'b']);

    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { screen: 'new', name: '   ' } });

    expect(response.status).toBe(400);
    expect(env.store.warnings.stateOf(session.id)).toEqual(['a', 'b']);
  });

  it('leaves the model as it was when the name is blank', async () => {
    const env = await startService();
    const session = await env.createSession();

    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { model: OTHER_MODEL_ID, name: '   ' } });

    expect(response.status).toBe(400);
    expect(env.store.getSession(session.id)?.model).toBe(session.model);
  });

  it('leaves the model as it was when the name is too long', async () => {
    const env = await startService();
    const session = await env.createSession();

    const response = await env.http('PATCH', `/v1/sessions/${session.id}`, { body: { model: OTHER_MODEL_ID, name: 'n'.repeat(SESSION_NAME_MAX_CHARS + 1) } });

    expect(response.status).toBe(400);
    expect(env.store.getSession(session.id)?.model).toBe(session.model);
  });
});

describe('POST /v1/sessions/:id/warnings/start (design 3.5)', () => {
  it('answers each file fact not yet shown, marks the pending server as asked, and marks them all shown', async () => {
    const facts = factsWith(FILE_FACTS);
    const env = await startService({ fileFacts: facts.fileFacts });
    const session = await env.createSession();

    const first = await env.http('POST', `/v1/sessions/${session.id}/warnings/start`);

    expect(first.status).toBe(200);
    expect(first.json).toEqual({ shown: FILE_FACTS });
    expect(facts.asked).toEqual([session.id]);
    expect(env.store.warnings.stateOf(session.id)).toEqual([SETTINGS_WARNING, PENDING, SKILL_WARNING]);
  });

  it('answers nothing on a second call', async () => {
    const env = await startService({ fileFacts: factsWith(FILE_FACTS).fileFacts });
    const session = await env.createSession();
    await env.http('POST', `/v1/sessions/${session.id}/warnings/start`);

    const second = await env.http('POST', `/v1/sessions/${session.id}/warnings/start`);

    expect(second.status).toBe(200);
    expect(second.json).toEqual({ shown: [] });
  });

  it('answers only the file facts a quicker root run did not already show', async () => {
    const env = await startService({ fileFacts: factsWith(FILE_FACTS).fileFacts });
    const session = await env.createSession();
    const run = await env.createRun(session.id);
    const claim = env.claimRun(run.id);
    env.append(claim, [{ type: 'notice', level: 'warning', code: FILE_WARNING_CODE, message: SETTINGS_WARNING }]);

    const response = await env.http('POST', `/v1/sessions/${session.id}/warnings/start`);

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ shown: [{ message: PENDING, asked: true }, { message: SKILL_WARNING, asked: false }] });
    expect(env.store.warnings.stateOf(session.id)).toEqual([SETTINGS_WARNING, PENDING, SKILL_WARNING]);
  });
});

describe('POST /v1/sessions/:id/warnings/shown (design 3.7, /context improve)', () => {
  it('answers the texts not in the state and marks them; a second identical call answers none', async () => {
    const env = await startService();
    const session = await env.createSession();
    seedState(env.store, session.id, ['m1']);

    const first = await env.http('POST', `/v1/sessions/${session.id}/warnings/shown`, { body: { messages: ['m1', 'm2', 'm3'] } });
    const second = await env.http('POST', `/v1/sessions/${session.id}/warnings/shown`, { body: { messages: ['m1', 'm2', 'm3'] } });

    expect(first.status).toBe(200);
    expect(first.json).toEqual({ shown: ['m2', 'm3'] });
    expect(second.json).toEqual({ shown: [] });
    expect(env.store.warnings.stateOf(session.id)).toEqual(['m1', 'm2', 'm3']);
  });
});

describe('the start route computes the file facts for the client of the request', () => {
  const recording = () => {
    const clients: (string | undefined)[] = [];
    return {
      clients,
      fileFacts: async (_session: Session, _signal: AbortSignal, clientId: string | undefined) => {
        clients.push(clientId);
        return [];
      },
    };
  };

  it('passes the client named by the client id header, the client a run of that request gets', async () => {
    const facts = recording();
    const env = await startService({ fileFacts: facts.fileFacts });
    const session = await env.createSession();
    const attached = env.store.clients.attach({ sessionId: session.id, kind: 'tui', source: 'startup', follows: true, values: { TOKEN: 't' }, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z' });
    if (attached.kind !== 'attached') throw new Error(`the client could not be attached: ${attached.code}`);
    const headers = { [CLIENT_ID_HEADER]: attached.record.clientId };

    const response = await env.http('POST', `/v1/sessions/${session.id}/warnings/start`, { headers });
    const run = await env.createRun(session.id, {}, headers);

    expect(response.status).toBe(200);
    expect(facts.clients).toEqual([attached.record.clientId]);
    expect(env.store.getRun(run.id)?.clientId).toBe(attached.record.clientId);
  });

  it('passes no client without a client id header', async () => {
    const facts = recording();
    const env = await startService({ fileFacts: facts.fileFacts });
    const session = await env.createSession();

    const response = await env.http('POST', `/v1/sessions/${session.id}/warnings/start`);

    expect(response.status).toBe(200);
    expect(facts.clients).toEqual([undefined]);
  });
});
