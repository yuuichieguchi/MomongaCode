import { parseOutsideJson } from '@momonga/foundation';
import type { Timing } from '@momonga/foundation';
import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionView,
  ComputerUseStatusView,
  ComputerUseVerifyResponse,
  ComputerUseViewerCommand,
  GuiE2eReport,
  ImageAttachment,
} from '@momonga/protocol';
import {
  COMPUTER_USE_MAX_EPHEMERAL_IMAGES,
  GUI_E2E_DEFAULT_TIMEOUT_MS,
  createComputerUseController,
  createJsonRpcComputerUseDriver,
  createUnsupportedComputerUseDriver,
  parseGuiE2eSpec,
  resolveGuiE2eSpecPath,
  runGuiE2eSpec,
} from '@momonga/tools';
import type {
  ComputerUseController,
  ComputerUseDriver,
  ComputerUseLaunch,
  ComputerUseToolHost,
  ComputerUseTransport,
} from '@momonga/tools';

export type EphemeralImageStore = {
  put(rootSessionId: string, callId: string, images: readonly ImageAttachment[]): void;
  get(rootSessionId: string, callId: string): readonly ImageAttachment[] | undefined;
  clearSession(rootSessionId: string): void;
  clearAll(): void;
};

export const createEphemeralImageStore = (maxPerSession = COMPUTER_USE_MAX_EPHEMERAL_IMAGES): EphemeralImageStore => {
  const bySession = new Map<string, Map<string, ImageAttachment[]>>();

  return {
    put: (rootSessionId, callId, images) => {
      if (images.length === 0) return;
      let entries = bySession.get(rootSessionId);
      if (entries === undefined) {
        entries = new Map();
        bySession.set(rootSessionId, entries);
      }
      entries.delete(callId);
      entries.set(callId, [...images]);
      while (entries.size > maxPerSession) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    get: (rootSessionId, callId) => bySession.get(rootSessionId)?.get(callId),
    clearSession: (rootSessionId) => {
      bySession.delete(rootSessionId);
    },
    clearAll: () => {
      bySession.clear();
    },
  };
};

export type ComputerUseAdminPort = {
  status(rootSessionId: string, signal: AbortSignal): Promise<ComputerUseStatusView>;
  doctor(signal: AbortSignal, options?: { prompt?: boolean }): Promise<ComputerUseDoctorView>;
  toggle(rootSessionId: string, enabled: boolean, signal: AbortSignal): Promise<ComputerUseStatusView>;
  viewer(rootSessionId: string, action: ComputerUseViewerCommand, signal: AbortSignal): Promise<ComputerUseStatusView>;
  takeover(rootSessionId: string, sessionKey: string | undefined, signal: AbortSignal): Promise<{ session?: ComputerUseSessionView; status: ComputerUseStatusView }>;
  resume(rootSessionId: string, sessionKey: string | undefined, signal: AbortSignal): Promise<{ session?: ComputerUseSessionView; status: ComputerUseStatusView }>;
  stopAll(rootSessionId: string, signal: AbortSignal): Promise<ComputerUseStatusView>;
  verify(rootSessionId: string, cwd: string, specPath: string, signal: AbortSignal): Promise<ComputerUseVerifyResponse>;
};

export type ComputerUseManagerOptions = {
  driver?: ComputerUseDriver;
  executable?: () => Promise<string>;
  launch?: ComputerUseLaunch;
  transport?: ComputerUseTransport;
  platform: string;
  readTextFile?: (filePath: string) => Promise<string>;
  timing?: Timing;
  readConfiguredEnabled: () => boolean;
  onStopRuns?: (runIds: readonly string[]) => void;
};

export type RunGuiSpecInput = {
  rootSessionId: string;
  sessionKey: string;
  label?: string;
  cwd: string;
  specPath: string;
  timeoutMs?: number;
  maxTimeoutMs?: number;
  stopSessionOnEnd?: boolean;
  signal: AbortSignal;
};

export type ComputerUseManager = ComputerUseAdminPort & {
  readonly supported: boolean;
  readonly ephemeralImages: EphemeralImageStore;
  isEnabled(rootSessionId: string): boolean;
  isAppApproved(rootSessionId: string, appName: string): boolean;
  approveAppForSession(rootSessionId: string, appName: string): void;
  previewAction(rootSessionId: string, preview: ComputerUseActionPreview, signal: AbortSignal): Promise<void>;
  clearPreview(sessionKey: string, signal: AbortSignal): Promise<void>;
  takeControl(rootSessionId: string, sessionKey?: string, signal?: AbortSignal): Promise<ComputerUseSessionView | undefined>;
  hostForRun(input: { rootSessionId: string; runId: string; label: string }): ComputerUseToolHost;
  runSpec(input: RunGuiSpecInput): Promise<{ ok: true; report: GuiE2eReport } | { ok: false; report?: GuiE2eReport; message: string }>;
  stopRun(runId: string): Promise<void>;
  stopSession(rootSessionId: string): Promise<void>;
  dispose(): Promise<void>;
};

const normalizeApp = (name: string): string => name.trim().toLowerCase();

export const createComputerUseManager = (options: ComputerUseManagerOptions): ComputerUseManager => {
  const driver: ComputerUseDriver =
    options.driver ??
    (options.executable !== undefined
      ? createJsonRpcComputerUseDriver({
          executable: options.executable,
          ...(options.launch === undefined ? {} : { launch: options.launch }),
          ...(options.transport === undefined ? {} : { transport: options.transport }),
          platform: options.platform,
        })
      : createUnsupportedComputerUseDriver(
          options.platform,
          `Desktop Computer Use is not supported on ${options.platform}; currently supported on macOS, Windows, and Linux.`,
        ));

  const controller: ComputerUseController = createComputerUseController(driver);
  const ephemeralImages = createEphemeralImageStore();
  const enabledOverrides = new Map<string, boolean>();
  const approvedBySession = new Map<string, Map<string, string>>();
  const runToRoot = new Map<string, string>();
  let nextVerifySeq = 0;

  const isEnabled = (rootSessionId: string): boolean => {
    if (!controller.supported) return false;
    const override = enabledOverrides.get(rootSessionId);
    return override ?? options.readConfiguredEnabled();
  };

  const approvedMapOf = (rootSessionId: string): Map<string, string> => {
    let map = approvedBySession.get(rootSessionId);
    if (map === undefined) {
      map = new Map();
      approvedBySession.set(rootSessionId, map);
    }
    return map;
  };

  const isAppApproved = (rootSessionId: string, appName: string): boolean => {
    const key = normalizeApp(appName);
    return key !== '' && (approvedBySession.get(rootSessionId)?.has(key) ?? false);
  };

  const approveAppForSession = (rootSessionId: string, appName: string): void => {
    const key = normalizeApp(appName);
    if (key === '') return;
    const map = approvedMapOf(rootSessionId);
    if (!map.has(key)) map.set(key, appName.trim());
  };

  const runsOfRoot = (rootSessionId: string): string[] =>
    [...runToRoot.entries()].filter(([, root]) => root === rootSessionId).map(([runId]) => runId);

  const sessionsForRoot = (rootSessionId: string): ComputerUseSessionView[] => {
    const owned = new Set(runsOfRoot(rootSessionId));
    return controller
      .sessions()
      .filter((entry) => owned.has(entry.sessionKey))
      .map((entry) => ({
        ...entry,
        approvedForSession: entry.appName !== '' && isAppApproved(rootSessionId, entry.appName),
      }));
  };

  const buildStatus = async (rootSessionId: string, signal: AbortSignal): Promise<ComputerUseStatusView> => {
    const doctor = await controller.doctor(signal);
    return {
      enabled: isEnabled(rootSessionId),
      configuredEnabled: options.readConfiguredEnabled(),
      supported: controller.supported,
      viewerOpen: controller.viewerOpen,
      doctor,
      sessions: sessionsForRoot(rootSessionId),
      approvedApps: [...(approvedBySession.get(rootSessionId)?.values() ?? [])],
    };
  };

  const stopSession = async (rootSessionId: string): Promise<void> => {
    const runIds = runsOfRoot(rootSessionId);
    for (const runId of runIds) await controller.stopSession(runId);
    ephemeralImages.clearSession(rootSessionId);
    approvedBySession.delete(rootSessionId);
  };

  const unsubscribeStopAll = controller.onStopAll(() => {
    ephemeralImages.clearAll();
    options.onStopRuns?.([...runToRoot.keys()]);
  });

  const runSpec: ComputerUseManager['runSpec'] = async (input) => {
    const resolved = resolveGuiE2eSpecPath(input.cwd, input.specPath);
    if (!resolved.ok) return { ok: false, message: resolved.reason };
    if (options.readTextFile === undefined) {
      return { ok: false, message: 'GUI E2E spec file reader is not configured on this runtime.' };
    }
    let rawText: string;
    try {
      rawText = await options.readTextFile(resolved.absolutePath);
    } catch (error) {
      return { ok: false, message: `Could not read GUI E2E spec ${input.specPath}: ${error instanceof Error ? error.message : String(error)}` };
    }
    let parsedJson: unknown;
    try {
      parsedJson = parseOutsideJson(rawText);
    } catch (error) {
      return { ok: false, message: `Invalid JSON in GUI E2E spec ${input.specPath}: ${error instanceof Error ? error.message : String(error)}` };
    }
    const parsedSpec = parseGuiE2eSpec(parsedJson);
    if (!parsedSpec.ok) return { ok: false, message: `Invalid GUI E2E spec ${input.specPath}: ${parsedSpec.error}` };
    const label = input.label ?? `gui-e2e:${parsedSpec.spec.name}`;
    runToRoot.set(input.sessionKey, input.rootSessionId);
    try {
      const host: ComputerUseToolHost = {
        sessionId: input.rootSessionId,
        sessionKey: input.sessionKey,
        label,
        isEnabled: () => isEnabled(input.rootSessionId),
        isAppApproved: (appName) => isAppApproved(input.rootSessionId, appName),
        approveApp: (appName) => approveAppForSession(input.rootSessionId, appName),
        observe: (obsInput, opts) => controller.observe(input.sessionKey, label, obsInput, opts),
        act: (actInput, opts) => controller.act(input.sessionKey, label, actInput, opts),
        sessionState: () => controller.sessionState(input.sessionKey),
      };
      const baseTimeout = input.timeoutMs ?? parsedSpec.spec.timeoutMs ?? GUI_E2E_DEFAULT_TIMEOUT_MS;
      const effectiveTimeout = input.maxTimeoutMs === undefined ? baseTimeout : Math.min(baseTimeout, input.maxTimeoutMs);
      const report = await runGuiE2eSpec(
        { ...parsedSpec.spec, timeoutMs: effectiveTimeout },
        {
          host,
          platform: options.platform,
          specPath: input.specPath,
          signal: input.signal,
          ...(options.timing === undefined ? {} : { timing: options.timing }),
        },
      );
      return report.ok ? { ok: true, report } : { ok: false, report, message: report.summary };
    } finally {
      if (input.stopSessionOnEnd === true) {
        await controller.stopSession(input.sessionKey).catch(() => undefined);
        runToRoot.delete(input.sessionKey);
      }
    }
  };

  return {
    get supported() {
      return controller.supported;
    },
    ephemeralImages,
    isEnabled,
    isAppApproved,
    approveAppForSession,
    doctor: (signal, doctorOptions) => controller.doctor(signal, doctorOptions),
    status: (rootSessionId, signal) => buildStatus(rootSessionId, signal),
    toggle: async (rootSessionId, enabled, signal) => {
      enabledOverrides.set(rootSessionId, enabled);
      if (!enabled) {
        await stopSession(rootSessionId);
        if (controller.viewerOpen && controller.sessions().every((s) => s.state === 'stopped')) {
          await controller.closeViewer(signal).catch(() => undefined);
        }
      }
      return buildStatus(rootSessionId, signal);
    },
    viewer: async (rootSessionId, action, signal) => {
      if (action === 'open') await controller.openViewer(signal);
      else if (action === 'close') await controller.closeViewer(signal);
      else if (controller.viewerOpen) await controller.closeViewer(signal);
      else await controller.openViewer(signal);
      return buildStatus(rootSessionId, signal);
    },
    takeover: async (rootSessionId, sessionKey, signal) => {
      const targetKey = sessionKey ?? sessionsForRoot(rootSessionId).at(-1)?.sessionKey;
      const session = targetKey === undefined ? undefined : await controller.takeControl(targetKey, signal);
      return { ...(session === undefined ? {} : { session }), status: await buildStatus(rootSessionId, signal) };
    },
    resume: async (rootSessionId, sessionKey, signal) => {
      const targetKey =
        sessionKey ?? sessionsForRoot(rootSessionId).find((entry) => entry.state === 'taken_over')?.sessionKey;
      const session = targetKey === undefined ? undefined : await controller.resumeControl(targetKey, signal);
      return { ...(session === undefined ? {} : { session }), status: await buildStatus(rootSessionId, signal) };
    },
    stopAll: async (rootSessionId, signal) => {
      await stopSession(rootSessionId);
      options.onStopRuns?.(runsOfRoot(rootSessionId));
      return buildStatus(rootSessionId, signal);
    },
    runSpec: (input) => runSpec(input),
    verify: async (rootSessionId, cwd, specPath, signal) => {
      nextVerifySeq += 1;
      const verifyKey = `verify:${rootSessionId}:${nextVerifySeq}`;
      return runSpec({
        rootSessionId,
        sessionKey: verifyKey,
        cwd,
        specPath,
        stopSessionOnEnd: true,
        signal,
      });
    },
    previewAction: async (rootSessionId, preview, signal) => {
      runToRoot.set(preview.sessionKey, rootSessionId);
      await controller.previewAction(preview, signal);
    },
    clearPreview: (sessionKey, signal) => controller.clearPreview(sessionKey, signal),
    takeControl: async (rootSessionId, sessionKey, signal) => {
      const targetKey = sessionKey ?? sessionsForRoot(rootSessionId).at(-1)?.sessionKey;
      if (targetKey === undefined) return undefined;
      return controller.takeControl(targetKey, signal);
    },
    hostForRun: ({ rootSessionId, runId, label }): ComputerUseToolHost => {
      runToRoot.set(runId, rootSessionId);
      return {
        sessionId: rootSessionId,
        sessionKey: runId,
        label,
        platform: options.platform,
        isEnabled: () => isEnabled(rootSessionId),
        isAppApproved: (appName) => isAppApproved(rootSessionId, appName),
        approveApp: (appName) => approveAppForSession(rootSessionId, appName),
        observe: (input, opts) => controller.observe(runId, label, input, opts),
        act: (input, opts) => controller.act(runId, label, input, opts),
        sessionState: () => controller.sessionState(runId),
      };
    },
    stopRun: async (runId) => {
      await controller.stopSession(runId);
    },
    stopSession,
    dispose: async () => {
      unsubscribeStopAll();
      ephemeralImages.clearAll();
      approvedBySession.clear();
      enabledOverrides.clear();
      runToRoot.clear();
      await controller.dispose();
    },
  };
};
