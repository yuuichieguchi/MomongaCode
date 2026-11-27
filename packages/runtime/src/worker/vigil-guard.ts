import path from 'node:path';
import { mergeSkillPolicySpec } from '@momonga/config';
import { containsByComponents, isRecord, jsonValueOrText } from '@momonga/foundation';
import { RUN_PROVENANCE_EVENT_TYPES, authorityTrustOf, createRunProvenanceFold } from '@momonga/memory';
import { classifyCandidateCall, evaluateSkillGuard, evaluateVigil } from '@momonga/policy';
import type { ActiveSkillPolicy, Decision, PermissionSubject, VigilTraceEvent } from '@momonga/policy';
import {
  SKILL_GUARD_CONFINED_CODE,
  VIGIL_VIOLATION_CODE,
  callInputTracker,
} from '@momonga/protocol';
import type {
  PermissionMode,
  ResolvedSecuritySettings,
  RunEvent,
  SkillPolicySpec,
  TaintSource,
  VigilTraceCondition,
} from '@momonga/protocol';
import type { SkillSet } from '@momonga/skills';
import type { RuntimeStore } from '@momonga/store';
import type { AnyTool, RuntimeGuardVerdict } from '@momonga/tools';

export type LiveTraceState = {
  readonly trace: readonly VigilTraceEvent[];
  readonly taintSources: readonly TaintSource[];
  readonly causeSeq?: number;
};

const readMemoryTrust = (
  store: Pick<RuntimeStore, 'memories'>,
  id: string,
): 'trusted' | 'tainted' | 'untrusted' => {
  const memory = store.memories?.get(id);
  if (memory === undefined) return 'trusted';
  return authorityTrustOf(memory.origin, memory.authority) ?? 'trusted';
};

const inputPathsOf = (input: unknown): string[] => {
  if (!isRecord(input)) return [];
  const collected: string[] = [];
  for (const key of ['file_path', 'path'] as const) {
    const val = input[key];
    if (typeof val === 'string' && val.length > 0) collected.push(val);
  }
  if (Array.isArray(input['paths'])) {
    for (const entry of input['paths']) {
      if (typeof entry === 'string' && entry.length > 0) collected.push(entry);
    }
  }
  return collected;
};

const withinAnyRoot = (cwd: string, roots: readonly string[], candidate: string): boolean => {
  const resolved = path.resolve(cwd, candidate);
  return roots.some((root) =>
    containsByComponents({ existing: path.resolve(root), tail: [] }, { existing: resolved, tail: [] }, false, path),
  );
};

const LIVE_TRACE_EVENT_TYPES = [...RUN_PROVENANCE_EVENT_TYPES, 'skill.activated'] as const;

type CachedCall = { name: string; input: unknown; locations: readonly string[] };

type TrustLevel = 'trusted' | 'tainted' | 'untrusted';

type IncrementalLiveTraceState = {
  readonly signature: string;
  lastSeq: number;
  readonly fold: ReturnType<typeof createRunProvenanceFold>;
  readonly inputs: ReturnType<typeof callInputTracker>;
  readonly calls: Map<string, CachedCall>;
  readonly trace: VigilTraceEvent[];
  readonly extraTaints: Set<TaintSource>;
  causeSeq: number | undefined;
  readonly trustCache: Map<string, TrustLevel>;
  readonly home: string;
  readonly secretPaths: readonly string[];
  readonly exemptSecretPaths: readonly string[];
  readonly protectedPaths: readonly string[];
};

const liveTraceCache = new WeakMap<object, IncrementalLiveTraceState>();

const readMemoryTrustCached = (
  store: Pick<RuntimeStore, 'memories'>,
  trustCache: Map<string, TrustLevel>,
  id: string,
): TrustLevel => {
  const cached = trustCache.get(id);
  if (cached !== undefined) return cached;
  const trust = readMemoryTrust(store, id);
  trustCache.set(id, trust);
  return trust;
};

