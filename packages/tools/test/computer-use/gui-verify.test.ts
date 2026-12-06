import { describe, expect, it, vi } from 'vitest';
import {
  parseGuiE2eSpec,
  resolveGuiE2eSpecPath,
  runGuiE2eSpec,
} from '@momonga/tools';
import type {
  ComputerUseActInput,
  ComputerUseAxNode,
  ComputerUseObserveDriverResult,
  ComputerUseObserveInput,
  ComputerUseToolHost,
  ComputerUseWindowInfo,
} from '@momonga/tools';

const SAMPLE_WINDOW: ComputerUseWindowInfo = {
  windowId: 101,
  appName: 'DemoApp',
  pid: 4242,
  title: 'DemoApp — Main',
  bounds: { x: 0, y: 0, width: 1200, height: 800 },
  minimized: false,
  onScreen: true,
};

const makeHost = (opts: {
  enabled?: boolean;
  takenOver?: boolean;
  windows?: ComputerUseWindowInfo[];
  axTree?: ComputerUseAxNode[];
  onAct?: (input: ComputerUseActInput) => void;
} = {}): ComputerUseToolHost => {
  const windows = opts.windows ?? [SAMPLE_WINDOW];
  const axTree = opts.axTree ?? [];
  return {
    sessionId: 'sess-1',
    sessionKey: 'run-1',
    label: 'gui-e2e:test',
    isEnabled: () => opts.enabled ?? true,
    isAppApproved: () => true,
    approveApp: () => undefined,
    sessionState: () => (opts.takenOver ? 'taken_over' : 'active'),
    observe: vi.fn(async (input: ComputerUseObserveInput): Promise<ComputerUseObserveDriverResult> => {
      if (input.mode === 'list_windows') {
        return { windows };
      }
      return {
        windows,
        ...(windows[0] === undefined ? {} : { window: windows[0] }),
        axTree,
        ...(input.includeScreenshot
          ? { screenshot: { mediaType: 'image/png' as const, data: Buffer.from('fake-png-bytes').toString('base64') } }
          : {}),
      };
    }),
    act: vi.fn(async (input: ComputerUseActInput) => {
      opts.onAct?.(input);
      return { performed: `${input.action} ok`, appName: input.appName ?? 'DemoApp', windowId: input.windowId ?? 101 };
    }),
  };
};

describe('GUI E2E spec parsing and path resolution', () => {
  it('parses valid specs and rejects malformed specs', () => {
    const ok = parseGuiE2eSpec({
      name: 'Login flow',
      appName: 'DemoApp',
      steps: [
        { kind: 'expect_window', titleContains: 'Main' },
        { kind: 'ax_press', match: { role: 'button', title: 'Submit' } },
        { kind: 'expect_text', contains: 'Welcome' },
      ],
    });
    expect(ok.ok).toBe(true);

    const bad = parseGuiE2eSpec({ name: 'Empty', appName: 'DemoApp', steps: [] });
    expect(bad.ok).toBe(false);

    const badMatcher = parseGuiE2eSpec({
      name: 'Empty matcher',
      appName: 'DemoApp',
      steps: [{ kind: 'expect_element', match: {} }],
    });
    expect(badMatcher.ok).toBe(false);
  });

  it('blocks path traversal outside workspace folder', () => {
    expect(resolveGuiE2eSpecPath('/workspace/app', '.momonga/gui-e2e.json').ok).toBe(true);
    expect(resolveGuiE2eSpecPath('/workspace/app', '../outside.json').ok).toBe(false);
    expect(resolveGuiE2eSpecPath('/workspace/app', '/etc/passwd').ok).toBe(false);
  });
});

