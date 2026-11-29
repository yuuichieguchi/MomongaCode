import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createNodeSkillFileSystem } from '@momonga/skills';
import { createAgentsPort, createChildRuns } from '@momonga/runtime';
import type { AgentsPort } from '@momonga/runtime';
import { TEST_CHILD_UNPROTECTED, REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { createUnsandboxed } from '@momonga/sandbox';
import { fixedSandboxBindings } from '@momonga/runtime';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';
import { fakeViewsOf } from './fake-gateway.ts';
import { captureStdin, group, workerWithProcesses, hooksOf, hostRowsOf, startRun, stdinsOf } from './client-hooks-fixtures.ts';
import { hostHarness } from '../service/hook-host-fixtures.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const DIFFERS_BY_DESIGN: readonly string[] = [];

const withoutDesignedDifferences = (stdin: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(stdin).filter(([key]) => !DIFFERS_BY_DESIGN.includes(key)));

const followShellCd = (env: Env): void => {
  env.toolbox.hooks['Bash'] = async (input, ctx) => {
    const command = String(input['command']);
    if (command.startsWith('cd ')) ctx.session.cwd = path.join(env.project, command.slice(3));
  };
};

const sameCommandTwice = (env: Env) => {
  const command = captureStdin(env, 'facts');
  env.settings.hooksValue = hooksOf({ PreToolUse: [group([{ command }, { command, async: true }], 'Echo')] });
  return command;
};

const hostStdinOf = async (env: Env, command: string) => {
  const h = hostHarness({ store: env.store, clock: env.clock, toolEnvironment: { env: { PATH: '/usr/bin:/bin' }, projectDir: env.project, sandboxPolicy: { kind: 'test-policy' }, sandboxKind: 'none' as never, sandboxNetwork: 'deny' } });
  await h.tick();
  const started = h.runner.of(command);
  await h.host.stop();
  return { stdin: JSON.parse(started.request.stdin) as Record<string, unknown>, cwd: started.request.cwd };
};

const driveAllowing = async (env: Env, worker: ReturnType<Env['worker']>, runIds: readonly string[], rootId: string): Promise<void> => {
  for (let claim = 0; claim < 12 && env.run(rootId).status !== 'COMPLETED'; claim += 1) {
    for (const runId of runIds) if (env.run(runId).status === 'WAITING_HUMAN') await env.resolveApproval(runId, 'allow_once');
    await env.runOnce(worker);
  }
};

const agentsPortOf = (env: Env): AgentsPort =>
  createAgentsPort({
    home: env.home,
    fileSystem: createNodeSkillFileSystem(),
    settings: { trusted: async () => env.settings.trustedValue, approvedProjectAgents: async () => ({ has: () => true }) },
    runs: createChildRuns({ store: env.store, listing: async () => ({ models: [], views: fakeViewsOf(['fm']) }) }),
  });

const processSandboxes = () => fixedSandboxBindings(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 }));

