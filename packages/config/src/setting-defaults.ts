import type { ResolvedTuiSettings, SandboxSetting } from './settings.ts';

export const FIVE_MINUTES_MS = 300_000;

export const DEFAULT_RETENTION_DAYS = 30;

export type MechanismSandbox = Exclude<SandboxSetting, 'none' | 'mxc'>;

export const SANDBOX_MECHANISM_OF_OS: Readonly<Partial<Record<NodeJS.Platform, MechanismSandbox>>> = { darwin: 'seatbelt', linux: 'bubblewrap' };

export type SandboxLauncher = { readonly kind: MechanismSandbox; readonly launcher: string };

export const SANDBOX_LAUNCHERS: readonly SandboxLauncher[] = [
  { kind: 'seatbelt', launcher: '/usr/bin/sandbox-exec' },
  { kind: 'bubblewrap', launcher: '/usr/bin/bwrap' },
];

export const SANDBOX_LAUNCHERS_LOOKED_FOR = SANDBOX_LAUNCHERS.map(({ kind, launcher }) => `${launcher} (${kind})`).join(' and ');

export const defaultSandboxSetting = (platform: NodeJS.Platform = process.platform): MechanismSandbox | 'none' => SANDBOX_MECHANISM_OF_OS[platform] ?? 'none';

export const defaultTuiSettings = (): ResolvedTuiSettings => ({ theme: 'auto', notify: 'auto', screenReader: false, reducedMotion: false, screen: 'fullscreen', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true, sidebar: true });

export const DEFAULT_AUTO_UPDATES = true;

export const DEFAULT_PLAINTEXT_TOKEN_FILES = false;

export const DEFAULT_ENABLE_ALL_PROJECT_MCP_SERVERS = false;

export const DEFAULT_NETWORK_ENVIRONMENT = true;

export const DEFAULT_CAPTURE_MESSAGE_CONTENT = false;

export const DEFAULT_COMPUTER_USE_ENABLED = false;

export const DEFAULT_MCP_MAX_MEMORY_MB = 2048;

export const DEFAULT_MCP_IDLE_REAP_MS = 1_800_000;
