import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { withTempDir } from '@momonga/testkit';
import {
  ADVISOR_CONSULT_TOOL_NAME,
  APP_PROOF_TOOL_NAME,
  CODE_GRAPH_TOOL_NAME,
  COMPUTER_VERIFY_TOOL_NAME,
  COST_INSPECT_TOOL_NAME,
  MCP_INSPECT_TOOL_NAME,
  MEMORY_VERIFY_TOOL_NAME,
  ORACLE_CHECK_TOOL_NAME,
  POLICY_VERIFY_TOOL_NAME,
  SANDBOX_CHECK_TOOL_NAME,
  SESSION_FORK_TOOL_NAME,
  SKILL_EVOLVE_TOOL_NAME,
  SKILL_INSPECT_TOOL_NAME,
  TRACE_ATTEST_TOOL_NAME,
  TRACE_INSPECT_TOOL_NAME,
  WORKTREE_MANAGE_TOOL_NAME,
  SETTINGS_MANAGE_TOOL_NAME,
} from '@momonga/protocol';
import {
  ToolExecutionError,
  ToolInputError,
  createComputerVerifyTool,
  createDiagnosticsTools,
  validateToolInput,
} from '@momonga/tools';
import type { ComputerUseToolHost, DiagnosticsToolPort, SubjectContext, ToolContext } from '@momonga/tools';

const makePort = (): DiagnosticsToolPort => ({
  traceAttest: vi.fn(async (input) => ({
    ok: true,
    output: `attest:${input.action ?? 'attest'}`,
    ...(input.out === undefined
      ? {}
      : { files: [{ path: path.resolve('/work', input.out), access: 'write' as const }], mutated: true as const }),
  })),
  skillEvolve: vi.fn(async (input) => ({
    ok: true,
    output: `evolve:${input.name}:${String(input.dryRun ?? false)}`,
    ...(input.dryRun === true || input.user === true
      ? {}
      : { files: [{ path: `/work/.momonga/skills/${input.name}/SKILL.md`, access: 'write' as const }], mutated: true as const }),
  })),
  policyVerify: vi.fn(async (input) => ({ ok: true, output: `policy:${input.file ?? 'folder'}` })),
  sandboxCheck: vi.fn(async () => ({ ok: true, output: 'sandbox:ok' })),
  skillInspect: vi.fn(async (input) => ({ ok: true, output: `skills:${input.name ?? 'all'}` })),
  traceInspect: vi.fn(async (input) => ({ ok: true, output: `trace:${input.runId ?? 'latest'}` })),
  costInspect: vi.fn(async (input) => ({ ok: true, output: `cost:${input.runId ?? 'session'}` })),
  memoryVerify: vi.fn(async () => ({ ok: true, output: 'memory:valid' })),
  sessionFork: vi.fn(async (input) => ({ ok: true, output: `fork:${String(input.dryRun ?? false)}` })),
  worktreeManage: vi.fn(async (input) => ({ ok: true, output: `worktree:${input.action}` })),
  mcpInspect: vi.fn(async (input) => ({ ok: true, output: `mcp:${input.action ?? 'status'}` })),
  advisorConsult: vi.fn(async (input) => ({ ok: true, output: `advisor:${input.question}` })),
  codeGraph: vi.fn(async (input) => ({ ok: true, output: `graph:${String(input.sinceHead ?? false)}` })),
  oracleCheck: vi.fn(async (input) => ({ ok: true, output: `oracle:${String(input.sinceHead ?? true)}` })),
  appProof: vi.fn(async (input) => ({ ok: true, output: `proof:${input.action ?? 'capture'}` })),
  settingsManage: vi.fn(async (input) => ({ ok: true, output: `settings:${input.action}:${input.key ?? ''}`, ...(input.action === 'get' || input.dryRun === true ? {} : { mutated: true as const }) })),
  settingsManagePreview: vi.fn(async (input) => `preview:${input.key ?? ''}`),
});

const stubContext = (cwd: string, extras: Partial<ToolContext> = {}): ToolContext =>
  ({
    signal: new AbortController().signal,
    session: { cwd },
    interactive: true,
    ...extras,
  }) as unknown as ToolContext;