describe('§6.5 an async hook gets the same cwd and permission_mode as the awaited hook of the same event', () => {
  it('at the root, after a Bash cd into a subfolder', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    fs.mkdirSync(path.join(env.project, 'sub'));
    followShellCd(env);
    const command = sameCommandTwice(env);
    env.gateway.script.push(callsStep([{ callId: 'call_cd', name: 'Bash', args: { command: 'cd sub' } }]), callsStep([{ callId: 'call_echo', name: 'Echo', args: { value: 'x' } }]), textStep('done'));
    const run = await startRun(env, 'go');
    await driveAllowing(env, workerWithProcesses(env), [run.id], run.id);
    expect(env.run(run.id).status).toBe('COMPLETED');
    const awaited = stdinsOf(env, 'facts');
    expect(awaited).toHaveLength(1);
    expect(awaited[0]).toMatchObject({ session_id: env.session.id, run_id: run.id, cwd: path.join(env.project, 'sub'), project_dir: env.project, permission_mode: 'bypassPermissions' });
    expect(Object.keys(awaited[0]!).filter((key) => key === 'agent_id' || key === 'agent_type')).toEqual([]);
    const rows = hostRowsOf(env, env.session.id, 'PreToolUse');
    expect(rows.map((written: { kind: string; cwd?: unknown; permissionMode?: unknown }) => ({ kind: written.kind, cwd: written.cwd, permissionMode: written.permissionMode }))).toEqual([
      { kind: 'queue', cwd: path.join(env.project, 'sub'), permissionMode: 'bypassPermissions' },
    ]);
    env.setMode('manual');
    const host = await hostStdinOf(env, command);
    expect(withoutDesignedDifferences(host.stdin)).toEqual(withoutDesignedDifferences(awaited[0]!));
    expect(host.cwd).toBe(path.join(env.project, 'sub'));
  });

  it('inside a child run, with the child shell folder and the child session mode and the root session id', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    fs.mkdirSync(path.join(env.project, 'child-sub'));
    followShellCd(env);
    const command = sameCommandTwice(env);
    const worker = env.worker('w1', { agents: agentsPortOf(env), tools: { sandboxes: processSandboxes() } });
    const parent = await env.enqueue('delegate');
    env.gateway.script.push(
      callsStep([{ callId: 'call_agent', name: 'Agent', args: { description: 'sub', prompt: 'work', subagent_type: 'general-purpose' } }]),
      callsStep([{ callId: 'call_cd', name: 'Bash', args: { command: 'cd child-sub' } }]),
      callsStep([{ callId: 'call_echo', name: 'Echo', args: { value: 'x' } }]),
      textStep('child done'),
      textStep('done'),
    );
    await env.runOnce(worker);
    const [child] = env.store.listChildRuns(parent.id);
    if (child === undefined) throw new Error('the parent did not create a child run');
    await driveAllowing(env, worker, [parent.id, child.id], parent.id);
    expect(env.run(child.id).status).toBe('COMPLETED');
    const childMode = env.store.getSession(child.sessionId)?.permissionMode;
    const awaited = stdinsOf(env, 'facts');
    expect(awaited).toHaveLength(1);
    expect(awaited[0]).toMatchObject({ session_id: env.session.id, run_id: parent.id, agent_id: child.sessionId, agent_type: 'general-purpose', cwd: path.join(env.project, 'child-sub'), project_dir: env.project, permission_mode: childMode });
    const rows = hostRowsOf(env, env.session.id, 'PreToolUse');
    expect(rows.map((written: { kind: string; cwd?: unknown; permissionMode?: unknown }) => ({ kind: written.kind, cwd: written.cwd, permissionMode: written.permissionMode }))).toEqual([
      { kind: 'queue', cwd: path.join(env.project, 'child-sub'), permissionMode: childMode },
    ]);
    env.setMode('manual');
    const host = await hostStdinOf(env, command);
    expect(withoutDesignedDifferences(host.stdin)).toEqual(withoutDesignedDifferences(awaited[0]!));
    expect(host.cwd).toBe(path.join(env.project, 'child-sub'));
    expect(host.stdin).toMatchObject({ session_id: env.session.id, run_id: parent.id, agent_id: child.sessionId, agent_type: 'general-purpose' });
  });

  it('the PermissionRequest and Notification rows of an approval asked inside a child run carry the root run and the child agent', async () => {
    const env = await makeEnv({ mode: 'manual' });
    const permission = captureStdin(env, 'permission');
    const notification = captureStdin(env, 'notification');
    env.settings.hooksValue = hooksOf({ PermissionRequest: [group([{ command: permission, async: true }])], Notification: [group([{ command: notification, async: true }])] });
    const worker = env.worker('w1', { agents: agentsPortOf(env), tools: { sandboxes: processSandboxes() } });
    const parent = await env.enqueue('delegate');
    env.gateway.script.push(
      callsStep([{ callId: 'call_agent', name: 'Agent', args: { description: 'sub', prompt: 'work', subagent_type: 'general-purpose' } }]),
      callsStep([{ callId: 'call_w', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]),
      textStep('child done'),
      textStep('done'),
    );
    await env.runOnce(worker);
    const [child] = env.store.listChildRuns(parent.id);
    if (child === undefined) throw new Error('the parent did not create a child run');
    await env.runOnce(worker);
    const written = [...hostRowsOf(env, env.session.id, 'PermissionRequest'), ...hostRowsOf(env, env.session.id, 'Notification')].map((row: { command: string }) => row.command);
    expect(written.length).toBeGreaterThan(0);
    const h = hostHarness({ store: env.store, clock: env.clock, toolEnvironment: { env: { PATH: '/usr/bin:/bin' }, projectDir: env.project, sandboxPolicy: { kind: 'test-policy' }, sandboxKind: 'none' as never, sandboxNetwork: 'deny' } });
    await h.tick();
    for (const command of written) {
      const stdin = JSON.parse(h.runner.of(command).request.stdin) as Record<string, unknown>;
      expect(stdin).toMatchObject({ session_id: env.session.id, run_id: parent.id, agent_id: child.sessionId, agent_type: 'general-purpose' });
    }
    await h.host.stop();
  });
});
