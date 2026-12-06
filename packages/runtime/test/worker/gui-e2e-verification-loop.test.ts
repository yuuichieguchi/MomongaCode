import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ComputerUseDoctorView, ComputerUseSessionView } from '@momonga/protocol';
import { REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED } from '@momonga/testkit';
import { createUnsandboxed } from '@momonga/sandbox';
import type {
  ComputerUseActDriverResult,
  ComputerUseDriver,
  ComputerUseDriverEvent,
  ComputerUseObserveDriverResult,
  ComputerUseWindowInfo,
} from '@momonga/tools';
import { fixedSandboxBindings } from '@momonga/runtime';
import { createComputerUseManager } from '../../src/process/computer-use-manager.ts';
import { makeEnv } from './harness.ts';
import { callsStep, textStep } from './scripts.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const makeStatefulGuiDriver = (readLabelFromDisk: () => string): ComputerUseDriver => {
  const listeners = new Set<(event: ComputerUseDriverEvent) => void>();
  const windowInfo: ComputerUseWindowInfo = {
    windowId: 77,
    appName: 'DemoDesktopApp',
    pid: 9001,
    title: 'DemoDesktopApp',
    bounds: { x: 0, y: 0, width: 1024, height: 768 },
    minimized: false,
    onScreen: true,
  };

  return {
    supported: true,
    doctor: async (): Promise<ComputerUseDoctorView> => ({
      supported: true,
      platform: process.platform,
      helperAvailable: true,
      accessibility: 'granted',
      screenRecording: 'granted',
    }),
    listWindows: async () => [windowInfo],
    observe: async (req): Promise<ComputerUseObserveDriverResult> => {
      const label = readLabelFromDisk();
      return {
        windows: [windowInfo],
        window: windowInfo,
        axTree: [
          {
            path: '0/0',
            role: 'Button',
            title: label,
            enabled: true,
            actions: ['AXPress'],
            frame: { x: 10, y: 10, width: 120, height: 32 },
          },
          {
            path: '0/1',
            role: 'StaticText',
            value: label === 'Save Changes' ? 'Status: Ready' : 'Status: Broken Label',
            enabled: true,
            actions: [],
          },
        ],
        ...(req.includeScreenshot
          ? { screenshot: { mediaType: 'image/png' as const, data: Buffer.from(`png:${label}`).toString('base64') } }
          : {}),
      };
    },
    act: async (req): Promise<ComputerUseActDriverResult> => ({
      performed: `${req.input.action} ok`,
      appName: req.input.appName ?? 'DemoDesktopApp',
      windowId: 77,
    }),
    previewAction: async () => undefined,
    clearPreview: async () => undefined,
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
};

describe('Autonomous implement -> 3-OS GUI E2E verification -> auto-fix loop', () => {
  it('refuses completion when GUI E2E fails, feeds live AX diagnostics back to the agent, and seals the passing check in the execution ledger', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    const uiFile = path.join(env.project, 'button-label.txt');
    fs.writeFileSync(uiFile, 'Initial', 'utf8');

    const specDir = path.join(env.project, '.momonga');
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(
      path.join(specDir, 'gui-e2e.json'),
      JSON.stringify({
        name: 'Verify Save button',
        appName: 'DemoDesktopApp',
        steps: [
          { kind: 'expect_window', titleContains: 'DemoDesktopApp' },
          { kind: 'expect_element', match: { role: 'Button', title: 'Save Changes' } },
          { kind: 'ax_press', match: { role: 'Button', title: 'Save Changes' } },
          { kind: 'expect_text', contains: 'Status: Ready' },
          { kind: 'forbid_text', contains: 'Broken' },
        ],
      }),
      'utf8',
    );

    env.settings.verificationValue = {
      ...env.settings.verificationValue,
      conditions: ['gui-e2e:.momonga/gui-e2e.json'],
    } as never;

    const driver = makeStatefulGuiDriver(() => fs.readFileSync(uiFile, 'utf8').trim());
    const manager = createComputerUseManager({
      driver,
      platform: process.platform,
      readTextFile: (targetPath) => fs.promises.readFile(targetPath, 'utf8'),
      readConfiguredEnabled: () => true,
    });

    try {
      const worker = env.worker('worker-gui-e2e', {
        tools: {
          computerUse: manager,
          sandboxes: fixedSandboxBindings(createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 })),
        },
      });

      // Turn 1: Agent writes the WRONG button label and claims done -> GUI E2E fails and feeds back AX diagnostics!
      // Turn 2: Agent reads feedback, fixes button-label.txt to "Save Changes", and completes -> GUI E2E passes!
      env.gateway.script.push(
        callsStep([{ callId: 'edit-1', name: 'Write', args: { file_path: uiFile, content: 'Wrong Label' } }]),
        textStep('Updated the button label.'),
        callsStep([{ callId: 'edit-2', name: 'Write', args: { file_path: uiFile, content: 'Save Changes' } }]),
        textStep('Fixed the button label to Save Changes.'),
      );

      const run = await env.enqueue('Update the desktop button label to Save Changes');
      await env.runOnce(worker);

      expect(env.run(run.id).status).toBe('COMPLETED');

      const verifications = env.ofType(run.id, 'verification.completed');
      expect(verifications).toHaveLength(2);
      expect(verifications[0]).toMatchObject({
        command: 'gui-e2e:.momonga/gui-e2e.json',
        outcome: 'failed',
        exitCode: 1,
      });
      expect(verifications[0]?.output).toContain('Wrong Label');
      expect(verifications[1]).toMatchObject({
        command: 'gui-e2e:.momonga/gui-e2e.json',
        outcome: 'passed',
        exitCode: 0,
      });
      expect(verifications[1]?.output).toContain('PASSED');
      expect(verifications[1]?.output).toContain('finalScreenshotSha256:');
      expect(verifications[1]?.screenshotSha256).toMatch(/^[0-9a-f]{64}$/);

      const ledgerChecks = await env.store.executionLedger.verifiedChecksAfterLastMutation(run.id);
      expect(ledgerChecks.checks).toHaveLength(1);
      expect(ledgerChecks.checks[0]).toMatchObject({
        command: 'gui-e2e:.momonga/gui-e2e.json',
        outcome: 'passed',
        exitCode: 0,
        screenshotSha256: verifications[1]?.screenshotSha256,
      });
    } finally {
      await manager.dispose();
    }
  });

  it('denies gui-e2e condition when ComputerAct is denied, but allows it when only Bash is denied', async () => {
    const env = await makeEnv({ mode: 'bypassPermissions' });
    env.settings.extraRules.push({ effect: 'deny', rule: 'ComputerAct' });
    env.settings.verificationValue = {
      ...env.settings.verificationValue,
      conditions: ['gui-e2e:.momonga/gui-e2e.json'],
    } as never;

    const run = await env.enqueue('Fix UI');
    env.gateway.script.push(textStep('done'));
    await env.runOnce(env.worker('w-deny'));

    expect(env.run(run.id)).toMatchObject({ status: 'FAILED', error: { code: 'completion_condition_denied' } });
    expect(env.run(run.id).error?.message).toContain('ComputerAct');
  });
});
