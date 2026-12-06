export const COMPUTER_USE_PERMISSION_STATES = ['granted', 'denied', 'unknown', 'unsupported'] as const;

export type ComputerUsePermissionState = (typeof COMPUTER_USE_PERMISSION_STATES)[number];

export const COMPUTER_USE_SESSION_STATES = ['active', 'awaiting_approval', 'taken_over', 'stopped'] as const;

export type ComputerUseSessionState = (typeof COMPUTER_USE_SESSION_STATES)[number];

export type ComputerUseDoctorView = {
  supported: boolean;
  platform: string;
  helperAvailable: boolean;
  accessibility: ComputerUsePermissionState;
  screenRecording: ComputerUsePermissionState;
  appPath?: string;
  reason?: string;
  guidance?: string;
};

export type ComputerUseSessionView = {
  sessionKey: string;
  label: string;
  appName: string;
  bundleId?: string;
  windowId?: number;
  windowTitle?: string;
  state: ComputerUseSessionState;
  approvedForSession: boolean;
};

export type ComputerUseStatusView = {
  enabled: boolean;
  configuredEnabled: boolean;
  supported: boolean;
  viewerOpen: boolean;
  doctor: ComputerUseDoctorView;
  sessions: ComputerUseSessionView[];
  approvedApps: string[];
};

export type ComputerUseActionPreview = {
  sessionKey: string;
  label: string;
  appName: string;
  windowId: number;
  summary: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  highRisk: boolean;
};

export const COMPUTER_USE_VIEWER_COMMANDS = ['open', 'close', 'toggle'] as const;

export type ComputerUseViewerCommand = (typeof COMPUTER_USE_VIEWER_COMMANDS)[number];

export type ComputerUseToggleRequest = { enabled: boolean; persist?: boolean };

export type ComputerUseViewerRequest = { action: ComputerUseViewerCommand };

export type ComputerUseSessionControlRequest = { sessionKey?: string };

export type ComputerUseActionResponse = {
  ok: boolean;
  status: ComputerUseStatusView;
  message?: string;
};

export const COMPUTER_USE_ALLOW_ONCE_OPTION_ID = 'allow_once';
export const COMPUTER_USE_ALLOW_APP_SESSION_OPTION_ID = 'allow_app_session';
export const COMPUTER_USE_TAKE_CONTROL_OPTION_ID = 'take_control';
export const COMPUTER_USE_REJECT_OPTION_ID = 'reject_once';

export const GUI_E2E_CONDITION_PREFIX = 'gui-e2e:';

export const isGuiE2eCondition = (command: string): boolean => command.trimStart().startsWith(GUI_E2E_CONDITION_PREFIX);

export const guiE2eSpecPathOf = (command: string): string | undefined => {
  const trimmed = command.trim();
  if (!trimmed.startsWith(GUI_E2E_CONDITION_PREFIX)) return undefined;
  const specPath = trimmed.slice(GUI_E2E_CONDITION_PREFIX.length).trim();
  return specPath === '' ? undefined : specPath;
};

export const GUI_E2E_STEP_STATUSES = ['passed', 'failed'] as const;

export type GuiE2eStepStatus = (typeof GUI_E2E_STEP_STATUSES)[number];

export type GuiE2eStepReport = {
  index: number;
  kind: string;
  status: GuiE2eStepStatus;
  durationMs: number;
  detail: string;
  matchedNodePath?: string;
  screenshotSha256?: string;
};

export type GuiE2eReport = {
  ok: boolean;
  name: string;
  specPath?: string;
  platform: string;
  appName: string;
  windowTitle?: string;
  durationMs: number;
  passedSteps: number;
  failedSteps: number;
  steps: GuiE2eStepReport[];
  finalScreenshotSha256?: string;
  summary: string;
};

export type ComputerUseVerifyRequest = {
  specPath: string;
};

export type ComputerUseVerifyResponse = {
  ok: boolean;
  report?: GuiE2eReport;
  message?: string;
};