const createIncrementalState = ({
  signature,
  store,
  cwd,
  roots,
  home,
  trusted,
  platform,
}: {
  signature: string;
  store: Pick<RuntimeStore, 'memories'>;
  cwd: string;
  roots: readonly string[];
  home: string;
  trusted: boolean;
  platform: NodeJS.Platform;
}): IncrementalLiveTraceState => {
  const trustCache = new Map<string, TrustLevel>();
  const extraTaints = new Set<TaintSource>();
  const trace: VigilTraceEvent[] = [];
  let causeSeq: number | undefined = trusted ? undefined : 0;

  if (!trusted) {
    extraTaints.add('untrusted_folder');
    trace.push({ seq: 0, kind: 'taint_observed', taintSources: ['untrusted_folder'] });
  }

  return {
    signature,
    lastSeq: 0,
    fold: createRunProvenanceFold({
      project: cwd,
      trusted,
      platform,
      memoryTrustOf: (id) => readMemoryTrustCached(store, trustCache, id),
    }),
    inputs: callInputTracker(jsonValueOrText),
    calls: new Map(),
    trace,
    extraTaints,
    causeSeq,
    trustCache,
    home,
    secretPaths: [path.join(home, '.momonga')],
    exemptSecretPaths: [path.join(home, '.momonga', 'skills')],
    protectedPaths: roots.flatMap((root) => [path.join(root, '.git'), path.join(root, '.momonga')]),
  };
};

const foldEventsIntoState = (
  state: IncrementalLiveTraceState,
  events: readonly RunEvent[],
  store: Pick<RuntimeStore, 'memories'>,
  cwd: string,
  roots: readonly string[],
): void => {
  const { fold, inputs, calls, trace, extraTaints, trustCache, home, secretPaths, exemptSecretPaths, protectedPaths } = state;

  for (const event of events) {
    if (event.seq > state.lastSeq) state.lastSeq = event.seq;
    inputs.observe(event);
    const beforeCount = fold.finish().sources.length + extraTaints.size;
    if (event.type !== 'skill.activated') {
      fold.add(event);
    }
    const foldSources = fold.finish().sources;

    switch (event.type) {
      case 'user.message': {
        const sender = event.peerSender;
        if (sender !== undefined && (sender.tainted || !sender.trusted || sender.cwd !== cwd)) {
          extraTaints.add('peer_message');
          if (state.causeSeq === undefined) state.causeSeq = event.seq;
          trace.push({ seq: event.seq, kind: 'taint_observed', taintSources: ['peer_message'] });
        }
        break;
      }
      case 'tool.call':
        calls.set(event.callId, {
          name: event.name,
          input: inputs.inputOf(event),
          locations: event.locations?.map((loc) => loc.path) ?? [],
        });
        break;
      case 'tool.completed': {
        if (event.denial !== undefined) break;
        const call = calls.get(event.callId);
        const toolName = call?.name ?? 'unknown';
        const filePaths = Array.from(
          new Set([
            ...(event.files?.map((f) => f.path) ?? []),
            ...(call?.locations ?? []),
            ...inputPathsOf(call?.input),
          ]),
        );
        const hasWriteFile = event.files?.some((f) => f.access === 'write') ?? false;
        const classified = classifyCandidateCall(
          filePaths.length > 0
            ? { kind: 'path', tool: toolName, paths: filePaths, access: hasWriteFile ? 'write' : 'read' }
            : event.command !== undefined
              ? { kind: 'command', tool: toolName, command: event.command }
              : { kind: 'none', tool: toolName },
          call?.input,
          {
            cwd,
            roots,
            home,
            secretPaths,
            exemptSecretPaths,
            protectedPaths,
          },
        );
        const outsideReadHit =
          (classified.access === 'read' && filePaths.some((entry) => !withinAnyRoot(cwd, roots, entry))) ||
          foldSources.includes('outside_project_read');
        if (outsideReadHit) extraTaints.add('outside_project_read');
        if (classified.isMcp) extraTaints.add('mcp');
        if (classified.isNetworkTaint || event.effect?.operation === 'network') extraTaints.add('network_command');

        const mergedSources = Array.from(new Set([...foldSources, ...extraTaints]));
        if (state.causeSeq === undefined && beforeCount === 0 && mergedSources.length > 0) {
          state.causeSeq = event.seq;
        }
        trace.push({
          seq: event.seq,
          kind: 'tool_completed',
          tool: toolName,
          ...(event.command === undefined ? {} : { command: event.command }),
          ...(filePaths.length === 0 ? {} : { paths: filePaths }),
          ...(classified.isSecretRead ? { secretRead: true } : {}),
          ...(outsideReadHit ? { outsideProjectRead: true } : {}),
          ...(classified.isOutsideProjectWrite ? { outsideProjectWrite: true } : {}),
          ...(classified.isProtectedWrite ? { protectedWrite: true } : {}),
          ...(classified.isNetwork || event.effect?.operation === 'network' ? { network: true } : {}),
          ...(classified.isExternalSink ? { externalSink: true } : {}),
          ...(classified.isMcp ? { mcp: true } : {}),
          ...(mergedSources.length === 0 ? {} : { taintSources: mergedSources }),
        });
        break;
      }
      case 'context.memories_loaded': {
        const hasTaintedMemory = event.memories.some((m) => readMemoryTrustCached(store, trustCache, m.id) !== 'trusted');
        if (hasTaintedMemory) {
          extraTaints.add('tainted_memory');
          if (state.causeSeq === undefined) state.causeSeq = event.seq;
          trace.push({ seq: event.seq, kind: 'taint_observed', taintSources: ['tainted_memory'] });
        }
        break;
      }
      case 'skill.activated':
        trace.push({ seq: event.seq, kind: 'skill_activated', skillName: event.name });
        break;
      default:
        break;
    }
    if (state.causeSeq === undefined && (foldSources.length > 0 || extraTaints.size > 0)) {
      state.causeSeq = event.seq;
    }
  }
};

