import path from 'node:path';
import { containsByComponents, isRecord, jsonValueOrText } from '@momonga/foundation';
import { callInputTracker } from '@momonga/protocol';
import type { MemoryAuthority, RunEvent, TaintSource } from '@momonga/protocol';

export const RUN_PROVENANCE_EVENT_TYPES = [
  'user.message',
  'model.responded',
  'tool.call',
  'tool.completed',
  'tool.reconciled',
  'context.memories_loaded',
] as const satisfies readonly RunEvent['type'][];

export type MemoryTrustLookup = 'trusted' | 'tainted' | 'untrusted' | undefined;

export type RunProvenanceInput = {
  project: string | null;
  trusted: boolean;
  platform: NodeJS.Platform;
  isMcpTool?: (toolName: string) => boolean;
  isNetworkCall?: (toolName: string, event: Extract<RunEvent, { type: 'tool.completed' | 'tool.reconciled' }>, input: unknown) => boolean;
  memoryTrustOf?: (memoryId: string) => MemoryTrustLookup;
};

export type RunProvenanceResult = {
  authority: Extract<MemoryAuthority, 'trusted_run' | 'tainted'>;
  sources: TaintSource[];
  reason: string | null;
};

export type RunProvenanceFold = {
  add(event: RunEvent): void;
  finish(): RunProvenanceResult;
};

const INBOUND_NETWORK_TOOLS: ReadonlySet<string> = new Set([
  'GitFetch',
  'GitUpdate',
  'PullRequestStatus',
  'PullRequestComments',
  'IssueRead',
  'WebFetch',
  'WebSearch',
]);

const defaultIsNetworkCall = (
  toolName: string,
  event: Extract<RunEvent, { type: 'tool.completed' | 'tool.reconciled' }>,
  input: unknown,
): boolean => {
  if (INBOUND_NETWORK_TOOLS.has(toolName)) return true;
  if (isRecord(input) && input['network'] !== undefined && input['network'] !== 'deny') return true;
  if (event.type === 'tool.completed' && event.effect?.operation === 'network') return true;
  return false;
};

const isWithinProject = (paths: path.PlatformPath, project: string, candidate: string): boolean =>
  containsByComponents({ existing: project, tail: [] }, { existing: paths.resolve(project, candidate), tail: [] }, false, paths);

export const authorityTrustOf = (origin: string, authority?: string): MemoryTrustLookup => {
  if (origin === 'untrusted') return 'untrusted';
  if (authority === 'tainted') return 'tainted';
  return 'trusted';
};

export const createRunProvenanceFold = ({
  project,
  trusted,
  platform,
  isMcpTool = (name) => name.startsWith('mcp__'),
  isNetworkCall,
  memoryTrustOf = () => 'trusted',
}: RunProvenanceInput): RunProvenanceFold => {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const sources: TaintSource[] = [];
  const reasons: string[] = [];
  const calls = new Map<string, { name: string; input: unknown }>();
  const inputs = callInputTracker(jsonValueOrText);

  const taint = (source: TaintSource, detail: string): void => {
    if (!sources.includes(source)) sources.push(source);
    if (!reasons.includes(detail)) reasons.push(detail);
  };

  if (!trusted) taint('untrusted_folder', 'untrusted_folder');

  const checkFiles = (files: readonly { path: string; access: string }[] | undefined): void => {
    if (project === null || files === undefined) return;
    for (const file of files) {
      if (!isWithinProject(paths, project, file.path)) {
        taint('outside_project_read', `outside_project_read (${file.path})`);
      }
    }
  };

  const checkMemoryIds = (ids: readonly string[] | undefined): void => {
    if (ids === undefined) return;
    for (const id of ids) {
      const trust = memoryTrustOf(id);
      if (trust === 'tainted' || trust === 'untrusted') {
        taint('tainted_memory', `tainted_memory (${id})`);
      }
    }
  };

  const checkCall = (call: { name: string; input: unknown }, event: Extract<RunEvent, { type: 'tool.completed' | 'tool.reconciled' }>): void => {
    if (isMcpTool(call.name)) taint('mcp', `mcp (${call.name})`);
    const networkHit = defaultIsNetworkCall(call.name, event, call.input) || (isNetworkCall?.(call.name, event, call.input) ?? false);
    if (networkHit) taint('network_command', `network_command (${call.name})`);
  };

  const add = (event: RunEvent): void => {
    inputs.observe(event);
    switch (event.type) {
      case 'user.message': {
        const sender = event.peerSender;
        if (sender !== undefined && (sender.tainted || !sender.trusted || (project !== null && sender.cwd !== project))) {
          taint('peer_message', `peer_message (${sender.sessionId})`);
        }
        return;
      }
      case 'tool.call':
        calls.set(event.callId, { name: event.name, input: inputs.inputOf(event) });
        return;
      case 'tool.completed': {
        if (event.denial !== undefined) return;
        const call = calls.get(event.callId);
        if (call !== undefined) checkCall(call, event);
        checkFiles(event.files);
        checkMemoryIds(event.memories);
        return;
      }
      case 'tool.reconciled': {
        const call = calls.get(event.callId);
        if (call !== undefined) checkCall(call, event);
        checkFiles(event.files);
        return;
      }
      case 'context.memories_loaded':
        checkMemoryIds(event.memories.map((memory) => memory.id));
        return;
      default:
        return;
    }
  };

  const finish = (): RunProvenanceResult => ({
    authority: sources.length > 0 ? 'tainted' : 'trusted_run',
    sources: [...sources],
    reason: reasons.length > 0 ? reasons.join('; ') : null,
  });

  return { add, finish };
};
