import fs from 'node:fs';
import path from 'node:path';
import { withTempDir } from '@momonga/testkit';
import { describe, expect, it } from 'vitest';
import {
  COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID,
  COMPUTER_USE_ALLOW_ONCE_OPTION_ID,
  COMPUTER_USE_REJECT_OPTION_ID,
  COMPUTER_USE_TAKE_CONTROL_OPTION_ID,
} from '@momonga/protocol';
import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionView,
} from '@momonga/protocol';
import {
  approvalOptionsForComputerUse,
  classifyComputerActionRisk,
  classifyObserveRisk,
  createComputerActTool,
  createComputerObserveTool,
  createComputerUseController,
  createJsonRpcComputerUseDriver,
  createUnsupportedComputerUseDriver,
} from '../../src/computer-use/index.ts';
import { prepareMacOsComputerUseApp } from '../../src/node-ports.ts';
import type {
  ComputerUseActDriverResult,
  ComputerUseDriver,
  ComputerUseDriverEvent,
  ComputerUseObserveDriverResult,
  ComputerUseToolHost,
  ComputerUseTransport,
  ComputerUseWindowInfo,
} from '../../src/computer-use/index.ts';
import type { ToolContext } from '../../src/types.ts';

const createFakeDriver = () => {
  const listeners = new Set<(event: ComputerUseDriverEvent) => void>();
  const windows: ComputerUseWindowInfo[] = [
    { windowId: 101, appName: 'Reminders', bundleId: 'com.apple.reminders', pid: 1001, title: 'Reminders', bounds: { x: 0, y: 0, width: 800, height: 600 }, minimized: false, onScreen: true },
    { windowId: 102, appName: 'Calendar', bundleId: 'com.apple.iCal', pid: 1002, title: 'Calendar', bounds: { x: 820, y: 0, width: 800, height: 600 }, minimized: false, onScreen: true },
  ];
  const previews: ComputerUseActionPreview[] = [];
  const cleared: string[] = [];
  const focused: number[] = [];
  const updatedSessions: ComputerUseSessionView[] = [];
  const actOrder: string[] = [];
  let viewerOpens = 0;
  let viewerCloses = 0;
  let axStarted = 0;
  let axOverlap = 0;
  let focusInFlight = 0;
  let focusMaxConcurrent = 0;
  let releaseAxBarrier: (() => void) | undefined;
  const axBarrier = new Promise<void>((resolve) => {
    releaseAxBarrier = resolve;
  });
  let notifyFirstClick: (() => void) | undefined;
  const firstClickEntered = new Promise<void>((resolve) => {
    notifyFirstClick = resolve;
  });
  let releaseFirstClickGate: (() => void) | undefined;
  const firstClickGate = new Promise<void>((resolve) => {
    releaseFirstClickGate = resolve;
  });
  let holdNextClick = false;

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
    observe: async (req): Promise<ComputerUseObserveDriverResult> => {
      const match = windows.find((w) => (req.windowId !== undefined ? w.windowId === req.windowId : w.appName === req.appName));
      return {
        windows: match ? [match] : windows,
        ...(match ? { window: match } : {}),
        axTree: [{ path: '0', role: 'AXButton', title: 'Add', enabled: true, actions: ['AXPress'] }],
        ...(req.includeScreenshot ? { screenshot: { mediaType: 'image/png', data: 'iVBORw0KGgo=' } } : {}),
      };
    },
    act: async (req): Promise<ComputerUseActDriverResult> => {
      actOrder.push(`${req.sessionKey}:${req.input.action}`);
      if (req.input.action === 'ax_press') {
        axStarted += 1;
        if (axStarted >= 2) {
          axOverlap = 2;
          releaseAxBarrier?.();
        }
        await axBarrier;
      } else if (req.input.action === 'click') {
        focusInFlight += 1;
        focusMaxConcurrent = Math.max(focusMaxConcurrent, focusInFlight);
        if (holdNextClick) {
          holdNextClick = false;
          notifyFirstClick?.();
          await firstClickGate;
        }
        focusInFlight -= 1;
      }
      return {
        performed: `${req.input.action} done`,
        appName: req.input.appName ?? (req.input.windowId === 102 ? 'Calendar' : 'Reminders'),
        ...(req.input.windowId === undefined ? {} : { windowId: req.input.windowId }),
        focusSwitched: req.input.action === 'click',
      };
    },
    previewAction: async (preview) => {
      previews.push(preview);
    },
    clearPreview: async (sessionKey) => {
      cleared.push(sessionKey);
    },
    updateSession: async (session) => {
      updatedSessions.push(session);
    },
    openViewer: async () => {
      viewerOpens += 1;
    },
    closeViewer: async () => {
      viewerCloses += 1;
    },
    focusWindow: async (windowId) => {
      focused.push(windowId);
    },
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: async () => undefined,
  };

  return {
    driver,
    windows,
    previews,
    cleared,
    focused,
    updatedSessions,
    actOrder,
    getViewerOpens: () => viewerOpens,
    firstClickEntered,
    holdNextFirstClick: () => {
      holdNextClick = true;
    },
    releaseFirstClick: () => releaseFirstClickGate?.(),
    getViewerCloses: () => viewerCloses,
    getAxOverlap: () => axOverlap,
    getFocusMaxConcurrent: () => focusMaxConcurrent,
    emit: (event: ComputerUseDriverEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
};

describe('Computer Use risk classification and approval options', () => {
  it('classifies list_windows as read, normal AX as standard, and destructive/sensitive/focus-fallback as high', () => {
    expect(classifyObserveRisk({ mode: 'list_windows' }).risk).toBe('read');
    expect(classifyObserveRisk({ mode: 'inspect_window', appName: 'Reminders' }).risk).toBe('standard');

    expect(classifyComputerActionRisk({ action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0/1' }).risk).toBe('standard');
    expect(classifyComputerActionRisk({ action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0/1', destructive: true }).risk).toBe('high');
    expect(classifyComputerActionRisk({ action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0/1', reason: 'Delete completed items' }).risk).toBe('high');
    expect(classifyComputerActionRisk({ action: 'ax_press', appName: 'System Settings', windowId: 101, elementPath: '0/1' }).risk).toBe('high');
    expect(classifyComputerActionRisk({ action: 'click', appName: 'Reminders', windowId: 101, x: 10, y: 20 }).risk).toBe('high');

    const standardOptions = approvalOptionsForComputerUse('Reminders', 'standard').map((o) => o.optionId);
    expect(standardOptions).toEqual([
      COMPUTER_USE_ALLOW_ONCE_OPTION_ID,
      COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID,
      COMPUTER_USE_TAKE_CONTROL_OPTION_ID,
      COMPUTER_USE_REJECT_OPTION_ID,
    ]);

    const highOptions = approvalOptionsForComputerUse('Reminders', 'high').map((o) => o.optionId);
    expect(highOptions).toEqual([
      COMPUTER_USE_ALLOW_ONCE_OPTION_ID,
      COMPUTER_USE_TAKE_CONTROL_OPTION_ID,
      COMPUTER_USE_REJECT_OPTION_ID,
    ]);
  });
});

describe('Computer Use controller concurrency, Take control, window liveness, and Stop all', () => {
  it('auto-opens viewer, runs AX actions concurrently across subagents, and serializes focus-fallback actions', async () => {
    const fake = createFakeDriver();
    const controller = createComputerUseController(fake.driver);
    const ac = new AbortController();

    await Promise.all([
      controller.act('sub-1', 'Agent 1', { action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0' }, { signal: ac.signal }),
      controller.act('sub-2', 'Agent 2', { action: 'ax_press', appName: 'Calendar', windowId: 102, elementPath: '0' }, { signal: ac.signal }),
    ]);

    expect(fake.getViewerOpens()).toBe(1);
    expect(fake.getAxOverlap()).toBe(2);

    fake.holdNextFirstClick();
    const click1 = controller.act('sub-1', 'Agent 1', { action: 'click', appName: 'Reminders', windowId: 101, x: 10, y: 10 }, { signal: ac.signal });
    await fake.firstClickEntered;
    const click2 = controller.act('sub-2', 'Agent 2', { action: 'click', appName: 'Calendar', windowId: 102, x: 20, y: 20 }, { signal: ac.signal });
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(fake.getFocusMaxConcurrent()).toBe(1);
    fake.releaseFirstClick();
    await Promise.all([click1, click2]);
    expect(fake.getFocusMaxConcurrent()).toBe(1);
    await controller.dispose();
  });

  it('refuses cleanly when target window closed or minimized without touching another app', async () => {
    const fake = createFakeDriver();
    const controller = createComputerUseController(fake.driver);
    const ac = new AbortController();

    fake.windows[0]!.minimized = true;
    await expect(
      controller.act('sub-1', 'Agent 1', { action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0' }, { signal: ac.signal }),
    ).rejects.toThrow(/minimized/);

    fake.windows.shift();
    await expect(
      controller.act('sub-1', 'Agent 1', { action: 'ax_press', appName: 'Reminders', windowId: 101, elementPath: '0' }, { signal: ac.signal }),
    ).rejects.toThrow(/no longer open/);
    await controller.dispose();
  });

  it('pauses on Take control, focuses window, resumes on Resume, and cancels on Stop all', async () => {
    const fake = createFakeDriver();
    const controller = createComputerUseController(fake.driver);
    const ac = new AbortController();

    await controller.observe('sub-1', 'Agent 1', { mode: 'inspect_window', windowId: 101, appName: 'Reminders' }, { allowScreenshot: true, signal: ac.signal });
    const taken = await controller.takeControl('sub-1', ac.signal);
    expect(taken?.state).toBe('taken_over');
    expect(fake.focused).toEqual([101]);

    let completed = false;
    const pendingAct = controller
      .act('sub-1', 'Agent 1', { action: 'click', windowId: 101, appName: 'Reminders', x: 5, y: 5 }, { signal: ac.signal })
      .then(() => {
        completed = true;
      });

    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(completed).toBe(false);

    await controller.resumeControl('sub-1', ac.signal);
    await pendingAct;
    expect(completed).toBe(true);

    await controller.takeControl('sub-1', ac.signal);
    const blockedAct = controller.act('sub-1', 'Agent 1', { action: 'click', windowId: 101, appName: 'Reminders', x: 5, y: 5 }, { signal: ac.signal });
    fake.emit({ type: 'stop_all' });
    await expect(blockedAct).rejects.toThrow(/stopped/i);
    await controller.dispose();
  });
});

describe('ComputerObserve & ComputerAct tools and unsupported driver', () => {
  it('handles vision vs non-vision models, non-interactive refusal, and unsupported OS', async () => {
    const fake = createFakeDriver();
    const controller = createComputerUseController(fake.driver);
    const host: ComputerUseToolHost = {
      sessionId: 'sess-1',
      sessionKey: 'run-1',
      label: 'Main agent',
      isEnabled: () => true,
      isAppApproved: () => true,
      approveApp: () => undefined,
      observe: (input, opts) => controller.observe('run-1', 'Main agent', input, opts),
      act: (input, opts) => controller.act('run-1', 'Main agent', input, opts),
      sessionState: () => controller.sessionState('run-1'),
    };
    const observe = createComputerObserveTool(host);
    const act = createComputerActTool(host);

    const baseCtx = {
      signal: new AbortController().signal,
      interactive: true,
      imageInput: false,
      computerUse: host,
    } as unknown as ToolContext;

    const textOnly = await observe.execute({ mode: 'inspect_window', windowId: 101, appName: 'Reminders' }, baseCtx, undefined);
    expect(textOnly).toMatchObject({ status: 'completed' });
    if (textOnly.status === 'completed') {
      expect(textOnly.images).toBeUndefined();
      expect(textOnly.output).toContain('Accessibility tree:');
      expect(textOnly.output).toContain('does not support image input');
    }

    const withVision = await observe.execute({ mode: 'inspect_window', windowId: 101, appName: 'Reminders' }, { ...baseCtx, imageInput: true }, undefined);
    if (withVision.status === 'completed') {
      expect(withVision.images).toHaveLength(1);
      expect(withVision.imagesEphemeral).toBe(true);
    }

    await expect(
      act.execute({ action: 'launch_app', appName: 'Reminders' }, { ...baseCtx, interactive: false }, undefined),
    ).rejects.toThrow(/interactive session/);

    const unsupported = createUnsupportedComputerUseDriver('linux', 'Not supported on linux');
    expect(unsupported.supported).toBe(false);
    expect((await unsupported.doctor(new AbortController().signal)).supported).toBe(false);
    await expect(unsupported.listWindows(new AbortController().signal)).rejects.toThrow(/Not supported on linux/);
    await controller.dispose();
  });

  it('restarts an already-running idle helper during doctor when macOS permissions report denied', async (ctx) => {
    const dir = withTempDir(ctx);
    const marker = path.join(dir, 'started.txt');
    const script = path.join(dir, 'fake-helper.cjs');
    fs.writeFileSync(
      script,
      [
        "const fs = require('node:fs');",
        "const readline = require('node:readline');",
        `const marker = ${JSON.stringify(marker)};`,
        'const secondLaunch = fs.existsSync(marker);',
        "if (!secondLaunch) fs.writeFileSync(marker, '1');",
        'const rl = readline.createInterface({ input: process.stdin });',
        "rl.on('line', (line) => {",
        '  const req = JSON.parse(line);',
        "  if (req.method === 'doctor') {",
        '    process.stdout.write(JSON.stringify({',
        "      jsonrpc: '2.0',",
        '      id: req.id,',
        '      result: {',
        '        supported: true,',
        "        platform: 'darwin',",
        '        helperAvailable: true,',
        "        accessibility: secondLaunch ? 'granted' : 'denied',",
        "        screenRecording: secondLaunch ? 'granted' : 'denied',",
        '      },',
        "    }) + '\\n');",
        '  }',
        '});',
      ].join('\n'),
    );
    const driver = createJsonRpcComputerUseDriver({
      platform: 'darwin',
      executable: async () => process.execPath,
      launch: {
        protection: { kind: 'control-plane' } as never,
        commandOf: () => ({ file: process.execPath, args: [script] }),
      },
    });
    const ac = new AbortController();
    try {
      const first = await driver.doctor(ac.signal);
      expect(first.screenRecording).toBe('denied');

      const second = await driver.doctor(ac.signal);
      expect(second.screenRecording).toBe('granted');
      expect(second.accessibility).toBe('granted');
    } finally {
      await driver.dispose();
    }
  });

  it('prepares standalone .app bundle idempotently and drives JSON-RPC over ComputerUseTransport', async (ctx) => {
    const dir = withTempDir(ctx);
    const fakeBinary = path.join(dir, 'macos-computer-use');
    const appSupportRoot = path.join(dir, 'Application Support', 'MomongaCode');
    const fakeScript = '#!/bin/sh\nif [ "$1" = "--write-icon" ]; then\n  printf \'icns-stub\' > "$2"\n  exit 0\nfi\nexit 0\n';
    fs.writeFileSync(fakeBinary, fakeScript, { mode: 0o755 });

    const firstApp = await prepareMacOsComputerUseApp(fakeBinary, appSupportRoot, { skipCodesign: true });
    expect(firstApp).toBe(path.join(appSupportRoot, 'Momonga Computer Use.app'));
    const plistPath = path.join(firstApp, 'Contents', 'Info.plist');
    const execPath = path.join(firstApp, 'Contents', 'MacOS', 'MomongaComputerUse');
    const iconPath = path.join(firstApp, 'Contents', 'Resources', 'AppIcon.icns');
    const plistText = fs.readFileSync(plistPath, 'utf8');
    expect(plistText).toContain('<string>dev.momongacode.computer-use</string>');
    expect(plistText).toContain('<key>CFBundleIconFile</key>');
    expect(plistText).toContain('<string>AppIcon</string>');
    expect(fs.readFileSync(execPath, 'utf8')).toBe(fakeScript);
    expect(fs.readFileSync(iconPath, 'utf8')).toBe('icns-stub');
    const initialStamp = fs.readFileSync(path.join(appSupportRoot, 'Momonga Computer Use.sha256'), 'utf8');
    const plistMtime = fs.statSync(plistPath).mtimeMs;
    const iconMtime = fs.statSync(iconPath).mtimeMs;

    const secondApp = await prepareMacOsComputerUseApp(fakeBinary, appSupportRoot, { skipCodesign: true });
    expect(secondApp).toBe(firstApp);
    expect(fs.statSync(plistPath).mtimeMs).toBe(plistMtime);
    expect(fs.statSync(iconPath).mtimeMs).toBe(iconMtime);
    expect(fs.readFileSync(path.join(appSupportRoot, 'Momonga Computer Use.sha256'), 'utf8')).toBe(initialStamp);

    fs.rmSync(iconPath);
    const repairedApp = await prepareMacOsComputerUseApp(fakeBinary, appSupportRoot, { skipCodesign: true });
    expect(repairedApp).toBe(firstApp);
    expect(fs.readFileSync(iconPath, 'utf8')).toBe('icns-stub');

    // Pre-signed .zip archive path: extracts with ditto, verifies signature without re-signing.
    const zipAppSupportRoot = path.join(dir, 'SignedAppSupport');
    const archivePath = path.join(dir, 'macos-computer-use-app.zip');
    fs.writeFileSync(archivePath, 'zip-bytes-v1');
    const dittoLog = path.join(dir, 'ditto.log');
    const codesignLog = path.join(dir, 'codesign.log');
    const fakeDitto = path.join(dir, 'fake-ditto.sh');
    const fakeCodesign = path.join(dir, 'fake-codesign.sh');
    fs.writeFileSync(
      fakeDitto,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> ${JSON.stringify(dittoLog)}`,
        'dest="$4/Momonga Computer Use.app"',
        'mkdir -p "$dest/Contents/MacOS" "$dest/Contents/Resources" "$dest/Contents/_CodeSignature"',
        "printf '<plist/>' > \"$dest/Contents/Info.plist\"",
        "printf '#!/bin/sh\\n' > \"$dest/Contents/MacOS/MomongaComputerUse\"",
        "printf 'icns' > \"$dest/Contents/Resources/AppIcon.icns\"",
        "printf 'sig' > \"$dest/Contents/_CodeSignature/CodeResources\"",
      ].join('\n'),
      { mode: 0o755 },
    );
    fs.writeFileSync(
      fakeCodesign,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> ${JSON.stringify(codesignLog)}`,
        'case " $* " in *" --sign "*) echo "unexpected --sign" >&2; exit 2 ;; esac',
        'exit 0',
      ].join('\n'),
      { mode: 0o755 },
    );

    const extractedApp = await prepareMacOsComputerUseApp(archivePath, zipAppSupportRoot, {
      dittoCommand: fakeDitto,
      codesignCommand: fakeCodesign,
    });
    expect(extractedApp).toBe(path.join(zipAppSupportRoot, 'Momonga Computer Use.app'));
    expect(fs.readFileSync(dittoLog, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(fs.readFileSync(codesignLog, 'utf8').trim()).toContain('--verify --deep --strict');

    // Second call with intact bundle and matching digest is a no-op.
    await prepareMacOsComputerUseApp(archivePath, zipAppSupportRoot, {
      dittoCommand: fakeDitto,
      codesignCommand: fakeCodesign,
    });
    expect(fs.readFileSync(dittoLog, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(fs.readFileSync(codesignLog, 'utf8').trim().split('\n')).toHaveLength(1);

    // Deleting CodeResources triggers clean re-extraction and re-verification.
    fs.rmSync(path.join(extractedApp, 'Contents', '_CodeSignature', 'CodeResources'));
    await prepareMacOsComputerUseApp(archivePath, zipAppSupportRoot, {
      dittoCommand: fakeDitto,
      codesignCommand: fakeCodesign,
    });
    expect(fs.readFileSync(dittoLog, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(fs.readFileSync(codesignLog, 'utf8').trim().split('\n')).toHaveLength(2);

    // Changing the archive digest re-extracts without re-signing.
    fs.writeFileSync(archivePath, 'zip-bytes-v2');
    await prepareMacOsComputerUseApp(archivePath, zipAppSupportRoot, {
      dittoCommand: fakeDitto,
      codesignCommand: fakeCodesign,
    });
    expect(fs.readFileSync(dittoLog, 'utf8').trim().split('\n')).toHaveLength(3);
    expect(fs.readFileSync(codesignLog, 'utf8').trim().split('\n')).toHaveLength(3);

    const sentPayloads: Record<string, unknown>[] = [];
    let starts = 0;
    let stops = 0;
    let lineCb: ((line: string) => void) | undefined;
    const events: ComputerUseDriverEvent[] = [];

    const transport: ComputerUseTransport = {
      start: async () => {
        starts += 1;
        return {
          send: async (line) => {
            const req = JSON.parse(line) as { id: number; method: string; params: Record<string, unknown> };
            sentPayloads.push(req);
            if (req.method === 'doctor') {
              lineCb?.(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: req.id,
                  result: {
                    supported: true,
                    platform: 'darwin',
                    helperAvailable: true,
                    accessibility: req.params['prompt'] === true ? 'granted' : 'denied',
                    screenRecording: req.params['prompt'] === true ? 'granted' : 'denied',
                    appPath: firstApp,
                  },
                }),
              );
            }
          },
          onLine: (cb) => {
            lineCb = cb;
          },
          onExit: () => undefined,
          stop: async () => {
            stops += 1;
          },
        };
      },
    };

    const driver = createJsonRpcComputerUseDriver({
      platform: 'darwin',
      executable: async () => fakeBinary,
      transport,
    });
    driver.onEvent((event) => events.push(event));

    const ac = new AbortController();
    const initialDoc = await driver.doctor(ac.signal);
    expect(initialDoc.appPath).toBe(firstApp);
    expect(initialDoc.accessibility).toBe('denied');
    expect(starts).toBe(1);

    const promptedDoc = await driver.doctor(ac.signal, { prompt: true });
    expect(promptedDoc.accessibility).toBe('granted');
    expect(sentPayloads.some((p) => p['method'] === 'doctor' && (p['params'] as Record<string, unknown>)['prompt'] === true)).toBe(true);

    lineCb?.(JSON.stringify({ jsonrpc: '2.0', method: 'viewer.stopAll', params: {} }));
    expect(events).toContainEqual({ type: 'stop_all' });

    await driver.dispose();
    expect(stops).toBe(1);
  });
});
