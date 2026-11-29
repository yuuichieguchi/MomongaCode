import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { drive, group, hooksOf, startRun, touch } from './client-hooks-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const DROP_WARNING = 'A hook row was dropped: the queue of this session is full.';

const warningsOf = (env: Env, runId: string) => env.ofType(runId, 'notice').filter((notice) => notice.level === 'warning' && notice.message === DROP_WARNING);

describe('§7 drop warnings of rows the worker wrote or announced go to the run journal once', () => {
  it('records a dropped deferred row as one warning notice', async () => {
    const env = await makeEnv();
    const real = env.store.hookHost.write.bind(env.store.hookHost);
    vi.spyOn(env.store.hookHost, 'write').mockImplementation((sessionId, rows, options) => {
      const result = real(sessionId, rows, options);
      return { written: [], dropped: [...result.dropped, ...result.written.map((row) => ({ row, warning: DROP_WARNING }))] };
    });
    env.settings.hooksValue = hooksOf({ UserPromptSubmit: [group([{ command: touch(env, 'queued'), async: true }])] });
    env.gateway.script.push(textStep('done'));
    const run = await startRun(env, 'hello');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(warningsOf(env, run.id)).toHaveLength(1);
  });

  it('records a dropped row of an announced approval as one warning notice', async () => {
    const env = await makeEnv();
    const real = env.store.requestApproval.bind(env.store);
    vi.spyOn(env.store, 'requestApproval').mockImplementation(async (...args) => {
      const result = await real(...args);
      if (result.kind !== 'ok') return result;
      return { ...result, rows: [], dropped: [...result.dropped, ...result.rows.map((row) => ({ row, warning: DROP_WARNING }))] };
    });
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: touch(env, 'permission') }], 'Write')] });
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]));
    const run = await startRun(env, 'write it');
    await drive(env, run.id);
    expect(env.run(run.id).status).toBe('WAITING_HUMAN');
    expect(warningsOf(env, run.id)).toHaveLength(1);
  });
});