describe('createDiagnosticsTools', () => {
  it('registers all 16 MomongaCode native diagnostic, workflow, and verification tools with expected sideEffect classifications', () => {
    const port = makePort();
    const tools = createDiagnosticsTools({ port });
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    expect([...byName.keys()]).toEqual([
      TRACE_ATTEST_TOOL_NAME,
      SKILL_EVOLVE_TOOL_NAME,
      POLICY_VERIFY_TOOL_NAME,
      SANDBOX_CHECK_TOOL_NAME,
      SKILL_INSPECT_TOOL_NAME,
      TRACE_INSPECT_TOOL_NAME,
      COST_INSPECT_TOOL_NAME,
      MEMORY_VERIFY_TOOL_NAME,
      SESSION_FORK_TOOL_NAME,
      WORKTREE_MANAGE_TOOL_NAME,
      MCP_INSPECT_TOOL_NAME,
      ADVISOR_CONSULT_TOOL_NAME,
      CODE_GRAPH_TOOL_NAME,
      ORACLE_CHECK_TOOL_NAME,
      APP_PROOF_TOOL_NAME,
      SETTINGS_MANAGE_TOOL_NAME,
    ]);
    expect(byName.get(APP_PROOF_TOOL_NAME)?.sideEffect).toBe('write');
    expect(byName.get(ORACLE_CHECK_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(SESSION_FORK_TOOL_NAME)?.sideEffect).toBe('write');
    expect(byName.get(WORKTREE_MANAGE_TOOL_NAME)?.sideEffect).toBe('write');
    expect(byName.get(MCP_INSPECT_TOOL_NAME)?.sideEffect).toBe('write');
    expect(byName.get(ADVISOR_CONSULT_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(CODE_GRAPH_TOOL_NAME)?.sideEffect).toBe('read_only');

    expect(byName.get(TRACE_ATTEST_TOOL_NAME)?.sideEffect).toBe('write');
    expect(byName.get(TRACE_ATTEST_TOOL_NAME)?.subjectKind).toBe('path');
    expect(byName.get(SKILL_EVOLVE_TOOL_NAME)?.sideEffect).toBe('write');
    expect(byName.get(POLICY_VERIFY_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(SANDBOX_CHECK_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(SKILL_INSPECT_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(TRACE_INSPECT_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(COST_INSPECT_TOOL_NAME)?.sideEffect).toBe('read_only');
    expect(byName.get(MEMORY_VERIFY_TOOL_NAME)?.sideEffect).toBe('read_only');
  });

  it('computes dynamic path subjects and locations for TraceAttest and forwards files/mutated metadata', async () => {
    const port = makePort();
    const tools = createDiagnosticsTools({ port });
    const traceAttest = tools.find((tool) => tool.name === TRACE_ATTEST_TOOL_NAME)!;
    const skillEvolve = tools.find((tool) => tool.name === SKILL_EVOLVE_TOOL_NAME)!;
    const policyVerify = tools.find((tool) => tool.name === POLICY_VERIFY_TOOL_NAME)!;
    const subjectCtx = { cwd: '/work', workingDirectory: '/work', home: '/home/u', roots: ['/work'] } as unknown as SubjectContext;

    expect(traceAttest.subject({ action: 'pubkey' }, subjectCtx)).toEqual({
      kind: 'path',
      tool: TRACE_ATTEST_TOOL_NAME,
      paths: [],
      access: 'read',
    });
    expect(policyVerify.subject({}, subjectCtx)).toEqual({
      kind: 'none',
      tool: POLICY_VERIFY_TOOL_NAME,
    });
    expect(policyVerify.subject({ file: '.claude/settings.json' }, subjectCtx)).toEqual({
      kind: 'path',
      tool: POLICY_VERIFY_TOOL_NAME,
      paths: ['/work/.claude/settings.json'],
      access: 'read',
    });
    expect(traceAttest.subject({ action: 'attest', out: '.git/config' }, subjectCtx)).toEqual({
      kind: 'path',
      tool: TRACE_ATTEST_TOOL_NAME,
      paths: ['/work/.git/config'],
      access: 'write',
    });
    expect(traceAttest.subject({ action: 'verify', filePath: 'att.json', publicKeyPath: '/home/u/.momonga/attestation/ed25519.pub' }, subjectCtx)).toEqual({
      kind: 'path',
      tool: TRACE_ATTEST_TOOL_NAME,
      paths: ['/work/att.json'],
      access: 'read',
    });

    const ctx = stubContext('/work');
    expect(await traceAttest.execute({ action: 'attest', out: 'att.json' }, ctx, undefined)).toEqual({
      status: 'completed',
      output: 'attest:attest',
      files: [{ path: '/work/att.json', access: 'write' }],
      mutated: true,
    });
    expect(await skillEvolve.execute({ name: 'verify-pr' }, ctx, undefined)).toEqual({
      status: 'completed',
      output: 'evolve:verify-pr:false',
      files: [{ path: '/work/.momonga/skills/verify-pr/SKILL.md', access: 'write' }],
      mutated: true,
    });
  });

  it('enforces preconditions on TraceAttest verify and SkillEvolve name', async () => {
    const port = makePort();
    const tools = createDiagnosticsTools({ port });
    const traceAttest = tools.find((tool) => tool.name === TRACE_ATTEST_TOOL_NAME)!;
    const skillEvolve = tools.find((tool) => tool.name === SKILL_EVOLVE_TOOL_NAME)!;

    await expect(traceAttest.precondition?.({ action: 'verify' }, {} as never)).rejects.toThrow(ToolInputError);
    await expect(skillEvolve.precondition?.({ name: '../Bad_Name' }, {} as never)).rejects.toThrow(ToolInputError);

    const valid = await validateToolInput(skillEvolve, { name: 'verify-pr', dryRun: true });
    expect(valid.ok).toBe(true);
  });

  it('delegates execution to DiagnosticsToolPort and maps ok/failed status', async () => {
    const port = makePort();
    port.memoryVerify = vi.fn(async () => ({ ok: false, output: 'status: tampered' }));
    const tools = createDiagnosticsTools({ port });
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const ctx = stubContext(process.cwd());

    expect(await byName.get(POLICY_VERIFY_TOOL_NAME)!.execute({ file: '.claude/settings.json' }, ctx, undefined)).toEqual({
      status: 'completed',
      output: 'policy:.claude/settings.json',
    });
    expect(await byName.get(SANDBOX_CHECK_TOOL_NAME)!.execute({}, ctx, undefined)).toEqual({
      status: 'completed',
      output: 'sandbox:ok',
    });
    expect(await byName.get(MEMORY_VERIFY_TOOL_NAME)!.execute({}, ctx, undefined)).toEqual({
      status: 'failed',
      output: 'status: tampered',
    });
  });
});

describe('SettingsManage tool', () => {
  const settingsTool = (port = makePort()) => createDiagnosticsTools({ port }).find((tool) => tool.name === SETTINGS_MANAGE_TOOL_NAME)!;

  it('is a deferred optional write tool whose plan-mode handling is per call', () => {
    const tool = settingsTool();
    expect(tool.sideEffect).toBe('write');
    expect(tool.tier).toBe('optional');
    expect(tool.deferByDefault).toBe(true);
    expect(tool.planModePerCall).toBe(true);
    expect(tool.output).toBe('harness');
    expect(tool.subject({ action: 'get' }, {} as never)).toEqual({ kind: 'none', tool: SETTINGS_MANAGE_TOOL_NAME });
  });

  it('requires a key for unset and a key and value for set', async () => {
    const tool = settingsTool();
    await expect(tool.precondition?.({ action: 'set', key: 'tui.theme' }, {} as never)).rejects.toThrow(ToolInputError);
    await expect(tool.precondition?.({ action: 'set', value: 'dark' }, {} as never)).rejects.toThrow(ToolInputError);
    await expect(tool.precondition?.({ action: 'unset' }, {} as never)).rejects.toThrow(ToolInputError);
    await expect(tool.precondition?.({ action: 'set', key: 'tui.sidebar', value: false }, {} as never)).resolves.toBeUndefined();
    await expect(tool.precondition?.({ action: 'get' }, {} as never)).resolves.toBeUndefined();
  });

  it('titles each action with the key, value and layer', async () => {
    const tool = settingsTool();
    expect(await tool.title({ action: 'get' }, {} as never)).toBe('SettingsManage get');
    expect(await tool.title({ action: 'set', key: 'tui.theme', value: 'dark' }, {} as never)).toBe('SettingsManage set tui.theme = "dark" (user)');
    expect(await tool.title({ action: 'unset', key: 'tui.theme', layer: 'local', dryRun: true }, {} as never)).toBe('SettingsManage unset tui.theme (local) (dry-run)');
  });

  it('shows the previewed change in the approval of a real write only', async () => {
    const port = makePort();
    const tool = settingsTool(port);
    const ctx = { signal: new AbortController().signal } as never;
    expect(await tool.approval?.({ action: 'set', key: 'tui.theme', value: 'dark' }, ctx)).toEqual({ effect: 'preview:tui.theme' });
    expect(await tool.approval?.({ action: 'get', key: 'tui.theme' }, ctx)).toEqual({});
    expect(await tool.approval?.({ action: 'set', key: 'tui.theme', value: 'dark', dryRun: true }, ctx)).toEqual({});
    expect(port.settingsManagePreview).toHaveBeenCalledTimes(1);
  });

  it('delegates execution to the port and forwards the mutated flag only for a real write', async () => {
    const tool = settingsTool();
    const ctx = stubContext('/work');
    expect(await tool.execute({ action: 'get', key: 'tui.theme' }, ctx, undefined)).toEqual({ status: 'completed', output: 'settings:get:tui.theme' });
    expect(await tool.execute({ action: 'set', key: 'tui.theme', value: 'dark' }, ctx, undefined)).toEqual({ status: 'completed', output: 'settings:set:tui.theme', mutated: true });
  });
});

describe('createComputerVerifyTool', () => {
  it('blocks non-interactive execution and workspace path traversal, and runs valid specs', async (context) => {
    const tmpDir = withTempDir(context, { prefix: 'momonga-cv-' });
    const specPath = path.join(tmpDir, 'gui-e2e.json');
      await writeFile(
        specPath,
        JSON.stringify({
          name: 'Smoke',
          appName: 'DemoApp',
          steps: [{ kind: 'expect_window', titleContains: 'Main' }],
        }),
        'utf8',
      );

      const host: ComputerUseToolHost = {
        sessionId: 'sess-1',
        sessionKey: 'run-1',
        label: 'Main agent',
        isEnabled: () => true,
        isAppApproved: () => true,
        approveApp: () => undefined,
        sessionState: () => 'active',
        observe: vi.fn(async () => ({
          windows: [
            {
              windowId: 7,
              appName: 'DemoApp',
              pid: 123,
              title: 'DemoApp — Main',
              bounds: { x: 0, y: 0, width: 800, height: 600 },
              minimized: false,
              onScreen: true,
            },
          ],
        })),
        act: vi.fn(async () => ({ performed: 'noop', appName: 'DemoApp', windowId: 7 })),
      };

      const tool = createComputerVerifyTool(host);
      expect(tool.name).toBe(COMPUTER_VERIFY_TOOL_NAME);

      await expect(
        tool.execute({ specPath: 'gui-e2e.json' }, stubContext(tmpDir, { interactive: false, computerUse: host }), undefined),
      ).rejects.toThrow(ToolExecutionError);

      await expect(
        tool.execute({ specPath: '../escape.json' }, stubContext(tmpDir, { interactive: true, computerUse: host }), undefined),
      ).rejects.toThrow(ToolExecutionError);

    const result = await tool.execute({ specPath: 'gui-e2e.json' }, stubContext(tmpDir, { interactive: true, computerUse: host }), undefined);
    expect(result.status).toBe('completed');
    if (result.status !== 'pending') {
      expect(result.output).toContain('PASSED');
    }
  });
});
