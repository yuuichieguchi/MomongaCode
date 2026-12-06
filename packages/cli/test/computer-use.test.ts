import { COMPUTER_USE_APP_MANIFEST_ASSET, COMPUTER_USE_MANIFEST_ASSET } from '@momonga/foundation';
import { testKernelLock } from '@momonga/testkit';
import { describe, expect, it, vi } from 'vitest';
import type { ComputerUseStatusView } from '@momonga/protocol';
import { computerUseSourceOf } from '../src/computer-use/host.ts';
import { computerUseCommand } from '../src/tui/commands/computer-use.ts';
import type { SlashContext } from '../src/tui/slash.ts';

const baseStatus = (overrides: Partial<ComputerUseStatusView> = {}): ComputerUseStatusView => ({
  enabled: false,
  configuredEnabled: false,
  supported: true,
  viewerOpen: false,
  doctor: {
    supported: true,
    platform: 'darwin',
    helperAvailable: true,
    accessibility: 'granted',
    screenRecording: 'granted',
  },
  sessions: [],
  approvedApps: [],
  ...overrides,
});

describe('computerUseSourceOf', () => {
  it('returns undefined on unsupported platforms and provides a source on macOS, Windows, and Linux', () => {
    const freebsd = computerUseSourceOf({
      platform: 'freebsd',
      embedded: undefined,
      prebuilt: () => async () => () => '/tmp/unused',
      extracted: async () => '/tmp/unused',
    });
    expect(freebsd).toBeUndefined();

    const linux = computerUseSourceOf({
      platform: 'linux',
      embedded: undefined,
      prebuilt: () => async () => () => '/tmp/momonga-computer-use',
      extracted: async () => '/tmp/unused',
    });
    expect(linux).toBeDefined();

    const mac = computerUseSourceOf({
      platform: 'darwin',
      embedded: undefined,
      prebuilt: () => async () => () => '/tmp/momonga-computer-use',
      extracted: async () => '/tmp/unused',
    });
    expect(mac).toBeDefined();

    const win = computerUseSourceOf({
      platform: 'win32',
      embedded: undefined,
      prebuilt: () => async () => () => 'C:\\tmp\\momonga-computer-use.exe',
      extracted: async () => 'C:\\tmp\\unused.exe',
    });
    expect(win).toBeDefined();
  });

  it('prefers the embedded signed .app archive asset over the raw helper asset when present', async () => {
    const extracted = vi.fn(async () => '/tmp/raw-helper');
    const extractedAppArchive = vi.fn(async () => '/tmp/signed-app.zip');
    const source = computerUseSourceOf({
      platform: 'darwin',
      embedded: {
        present: (name) => name === COMPUTER_USE_APP_MANIFEST_ASSET || name === COMPUTER_USE_MANIFEST_ASSET,
        raw: () => new Uint8Array(),
      },
      prebuilt: () => async () => () => '/tmp/unused',
      extracted,
      extractedAppArchive,
    });
    expect(source).toBeDefined();
    const lock = testKernelLock();
    const resolved = await source!({ executables: '/tmp/exec' }, { mechanism: lock })();
    expect(resolved).toBe('/tmp/signed-app.zip');
    expect(extractedAppArchive).toHaveBeenCalledTimes(1);
    expect(extracted).not.toHaveBeenCalled();

    const fallback = computerUseSourceOf({
      platform: 'darwin',
      embedded: {
        present: (name) => name === COMPUTER_USE_MANIFEST_ASSET,
        raw: () => new Uint8Array(),
      },
      prebuilt: () => async () => () => '/tmp/unused',
      extracted,
      extractedAppArchive,
    });
    expect(await fallback!({ executables: '/tmp/exec' }, { mechanism: lock })()).toBe('/tmp/raw-helper');
    expect(extracted).toHaveBeenCalledTimes(1);
  });
});

