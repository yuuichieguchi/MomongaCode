import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  COMPUTER_VERIFY_TOOL_NAME,
  COST_INSPECT_TOOL_NAME,
  MEMORY_VERIFY_TOOL_NAME,
  POLICY_VERIFY_TOOL_NAME,
  SANDBOX_CHECK_TOOL_NAME,
  SKILL_EVOLVE_TOOL_NAME,
  SKILL_INSPECT_TOOL_NAME,
  TRACE_ATTEST_TOOL_NAME,
  TRACE_INSPECT_TOOL_NAME,
} from '@momonga/protocol';
import type { ComputerUseDoctorView } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools, createComputerUseTools, createDiagnosticsTools } from '@momonga/tools';
import type { ComputerUseDriver, DiagnosticsToolPort } from '@momonga/tools';
import { createComputerUseManager } from '../../src/process/computer-use-manager.ts';
import type { DiagnosticsPort } from '../../src/ports.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

const createStubDiagnosticsPort = (): { port: DiagnosticsPort; calls: string[] } => {
  const calls: string[] = [];
  const toolPort: DiagnosticsToolPort = {
    traceAttest: async (input) => {
      calls.push(`TraceAttest:${input.action ?? 'attest'}:${input.out ?? ''}`);
      return { ok: true, output: `attested ${input.action ?? 'attest'}` };
    },
    skillEvolve: async (input) => {
      calls.push(`SkillEvolve:${input.name}:dryRun=${String(input.dryRun === true)}`);
      return { ok: true, output: `evolved ${input.name}` };
    },
    policyVerify: async (input) => {
      calls.push(`PolicyVerify:${input.file ?? 'folder'}`);
      return { ok: true, output: 'Policy verification passed (0 refuted).' };
    },
    sandboxCheck: async () => {
      calls.push('SandboxCheck');
      return { ok: true, output: '5/5 boundaries verified' };
    },
    skillInspect: async (input) => {
      calls.push(`SkillInspect:${input.name ?? 'all'}`);
      return { ok: true, output: 'skills (0)' };
    },
    traceInspect: async (input) => {
      calls.push(`TraceInspect:${input.runId ?? 'latest'}`);
      return { ok: true, output: 'ledger: valid' };
    },
    costInspect: async (input) => {
      calls.push(`CostInspect:${input.runId ?? 'session'}`);
      return { ok: true, output: 'total: $0.00' };
    },
    memoryVerify: async () => {
      calls.push('MemoryVerify');
      return { ok: true, output: 'status: valid' };
    },
  };
  return {
    calls,
    port: {
      load: async () => ({ tools: createDiagnosticsTools({ port: toolPort }) }),
    },
  };
};

