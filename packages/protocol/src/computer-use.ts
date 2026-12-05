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
