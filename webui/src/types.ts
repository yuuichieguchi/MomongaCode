export type WebUiPanel = 'chat' | 'inspect' | 'codegraph' | 'oracles' | 'models' | 'settings' | 'memory' | 'extensions' | 'terminal';
export type ThemeId = 'dark' | 'light' | 'dark-colorblind' | 'light-colorblind';

export type DiffLine = { readonly kind: 'context' | 'add' | 'remove'; readonly text: string };
export type DiffHunk = { readonly oldStart: number; readonly newStart: number; readonly lines: readonly DiffLine[] };
export type AppliedDiff = { readonly path?: string; readonly hunks?: readonly DiffHunk[] };

export type TranscriptEntry =
  | { readonly kind: 'user'; readonly text: string; readonly peer?: true; readonly attachments?: readonly string[] }
  | { readonly kind: 'assistant'; readonly itemId: string; readonly text: string; readonly open: boolean }
  | { readonly kind: 'thought'; readonly itemId: string; readonly text: string; readonly startedAt: number; readonly endedAt?: number; readonly expanded: boolean }
  | {
      readonly kind: 'tool';
      readonly callId: string;
      readonly name?: string;
      readonly title: string;
      readonly status: string;
      readonly output?: string;
      readonly stored?: { readonly runId: string; readonly callId: string };
      readonly tail?: { readonly hidden: number };
      readonly diff?: AppliedDiff;
      readonly denial?: { readonly reason: string; readonly source?: string };
    }
  | { readonly kind: 'plan'; readonly entries: readonly { readonly content: string; readonly priority: string; readonly status: string }[] }
  | { readonly kind: 'notice'; readonly level: 'info' | 'warning' | 'error'; readonly text: string }
  | { readonly kind: 'error'; readonly text: string }
  | { readonly kind: 'info'; readonly text: string; readonly tone?: 'dim' | 'output' }
  | { readonly kind: 'wait'; readonly text: string; readonly retired?: true };

export type PendingApproval = {
  readonly approvalId: string;
  readonly callId: string;
  readonly options: readonly { readonly optionId: string; readonly name: string; readonly kind?: string }[];
  readonly reason: string;
  readonly suggestedRule?: string;
  readonly held?: true;
};

export type PendingElicitation = {
  readonly inputId: string;
  readonly callId: string;
  readonly server: string;
  readonly submitted: boolean;
  readonly title: string;
  readonly requests: readonly {
    readonly key: string;
    readonly kind: string;
    readonly label: string;
    readonly description?: string;
    readonly required: boolean;
    readonly options?: readonly { readonly value: string; readonly label: string }[];
    readonly url?: string;
  }[];
};

export type WebUiOverlayRow = {
  readonly index: number;
  readonly label: string;
  readonly detail?: string;
  readonly disabled?: boolean;
  readonly separator?: boolean;
};

export type WebUiOverlayState =
  | {
      readonly id: string;
      readonly kind: 'choose';
      readonly title: string;
      readonly lines: readonly string[];
      readonly rows: readonly WebUiOverlayRow[];
      readonly highlight: number;
      readonly filter: boolean;
      readonly altLabel?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'text';
      readonly title: string;
      readonly lines: readonly string[];
      readonly initial: string;
      readonly hidden: boolean;
      readonly structured: boolean;
      readonly error?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'waiting';
      readonly title: string;
      readonly lines: readonly string[];
      readonly url: string;
      readonly state: string;
      readonly delivered: boolean;
    }
  | {
      readonly id: string;
      readonly kind: 'loading';
      readonly title: string;
      readonly line?: string;
      readonly cancellable: boolean;
    };

export type SlashCommandInfo = {
  readonly name: string;
  readonly otherNames?: readonly string[];
  readonly description: string;
  readonly usage?: string;
  readonly subcommands?: readonly { readonly name: string; readonly description: string; readonly usage?: string }[];
  readonly needsSession?: boolean;
};

export type WebUiTerminalState = {
  readonly open: boolean;
  readonly cols: number;
  readonly rows: number;
  readonly lines: readonly string[];
  readonly notices?: string;
};

export type WebUiModelDropdownItem = {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly actionId?: string;
};

export type WebUiModelDropdownProvider = {
  readonly id: string;
  readonly label: string;
  readonly mark?: string;
  readonly active: boolean;
  readonly disabled?: boolean;
  readonly status: 'ready' | 'loading' | 'error';
  readonly models: readonly WebUiModelDropdownItem[];
};

export type WebUiModelDropdown = {
  readonly providers: readonly WebUiModelDropdownProvider[];
  readonly initialProviderIndex: number;
};

export type WebUiSnapshot = {
  readonly version: string;
  readonly cwd: string;
  readonly gitBranch?: string;
  readonly sessionId: string | undefined;
  readonly sessionName: string | undefined;
  readonly runId: string | undefined;
  readonly runStatus: string | undefined;
  readonly busy: boolean;
  readonly phase: { readonly kind: string; readonly text: string; readonly startedAt: number } | undefined;
  readonly model: string | undefined;
  readonly shownModel: string | undefined;
  readonly contextWindow?: number;
  readonly effort: string | undefined;
  readonly availableEfforts: readonly string[];
  readonly mode: string;
  readonly availableModes: readonly string[];
  readonly outputStyle: string | undefined;
  readonly trust: { readonly decision: 'trusted' | 'untrusted' | 'pending'; readonly folder: string; readonly pendingItems: number };
  readonly entries: readonly { readonly id: number; readonly entry: TranscriptEntry }[];
  readonly approval: PendingApproval | undefined;
  readonly queuedApprovalsCount: number;
  readonly elicitation: PendingElicitation | undefined;
  readonly queuedElicitationsCount: number;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number };
  readonly sessionTokens: number;
  readonly contextTokens: number;
  readonly subagents: readonly { readonly runId: string; readonly agent: string; readonly title: string | undefined; readonly awaitingApproval: boolean }[];
  readonly suggestion: string | null;
  readonly overlay: WebUiOverlayState | undefined;
  readonly terminal: WebUiTerminalState;
  readonly slashCommands: readonly SlashCommandInfo[];
  readonly shellRunning: boolean;
};

export type ServerInfo = {
  readonly url: string;
  readonly tokenizedUrl: string;
  readonly lan: boolean;
  readonly lanToggleable: boolean;
  readonly port: number;
  readonly lanUrls: readonly string[];
  readonly tokenizedLanUrls: readonly string[];
  readonly primaryQrSvg?: string;
  readonly lanQrSvgs: readonly { readonly url: string; readonly qrSvg: string }[];
  readonly clients: number;
};

export type SessionSummary = {
  readonly id: string;
  readonly name?: string | null;
  readonly createdAt: number;
  readonly runs: number;
  readonly firstPrompt: string;
};

export type WebUiEvent =
  | { readonly type: 'snapshot'; readonly state: WebUiSnapshot }
  | { readonly type: 'navigate'; readonly panel: WebUiPanel; readonly tab?: string }
  | { readonly type: 'toast'; readonly text: string }
  | { readonly type: 'terminal.frame'; readonly terminal: WebUiTerminalState }
  | { readonly type: 'sessions.changed' };
