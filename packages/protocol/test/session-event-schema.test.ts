import Ajv2020 from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { RUN_API_SCHEMAS, toPublicRunEvent } from '@momonga/protocol';
import type { RunEvent, SessionEvent, SessionEventPayload } from '@momonga/protocol';

const buildValidator = (): ValidateFunction => {
  const schemas = RUN_API_SCHEMAS as unknown as Record<string, Record<string, unknown>>;
  const ajv = new Ajv2020.default({ strict: true, allErrors: true });
  addFormats.default(ajv);
  for (const schema of Object.values(schemas)) if (typeof schema['$id'] === 'string') ajv.addSchema(schema);
  const event = schemas['PublicRunEvent'] as Record<string, unknown>;
  return typeof event['$id'] === 'string' ? (ajv.getSchema(event['$id']) as ValidateFunction) : ajv.compile(event);
};

const validate = buildValidator();

const accepts = (value: unknown): boolean => validate(value) === true;

const SESSION_ENVELOPE = { id: 8, sessionId: 'sess-1', createdAt: 1_800_000_000_000 };
const RUN_ENVELOPE = { id: 9, runId: 'run-1', sessionId: 'sess-1', seq: 4, step: 1, createdAt: 1_800_000_000_000 };

const HOOK_COMPLETED = { type: 'hook.completed', hookEvent: 'SessionStart', command: 'stub hook', mode: 'async', outcome: 'success', durationMs: 5 } as const;
const NOTICE = { type: 'notice', level: 'warning', message: 'a hook the host ran wrote a message' } as const;

const SESSION_SAMPLES: { [Type in SessionEventPayload['type']]: Extract<SessionEventPayload, { type: Type }> } = {
  'mode.changed': { type: 'mode.changed', mode: 'plan' },
  'model.changed': { type: 'model.changed', model: 'model-b', previousModel: 'model-a' },
  'inbox.changed': { type: 'inbox.changed', pending: [{ id: 'inbox-1', delivery: 'queue', state: 'pending', seq: 1 }] },
  user_shell: { type: 'user_shell', command: 'ls', exitCode: 0, output: 'a\n', include: true },
  'memory.judged': { type: 'memory.judged', memoryId: 'mem-1' },
  'peer.message.held': { type: 'peer.message.held', messageId: 'msg-1', fromSessionId: 'sess-2', fromName: null, fromCwd: '/work', preview: 'hi', reason: 'held' },
  'peer.message.resolved': { type: 'peer.message.resolved', messageId: 'msg-1', decision: 'accept' },
  'session.updated': { type: 'session.updated', name: 'renamed' },
  'hook.completed': HOOK_COMPLETED,
  'warnings.state': { type: 'warnings.state', messages: ['a file fact'] },
  'agent.state': { type: 'agent.state', fact: 'usage', used: 2048, size: 1_048_576 },
  'agent.session': { type: 'agent.session', profile: 'antigravity', agentSessionId: 'agy-session', throughRunId: 'run-1' },
  notice: NOTICE,
};

const sessionEventOf = (payload: SessionEventPayload): SessionEvent => ({ ...SESSION_ENVELOPE, ...payload });

describe('the public event schema admits the session form of hook.completed and notice', () => {
  it('validates toPublicRunEvent of a session-level hook.completed', () => {
    const published = toPublicRunEvent(sessionEventOf(HOOK_COMPLETED));
    expect(published).toEqual({ ...SESSION_ENVELOPE, ...HOOK_COMPLETED });
    expect(accepts(published), JSON.stringify(validate.errors)).toBe(true);
  });

  it('validates toPublicRunEvent of a session-level notice', () => {
    const published = toPublicRunEvent(sessionEventOf(NOTICE));
    expect(published).toEqual({ ...SESSION_ENVELOPE, ...NOTICE });
    expect(accepts(published), JSON.stringify(validate.errors)).toBe(true);
  });

  for (const payload of [HOOK_COMPLETED, NOTICE]) {
    it(`still validates the run form of ${payload.type} and refuses a body with only one of runId and seq`, () => {
      const run = toPublicRunEvent({ ...RUN_ENVELOPE, ...payload } as RunEvent);
      expect(accepts(run), JSON.stringify(validate.errors)).toBe(true);
      const { seq: _seq, ...withoutSeq } = { ...RUN_ENVELOPE, ...payload };
      const { runId: _runId, ...withoutRunId } = { ...RUN_ENVELOPE, ...payload };
      expect(accepts(withoutSeq)).toBe(false);
      expect(accepts(withoutRunId)).toBe(false);
      expect(accepts({ ...SESSION_ENVELOPE, ...payload, step: 1 })).toBe(false);
    });
  }

  it('validates the session form of every type a SessionEventPayload can carry', () => {
    const refused = Object.values(SESSION_SAMPLES)
      .map((payload) => toPublicRunEvent(sessionEventOf(payload)))
      .filter((published) => !accepts(published))
      .map((published) => published.type);
    expect(refused).toEqual([]);
  });
});
