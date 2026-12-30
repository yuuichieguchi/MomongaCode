import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { computeFileRules } from '@momonga/policy';
import { HOST_SANDBOX_KIND, protectedSetWith, testProbes } from '@momonga/testkit';
import { nodeFileSystem, resolveLayoutLocks, ruleEnforcementOf, systemClock, systemRandom } from '@momonga/foundation';
import {
  ADVISOR_CONSULT_TOOL_NAME,
  CODE_GRAPH_TOOL_NAME,
  COMPUTER_VERIFY_TOOL_NAME,
  COST_INSPECT_TOOL_NAME,
  MCP_INSPECT_TOOL_NAME,
  MEMORY_VERIFY_TOOL_NAME,
  POLICY_VERIFY_TOOL_NAME,
  SANDBOX_CHECK_TOOL_NAME,
  SESSION_FORK_TOOL_NAME,
  SKILL_EVOLVE_TOOL_NAME,
  SKILL_INSPECT_TOOL_NAME,
  TRACE_ATTEST_TOOL_NAME,
  TRACE_INSPECT_TOOL_NAME,
  WORKTREE_MANAGE_TOOL_NAME,
} from '@momonga/protocol';
import type { ComputerUseDoctorView } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools, createComputerUseTools, createDiagnosticsTools } from '@momonga/tools';
import type { ComputerUseDriver, DiagnosticsToolPort } from '@momonga/tools';
import { createComputerUseManager } from '../../src/process/computer-use-manager.ts';
import { createDiagnosticsPort } from '../../src/process/diagnostics-port.ts';
import { createWorkflowService } from '../../src/service/workflow-service.ts';
import { systemTimers } from '../../src/service/timers.ts';
import type { DiagnosticsPort } from '../../src/ports.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { EXTRA_ROOT, diskSkillsPort, makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

