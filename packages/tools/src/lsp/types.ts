import type { LspServerStatusView, LspStatusView } from '@momonga/protocol';

export const LSP_OPERATIONS = [
  'goToDefinition',
  'findReferences',
  'hover',
  'documentSymbol',
  'workspaceSymbol',
  'goToImplementation',
  'prepareCallHierarchy',
  'incomingCalls',
  'outgoingCalls',
  'diagnostics',
] as const;

export type LspOperation = (typeof LSP_OPERATIONS)[number];

export const POSITION_LSP_OPERATIONS: ReadonlySet<LspOperation> = new Set([
  'goToDefinition',
  'findReferences',
  'hover',
  'goToImplementation',
  'prepareCallHierarchy',
  'incomingCalls',
  'outgoingCalls',
]);

export type LspPosition = {
  /** 0-based line index (LSP wire coordinate). */
  readonly line: number;
  /** 0-based UTF-16 character offset (LSP wire coordinate). */
  readonly character: number;
};

export type LspRange = {
  readonly start: LspPosition;
  readonly end: LspPosition;
};

export type LspLocation = {
  readonly uri: string;
  readonly range: LspRange;
};

export type LspHoverResult = {
  readonly contents: string;
  readonly range?: LspRange;
};

export type LspSymbolInfo = {
  readonly name: string;
  readonly detail?: string;
  readonly kind: number;
  readonly uri: string;
  readonly range: LspRange;
  readonly selectionRange?: LspRange;
  readonly depth?: number;
};

export type LspCallHierarchyItem = {
  readonly name: string;
  readonly detail?: string;
  readonly kind: number;
  readonly uri: string;
  readonly range: LspRange;
  readonly selectionRange: LspRange;
  readonly data?: unknown;
};

export type LspIncomingCall = {
  readonly from: LspCallHierarchyItem;
  readonly fromRanges: readonly LspRange[];
};

export type LspOutgoingCall = {
  readonly to: LspCallHierarchyItem;
  readonly fromRanges: readonly LspRange[];
};

export type LspDiagnosticSeverity = 'error' | 'warning' | 'information' | 'hint';

export type LspDiagnostic = {
  readonly uri: string;
  readonly range: LspRange;
  readonly severity: LspDiagnosticSeverity;
  readonly code?: string | number;
  readonly source?: string;
  readonly message: string;
};

export type LspServerConfigLike = {
  readonly command?: string;
  readonly args?: readonly string[];
  readonly extensions?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly initializationOptions?: Readonly<Record<string, unknown>>;
  readonly rootMarkers?: readonly string[];
  readonly disabled?: boolean;
};

export type LspConfigSnapshot = {
  readonly enabled: boolean;
  readonly diagnosticsOnEdit: boolean;
  readonly servers: Readonly<Record<string, LspServerConfigLike>>;
};

export type LspServerSpec = {
  readonly id: string;
  readonly source: 'user' | 'builtin';
  readonly command: string;
  readonly args: readonly string[];
  readonly extensions: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly initializationOptions?: Readonly<Record<string, unknown>>;
  readonly rootMarkers: readonly string[];
  readonly disabled: boolean;
};

export type LspQueryRequest = {
  readonly operation: LspOperation;
  readonly filePath: string;
  readonly text: string;
  /** 1-based line number from tool input. */
  readonly line?: number;
  /** 1-based character offset from tool input. */
  readonly character?: number;
  readonly query?: string;
};

export type LspQueryResult =
  | { readonly operation: 'goToDefinition' | 'findReferences' | 'goToImplementation'; readonly locations: readonly LspLocation[] }
  | { readonly operation: 'hover'; readonly hover: LspHoverResult | null }
  | { readonly operation: 'documentSymbol' | 'workspaceSymbol'; readonly symbols: readonly LspSymbolInfo[] }
  | { readonly operation: 'prepareCallHierarchy'; readonly items: readonly LspCallHierarchyItem[] }
  | { readonly operation: 'incomingCalls'; readonly calls: readonly LspIncomingCall[] }
  | { readonly operation: 'outgoingCalls'; readonly calls: readonly LspOutgoingCall[] }
  | { readonly operation: 'diagnostics'; readonly diagnostics: readonly LspDiagnostic[] };

export type LspHost = {
  query(request: LspQueryRequest, signal: AbortSignal): Promise<LspQueryResult>;
  diagnosticsAfterWrite(filePath: string, text: string, signal: AbortSignal): Promise<readonly LspDiagnostic[]>;
};

export type { LspServerStatusView, LspStatusView };
