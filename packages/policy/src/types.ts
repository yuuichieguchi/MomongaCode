import type { CommandSyntax, NetworkRequest } from '@momonga/foundation';
import type { GoverningEnforcement, GoverningFactView, GoverningKind, MemoryKind, MemoryScope, SideEffect, ToolKind } from '@momonga/protocol';

export type PolicyTool = { name: string; policyName?: string; kind: ToolKind; planModePerCall?: true } & (
  | { sideEffect: 'read_only'; subjectKind?: PermissionSubject['kind'] }
  | { sideEffect: Exclude<SideEffect, 'read_only'>; subjectKind: PermissionSubject['kind'] }
);

export type OperationApproval = 'rule' | 'always';

export type PermissionSubject =
  | { kind: 'path'; tool: string; paths: readonly string[]; access: 'read' | 'write' }
  | { kind: 'command'; tool: string; command: string; syntax?: CommandSyntax; network?: NetworkRequest; cwd?: string }
  | { kind: 'mcp'; server: string; tool: string }
  | {
      kind: 'memory';
      tool: string;
      scope: MemoryScope;
      text: string;
      memoryKind: MemoryKind;
      paths: readonly string[];
      supersedes: readonly string[];
    }
  | { kind: 'history'; tool: string; project: string }
  | {
      kind: 'governance';
      tool: string;
      factKind: GoverningKind;
      target: string;
      text: string;
      scope: GoverningFactView['scope'];
      enforcement: GoverningEnforcement | null;
      supersedes: readonly string[];
    }
  | { kind: 'repo'; tool: string; operation: string; remote: string | null; refs: readonly string[]; destinations: readonly string[]; destinationsMatchFetch: boolean; approval: OperationApproval }
  | { kind: 'forge'; tool: string; operation: string; host: string; repo: string; pr?: number; headSha?: string; approval: OperationApproval }
  | { kind: 'agent'; tool: string; agent: string }
  | { kind: 'web'; tool: string; url: string; host: string; port?: number }
  | { kind: 'web_search'; tool: string; query: string; provider: string }
  | { kind: 'none'; tool: string };

export type DecisionKind = 'allow' | 'ask' | 'deny';
