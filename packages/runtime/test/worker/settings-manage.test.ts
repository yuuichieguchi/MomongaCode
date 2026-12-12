import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PLAN_PROFILES } from '@momonga/config';
import { nodeFileSystem, systemClock, systemRandom } from '@momonga/foundation';
import { SETTINGS_MANAGE_TOOL_NAME } from '@momonga/protocol';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER, testKernelLock } from '@momonga/testkit';
import { createBuiltinTools, createDiagnosticsTools } from '@momonga/tools';
import type { DiagnosticsToolPort, SettingsManageInput } from '@momonga/tools';
import { createDiagnosticsPort } from '../../src/process/diagnostics-port.ts';
import type { DiagnosticsPort, SettingsGuardVerdict } from '../../src/ports.ts';
import { attachClient, startRun } from './client-hooks-fixtures.ts';
import { makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

type Guard = (input: SettingsManageInput) => SettingsGuardVerdict;

type TestEnv = Awaited<ReturnType<typeof makeEnv>>;

const settingsDiagnostics = (guard: Guard | undefined): { port: DiagnosticsPort; calls: string[] } => {
  const calls: string[] = [];
  const toolPort = {
    settingsManage: async (input: SettingsManageInput) => {
      calls.push(`${input.action}:${input.key ?? ''}:dryRun=${String(input.dryRun === true)}`);
      return { ok: true, output: `settings ${input.action}`, ...(input.action === 'get' || input.dryRun === true ? {} : { mutated: true as const }) };
    },
  } as unknown as DiagnosticsToolPort;
  return {
    calls,
    port: {
      load: async () => ({ tools: createDiagnosticsTools({ port: toolPort }) }),
      ...(guard === undefined ? {} : { settingsGuard: async (_session, input) => guard(input as SettingsManageInput) }),
    },
  };
};

const ASK: Guard = (input) => ({ kind: 'ask', summary: `Set ${input.key ?? ''} in user settings: before -> after; applies now.` });

const sessionIn = (env: TestEnv, mode: PermissionMode) =>
  env.store.createSession({ cwd: env.project, env: {}, permissionMode: mode, bypassAllowed: mode === 'bypassPermissions', model: env.session.model });

const setup = async (mode: PermissionMode, guard: Guard | undefined, kind: 'tui' | 'print' = 'tui') => {
  const env = await makeEnv({ mode });
  env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
  const diag = settingsDiagnostics(guard);
  const session = sessionIn(env, mode);
  const client = attachClient(env, session.id, { kind });
  const worker = env.worker(`worker-settings-${mode}-${kind}`, { diagnostics: diag.port, toolList: () => [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER)] });
  const call = async (args: Record<string, unknown>, closing = 'done') => {
    env.gateway.script.push(callsStep([{ callId: `c_${Math.random().toString(36).slice(2, 8)}`, name: SETTINGS_MANAGE_TOOL_NAME, args }]), textStep(closing));
    return startRun(env, 'Change a setting', { sessionId: session.id, clientId: client.record.clientId });
  };
  return { env, diag, worker, call };
};

