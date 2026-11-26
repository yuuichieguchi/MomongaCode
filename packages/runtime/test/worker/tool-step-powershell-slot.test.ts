import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ruleEnforcementOf } from '@momonga/foundation';
import { createUnsandboxed } from '@momonga/sandbox';
import type { CommandShell, Sandbox } from '@momonga/sandbox';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { defineTool } from '@momonga/tools';
import type { AnyTool, BatchInput } from '@momonga/tools';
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

const boundShellWorld = (shellOf: () => CommandShell) => {
  const bound = createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 });
  let asked = 0;
  const bindings = {
    acquire: async () => ({
      value: {
        sandbox: { ...bound, kind: 'seatbelt' },
        ruleEnforcement: ruleEnforcementOf('seatbelt'),
        shellOf: () => {
          asked += 1;
          return shellOf();
        },
      },
      release: () => undefined,
    }),
  } as unknown as SandboxBindings;
  return { bindings, asked: () => asked };
};

const shellReadingBash = (): AnyTool =>
  defineTool<Record<string, unknown>>({
    name: 'Bash',
    description: 'Resolve the bound shell and run nothing',
    kind: 'execute',
    output: 'harness',
    sideEffect: 'exec',
    subjectKind: 'command',
    inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    timeoutMs: 60_000,
    title: (input) => String(input['command']),
    subject: (input) => ({ kind: 'command', tool: 'Bash', command: String(input['command']) }),
    execute: async (input, ctx) => {
      const shell = await ctx.shell();
      return { status: 'completed', output: `${shell.description} ran ${String(input['command'])}` };
    },
  });

const withShellReadingBash = (env: Env) => (): AnyTool[] => [...env.toolbox.tools().filter((tool) => tool.name !== 'Bash'), shellReadingBash()];

describe('(R8) the tool step resolves the bound shell only for a call that needs it', () => {
  it('(R8) a batch of only file-tool calls (Write) never asks the binding for its shell', async () => {
    const env = await makeEnv();
    const first = path.join(env.project, 'one.txt');
    const second = path.join(env.project, 'two.txt');
    const world = boundShellWorld(() => {
      throw new Error('the bound shell was asked for');
    });
    env.gateway.script.push(
      callsStep([
        { callId: 'call_w_1', name: 'Write', args: { file_path: first, content: 'one' } },
        { callId: 'call_w_2', name: 'Write', args: { file_path: second, content: 'two' } },
      ]),
      textStep('Written.'),
    );
    const run = await env.enqueue('write both', { mandate: { scope: { allow: [`Write(/${first})`, `Write(/${second})`] } } });
    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: world.bindings }, toolList: withShellReadingBash(env) }));
    expect(env.ofType(run.id, 'tool.completed').map((entry) => entry.status)).toEqual(['completed', 'completed']);
    expect([fs.readFileSync(first, 'utf8'), fs.readFileSync(second, 'utf8')]).toEqual(['one', 'two']);
    expect(world.asked()).toBe(0);
  });

  it('(R8) a Bash call whose shell cannot be resolved fails that call only, and the Write beside it completes', async () => {
    const env = await makeEnv();
    const target = path.join(env.project, 'kept.txt');
    const world = boundShellWorld(() => {
      throw new Error('EACCES: /locked on PATH');
    });
    env.gateway.script.push(
      callsStep([
        { callId: 'call_b', name: 'Bash', args: { command: 'ls' } },
        { callId: 'call_w', name: 'Write', args: { file_path: target, content: 'kept' } },
      ]),
      textStep('One failed.'),
    );
    const run = await env.enqueue('list and write', { mandate: { scope: { allow: ['Bash(ls:*)', `Write(/${target})`] } } });
    await env.runOnce(env.worker('worker-1', { tools: { sandboxes: world.bindings }, toolList: withShellReadingBash(env) }));
    const completed = env.ofType(run.id, 'tool.completed');
    expect(completed.find((entry) => entry.callId === env.gateway.callId('call_b'))).toMatchObject({ status: 'failed', output: expect.stringContaining('EACCES: /locked on PATH') });
    expect(completed.find((entry) => entry.callId === env.gateway.callId('call_w'))).toMatchObject({ status: 'completed' });
    expect(fs.readFileSync(target, 'utf8')).toBe('kept');
    expect(world.asked()).toBe(1);
  });
});