describe('/computer-use slash command', () => {
  const createContext = (overrides: Partial<NonNullable<SlashContext['backend']['computerUse']>> = {}) => {
    const messages: string[] = [];
    const status = baseStatus();
    const port = {
      status: vi.fn(async () => status),
      doctor: vi.fn(async () => status.doctor),
      toggle: vi.fn(async (enabled: boolean) => ({ ok: true, status: baseStatus({ enabled }) })),
      viewer: vi.fn(async (action) => ({
        ok: true,
        status: baseStatus({ viewerOpen: action === 'open' || action === 'toggle' }),
      })),
      takeover: vi.fn(async (sessionKey) => ({
        ok: true,
        status: baseStatus(),
        message: `Took control of ${sessionKey ?? 'latest'}`,
      })),
      resume: vi.fn(async (sessionKey) => ({
        ok: true,
        status: baseStatus(),
        message: `Resumed ${sessionKey ?? 'paused'}`,
      })),
      stop: vi.fn(async () => ({
        ok: true,
        status: baseStatus(),
        message: 'Stopped all Computer Use sessions for this session.',
      })),
      verify: vi.fn(async (specPath: string) => ({
        ok: true,
        report: {
          ok: true,
          name: 'Smoke Test',
          specPath,
          platform: 'darwin',
          appName: 'Calculator',
          windowTitle: 'Calculator',
          durationMs: 42,
          passedSteps: 2,
          failedSteps: 0,
          steps: [],
          finalScreenshotSha256: 'a'.repeat(64),
          summary: 'GUI E2E "Smoke Test" (darwin, app=Calculator): PASSED (2/2 steps, 42ms)',
        },
      })),
      ...overrides,
    };

    const editSettings = vi.fn(async () => ({
      applied: true,
      value: true,
      savedTo: '/tmp/settings.json',
      layer: 'user' as const,
      effectiveValue: true,
    }));

    const context = {
      info: (text: string) => messages.push(text),
      background: async <T,>(_label: string, work: (signal: AbortSignal) => Promise<T>) =>
        work(new AbortController().signal),
      backend: {
        computerUse: port,
        settings: async () => ({ targets: ['user'], layers: [] }),
        editSettings,
      },
    } as unknown as SlashContext;

    return { context, messages, port, editSettings };
  };

  it('handles status, doctor, on/off, --save, viewer, sessions, takeover, resume, stop, and unknown subcommands', async () => {
    const { context, messages, port, editSettings } = createContext();

    await computerUseCommand.run('status', context);
    expect(messages.at(-1)).toContain('Computer Use: off');

    await computerUseCommand.run('doctor', context);
    expect(messages.at(-1)).toContain('Accessibility permission: granted');

    const { context: promptCtx, messages: promptMsgs, port: promptPort } = createContext({
      doctor: vi.fn(async () => ({
        supported: true,
        platform: 'darwin',
        helperAvailable: true,
        accessibility: 'denied' as const,
        screenRecording: 'denied' as const,
        appPath: '/tmp/Application Support/MomongaCode/Momonga Computer Use.app',
      })),
    });
    await computerUseCommand.run('doctor --request', promptCtx);
    expect(promptPort.doctor).toHaveBeenCalledWith(expect.any(AbortSignal), { prompt: true });
    expect(promptMsgs.at(-1)).toContain('Helper app: /tmp/Application Support/MomongaCode/Momonga Computer Use.app');

    await computerUseCommand.run('on', context);
    expect(port.toggle).toHaveBeenCalledWith(true, expect.any(AbortSignal));
    expect(messages.at(-1)).toContain('Computer Use is now on for this session');

    await computerUseCommand.run('on --save', context);
    expect(editSettings).toHaveBeenCalledWith('user', { kind: 'set', path: ['computerUse', 'enabled'], value: true }, expect.any(AbortSignal));
    expect(messages.at(-1)).toContain('saved to user settings');

    await computerUseCommand.run('viewer open', context);
    expect(port.viewer).toHaveBeenCalledWith('open', expect.any(AbortSignal));
    expect(messages.at(-1)).toContain('open');

    await computerUseCommand.run('takeover sub-1', context);
    expect(port.takeover).toHaveBeenCalledWith('sub-1', expect.any(AbortSignal));

    await computerUseCommand.run('resume sub-1', context);
    expect(port.resume).toHaveBeenCalledWith('sub-1', expect.any(AbortSignal));

    await computerUseCommand.run('stop', context);
    expect(port.stop).toHaveBeenCalled();

    await computerUseCommand.run('verify .momonga/gui-e2e.json', context);
    expect(port.verify).toHaveBeenCalledWith('.momonga/gui-e2e.json', expect.any(AbortSignal));
    expect(messages.at(-1)).toContain('PASSED');

    await computerUseCommand.run('verify "specs/my gui.json"', context);
    expect(port.verify).toHaveBeenCalledWith('specs/my gui.json', expect.any(AbortSignal));

    await computerUseCommand.run('verify "unclosed', context);
    expect(messages.at(-1)).toContain('/computer-use was not run:');

    await computerUseCommand.run('on --unknown', context);
    expect(messages.at(-1)).toBe('usage: /computer-use on [--save]');

    await computerUseCommand.run('doctor --unknown', context);
    expect(messages.at(-1)).toBe('usage: /computer-use doctor [--request]');

    await computerUseCommand.run('verify', context);
    expect(messages.at(-1)).toContain('usage: /computer-use verify <spec-path>');

    await computerUseCommand.run('off', context);
    expect(port.toggle).toHaveBeenCalledWith(false, expect.any(AbortSignal));

    await computerUseCommand.run('bogus', context);
    expect(messages.at(-1)).toContain('usage:');
  });
});
