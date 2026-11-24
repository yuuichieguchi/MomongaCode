import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ruleEnforcementOf } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import type { BatchInput } from '@momonga/tools';
import type { SandboxBindings } from '../../src/ports.ts';
import { makeEnv } from './harness.ts';
import type { Env } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const shellNamed = (description: string): CommandShell => ({ description, argvOf: async (script) => ['/bin/sh', '-c', script], envOf: (env) => ({ ...env }), builtins: new Set<string>() });

type Slotted = { bindings: SandboxBindings; powershellSandbox: Sandbox; powershellShell: CommandShell; shellOfCalls: () => number };

const slotted = (): Slotted => {
  const bound = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  const powershellSandbox: Sandbox = { kind: 'mxc', spawn: () => Promise.reject(new Error('the powershell sandbox was asked to spawn')) };
  const powershellShell = shellNamed('powershell-shell');
  let shellOfCalls = 0;
  const bindings = {
    acquire: async () => ({
      value: {
        sandbox: { ...bound, kind: 'seatbelt' },
        ruleEnforcement: ruleEnforcementOf('seatbelt'),
        shellOf: () => shellNamed('bound-shell'),
        powershell: {
          sandbox: powershellSandbox,
          shellOf: () => {
            shellOfCalls += 1;
            return powershellShell;
          },
        },
      },
      release: () => undefined,
    }),
  } as unknown as SandboxBindings;
  return { bindings, powershellSandbox, powershellShell, shellOfCalls: () => shellOfCalls };
};

type PowershellBatch = { powershell?: { sandbox: Sandbox; shell(): Promise<CommandShell> }; calls: readonly { callId: string }[]; recoverOnly?: true };

const executionBatches = (env: Env, from: number): PowershellBatch[] =>
  (env.batches.slice(from) as BatchInput[]).map((batch) => batch as unknown as PowershellBatch).filter((batch) => batch.recoverOnly !== true);

const expectPlace = async (batch: PowershellBatch | undefined, world: Slotted): Promise<void> => {
  expect(batch?.powershell?.sandbox.kind).toBe('mxc');
  const shell = await batch?.powershell?.shell();
  expect(shell).toBe(world.powershellShell);
};

describe('the tool step hands the held powershell place to the executor (plan §1, P6)', () => {
  it('a normal tool step passes powershell from the hold, and the hold resolves its shell only when asked (plan §1)', async () => {
    const env = await makeEnv();
    const world = slotted();
    env.gateway.script.push(callsStep([{ callId: 'call_w_1', name: 'Write', args: { file_path: path.join(env.project, 'out.txt'), content: 'x' } }]), textStep('Asked.'));
    const from = env.batches.length;
    await env.enqueue('write it');
    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: world.bindings } }));
    const batches = executionBatches(env, from);
    expect(batches.length).toBeGreaterThan(0);
    expect(world.shellOfCalls()).toBe(0);
    await expectPlace(batches[0], world);
    expect(world.shellOfCalls()).toBe(1);
  });

  it('a held call settled later (settleHeld) passes powershell from its hold (plan §1)', async () => {
    const env = await makeEnv();
    const world = slotted();
    const target = path.join(env.project, 'out.txt');
    env.gateway.script.push(callsStep([{ callId: 'call_w', name: 'Write', args: { file_path: target, content: 'approved' } }]), textStep('Done except the write.'));
    const run = await env.enqueue('Write', { mandate: { scope: { allow: ['Bash(ls:*)'], ask: [`Write(/${target})`] } } });
    await env.runOnce(env.worker('worker-1'));
    const [held] = env.ofType(run.id, 'tool.held');
    if (held === undefined) throw new Error('the write was not held');
    env.gateway.script.push(textStep('All done.'));
    await env.resolveApproval(run.id, 'allow_once');
    const from = env.batches.length;
    await env.runOnce(env.worker('worker-2', { tools: { sandboxes: world.bindings } }));
    expect(fs.readFileSync(target, 'utf8')).toBe('approved');
    const late = executionBatches(env, from).find((batch) => batch.calls.some((entry) => entry.callId === held.callId));
    expect(late === undefined).toBe(false);
    await expectPlace(late, world);
  });
});
