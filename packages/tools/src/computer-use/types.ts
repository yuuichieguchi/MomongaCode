import type {
  ComputerUseActionPreview,
  ComputerUseDoctorView,
  ComputerUseSessionState,
  ComputerUseSessionView,
  ImageAttachment,
} from '@momonga/protocol';

export type ComputerUseWindowInfo = {
  windowId: number;
  appName: string;
  bundleId?: string;
  pid: number;
  title: string;
  bounds: { x: number; y: number; width: number; height: number };
  minimized: boolean;
  onScreen: boolean;
};

export type ComputerUseAxNode = {
  path: string;
  role: string;
  title?: string;
  label?: string;
  value?: string;
  enabled: boolean;
  focused?: boolean;
  frame?: { x: number; y: number; width: number; height: number };
  actions: string[];
  children?: ComputerUseAxNode[];
};

export type ComputerUseObserveMode = 'list_windows' | 'inspect_window';

export type ComputerUseObserveInput = {
  mode: ComputerUseObserveMode;
  appName?: string;
  windowId?: number;
  includeScreenshot?: boolean;
  maxDepth?: number;
};

export type ComputerUseObserveDriverResult = {
  windows: ComputerUseWindowInfo[];
  window?: ComputerUseWindowInfo;
  axTree?: ComputerUseAxNode[];
  screenshot?: ImageAttachment;
  note?: string;
};

export type ComputerUseActionKind =
  | 'launch_app'
  | 'ax_press'
  | 'ax_set_value'
  | 'ax_menu'
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'drag'
  | 'type'
  | 'key'
  | 'scroll';

export type ComputerUseActInput = {
  action: ComputerUseActionKind;
  appName?: string;
  bundleId?: string;
  windowId?: number;
  elementPath?: string;
  menuPath?: string[];
  value?: string;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  text?: string;
  key?: string;
  modifiers?: string[];
  deltaX?: number;
  deltaY?: number;
  destructive?: boolean;
  reason?: string;
};

export type ComputerUseActDriverResult = {
  performed: string;
  appName: string;
  windowId?: number;
  windowTitle?: string;
  focusSwitched?: boolean;
  cursor?: { x: number; y: number };
};

export type ComputerUseActionRisk = 'read' | 'standard' | 'high';

export type ComputerUseDriverEvent =
  | { type: 'takeover'; sessionKey?: string }
  | { type: 'resume'; sessionKey?: string }
  | { type: 'stop_all' }
  | { type: 'viewer_closed' }
  | { type: 'exit'; message?: string };

export type ComputerUseTransportExit = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr?: string;
};

export type ComputerUseTransportSession = {
  send(line: string): Promise<void>;
  onLine(listener: (line: string) => void): void;
  onExit(listener: (info: ComputerUseTransportExit) => void): void;
  stop(): Promise<void>;
};

export type ComputerUseTransport = {
  start(binaryPath: string, signal: AbortSignal): Promise<ComputerUseTransportSession>;
};

export type ComputerUseDriver = {
  readonly supported: boolean;
  doctor(signal: AbortSignal, options?: { prompt?: boolean }): Promise<ComputerUseDoctorView>;
  listWindows(signal: AbortSignal): Promise<ComputerUseWindowInfo[]>;
  observe(
    request: {
      sessionKey: string;
      label: string;
      windowId?: number;
      appName?: string;
      includeScreenshot: boolean;
      maxDepth?: number;
    },
    signal: AbortSignal,
  ): Promise<ComputerUseObserveDriverResult>;
  act(
    request: {
      sessionKey: string;
      label: string;
      input: ComputerUseActInput;
    },
    signal: AbortSignal,
  ): Promise<ComputerUseActDriverResult>;
  previewAction(preview: ComputerUseActionPreview, signal: AbortSignal): Promise<void>;
  clearPreview(sessionKey: string, signal: AbortSignal): Promise<void>;
  updateSession(session: ComputerUseSessionView, signal: AbortSignal): Promise<void>;
  openViewer(signal: AbortSignal): Promise<void>;
  closeViewer(signal: AbortSignal): Promise<void>;
  focusWindow(windowId: number, signal: AbortSignal): Promise<void>;
  onEvent(listener: (event: ComputerUseDriverEvent) => void): () => void;
  dispose(): Promise<void>;
};

export type ComputerUseToolHost = {
  sessionId: string;
  sessionKey: string;
  label: string;
  platform?: string;
  isEnabled(): boolean;
  isAppApproved(appName: string): boolean;
  approveApp(appName: string): void;
  observe(input: ComputerUseObserveInput, options: { allowScreenshot: boolean; signal: AbortSignal }): Promise<ComputerUseObserveDriverResult>;
  act(input: ComputerUseActInput, options: { signal: AbortSignal }): Promise<ComputerUseActDriverResult>;
  sessionState(): ComputerUseSessionState;
};
