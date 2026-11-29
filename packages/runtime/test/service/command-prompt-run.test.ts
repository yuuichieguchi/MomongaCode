import { describe, expect, it } from 'vitest';
import { toPublicRunEvent } from '@momonga/protocol';
import { expectError, startService } from './helpers.ts';

describe('POST /v1/sessions/:id/runs with synthetic command_prompt', () => {
  it('writes the first user message with the marker and keeps the text the model receives', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id, { input: 'polish this answer', synthetic: 'command_prompt' });
    const [first] = env.store.readRunEvents(run.id, 0, 1);
    expect(first).toMatchObject({ type: 'user.message', text: 'polish this answer', synthetic: 'command_prompt' });
  });

  it('writes an unmarked first user message when the request has no marker', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id, { input: 'fix the test' });
    const [first] = env.store.readRunEvents(run.id, 0, 1);
    expect(first).toMatchObject({ type: 'user.message', text: 'fix the test' });
    expect(first).not.toHaveProperty('synthetic');
  });

  it('refuses a marker value other than command_prompt', async () => {
    const env = await startService();
    const session = await env.createSession();
    expectError(await env.http('POST', `/v1/sessions/${session.id}/runs`, { body: { input: 'x', synthetic: 'stop_hook' } }), 400, 'invalid_request');
  });

  it('keeps the marker out of the public event projection and the public run view', async () => {
    const env = await startService();
    const session = await env.createSession();
    const run = await env.createRun(session.id, { input: 'polish this answer', synthetic: 'command_prompt' });
    const [first] = env.store.readRunEvents(run.id, 0, 1);
    if (first === undefined) throw new Error('no first event');
    expect(first).toHaveProperty('synthetic', 'command_prompt');
    expect(toPublicRunEvent(first)).toMatchObject({ type: 'user.message', text: 'polish this answer' });
    expect(toPublicRunEvent(first)).not.toHaveProperty('synthetic');
    expect(JSON.stringify(run)).not.toContain('command_prompt');
    expect(JSON.stringify(await env.getRun(run.id))).not.toContain('command_prompt');
  });
});