describe('SettingsManage in a worker', () => {
  it.each(['manual', 'acceptEdits', 'plan'] as const)('reads a setting and previews a change without asking in %s mode', async (mode) => {
    const { env, diag, worker, call } = await setup(mode, ASK);
    const run = await call({ action: 'get', key: 'tui.theme' });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    const dry = await call({ action: 'set', key: 'tui.theme', value: 'dark', dryRun: true });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(dry.id).status).toBe('COMPLETED');
    expect(diag.calls).toEqual(['get:tui.theme:dryRun=false', 'set:tui.theme:dryRun=true']);
  });

  it('reads and previews in a non-interactive run', async () => {
    const { env, diag, worker, call } = await setup('manual', ASK, 'print');
    const run = await call({ action: 'set', key: 'tui.theme', value: 'dark', dryRun: true });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(diag.calls).toEqual(['set:tui.theme:dryRun=true']);
  });

  it.each(['manual', 'acceptEdits', 'bypassPermissions'] as const)('asks a person before saving or removing a setting in %s mode, with the summary of the change', async (mode) => {
    const { env, diag, worker, call } = await setup(mode, ASK);
    for (const args of [{ action: 'set', key: 'tui.theme', value: 'dark' }, { action: 'unset', key: 'tui.theme' }]) {
      const run = await call(args);
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('WAITING_HUMAN');
      const pending = await env.store.pendingApprovalViews(run.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.reason).toBe('Set tui.theme in user settings: before -> after; applies now.');
      await env.store.resolveApproval(pending[0]!.id, 'allow_once', 'tui');
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('COMPLETED');
    }
    expect(diag.calls).toEqual(['set:tui.theme:dryRun=false', 'unset:tui.theme:dryRun=false']);
  });

  it('writes nothing when the person rejects the change', async () => {
    const { env, diag, worker, call } = await setup('bypassPermissions', ASK);
    const run = await call({ action: 'set', key: 'tui.theme', value: 'dark' });
    expect(await env.runOnce(worker)).toBe('yielded');
    const pending = await env.store.pendingApprovalViews(run.id);
    await env.store.resolveApproval(pending[0]!.id, 'reject_once', 'tui');
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(diag.calls).toEqual([]);
    expect(env.ofType(run.id, 'tool.completed')[0]?.status).toBe('failed');
  });

  it('refuses without asking when the guard refuses the change', async () => {
    const { env, diag, worker, call } = await setup('manual', () => ({ kind: 'deny', reason: '"sandbox" is a human-only security or authority setting and cannot be changed by an AI tool.' }));
    const run = await call({ action: 'set', key: 'sandbox', value: 'none' });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(run.id).status).toBe('COMPLETED');
    expect(await env.store.pendingApprovalViews(run.id)).toHaveLength(0);
    const completed = env.ofType(run.id, 'tool.completed')[0];
    expect(completed?.status).toBe('failed');
    expect(completed?.denial?.source).toBe('setting');
    expect(diag.calls).toEqual([]);
  });

  it('refuses a real change in plan mode and in a non-interactive run without asking', async () => {
    const planned = await setup('plan', ASK);
    const run = await planned.call({ action: 'set', key: 'tui.theme', value: 'dark' });
    expect(await planned.env.runOnce(planned.worker)).toBe('yielded');
    expect(await planned.env.store.pendingApprovalViews(run.id)).toHaveLength(0);
    expect(planned.env.ofType(run.id, 'tool.completed')[0]?.status).toBe('failed');
    expect(planned.diag.calls).toEqual([]);

    const printed = await setup('manual', ASK, 'print');
    const printedRun = await printed.call({ action: 'unset', key: 'tui.theme' });
    expect(await printed.env.runOnce(printed.worker)).toBe('yielded');
    expect(await printed.env.store.pendingApprovalViews(printedRun.id)).toHaveLength(0);
    expect(printed.env.ofType(printedRun.id, 'tool.completed')[0]?.status).toBe('failed');
    expect(printed.diag.calls).toEqual([]);
  });

  it('refuses a real change in a subagent run and still reads', async () => {
    const { env, diag, worker } = await setup('manual', ASK);
    const root = await env.enqueue('Delegate', { history: 'fresh' });
    await env.seed(root.id, [{ type: 'run.started', attempt: 1, now: env.clock.now(), pins: { model: env.session.model, roles: {} }, mode: 'manual' }], 'hold');
    const child = await env.store.createChildRun({ parentRunId: root.id, parentCallId: 'call_child', input: 'Change', pins: { model: env.session.model, roles: {} }, model: env.session.model });
    if (child.kind !== 'created') throw new Error(`child run was not created: ${child.kind}`);
    env.gateway.script.push(
      callsStep([
        { callId: 'c_child_get', name: SETTINGS_MANAGE_TOOL_NAME, args: { action: 'get', key: 'tui.theme' } },
        { callId: 'c_child_set', name: SETTINGS_MANAGE_TOOL_NAME, args: { action: 'set', key: 'tui.theme', value: 'dark' } },
      ]),
      textStep('done'),
    );
    await env.runOnce(worker);
    expect(await env.store.pendingApprovalViews(child.run.id)).toHaveLength(0);
    const completed = env.ofType(child.run.id, 'tool.completed');
    expect(completed.find((event) => event.callId === env.gateway.callId('c_child_get'))?.status).toBe('completed');
    expect(completed.find((event) => event.callId === env.gateway.callId('c_child_set'))?.status).toBe('failed');
    expect(diag.calls).toEqual(['get:tui.theme:dryRun=false']);
  });

  describe('without a settings guard on the port', () => {
    it.each(['permissions.defaultMode', 'sandbox', 'security.vigil', 'hooks', 'mcpServers', 'env', 'credentials.plaintextTokenFiles', 'tools.ripgrep', 'lsp.servers', 'verification.commands', 'computerUse.enabled', 'tui.nope'])(
      'refuses %s without asking',
      async (key) => {
        const { env, diag, worker, call } = await setup('bypassPermissions', undefined);
        const run = await call({ action: 'set', key, value: 'x' });
        expect(await env.runOnce(worker)).toBe('yielded');
        expect(await env.store.pendingApprovalViews(run.id)).toHaveLength(0);
        expect(env.ofType(run.id, 'tool.completed')[0]?.denial?.source).toBe('setting');
        expect(diag.calls).toEqual([]);
      },
    );

    it('refuses a key that only user settings honour on the project layer and asks for an editable one', async () => {
      const { env, diag, worker, call } = await setup('manual', undefined);
      const refused = await call({ action: 'set', key: 'models.start', value: 'x', layer: 'project' });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(await env.store.pendingApprovalViews(refused.id)).toHaveLength(0);
      const asked = await call({ action: 'set', key: 'tui.theme', value: 'dark' });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(asked.id).status).toBe('WAITING_HUMAN');
      expect(diag.calls).toEqual([]);
    });
  });
});

