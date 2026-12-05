import { describe, expect, it } from 'vitest';
import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionView,
} from '@momonga/protocol';
import type {
  ComputerUseActDriverResult,
  ComputerUseDriver,
  ComputerUseDriverEvent,
  ComputerUseObserveDriverResult,
  ComputerUseWindowInfo,
} from '@momonga/tools';
import { createComputerUseManager, createEphemeralImageStore } from '../../src/process/computer-use-manager.ts';

const createStubDriver = () => {
  const listeners = new Set<(event: ComputerUseDriverEvent) => void>();
  let viewerCloses = 0;
  let viewerOpens = 0;
  const driver: ComputerUseDriver = {
    supported: true,
    doctor: async (): Promise<ComputerUseDoctorView> => ({
      supported: true,
      platform: 'darwin',
      helperAvailable: true,
      accessibility: 'granted',
      screenRecording: 'granted',
    }),
    listWindows: async (): Promise<ComputerUseWindowInfo[]> => [
      { windowId: 101, appName: 'Reminders', pid: 1001, title: 'Reminders', bounds: { x: 0, y: 0, width: 600, height: 400 }, minimized: false, onScreen: true },
    ],
    observe: async (req): Promise<ComputerUseObserveDriverResult> => ({
      windows: [{ windowId: 101, appName: 'Reminders', pid: 1001, title: 'Reminders', bounds: { x: 0, y: 0, width: 600, height: 400 }, minimized: false, onScreen: true }],
      window: { windowId: 101, appName: 'Reminders', pid: 1001, title: 'Reminders', bounds: { x: 0, y: 0, width: 600, height: 400 }, minimized: false, onScreen: true },
      axTree: [],
      ...(req.includeScreenshot ? { screenshot: { mediaType: 'image/png', data: 'iVBORw0KGgo=' } } : {}),
    }),
    act: async (req): Promise<ComputerUseActDriverResult> => ({
      performed: req.input.action,
      appName: req.input.appName ?? 'Reminders',
      windowId: 101,
    }),
    previewAction: async (_preview: ComputerUseActionPreview) => undefined,
    clearPreview: async () => undefined,
    updateSession: async (_session: ComputerUseSessionView) => undefined,
    openViewer: async () => {
      viewerOpens += 1;
    },
    closeViewer: async () => {
      viewerCloses += 1;
    },
    focusWindow: async () => undefined,
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: async () => undefined,
  };
  return { driver, getViewerOpens: () => viewerOpens, getViewerCloses: () => viewerCloses };
};

describe('EphemeralImageStore', () => {
  it('isolates root sessions, bounds entries per session, and clears cleanly', () => {
    const store = createEphemeralImageStore(2);
    store.put('root-a', 'c1', [{ mediaType: 'image/png', data: 'a1' }]);
    store.put('root-a', 'c2', [{ mediaType: 'image/png', data: 'a2' }]);
    store.put('root-a', 'c3', [{ mediaType: 'image/png', data: 'a3' }]);
    store.put('root-b', 'c1', [{ mediaType: 'image/png', data: 'b1' }]);

    expect(store.get('root-a', 'c1')).toBeUndefined();
    expect(store.get('root-a', 'c2')?.[0]?.data).toBe('a2');
    expect(store.get('root-a', 'c3')?.[0]?.data).toBe('a3');
    expect(store.get('root-b', 'c1')?.[0]?.data).toBe('b1');

    store.clearSession('root-a');
    expect(store.get('root-a', 'c2')).toBeUndefined();
    expect(store.get('root-b', 'c1')?.[0]?.data).toBe('b1');
    store.clearAll();
    expect(store.get('root-b', 'c1')).toBeUndefined();
  });
});

describe('createComputerUseManager', () => {
  it('defaults to off, isolates session toggles and app approvals per root session, and clears ephemeral images on off', async () => {
    const stub = createStubDriver();
    const ac = new AbortController();
    const manager = createComputerUseManager({
      driver: stub.driver,
      platform: 'darwin',
      readConfiguredEnabled: () => false,
    });

    expect(manager.isEnabled('root-a')).toBe(false);
    expect(manager.isEnabled('root-b')).toBe(false);

    await manager.toggle('root-a', true, ac.signal);
    expect(manager.isEnabled('root-a')).toBe(true);
    expect(manager.isEnabled('root-b')).toBe(false);

    manager.approveAppForSession('root-a', 'Reminders');
    expect(manager.isAppApproved('root-a', 'reminders')).toBe(true);
    expect(manager.isAppApproved('root-b', 'reminders')).toBe(false);

    manager.ephemeralImages.put('root-a', 'c1', [{ mediaType: 'image/png', data: 'img' }]);
    await manager.viewer('root-a', 'open', ac.signal);
    expect(stub.getViewerOpens()).toBe(1);

    await manager.toggle('root-a', false, ac.signal);
    expect(manager.isEnabled('root-a')).toBe(false);
    expect(manager.isAppApproved('root-a', 'reminders')).toBe(false);
    expect(manager.ephemeralImages.get('root-a', 'c1')).toBeUndefined();
    expect(stub.getViewerCloses()).toBe(1);

    await manager.dispose();
  });
});