/** Reconstruct the live VIGIL trace and taint state for an in-progress run without raw SQL. */
export const buildLiveTraceAndTaint = ({
  store,
  runId,
  cwd,
  roots,
  home,
  trusted,
  platform,
  cacheKey,
}: {
  readonly store: Pick<RuntimeStore, 'memories'> & Partial<Pick<RuntimeStore, 'readRunEventsOfTypes'>>;
  readonly runId: string;
  readonly cwd: string;
  readonly roots: readonly string[];
  readonly home: string;
  readonly trusted: boolean;
  readonly platform: NodeJS.Platform;
  readonly cacheKey?: object;
}): LiveTraceState => {
  const canCache =
    cacheKey !== undefined &&
    typeof store.memories?.watermark === 'function' &&
    typeof store.readRunEventsOfTypes === 'function';

  let state: IncrementalLiveTraceState;
  if (canCache) {
    const signature = `${runId}\0${cwd}\0${String(trusted)}\0${home}\0${platform}\0${roots.join('\0')}\0${String(store.memories.watermark())}`;
    const existing = liveTraceCache.get(cacheKey);
    if (existing !== undefined && existing.signature === signature) {
      const delta = store.readRunEventsOfTypes!(runId, LIVE_TRACE_EVENT_TYPES, existing.lastSeq);
      if (delta.length > 0) foldEventsIntoState(existing, delta, store, cwd, roots);
      state = existing;
    } else {
      state = createIncrementalState({ signature, store, cwd, roots, home, trusted, platform });
      const events = store.readRunEventsOfTypes!(runId, LIVE_TRACE_EVENT_TYPES);
      foldEventsIntoState(state, events, store, cwd, roots);
      liveTraceCache.set(cacheKey, state);
    }
  } else {
    state = createIncrementalState({ signature: '', store, cwd, roots, home, trusted, platform });
    const events: readonly RunEvent[] = store.readRunEventsOfTypes?.(runId, LIVE_TRACE_EVENT_TYPES) ?? [];
    foldEventsIntoState(state, events, store, cwd, roots);
  }

  return {
    trace: [...state.trace],
    taintSources: Array.from(new Set([...state.fold.finish().sources, ...state.extraTaints])),
    ...(state.causeSeq === undefined ? {} : { causeSeq: state.causeSeq }),
  };
};

