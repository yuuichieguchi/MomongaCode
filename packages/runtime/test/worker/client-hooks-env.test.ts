import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { textStep } from './scripts.ts';
import { attachClient, captureEnv, drive, envOf, group, hooksOf, sessionWithEnv, startRun } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const SESSION_ENV = { SURFACE_ID: 'from-session', OTHER: 'kept', MOMONGACODE: '1' };

const declaringAndPlain = (env: Env) =>
  hooksOf({
    UserPromptSubmit: [group([{ command: captureEnv(env, 'declaring-prompt'), keepEnv: ['SURFACE_ID', 'MOMONGACODE'] }, { command: captureEnv(env, 'plain-prompt') }])],
    Stop: [group([{ command: captureEnv(env, 'declaring-stop'), keepEnv: ['SURFACE_ID'] }])],
  });

const runIn = async (env: Env, clientId?: string) => {
  const session = sessionWithEnv(env, SESSION_ENV);
  env.settings.hooksValue = declaringAndPlain(env);
  env.gateway.script.push(textStep('done'));
  const run = await startRun(env, 'hello', { sessionId: session.id, ...(clientId === undefined ? {} : { clientId }) });
  return { session, run };
};

describe('§3.2 §9.2 the environment of a hook awaited in the claim', () => {
  it('sets a declared name from the run client record, never from the stored session env', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, SESSION_ENV);
    const { record } = attachClient(env, session.id, { values: { SURFACE_ID: 'from-client' } });
    env.settings.hooksValue = declaringAndPlain(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id, clientId: record.clientId });
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(envOf(env, 'declaring-prompt')['SURFACE_ID']).toBe('from-client');
    expect(envOf(env, 'declaring-stop')['SURFACE_ID']).toBe('from-client');
    expect(envOf(env, 'declaring-prompt')['OTHER']).toBe('kept');
  });

  it('sets an empty client value as a value', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, SESSION_ENV);
    const { record } = attachClient(env, session.id, { values: { SURFACE_ID: '' } });
    env.settings.hooksValue = declaringAndPlain(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id, clientId: record.clientId });
    await drive(env, run.id);
    expect(envOf(env, 'declaring-prompt')['SURFACE_ID']).toBe('');
  });

  it('leaves a declared name absent when the record has no value for it', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, SESSION_ENV);
    const { record } = attachClient(env, session.id, { values: {} });
    env.settings.hooksValue = declaringAndPlain(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id, clientId: record.clientId });
    await drive(env, run.id);
    expect(envOf(env, 'declaring-prompt')).not.toHaveProperty('SURFACE_ID');
  });

  it('leaves a declared name absent for a run with no client record', async () => {
    const env = await makeEnv();
    const { run } = await runIn(env);
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(envOf(env, 'declaring-prompt')).not.toHaveProperty('SURFACE_ID');
    expect(envOf(env, 'declaring-prompt')['OTHER']).toBe('kept');
  });

  it('leaves a declared name absent once the run client record is closed', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, SESSION_ENV);
    const { record } = attachClient(env, session.id, { values: { SURFACE_ID: 'from-client' } });
    env.settings.hooksValue = declaringAndPlain(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id, clientId: record.clientId });
    env.store.clients.detach(record.clientId, 'other');
    await drive(env, run.id);
    expect(envOf(env, 'declaring-prompt')).not.toHaveProperty('SURFACE_ID');
    expect(envOf(env, 'declaring-stop')).not.toHaveProperty('SURFACE_ID');
  });

  it('gives an item that does not declare the name exactly the stored session env, also with a client record', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, SESSION_ENV);
    const { record } = attachClient(env, session.id, { values: { SURFACE_ID: 'from-client' } });
    env.settings.hooksValue = declaringAndPlain(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id, clientId: record.clientId });
    await drive(env, run.id);
    expect(envOf(env, 'plain-prompt')['SURFACE_ID']).toBe('from-session');
    expect(envOf(env, 'declaring-prompt')['SURFACE_ID']).toBe('from-client');
  });

  it('keeps MOMONGACODE=1 when an item declares it and the client reports another value', async () => {
    const env = await makeEnv();
    const session = sessionWithEnv(env, SESSION_ENV);
    const { record } = attachClient(env, session.id, { values: { SURFACE_ID: 'from-client', MOMONGACODE: '0' } });
    env.settings.hooksValue = declaringAndPlain(env);
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello', { sessionId: session.id, clientId: record.clientId });
    await drive(env, run.id);
    expect(envOf(env, 'declaring-prompt')['SURFACE_ID']).toBe('from-client');
    expect(envOf(env, 'declaring-prompt')['MOMONGACODE']).toBe('1');
  });
});