describe('SettingsManage through the real diagnostics port', () => {
  const realSetup = async (mode: PermissionMode) => {
    const env = await makeEnv({ mode });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const diagnostics = createDiagnosticsPort({
      store: env.store,
      home: env.home,
      platform: process.platform,
      clock: systemClock,
      files: nodeFileSystem,
      random: systemRandom,
      lock: testKernelLock(),
      helperSelf: {},
      tmpdir: env.sessionTmpDir,
      layoutEnv: {},
      planProfiles: PLAN_PROFILES,
      sandboxKind: async () => ({}),
      skills: {},
      settings: { trusted: async () => true },
      policyVerification: {},
      runTrace: async () => undefined,
      runCost: async () => ({}),
      runCostBreakdown: async () => ({}),
    } as never);
    const session = sessionIn(env, mode);
    const client = attachClient(env, session.id, { kind: 'tui' });
    const worker = env.worker(`worker-real-settings-${mode}`, { diagnostics, toolList: () => [...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER)] });
    const call = async (args: Record<string, unknown>) => {
      env.gateway.script.push(callsStep([{ callId: `c_${Math.random().toString(36).slice(2, 8)}`, name: SETTINGS_MANAGE_TOOL_NAME, args }]), textStep('done'));
      return startRun(env, 'Change a setting', { sessionId: session.id, clientId: client.record.clientId });
    };
    return { env, worker, call, file: path.join(env.home, '.momonga', 'settings.json') };
  };

  it('reads, previews, asks with the exact change, and writes only after approval', async () => {
    const { env, worker, call, file } = await realSetup('bypassPermissions');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ tui: { theme: 'light' }, env: { API_TOKEN: 'super-secret-value' } }));
    const before = fs.readFileSync(file, 'utf8');

    const read = await call({ action: 'get' });
    expect(await env.runOnce(worker)).toBe('yielded');
    const readOutput = env.ofType(read.id, 'tool.completed')[0]?.output ?? '';
    expect(readOutput).toContain('"theme": "light"');
    expect(readOutput).not.toContain('super-secret-value');

    const preview = await call({ action: 'set', key: 'tui.theme', value: 'dark', dryRun: true });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.ofType(preview.id, 'tool.completed')[0]?.output).toContain('Dry run, nothing written.');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    const write = await call({ action: 'set', key: 'tui.theme', value: 'dark' });
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(write.id).status).toBe('WAITING_HUMAN');
    const pending = await env.store.pendingApprovalViews(write.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.reason).toBe(`Set tui.theme in user settings (${file}): "light" -> "dark"; applies now.`);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    await env.store.resolveApproval(pending[0]!.id, 'allow_once', 'tui');
    expect(await env.runOnce(worker)).toBe('yielded');
    expect(env.run(write.id).status).toBe('COMPLETED');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ tui: { theme: 'dark' }, env: { API_TOKEN: 'super-secret-value' } });
    expect(env.ofType(write.id, 'tool.completed')[0]?.mutated).toBe(true);
  });

  it('refuses a security setting and a broken value without asking and leaves the file alone', async () => {
    const { env, worker, call, file } = await realSetup('bypassPermissions');
    for (const args of [
      { action: 'set', key: 'sandbox', value: 'none' },
      { action: 'set', key: 'permissions.defaultMode', value: 'bypassPermissions' },
      { action: 'set', key: 'tools.bash.defaultTimeoutMs', value: 0 },
      { action: 'set', key: 'tui.nope', value: 1 },
    ]) {
      const run = await call(args);
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(await env.store.pendingApprovalViews(run.id)).toHaveLength(0);
      const completed = env.ofType(run.id, 'tool.completed')[0];
      expect(completed?.status).toBe('failed');
      expect(completed?.denial?.source).toBe('setting');
    }
    expect(fs.existsSync(file)).toBe(false);
  });
});