export const collectActiveSkillPolicies = ({
  activatedSkillNames,
  skills,
  settingsSkillPolicies,
}: {
  readonly activatedSkillNames: readonly string[];
  readonly skills: Pick<SkillSet, 'skills'>;
  readonly settingsSkillPolicies: Readonly<Record<string, SkillPolicySpec>>;
}): ActiveSkillPolicy[] => {
  const byName = new Map(skills.skills.map((skill) => [skill.name, skill]));
  const active: ActiveSkillPolicy[] = [];
  for (const name of activatedSkillNames) {
    const merged = mergeSkillPolicySpec(byName.get(name)?.policy, settingsSkillPolicies[name]);
    if (merged !== undefined) active.push({ name, policy: merged });
  }
  return active;
};

/** Build the pre-execution runtimeGuard callback combining VIGIL and SkillGuard IRM. */
export const createRuntimeGuard = ({
  security,
  activePolicies,
  tracePolicies,
  liveState,
  cwd,
  roots,
  home,
  permissionMode,
}: {
  readonly security: ResolvedSecuritySettings;
  readonly activePolicies: readonly ActiveSkillPolicy[];
  readonly tracePolicies: readonly VigilTraceCondition[];
  readonly liveState: LiveTraceState;
  readonly cwd: string;
  readonly roots: readonly string[];
  readonly home: string;
  readonly permissionMode: PermissionMode;
}) => {
  const secretPaths = [path.join(home, '.momonga')];
  const exemptSecretPaths = [path.join(home, '.momonga', 'skills')];
  const protectedPaths = roots.flatMap((root) => [path.join(root, '.git'), path.join(root, '.momonga')]);

  return async ({
    subject,
    input,
    cwd: callCwd,
  }: {
    callId: string;
    tool: AnyTool;
    subject: PermissionSubject;
    input: unknown;
    cwd: string;
    decision: Decision;
  }): Promise<RuntimeGuardVerdict> => {
    const candidate = classifyCandidateCall(subject, input, {
      cwd: callCwd || cwd,
      roots,
      home,
      secretPaths,
      exemptSecretPaths,
      protectedPaths,
    });

    if (security.vigil) {
      const vigilVerdict = evaluateVigil({
        activePolicies,
        tracePolicies,
        trace: liveState.trace,
        candidate,
      });
      if (vigilVerdict.kind === 'deny') {
        return {
          kind: 'deny',
          source: 'rule',
          reason: vigilVerdict.reason,
          notice: {
            level: 'warning',
            code: VIGIL_VIOLATION_CODE,
            message: vigilVerdict.reason,
          },
        };
      }
    }

    if (security.skillGuard !== 'off') {
      const guardVerdict = evaluateSkillGuard({
        mode: security.skillGuard,
        taintSources: liveState.taintSources,
        ...(liveState.causeSeq === undefined ? {} : { causeSeq: liveState.causeSeq }),
        permissionMode,
        candidate,
      });
      if (guardVerdict.kind === 'deny') {
        return {
          kind: 'deny',
          source: 'setting',
          reason: guardVerdict.reason,
          notice: {
            level: 'warning',
            code: SKILL_GUARD_CONFINED_CODE,
            message: guardVerdict.reason,
          },
        };
      }
      if (guardVerdict.kind === 'ask') {
        return {
          kind: 'ask',
          humanOnly: true,
          reason: guardVerdict.reason,
          notice: {
            level: 'warning',
            code: SKILL_GUARD_CONFINED_CODE,
            message: guardVerdict.reason,
          },
        };
      }
    }

    return { kind: 'allow' };
  };
};