describe('runGuiE2eSpec (3-OS GUI E2E engine)', () => {
  it('executes AX actions, click by AX frame center, assertions, and records screenshot SHA-256', async () => {
    const actions: ComputerUseActInput[] = [];
    let submitted = false;
    const baseTree = (): ComputerUseAxNode[] => [
      {
        path: '0/0',
        role: 'TextField',
        label: 'Email',
        value: '',
        enabled: true,
        actions: ['AXPress'],
        frame: { x: 100, y: 100, width: 200, height: 30 },
      },
      {
        path: '0/1',
        role: 'Button',
        title: 'Save',
        enabled: true,
        actions: ['AXPress'],
        frame: { x: 100, y: 160, width: 80, height: 40 },
      },
      ...(submitted
        ? [
            {
              path: '0/2',
              role: 'StaticText',
              value: 'Saved successfully',
              enabled: true,
              actions: [],
            },
          ]
        : []),
    ];

    const host = makeHost({
      onAct: (input) => {
        actions.push(input);
        if (input.action === 'ax_press' && input.elementPath === '0/1') {
          submitted = true;
        }
      },
    });
    host.observe = vi.fn(async (input: ComputerUseObserveInput): Promise<ComputerUseObserveDriverResult> => {
      if (input.mode === 'list_windows') return { windows: [SAMPLE_WINDOW] };
      return {
        windows: [SAMPLE_WINDOW],
        window: SAMPLE_WINDOW,
        axTree: baseTree(),
        ...(input.includeScreenshot
          ? { screenshot: { mediaType: 'image/png' as const, data: Buffer.from('verified-frame').toString('base64') } }
          : {}),
      };
    });

    const parsed = parseGuiE2eSpec({
      name: 'Save form',
      appName: 'DemoApp',
      steps: [
        { kind: 'expect_window', titleContains: 'Main' },
        { kind: 'ax_set_value', match: { role: 'TextField', label: 'Email' }, value: 'dev@example.com' },
        { kind: 'click', match: { role: 'Button', title: 'Save' } },
        { kind: 'ax_press', match: { role: 'Button', title: 'Save' } },
        { kind: 'expect_text', contains: 'Saved successfully' },
        { kind: 'forbid_text', contains: 'Crash' },
        { kind: 'screenshot', label: 'after-save' },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.error);

    const report = await runGuiE2eSpec(parsed.spec, {
      host,
      platform: 'linux',
      specPath: '.momonga/gui-e2e.json',
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(true);
    expect(report.passedSteps).toBe(7);
    expect(report.failedSteps).toBe(0);
    expect(report.finalScreenshotSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.summary).toContain('PASSED');
    expect(actions.find((a) => a.action === 'click')).toMatchObject({ x: 140, y: 180 });
  });

  it('converts screen-space AX element frames into window-relative coordinates when window bounds are offset', async () => {
    const actions: ComputerUseActInput[] = [];
    const offsetWindow: ComputerUseWindowInfo = {
      ...SAMPLE_WINDOW,
      bounds: { x: 220, y: 150, width: 1200, height: 800 },
    };
    const host = makeHost({
      windows: [offsetWindow],
      axTree: [
        {
          path: '0/1',
          role: 'Button',
          title: 'Save',
          enabled: true,
          actions: ['AXPress'],
          frame: { x: 320, y: 310, width: 80, height: 40 },
        },
      ],
      onAct: (input) => actions.push(input),
    });

    const parsed = parseGuiE2eSpec({
      name: 'Offset window click',
      appName: 'DemoApp',
      steps: [{ kind: 'click', match: { role: 'Button', title: 'Save' } }],
    });
    if (!parsed.ok) throw new Error(parsed.error);

    const report = await runGuiE2eSpec(parsed.spec, {
      host,
      platform: 'darwin',
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(true);
    expect(actions.find((a) => a.action === 'click')).toMatchObject({ x: 140, y: 180, windowId: 101 });
  });

  it('fails with visible AX diagnostics when expected text is absent or forbidden text appears', async () => {
    const host = makeHost({
      axTree: [
        { path: '0/0', role: 'StaticText', value: 'Fatal Error: invalid state', enabled: true, actions: [] },
      ],
    });
    const parsed = parseGuiE2eSpec({
      name: 'No error check',
      appName: 'DemoApp',
      steps: [{ kind: 'forbid_text', contains: 'Fatal Error' }],
    });
    if (!parsed.ok) throw new Error(parsed.error);

    const report = await runGuiE2eSpec(parsed.spec, {
      host,
      platform: 'win32',
      signal: new AbortController().signal,
    });

    expect(report.ok).toBe(false);
    expect(report.failedSteps).toBe(1);
    expect(report.summary).toContain('FAILED');
    expect(report.steps[0]?.detail).toContain('Fatal Error');
  });

  it('aborts immediately when Computer Use is disabled or a human takes over control', async () => {
    const parsed = parseGuiE2eSpec({
      name: 'Guard test',
      appName: 'DemoApp',
      steps: [{ kind: 'expect_window' }],
    });
    if (!parsed.ok) throw new Error(parsed.error);

    const disabled = await runGuiE2eSpec(parsed.spec, {
      host: makeHost({ enabled: false }),
      platform: 'darwin',
      signal: new AbortController().signal,
    });
    expect(disabled.ok).toBe(false);
    expect(disabled.summary).toContain('/computer-use on');

    const takenOver = await runGuiE2eSpec(parsed.spec, {
      host: makeHost({ takenOver: true }),
      platform: 'darwin',
      signal: new AbortController().signal,
    });
    expect(takenOver.ok).toBe(false);
    expect(takenOver.summary).toContain('human took over');
  });
});
