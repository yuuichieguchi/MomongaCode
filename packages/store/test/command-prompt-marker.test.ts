import { describe, expect, it } from 'vitest';
import { harness } from './helpers.ts';

describe('the first user message of a run whose input the product composed', () => {
  it('carries synthetic command_prompt when the run is created with that marker', async () => {
    const { store } = harness();
    const session = store.createSession({ cwd: '/work/a', env: {}, permissionMode: 'manual', model: 'm' });
    const created = await store.createRunAndEnqueue(session.id, { input: 'write AGENTS.md', timeoutMs: 60_000, limits: {}, pins: {}, synthetic: 'command_prompt' });
    if (created.kind !== 'created') throw new Error(`unexpected ${created.kind}`);
    expect(store.readRunEvents(created.run.id, 0, 1)).toMatchObject([{ type: 'user.message', text: 'write AGENTS.md', synthetic: 'command_prompt' }]);
  });

  it('stays unmarked when the run is created without the marker', async () => {
    const { store } = harness();
    const session = store.createSession({ cwd: '/work/a', env: {}, permissionMode: 'manual', model: 'm' });
    const created = await store.createRunAndEnqueue(session.id, { input: 'fix the test', timeoutMs: 60_000, limits: {}, pins: {} });
    if (created.kind !== 'created') throw new Error(`unexpected ${created.kind}`);
    const [first] = store.readRunEvents(created.run.id, 0, 1);
    expect(first).toMatchObject({ type: 'user.message', text: 'fix the test' });
    expect(first).not.toHaveProperty('synthetic');
  });
});