const createStubDiagnosticsPort = (): { port: DiagnosticsPort; calls: string[] } => {
  const calls: string[] = [];
  const toolPort: DiagnosticsToolPort = {
    traceAttest: async (input) => {
      calls.push(`TraceAttest:${input.action ?? 'attest'}:${input.out ?? ''}`);
      return {
        ok: true,
        output: `attested ${input.action ?? 'attest'}`,
        ...(input.out === undefined
          ? {}
          : { files: [{ path: path.resolve('/tmp', input.out), access: 'write' as const }], mutated: true as const }),
      };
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
    sessionFork: async (input) => {
      calls.push(`SessionFork:dryRun=${String(input.dryRun === true)}`);
      return { ok: true, output: 'forked' };
    },
    worktreeManage: async (input) => {
      calls.push(`WorktreeManage:${input.action}`);
      return { ok: true, output: `worktree ${input.action}` };
    },
    mcpInspect: async (input) => {
      calls.push(`McpInspect:${input.action ?? 'status'}`);
      return { ok: true, output: `mcp ${input.action ?? 'status'}` };
    },
    advisorConsult: async (input) => {
      calls.push(`AdvisorConsult:${input.question}`);
      return { ok: true, output: 'advisor answer' };
    },
    codeGraph: async (input) => {
      calls.push(`CodeGraph:sinceHead=${String(input.sinceHead === true)}`);
      return { ok: true, output: 'graph summary' };
    },
    oracleCheck: async (input) => {
      calls.push(`OracleCheck:sinceHead=${String(input.sinceHead !== false)}`);
      return { ok: true, output: 'oracle summary' };
    },
    appProof: async (input) => {
      calls.push(`AppProof:${input.action ?? 'capture'}`);
      return { ok: true, output: 'proof summary' };
    },
    settingsManage: async () => ({ ok: true, output: 'settings summary' }),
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

    // 2. TraceAttest with out writes a file -> asks for approval in manual mode with valid suggestedRule
    env.gateway.script.push(
      callsStep([{ callId: 'c_att_out', name: TRACE_ATTEST_TOOL_NAME, args: { action: 'attest', out: 'att.json' } }]),
      textStep('Signed and wrote att.json.'),
    );
    const outRun = await startRun(env, 'Write attestation', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(outRun.id).status).toBe('WAITING_HUMAN');
    const outPending = await env.store.pendingApprovalViews(outRun.id);
    expect(outPending).toHaveLength(1);
    expect(outPending[0]?.suggestedRule).toBe(TRACE_ATTEST_TOOL_NAME);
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

    // 4. Read-only / dryRun workflow tools auto-allow, while mutating SessionFork / WorktreeManage / McpInspect require humanOnly approval even in bypassPermissions
    env.gateway.script.push(
      callsStep([
        { callId: 'c_fork_dry', name: SESSION_FORK_TOOL_NAME, args: { dryRun: true } },
        { callId: 'c_wt_list', name: WORKTREE_MANAGE_TOOL_NAME, args: { action: 'list' } },
        { callId: 'c_mcp_stat', name: MCP_INSPECT_TOOL_NAME, args: { action: 'status' } },
        { callId: 'c_adv', name: ADVISOR_CONSULT_TOOL_NAME, args: { question: 'Check deadlock invariant' } },
        { callId: 'c_cg', name: CODE_GRAPH_TOOL_NAME, args: { sinceHead: true } },
      ]),
      textStep('Read-only workflow tools completed.'),
    );
    const wfReadRun = await startRun(env, 'Run workflow reads', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(wfReadRun.id).status).toBe('COMPLETED');
    expect(diag.calls).toContain('SessionFork:dryRun=true');
    expect(diag.calls).toContain('WorktreeManage:list');
    expect(diag.calls).toContain('McpInspect:status');
    expect(diag.calls).toContain('AdvisorConsult:Check deadlock invariant');
    expect(diag.calls).toContain('CodeGraph:sinceHead=true');

    for (const [callId, toolName, args] of [
      ['c_fork_real', SESSION_FORK_TOOL_NAME, { keepTurns: 1 }],
      ['c_wt_create', WORKTREE_MANAGE_TOOL_NAME, { action: 'create', name: 'exp-1' }],
      ['c_mcp_reap', MCP_INSPECT_TOOL_NAME, { action: 'reap', reason: 'idle' }],
    ] as const) {
      env.gateway.script.push(callsStep([{ callId, name: toolName, args }]), textStep('Approved.'));
      const gatedRun = await startRun(env, `Gate ${toolName}`, {
        sessionId: bypassSession.id,
        clientId: bypassClient.record.clientId,
      });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(gatedRun.id).status).toBe('WAITING_HUMAN');
      const pending = await env.store.pendingApprovalViews(gatedRun.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.reason).toContain('human approval');
      await env.store.resolveApproval(pending[0]!.id, 'allow_once', 'tui');
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(gatedRun.id).status).toBe('COMPLETED');
    }
  });

  it('enforces protected-path human approval and Edit(...) deny rules on TraceAttest(out) in acceptEdits and bypassPermissions', async () => {
    const env = await makeEnv({ mode: 'acceptEdits' });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    await writeFile(path.join(env.project, 'AGENTS.md'), '# Mandate\n', 'utf8');
    env.settings.extraRules.push({ effect: 'deny', rule: 'Edit(blocked/**)' }, { effect: 'deny', rule: 'Read(secret-dir/**)' });

    const diag = createStubDiagnosticsPort();
    const tuiClient = attachClient(env, env.session.id, { kind: 'tui' });
    const worker = env.worker('worker-protected', {
      diagnostics: diag.port,
      toolList: () => [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER), ...createComputerUseTools()],
      tools: {
        policyFor: async (target, policyOptions) => {
          const roots = [target.cwd, EXTRA_ROOT];
          const fileRules = await computeFileRules(policyOptions.rules, roots, env.sessionTmpDir, ruleEnforcementOf(HOST_SANDBOX_KIND), testProbes());
          const protectedSet = protectedSetWith(roots, [path.join(env.project, 'AGENTS.md')]);
          return {
            roots,
            sandboxPolicy: {
              writableRoots: [env.project],
              writeDenied: [],
              protectedSet,
              writeDeniedLiterals: [],
              fileRules,
              readDenied: [],
              readAllowed: [env.sessionTmpDir],
              network: 'deny',
            },
            tmpDir: env.sessionTmpDir,
            env: policyOptions.env,
          };
        },
      },
    });

    // 1. Edit(blocked/**) deny rule blocks TraceAttest writing to blocked/att.json even in acceptEdits
    env.gateway.script.push(
      callsStep([{ callId: 'c_denied_out', name: TRACE_ATTEST_TOOL_NAME, args: { action: 'attest', out: 'blocked/att.json' } }]),
      textStep('Blocked as expected.'),
    );
    const deniedRun = await startRun(env, 'Try blocked path', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(deniedRun.id).status).toBe('COMPLETED');
    const deniedCompleted = env.ofType(deniedRun.id, 'tool.completed')[0];
    expect(deniedCompleted?.status).toBe('failed');
    expect(deniedCompleted?.denial?.source).toBe('rule');
    expect(diag.calls).not.toContain('TraceAttest:attest:blocked/att.json');

    // 1b. Read(secret-dir/**) deny rule blocks PolicyVerify(file), ComputerVerify(specPath), CodeGraph(importersOf), and AdvisorConsult(focusFiles)
    env.gateway.script.push(
      callsStep([
        { callId: 'c_denied_pv', name: POLICY_VERIFY_TOOL_NAME, args: { file: 'secret-dir/settings.json' } },
        { callId: 'c_denied_cv', name: COMPUTER_VERIFY_TOOL_NAME, args: { specPath: 'secret-dir/gui.json' } },
        { callId: 'c_denied_cg', name: CODE_GRAPH_TOOL_NAME, args: { importersOf: 'secret-dir/internal.ts' } },
        {
          callId: 'c_denied_adv',
          name: ADVISOR_CONSULT_TOOL_NAME,
          args: { question: 'Audit internal secret module', focusFiles: ['secret-dir/internal.ts'], dryRun: true },
        },
      ]),
      textStep('Read-denied paths blocked.'),
    );
    const readDeniedRun = await startRun(env, 'Try read-denied policy and spec', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(readDeniedRun.id).status).toBe('COMPLETED');
    const readDeniedEvents = env.ofType(readDeniedRun.id, 'tool.completed');
    expect(readDeniedEvents).toHaveLength(4);
    for (const ev of readDeniedEvents) {
      expect(ev.denial?.source).toBe('rule');
    }
    expect(diag.calls).not.toContain('PolicyVerify:secret-dir/settings.json');

    // 2. Writing to protected AGENTS.md asks a person even in bypassPermissions mode
    const bypassSession = env.store.createSession({
      cwd: env.project,
      env: {},
      permissionMode: 'bypassPermissions',
      bypassAllowed: true,
      model: env.session.model,
    });
    const bypassClient = attachClient(env, bypassSession.id, { kind: 'tui' });
    env.gateway.script.push(
      callsStep([{ callId: 'c_prot_out', name: TRACE_ATTEST_TOOL_NAME, args: { action: 'attest', out: 'AGENTS.md' } }]),
      textStep('Handled protected path.'),
    );
    const protRun = await startRun(env, 'Try protected overwrite', {
      sessionId: bypassSession.id,
      clientId: bypassClient.record.clientId,
    });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(protRun.id).status).toBe('WAITING_HUMAN');
    const protPending = await env.store.pendingApprovalViews(protRun.id);
    expect(protPending).toHaveLength(1);
    expect(protPending[0]?.reason).toContain('protected path');
    expect(diag.calls).not.toContain('TraceAttest:attest:AGENTS.md');
  });

  it('isolates cross-folder runs and uses off-thread policyVerification in createDiagnosticsPort', async () => {
    const env = await makeEnv({ mode: 'manual' });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const otherFolder = path.join(env.home, 'other-repo');
    await mkdir(otherFolder, { recursive: true });
    const otherSession = env.store.createSession({
      cwd: otherFolder,
      env: {},
      permissionMode: 'manual',
      model: env.session.model,
    });

    const lockDir = path.join(env.home, 'diag-locks');
    await mkdir(lockDir, { recursive: true });
    const policySpy = vi.fn(async () => ({
      fingerprint: 'fp',
      stored: false,
      exitCode: 1,
      text: 'refuted',
      findings: {
        results: [
          {
            id: 'vigil-contracts',
            verdict: { status: 'refuted', findings: [{ message: 'candidate skill violates trace policy' }] },
          },
        ],
      },
    }));
    const port = createDiagnosticsPort({
      store: env.store,
      home: env.home,
      platform: process.platform,
      clock: systemClock,
      files: nodeFileSystem,
      random: systemRandom,
      lock: resolveLayoutLocks({ callLocks: lockDir, lockProof: lockDir }).mechanism,
      helperSelf: { execPath: process.execPath },
      tmpdir: env.home,
      sandboxKind: async () => 'seatbelt',
      skills: diskSkillsPort(env.home),
      settings: env.settings,
      policyVerification: policySpy,
      runTrace: async () => undefined,
      runCost: async () => ({ report: {} as never, text: '$0.00' }),
      runCostBreakdown: async () => ({ breakdown: {} as never, text: '$0.00' }),
    });

    // Finish a clean run in env.project so SkillEvolve can distill it across sessions
    env.gateway.script.push(
      callsStep([{ callId: 'c_read', name: 'Read', args: { file_path: 'README.md' } }]),
      textStep('Read README.'),
    );
    await writeFile(path.join(env.project, 'README.md'), 'hello\n', 'utf8');
    await env.store.trust.setAsked(env.project, 'trusted', new AbortController().signal);
    const tuiClient = attachClient(env, env.session.id, { kind: 'tui' });
    const worker = env.worker('worker-clean', {
      toolList: () => [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER)],
    });
    const cleanRun = await startRun(env, 'Read README cleanly', { clientId: tuiClient.record.clientId });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(cleanRun.id).status).toBe('COMPLETED');

    const otherCreated = await env.store.createRunAndEnqueue(otherSession.id, {
      input: 'Secret prompt from other repo',
      timeoutMs: 30_000,
      limits: {},
      pins: {},
    });
    expect(otherCreated.kind).toBe('created');
    if (otherCreated.kind !== 'created') throw new Error('expected created run');
    const otherRunId = otherCreated.run.id;

    // Open a brand-new session in the SAME folder to test cross-session defaultRunIdFor + cross-folder isolation
    const secondSession = env.store.createSession({
      cwd: env.project,
      env: {},
      permissionMode: 'manual',
      model: env.session.model,
    });
    const loaded = await port.load(secondSession, 'in-flight-run', new AbortController().signal);
    const byName = new Map(loaded.tools.map((t) => [t.name, t]));
    const ctx = { signal: new AbortController().signal, session: { cwd: env.project } } as never;

    // Cross-folder runId is rejected across TraceAttest, SkillEvolve, TraceInspect, and CostInspect
    for (const toolName of [TRACE_ATTEST_TOOL_NAME, TRACE_INSPECT_TOOL_NAME, COST_INSPECT_TOOL_NAME] as const) {
      const res = await byName.get(toolName)!.execute({ runId: otherRunId }, ctx, undefined);
      expect(res.status).toBe('failed');
      if (res.status !== 'pending') expect(res.output).toContain('belongs to a different folder');
    }
    const crossEvolve = await byName
      .get(SKILL_EVOLVE_TOOL_NAME)!
      .execute({ name: 'cross-leak', runId: otherRunId, dryRun: true }, ctx, undefined);
    expect(crossEvolve.status).toBe('failed');
    if (crossEvolve.status !== 'pending') expect(crossEvolve.output).toContain('belongs to a different folder');

    // Same-folder cross-session defaultRunIdFor finds cleanRun and delegates Z3 check to policyVerification
    const evolveRes = await byName.get(SKILL_EVOLVE_TOOL_NAME)!.execute({ name: 'readme-check', dryRun: true }, ctx, undefined);
    expect(policySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: env.project,
        candidateSkill: expect.objectContaining({ name: 'readme-check' }),
      }),
      expect.any(AbortSignal),
    );
    expect(evolveRes.status).toBe('failed');
    if (evolveRes.status !== 'pending') {
      expect(evolveRes.output).toContain('candidate skill violates trace policy');
    }

    // Standalone PolicyVerify(file) runs through rule-verifier host and handles PolicyFileError cleanly
    await mkdir(path.join(env.project, '.momonga'), { recursive: true });
    await writeFile(
      path.join(env.project, '.momonga', 'candidate.json'),
      JSON.stringify({ permissions: { allow: ['Bash(npm test:*)'], deny: ['Read(~/.ssh/**)'] } }),
      'utf8',
    );
    const validPolicyRes = await byName
      .get(POLICY_VERIFY_TOOL_NAME)!
      .execute({ file: '.momonga/candidate.json', format: 'settings-json' }, ctx, undefined);
    expect(validPolicyRes.status).toBe('completed');
    if (validPolicyRes.status !== 'pending') {
      expect(validPolicyRes.output).toContain('No rule is refuted');
    }

    await writeFile(path.join(env.project, '.momonga', 'broken.json'), '{not-json', 'utf8');
    const brokenPolicyRes = await byName
      .get(POLICY_VERIFY_TOOL_NAME)!
      .execute({ file: '.momonga/broken.json', format: 'settings-json' }, ctx, undefined);
    expect(brokenPolicyRes.status).toBe('failed');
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

  it('computes CodeGraph pre-edit blast radius (importersOf + includeEdges) and runs offline Z3 Sovereign AdvisorConsult dryRun without a gateway', async () => {
    const env = await makeEnv({ mode: 'manual' });
    await mkdir(path.join(env.project, 'src'), { recursive: true });
    await writeFile(
      path.join(env.project, 'src', 'core.ts'),
      [
        'const INTERNAL_VAULT_SALT = "top-secret-literal-9981";',
        'export function computeAcmeSignature(payload: string): string {',
        '  return payload + INTERNAL_VAULT_SALT;',
        '}',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      path.join(env.project, 'src', 'service.ts'),
      [
        "import { computeAcmeSignature } from './core.ts';",
        'export function handleTenantOrder(orderId: string): string {',
        '  return computeAcmeSignature(orderId);',
        '}',
      ].join('\n'),
      'utf8',
    );
    await writeFile(
      path.join(env.project, 'src', 'route.ts'),
      [
        "import { handleTenantOrder } from './service.ts';",
        'export function postOrderEndpoint(id: string): string {',
        '  return handleTenantOrder(id);',
        '}',
      ].join('\n'),
      'utf8',
    );

    const lockDir = path.join(env.home, 'wf-diag-locks');
    await mkdir(lockDir, { recursive: true });
    const lock = resolveLayoutLocks({ callLocks: lockDir, lockProof: lockDir }).mechanism;
    const workflow = createWorkflowService({
      store: env.store,
      clock: systemClock,
      timers: systemTimers,
      files: nodeFileSystem,
      random: systemRandom,
      lock,
      notifier: { watchSession: () => () => undefined, watchedSessionIds: () => [] },
      defaults: { limits: { maxSteps: 50, maxTotalTokens: 1_000_000 }, runTimeoutMs: 60_000 } as never,
    });
    const port = createDiagnosticsPort({
      store: env.store,
      home: env.home,
      platform: process.platform,
      clock: systemClock,
      files: nodeFileSystem,
      random: systemRandom,
      lock,
      helperSelf: { execPath: process.execPath },
      tmpdir: env.home,
      sandboxKind: async () => 'seatbelt',
      skills: diskSkillsPort(env.home),
      settings: env.settings,
      policyVerification: async () => ({ fingerprint: 'fp', stored: true, exitCode: 0, text: 'ok', findings: { exitCode: 0 } }),
      runTrace: async () => undefined,
      runCost: async () => ({ report: {} as never, text: '$0.00' }),
      runCostBreakdown: async () => ({ breakdown: {} as never, text: '$0.00' }),
      workflow,
    });

    const sessionWithEnvSecret = env.store.createSession({
      cwd: env.project,
      env: { ACME_API_SECRET: 'super-secret-env-token-4422' },
      permissionMode: 'manual',
      model: env.session.model,
    });
    const loaded = await port.load(sessionWithEnvSecret, 'run-audit-1', new AbortController().signal);
    const byName = new Map(loaded.tools.map((tool) => [tool.name, tool]));
    const ctx = { signal: new AbortController().signal, session: { cwd: env.project } } as never;

    const blastRes = await byName
      .get(CODE_GRAPH_TOOL_NAME)!
      .execute({ importersOf: 'src/core.ts', includeEdges: true }, ctx, undefined);
    expect(blastRes.status).toBe('completed');
    if (blastRes.status !== 'pending') {
      expect(blastRes.output).toContain('blast radius (src/core.ts): 1 direct importer(s), 2 total reverse-importer(s)');
      expect(blastRes.output).toContain('computeAcmeSignature');
      expect(blastRes.output).toContain('src/service.ts (imports: computeAcmeSignature)');
      expect(blastRes.output).toContain('indirect reverse-importers (1): src/route.ts');
      expect(blastRes.output).toContain('edges (2):');
      expect(blastRes.output).toContain('src/service.ts -> src/core.ts {computeAcmeSignature}');
    }

    const missingModRes = await byName
      .get(CODE_GRAPH_TOOL_NAME)!
      .execute({ importersOf: 'src/does-not-exist.ts' }, ctx, undefined);
    expect(missingModRes.status).toBe('failed');
    if (missingModRes.status !== 'pending') {
      expect(missingModRes.output).toContain('does not exist in');
    }

    const dirModRes = await byName
      .get(CODE_GRAPH_TOOL_NAME)!
      .execute({ importersOf: 'src' }, ctx, undefined);
    expect(dirModRes.status).toBe('failed');
    if (dirModRes.status !== 'pending') {
      expect(dirModRes.output).toContain('is a directory');
    }

    await writeFile(path.join(env.project, 'NOTES.md'), '# notes\n', 'utf8');
    const unsupportedModRes = await byName
      .get(CODE_GRAPH_TOOL_NAME)!
      .execute({ importersOf: 'NOTES.md' }, ctx, undefined);
    expect(unsupportedModRes.status).toBe('failed');
    if (unsupportedModRes.status !== 'pending') {
      expect(unsupportedModRes.output).toContain('has an unsupported extension');
      expect(unsupportedModRes.output).toContain('supported languages:');
    }

    const missingAdvisorToolRes = await byName.get(ADVISOR_CONSULT_TOOL_NAME)!.execute(
      {
        question: 'Audit missing focus file',
        focusFiles: ['src/missing-focus.ts'],
        dryRun: true,
      },
      ctx,
      undefined,
    );
    expect(missingAdvisorToolRes.status).toBe('failed');
    if (missingAdvisorToolRes.status !== 'pending') {
      expect(missingAdvisorToolRes.output).toContain('does not exist');
    }

    const dryAdvisorRes = await byName.get(ADVISOR_CONSULT_TOOL_NAME)!.execute(
      {
        question: 'Could computeAcmeSignature in src/core.ts race under concurrent tenant requests?',
        focusFiles: ['src/core.ts'],
        dryRun: true,
      },
      ctx,
      undefined,
    );
    expect(dryAdvisorRes.status).toBe('completed');
    if (dryAdvisorRes.status !== 'pending') {
      expect(dryAdvisorRes.output).toContain('[Advisor (dry-run): z3-sovereign-dry-run (0 tok)]');
      expect(dryAdvisorRes.output).toContain('[Sovereign Z3 proved:');
      expect(dryAdvisorRes.output).not.toContain('top-secret-literal-9981');
      expect(dryAdvisorRes.output).not.toContain('computeAcmeSignature');
      expect(dryAdvisorRes.output).not.toContain('super-secret-env-token-4422');
      expect(dryAdvisorRes.output).toMatch(/SYM_\d{3}/);
      expect(dryAdvisorRes.output).toMatch(/MOD_\d{3}/);
    }
  });
});
