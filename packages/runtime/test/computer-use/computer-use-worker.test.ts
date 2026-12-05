import { describe, expect, it } from 'vitest';
import {
  COMPUTER_ACT_TOOL_NAME,
  COMPUTER_OBSERVE_TOOL_NAME,
  COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID,
  COMPUTER_USE_TAKE_CONTROL_OPTION_ID,
} from '@momonga/protocol';
import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionView,
} from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import { createBuiltinTools, createComputerUseTools } from '@momonga/tools';
import type {
  ComputerUseActDriverResult,
  ComputerUseDriver,
  ComputerUseDriverEvent,
  ComputerUseObserveDriverResult,
  ComputerUseWindowInfo,
} from '@momonga/tools';
import { createComputerUseManager } from '../../src/process/computer-use-manager.ts';
import { capabilitiesFor, makeEnv } from '../worker/harness.ts';
import { attachClient, startRun } from '../worker/client-hooks-fixtures.ts';
import { callsStep, textStep } from '../worker/scripts.ts';

const createFakeDriver = () => {
  const listeners = new Set<(event: ComputerUseDriverEvent) => void>();
  const previews: ComputerUseActionPreview[] = [];
  let notifyPreview: (() => void) | undefined;
  const previewed = new Promise<void>((resolve) => {
    notifyPreview = resolve;
  });
  const cleared: string[] = [];
  const acts: string[] = [];
  const windows: ComputerUseWindowInfo[] = [
    { windowId: 101, appName: 'Reminders', bundleId: 'com.apple.reminders', pid: 1001, title: 'Reminders', bounds: { x: 0, y: 0, width: 800, height: 600 }, minimized: false, onScreen: true },
  ];

  const driver: ComputerUseDriver = {
    supported: true,
    doctor: async (): Promise<ComputerUseDoctorView> => ({
      supported: true,
      platform: 'darwin',
      helperAvailable: true,
      accessibility: 'granted',
      screenRecording: 'granted',
    }),
    listWindows: async () => [...windows],
    observe: async (req): Promise<ComputerUseObserveDriverResult> => ({
      windows: [...windows],
      window: windows[0]!,
      axTree: [{ path: '0', role: 'AXButton', title: 'Add', enabled: true, actions: ['AXPress'] }],
      ...(req.includeScreenshot ? { screenshot: { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' } } : {}),
    }),
    act: async (req): Promise<ComputerUseActDriverResult> => {
      acts.push(`${req.input.action}:${req.input.appName ?? ''}`);
      return {
        performed: `${req.input.action} done`,
        appName: req.input.appName ?? 'Reminders',
        windowId: 101,
      };
    },
    previewAction: async (preview) => {
      previews.push(preview);
      notifyPreview?.();
    },
    clearPreview: async (sessionKey) => {
      cleared.push(sessionKey);
    },
    updateSession: async (_session: ComputerUseSessionView) => undefined,
    openViewer: async () => undefined,
    closeViewer: async () => undefined,
    focusWindow: async () => undefined,
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: async () => undefined,
  };

  return { driver, previews, previewed, cleared, acts };
};

describe('Computer Use worker integration', () => {
  it('enforces tiered approvals, Take control, preview highlight, plan/non-interactive refusal, and ephemeral-only screenshots', async () => {
    const env = await makeEnv({
      mode: 'manual',
      capabilities: capabilitiesFor(100_000, {
        imageInput: true,
        imageTokens: { pixelsPerToken: 750, maxTokens: 1600, minTokens: 85 },
      }),
    });
    env.settings.toolsValue = { ...env.settings.toolsValue, deferral: false, conciseDescriptions: false };
    const fake = createFakeDriver();
    const manager = createComputerUseManager({
      driver: fake.driver,
      platform: 'darwin',
      readConfiguredEnabled: () => true,
    });

    try {
      const tuiClient = attachClient(env, env.session.id, { kind: 'tui' });
      const worker = env.worker('worker-cu', {
        toolList: () => [
          ...createBuiltinTools(TEST_BUILTIN_TOOL_OFFER),
          ...createComputerUseTools(manager.hostForRun({ rootSessionId: env.session.id, runId: 'run-init', label: 'Main agent' })),
        ],
        tools: { computerUse: manager },
      });

      // 1. list_windows runs without approval; inspect_window asks once with Allow app for session
      env.gateway.script.push(
        callsStep([{ callId: 'c_list', name: COMPUTER_OBSERVE_TOOL_NAME, args: { mode: 'list_windows' } }]),
        callsStep([{ callId: 'c_insp', name: COMPUTER_OBSERVE_TOOL_NAME, args: { mode: 'inspect_window', appName: 'Reminders', windowId: 101 } }]),
        callsStep([{ callId: 'c_act1', name: COMPUTER_ACT_TOOL_NAME, args: { action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0' } }]),
        callsStep([{ callId: 'c_high', name: COMPUTER_ACT_TOOL_NAME, args: { action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0', destructive: true, reason: 'Delete item' } }]),
        textStep('All done.'),
      );

      const run = await startRun(env, 'Check Reminders and act', { clientId: tuiClient.record.clientId });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('WAITING_HUMAN');

      // list_windows completed immediately
      const callsAfterFirstRun = env.ofType(run.id, 'tool.call');
      const listCallId = callsAfterFirstRun[0]?.callId;
      const inspectCallId = callsAfterFirstRun[1]?.callId;
      expect(listCallId).toBeDefined();
      expect(inspectCallId).toBeDefined();
      expect(env.ofType(run.id, 'tool.completed').map((e) => e.callId)).toEqual([listCallId]);

      // inspect_window requested approval and set preview highlight
      await fake.previewed;
      expect(fake.previews.length).toBeGreaterThanOrEqual(1);
      const pendingInspect = await env.store.pendingApprovalViews(run.id);
      expect(pendingInspect).toHaveLength(1);
      expect(pendingInspect[0]?.options.map((o) => o.optionId)).toContain(COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID);

      // Approve Reminders for session
      await env.store.resolveApproval(pendingInspect[0]!.id, COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID, 'tui');
      expect(await env.runOnce(worker)).toBe('yielded');

      // inspect_window + standard ax_press both completed (second call auto-allowed for Reminders!),
      // and now high-risk delete asks EVERY time without session allow option
      expect(fake.cleared).toContain(run.id);
      expect(fake.acts).toEqual(['ax_press:Reminders']);
      expect(env.run(run.id).status).toBe('WAITING_HUMAN');

      // Verify screenshot from inspect_window is NOT stored in SQLite tool.completed event,
      // yet WAS injected in-memory into the next model request!
      const inspectCompleted = env.ofType(run.id, 'tool.completed').find((e) => e.callId === inspectCallId);
      expect(inspectCompleted).toBeDefined();
      expect(inspectCompleted?.images).toBeUndefined();
      expect(manager.ephemeralImages.get(env.session.id, inspectCallId!)).toHaveLength(1);

      const laterModelReq = env.gateway.streams.at(-1)?.body;
      const reqJson = JSON.stringify(laterModelReq);
      expect(reqJson).toContain('input_image');

      const pendingHigh = await env.store.pendingApprovalViews(run.id);
      expect(pendingHigh).toHaveLength(1);
      expect(pendingHigh[0]?.options.map((o) => o.optionId)).not.toContain(COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID);
      expect(pendingHigh[0]?.options.map((o) => o.optionId)).toContain(COMPUTER_USE_TAKE_CONTROL_OPTION_ID);

      // Choose Take control -> pauses session and resolves cleanly without executing destructive act
      await env.store.resolveApproval(pendingHigh[0]!.id, COMPUTER_USE_TAKE_CONTROL_OPTION_ID, 'tui');
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(run.id).status).toBe('COMPLETED');
      expect(fake.acts).toEqual(['ax_press:Reminders']);
      const highCallId = env.ofType(run.id, 'tool.call').filter((e) => e.name === COMPUTER_ACT_TOOL_NAME).at(-1)?.callId;
      const highCompleted = env.ofType(run.id, 'tool.completed').find((e) => e.callId === highCallId);
      expect(highCompleted?.output).toContain('took control');

      // 2. Plan mode refuses ComputerAct even in interactive TUI
      const planSession = env.store.createSession({
        cwd: env.project,
        env: {},
        permissionMode: 'plan',
        model: env.session.model,
      });
      const planClient = attachClient(env, planSession.id, { kind: 'tui' });
      env.gateway.script.push(
        callsStep([{ callId: 'c_plan', name: COMPUTER_ACT_TOOL_NAME, args: { action: 'launch_app', appName: 'Reminders' } }]),
        textStep('Refused in plan mode.'),
      );
      const planRun = await startRun(env, 'Try in plan mode', { sessionId: planSession.id, clientId: planClient.record.clientId });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(planRun.id).status).toBe('COMPLETED');
      const planOutcome = env.ofType(planRun.id, 'tool.completed')[0];
      expect(planOutcome?.status).toBe('failed');
      expect(planOutcome?.output).toContain('was not offered');
      expect(JSON.stringify(env.gateway.streams.at(-1)?.body.tools ?? [])).not.toContain(COMPUTER_ACT_TOOL_NAME);

      // 3. Non-interactive (-p / print) refuses ComputerAct
      const printClient = attachClient(env, env.session.id, { kind: 'print' });
      env.gateway.script.push(
        callsStep([{ callId: 'c_print', name: COMPUTER_ACT_TOOL_NAME, args: { action: 'launch_app', appName: 'Reminders' } }]),
        textStep('Refused.'),
      );
      const printRun = await startRun(env, 'Try in print mode', { clientId: printClient.record.clientId });
      expect(await env.runOnce(worker)).toBe('yielded');
      expect(env.run(printRun.id).status).toBe('COMPLETED');
      const printOutcome = env.ofType(printRun.id, 'tool.completed')[0];
      expect(printOutcome?.status).toBe('failed');
      expect(printOutcome?.denial?.reason).toContain('interactive');
    } finally {
      await manager.dispose();
    }
  });
});