describe('AI-native MomongaCode tools worker integration', () => {
  it('auto-allows read-only diagnostics, TraceAttest read-only modes, and SkillEvolve dryRun, while gating writes', async () => {
    const env = await makeEnv({ mode: 'manual' });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const diag = createStubDiagnosticsPort();
    const tuiClient = attachClient(env, env.session.id, { kind: 'tui' });
    const worker = env.worker('worker-diag', {
      diagnostics: diag.port,
      toolList: () => [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER)],
    });

    // 1. All 6 read-only tools + TraceAttest (pubkey / no-out) + SkillEvolve (dryRun) run without approval
    env.gateway.script.push(
      callsStep([
        { callId: 'c_policy', name: POLICY_VERIFY_TOOL_NAME, args: {} },
        { callId: 'c_sandbox', name: SANDBOX_CHECK_TOOL_NAME, args: {} },
        { callId: 'c_skill_insp', name: SKILL_INSPECT_TOOL_NAME, args: {} },
        { callId: 'c_trace_insp', name: TRACE_INSPECT_TOOL_NAME, args: {} },
        { callId: 'c_cost', name: COST_INSPECT_TOOL_NAME, args: {} },
        { callId: 'c_mem', name: MEMORY_VERIFY_TOOL_NAME, args: {} },
        { callId: 'c_pubkey', name: TRACE_ATTEST_TOOL_NAME, args: { action: 'pubkey' } },
        { callId: 'c_dry', name: SKILL_EVOLVE_TOOL_NAME, args: { name: 'verify-pr', dryRun: true } },
      ]),
      textStep('All diagnostics completed.'),
    );

    const run = await startRun(env, 'Run all diagnostics', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(diag.calls).toEqual([
      'PolicyVerify:folder',
      'SandboxCheck',
      'SkillInspect:all',
      'TraceInspect:latest',
      'CostInspect:session',
      'MemoryVerify',
      'TraceAttest:pubkey:',
      'SkillEvolve:verify-pr:dryRun=true',
    ]);

    // 2. TraceAttest with out writes a file -> asks for approval in manual mode
    env.gateway.script.push(
      callsStep([{ callId: 'c_att_out', name: TRACE_ATTEST_TOOL_NAME, args: { action: 'attest', out: 'att.json' } }]),
      textStep('Signed and wrote att.json.'),
    );
    const outRun = await startRun(env, 'Write attestation', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(outRun.id).status).toBe('WAITING_HUMAN');
    const outPending = await env.store.pendingApprovalViews(outRun.id);
    expect(outPending).toHaveLength(1);
    await env.store.resolveApproval(outPending[0]!.id, 'allow_once', 'tui');
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(outRun.id).status).toBe('COMPLETED');
    expect(diag.calls).toContain('TraceAttest:attest:att.json');

    // 3. SkillEvolve without dryRun ALWAYS asks for humanOnly approval even in bypassPermissions mode
    const bypassSession = env.store.createSession({
      cwd: env.project,
      env: {},
      permissionMode: 'bypassPermissions',
      bypassAllowed: true,
      model: env.session.model,
    });
    const bypassClient = attachClient(env, bypassSession.id, { kind: 'tui' });
    env.gateway.script.push(
      callsStep([{ callId: 'c_evolve_save', name: SKILL_EVOLVE_TOOL_NAME, args: { name: 'verify-pr' } }]),
      textStep('Saved skill.'),
    );
    const evolveRun = await startRun(env, 'Save evolved skill', {
      sessionId: bypassSession.id,
      clientId: bypassClient.record.clientId,
    });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(evolveRun.id).status).toBe('WAITING_HUMAN');
    const evolvePending = await env.store.pendingApprovalViews(evolveRun.id);
    expect(evolvePending).toHaveLength(1);
    expect(evolvePending[0]?.reason).toContain('human approval');
    await env.store.resolveApproval(evolvePending[0]!.id, 'allow_once', 'tui');
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(evolveRun.id).status).toBe('COMPLETED');
    expect(diag.calls).toContain('SkillEvolve:verify-pr:dryRun=false');
  });

  it('enforces interactive, Computer Use enabled, and human approval boundaries on ComputerVerify', async () => {
    const env = await makeEnv({ mode: 'manual' });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    await writeFile(
      path.join(env.project, 'gui-spec.json'),
      JSON.stringify({
        name: 'GUI Smoke',
        appName: 'DemoApp',
        steps: [{ kind: 'expect_window', titleContains: 'Main' }],
      }),
      'utf8',
    );

    const driver: ComputerUseDriver = {
      supported: true,
      doctor: async (): Promise<ComputerUseDoctorView> => ({
        supported: true,
        platform: 'darwin',
        helperAvailable: true,
        accessibility: 'granted',
        screenRecording: 'granted',
      }),
      listWindows: async () => [
        {
          windowId: 42,
          appName: 'DemoApp',
          pid: 555,
          title: 'DemoApp — Main',
          bounds: { x: 0, y: 0, width: 900, height: 600 },
          minimized: false,
          onScreen: true,
        },
      ],
      observe: vi.fn(async () => ({
        windows: [
          {
            windowId: 42,
            appName: 'DemoApp',
            pid: 555,
            title: 'DemoApp — Main',
            bounds: { x: 0, y: 0, width: 900, height: 600 },
            minimized: false,
            onScreen: true,
          },
        ],
      })),
      act: vi.fn(async () => ({ performed: 'noop', appName: 'DemoApp', windowId: 42 })),
      previewAction: async () => undefined,
      clearPreview: async () => undefined,
      updateSession: async () => undefined,
      openViewer: async () => undefined,
      closeViewer: async () => undefined,
      focusWindow: async () => undefined,
      onEvent: () => () => undefined,
      dispose: async () => undefined,
    };

    const manager = createComputerUseManager({
      driver,
      platform: 'darwin',
      readConfiguredEnabled: () => true,
    });

    try {
      const tuiClient = attachClient(env, env.session.id, { kind: 'tui' });
      const worker = env.worker('worker-cv', {
        toolList: () => [
          ...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
          ...createComputerUseTools(manager.hostForRun({ rootSessionId: env.session.id, runId: 'init', label: 'Main agent' })),
        ],
        tools: { computerUse: manager },
      });

      env.gateway.script.push(
        callsStep([{ callId: 'c_cv', name: COMPUTER_VERIFY_TOOL_NAME, args: { specPath: 'gui-spec.json' } }]),
        textStep('GUI verified.'),
      );
      const run = await startRun(env, 'Verify GUI spec', { clientId: tuiClient.record.clientId });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('WAITING_HUMAN');

      const pending = await env.store.pendingApprovalViews(run.id);
      expect(pending).toHaveLength(1);
      await env.store.resolveApproval(pending[0]!.id, 'allow_once', 'tui');
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('COMPLETED');
      const completed = env.ofType(run.id, 'tool.completed')[0];
      expect(completed?.status).toBe('completed');
      expect(completed?.output).toContain('PASSED');
    } finally {
      await manager.dispose();
    }
  });
});
