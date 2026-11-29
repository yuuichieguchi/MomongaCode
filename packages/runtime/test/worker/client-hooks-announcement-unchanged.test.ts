import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { drive, startRun } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

describe('§6.3 an approval with no PermissionRequest hook, as main', () => {
  it('waits for a person and gives the model main rejection text on a person reject', async () => {
    const env = await makeEnv();
    const target = path.join(env.project, 'out.txt');
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: target, content: 'x' } }]));
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    expect(env.ofType(run.id, 'tool.permission.requested')).toHaveLength(1);
    await env.resolveApproval(run.id, 'reject_once');
    env.gateway.script.push(textStep('Understood.'));
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(env.ofType(run.id, 'tool.completed')).toMatchObject([{ status: 'failed', output: 'A person rejected this call, so it was not run.' }]);
    expect(fs.existsSync(target)).toBe(false);
  });
});
