import { systemRandom, uuidv7 } from '@momonga/foundation';
import type { Clock, GenerationRole, Random } from '@momonga/foundation';
import { RUN_PROVENANCE_EVENT_TYPES, createRunProvenanceFold } from '@momonga/memory';
import {
  DEFAULT_SESSION_INBOUND_POLICY,
  INBOX_FULL_CODE,
  PEER_MESSAGE_MAX_BYTES,
  PEER_MESSAGE_MAX_SENDS_PER_RUN,
  SESSION_INBOUND_POLICIES,
  TERMINAL_STATUSES,
  inboxFullMessage,
} from '@momonga/protocol';
import type {
  ActiveSessionView,
  InboxDelivery,
  PeerMessageDecision,
  PeerMessageState,
  PeerMessageView,
  PeerSenderMetadata,
  PermissionMode,
  ResolvePeerMessageResponse,
  SendSessionMessageResult,
  SessionInboundPolicy,
  SessionRelation,
  Stored,
} from '@momonga/protocol';
import type { ActiveSessionRecord, QueuedRunTerms, RuntimeStore, Session } from '@momonga/store';
import { conflict, invalidRequest, notFound, rateLimited, serviceUnavailable } from './errors.ts';
import type { RunNotifier } from './notifier.ts';

export const PERMISSION_MODE_RANK: Readonly<Record<PermissionMode, number>> = {
  plan: 0,
  manual: 1,
  acceptEdits: 2,
  auto: 3,
  bypassPermissions: 4,
};

export type SessionMessagingDeps = {
  store: RuntimeStore;
  notifier: RunNotifier;
  clock: Clock;
  platform: NodeJS.Platform;
  defaults: { runTimeoutMs: number; limits: Record<string, number> };
  defaultInbound: (signal: AbortSignal) => Promise<SessionInboundPolicy>;
  isTrusted: (cwd: string, signal: AbortSignal) => Promise<boolean>;
  isDraining: () => boolean;
  role: () => GenerationRole;
  random?: Random;
};

export type ListActiveSessionsOptions = {
  callerSessionId?: string;
  includeSelf?: boolean;
  signal: AbortSignal;
};

export type SendSessionMessageInput = {
  to: string;
  text: string;
  delivery?: InboxDelivery;
  fromSessionId?: string;
  fromRunId?: string;
  byPerson: boolean;
  signal: AbortSignal;
};

export type SessionMessagingService = {
  listActive(options: ListActiveSessionsOptions): Promise<ActiveSessionView[]>;
  send(input: SendSessionMessageInput): Promise<SendSessionMessageResult>;
  listMessages(sessionId: string, state?: PeerMessageState): PeerMessageView[];
  resolveMessage(sessionId: string, messageId: string, decision: PeerMessageDecision, signal: AbortSignal): Promise<ResolvePeerMessageResponse>;
};

const isKnownInboundPolicy = (value: string | null): value is SessionInboundPolicy =>
  value !== null && SESSION_INBOUND_POLICIES.some((policy) => policy === value);

const effectiveInboundOf = (session: Session, fallback: SessionInboundPolicy): SessionInboundPolicy =>
  isKnownInboundPolicy(session.inboundPolicy) ? session.inboundPolicy : fallback;

const permissionRankOf = (mode: Stored<PermissionMode>): number | undefined =>
  Object.hasOwn(PERMISSION_MODE_RANK, mode) ? PERMISSION_MODE_RANK[mode as PermissionMode] : undefined;

const parentSessionIdOf = (store: RuntimeStore, sessionId: string): string | null => {
  const [firstRun] = store.listRuns(sessionId);
  if (firstRun?.parentRunId === null || firstRun?.parentRunId === undefined) return null;
  return store.getRun(firstRun.parentRunId)?.sessionId ?? null;
};

const relationOf = (
  record: ActiveSessionRecord,
  callerSessionId: string | undefined,
  callerParentId: string | null,
): SessionRelation => {
  if (callerSessionId === undefined) return 'peer';
  if (record.parentSessionId === callerSessionId) return 'child';
  if (callerParentId !== null && record.session.id === callerParentId) return 'parent';
  if (record.parentSessionId !== null && callerParentId !== null && record.parentSessionId === callerParentId) return 'sibling';
  return 'peer';
};

const isTerminalRunStatus = (status: string): boolean => TERMINAL_STATUSES.some((terminal) => terminal === status);

export const createSessionMessagingService = ({
  store,
  notifier,
  clock,
  platform,
  defaults,
  defaultInbound,
  isTrusted,
  isDraining,
  role,
  random = systemRandom,
}: SessionMessagingDeps): SessionMessagingService => {
  const defaultTerms = (): QueuedRunTerms => ({
    timeoutMs: defaults.runTimeoutMs,
    limits: { ...defaults.limits },
    pins: {},
  });

  const requireServing = (): void => {
    if (isDraining() || role() !== 'serving') {
      throw serviceUnavailable('draining', 'the daemon is stopping and takes no new messages');
    }
  };

  const visibleActiveRecords = async (
    callerSessionId: string | undefined,
    signal: AbortSignal,
  ): Promise<{ records: ActiveSessionRecord[]; callerParentId: string | null }> => {
    signal.throwIfAborted();
    let callerRootId: string | undefined;
    let callerParentId: string | null = null;
    if (callerSessionId !== undefined) {
      if (store.getSession(callerSessionId) === undefined) {
        throw notFound(`session ${callerSessionId} does not exist`);
      }
      callerRootId = store.rootSessionId(callerSessionId);
      callerParentId = parentSessionIdOf(store, callerSessionId);
    }
    const allActive = store.listActiveSessionRecords(notifier.watchedSessionIds());
    const visible = allActive.filter((record) => {
      if (record.parentSessionId === null) return true;
      return callerRootId !== undefined && record.rootSessionId === callerRootId;
    });
    return { records: visible, callerParentId };
  };

  const toActiveView = (
    record: ActiveSessionRecord,
    defaultPolicy: SessionInboundPolicy,
    callerSessionId: string | undefined,
    callerParentId: string | null,
  ): ActiveSessionView => ({
    id: record.session.id,
    name: record.session.name,
    summary: record.summary,
    cwd: record.session.cwd,
    state: record.liveState,
    relation: relationOf(record, callerSessionId, callerParentId),
    inbound: effectiveInboundOf(record.session, defaultPolicy),
    permissionMode: record.session.permissionMode,
    createdAt: record.session.createdAt,
    updatedAt: record.updatedAt,
  });

  const listActive: SessionMessagingService['listActive'] = async ({ callerSessionId, includeSelf = false, signal }) => {
    const [{ records, callerParentId }, rawDefault] = await Promise.all([
      visibleActiveRecords(callerSessionId, signal),
      defaultInbound(signal),
    ]);
    const defaultPolicy = isKnownInboundPolicy(rawDefault) ? rawDefault : DEFAULT_SESSION_INBOUND_POLICY;
    return records
      .filter((record) => includeSelf || callerSessionId === undefined || record.session.id !== callerSessionId)
      .map((record) => toActiveView(record, defaultPolicy, callerSessionId, callerParentId))
      .toSorted((left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  };

  const resolveTarget = (visible: readonly ActiveSessionRecord[], to: string, fromSessionId: string | undefined): ActiveSessionRecord => {
    const byId = visible.find((record) => record.session.id === to);
    if (byId !== undefined) {
      if (fromSessionId !== undefined && byId.session.id === fromSessionId) {
        throw invalidRequest('a session cannot send a message to itself', 'to');
      }
      return byId;
    }
    const byName = visible.filter((record) => record.session.name === to && record.session.id !== fromSessionId);
    if (byName.length === 1 && byName[0] !== undefined) return byName[0];
    if (byName.length > 1) {
      throw invalidRequest(`more than one active session is named ${JSON.stringify(to)}; pass the session id`, 'to');
    }
    throw notFound(`no active visible session matches ${JSON.stringify(to)}`);
  };

  const computeRunTainted = (runId: string, cwd: string, trusted: boolean): boolean => {
    const fold = createRunProvenanceFold({ project: cwd, trusted, platform });
    for (const event of store.readRunEventsOfTypes(runId, [...RUN_PROVENANCE_EVENT_TYPES])) {
      fold.add(event);
    }
    return fold.finish().authority === 'tainted';
  };

  const autoHoldReasons = (
    senderSession: Session,
    receiverSession: Session,
    senderTrusted: boolean,
    receiverTrusted: boolean,
    senderTainted: boolean,
  ): string[] => {
    const reasons: string[] = [];
    if (senderSession.cwd !== receiverSession.cwd) {
      reasons.push(`sender folder ${senderSession.cwd} differs from receiving folder ${receiverSession.cwd}`);
    }
    if (!senderTrusted) reasons.push(`sender folder ${senderSession.cwd} is not trusted`);
    if (!receiverTrusted) reasons.push(`receiving folder ${receiverSession.cwd} is not trusted`);
    if (senderTainted) reasons.push('sender run is tainted');
    const senderRank = permissionRankOf(senderSession.permissionMode);
    const receiverRank = permissionRankOf(receiverSession.permissionMode);
    if (senderRank === undefined || receiverRank === undefined || receiverRank > senderRank) {
      reasons.push(`receiving permission mode ${receiverSession.permissionMode} exceeds sender mode ${senderSession.permissionMode}`);
    }
    return reasons;
  };

  const send: SessionMessagingService['send'] = async ({
    to,
    text,
    delivery = 'steer',
    fromSessionId,
    fromRunId,
    byPerson,
    signal,
  }) => {
    requireServing();
    if (text.trim() === '') throw invalidRequest('message text must not be empty', 'text');
    if (Buffer.byteLength(text, 'utf8') > PEER_MESSAGE_MAX_BYTES) {
      throw invalidRequest(`message text exceeds the ${PEER_MESSAGE_MAX_BYTES}-byte maximum`, 'text');
    }
    if (delivery !== 'steer' && delivery !== 'queue') {
      throw invalidRequest(`delivery must be steer or queue, got ${JSON.stringify(delivery)}`, 'delivery');
    }
    if (fromRunId !== undefined && store.peerMessages.countSentByRun(fromRunId) >= PEER_MESSAGE_MAX_SENDS_PER_RUN) {
      throw rateLimited('peer_message_rate_limit', `a single run may send at most ${PEER_MESSAGE_MAX_SENDS_PER_RUN} session messages`);
    }

    const { records: visible } = await visibleActiveRecords(fromSessionId, signal);
    const target = resolveTarget(visible, to, fromSessionId);
    const isChildTarget = target.parentSessionId !== null;
    if (isChildTarget) {
      if (delivery === 'queue') {
        throw invalidRequest('child sessions only accept steer delivery while running', 'delivery');
      }
      if (target.liveState === 'idle') {
        throw conflict('session_not_running', `child session ${target.session.id} is not running`);
      }
    }

    const rawDefault = await defaultInbound(signal);
    const defaultPolicy = isKnownInboundPolicy(rawDefault) ? rawDefault : DEFAULT_SESSION_INBOUND_POLICY;
    const effectivePolicy = effectiveInboundOf(target.session, defaultPolicy);

    let senderSession: Session | undefined;
    let senderTrusted = true;
    let senderTainted = false;
    let peerSender: PeerSenderMetadata | undefined;
    if (fromSessionId !== undefined) {
      senderSession = store.getSession(fromSessionId);
      if (senderSession === undefined) throw notFound(`session ${fromSessionId} does not exist`);
      senderTrusted = await isTrusted(senderSession.cwd, signal);
      senderTainted = fromRunId !== undefined ? computeRunTainted(fromRunId, senderSession.cwd, senderTrusted) : false;
      peerSender = {
        sessionId: senderSession.id,
        name: senderSession.name,
        cwd: senderSession.cwd,
        ...(fromRunId === undefined ? {} : { runId: fromRunId }),
        tainted: senderTainted,
        trusted: senderTrusted,
      };
    }

    const messageId = uuidv7(clock, random);
    if (effectivePolicy === 'refuse') {
      return {
        id: messageId,
        outcome: 'refused',
        toSessionId: target.session.id,
        toName: target.session.name,
        reason: 'receiving session refuses incoming messages',
      };
    }

    let holdReason: string | undefined;
    if (effectivePolicy === 'hold') {
      holdReason = 'receiving session holds incoming messages for approval';
    } else if (effectivePolicy === 'auto' && !byPerson && senderSession !== undefined) {
      const targetTrusted = await isTrusted(target.session.cwd, signal);
      const reasons = autoHoldReasons(senderSession, target.session, senderTrusted, targetTrusted, senderTainted);
      if (reasons.length > 0) holdReason = reasons.join('; ');
    }

    const now = clock.now();
    if (holdReason !== undefined) {
      const inserted = store.peerMessages.insert({
        id: messageId,
        fromSessionId: fromSessionId ?? null,
        fromName: peerSender?.name ?? null,
        fromCwd: peerSender?.cwd ?? target.session.cwd,
        fromRunId: fromRunId ?? null,
        toSessionId: target.session.id,
        delivery,
        text,
        state: 'held',
        tainted: peerSender?.tainted ?? false,
        trusted: peerSender?.trusted ?? true,
        reason: holdReason,
        createdAt: now,
        settledAt: null,
      });
      return {
        id: inserted.id,
        outcome: 'held',
        toSessionId: target.session.id,
        toName: target.session.name,
        reason: holdReason,
      };
    }

    const added = await store.inbox.add(target.session.id, {
      delivery,
      text,
      ...(peerSender === undefined ? {} : { peerSender }),
      run: defaultTerms(),
    });
    if (added.kind === 'not_found') throw notFound(`session ${target.session.id} does not exist`);
    if (added.kind === 'full') throw conflict(INBOX_FULL_CODE, inboxFullMessage());

    store.peerMessages.insert({
      id: messageId,
      fromSessionId: fromSessionId ?? null,
      fromName: peerSender?.name ?? null,
      fromCwd: peerSender?.cwd ?? target.session.cwd,
      fromRunId: fromRunId ?? null,
      toSessionId: target.session.id,
      delivery,
      text,
      state: 'delivered',
      tainted: peerSender?.tainted ?? false,
      trusted: peerSender?.trusted ?? true,
      reason: null,
      createdAt: now,
      settledAt: now,
    });

    const outcome = delivery === 'queue' && target.liveState !== 'idle' ? 'queued' : 'delivered';
    return {
      id: messageId,
      outcome,
      toSessionId: target.session.id,
      toName: target.session.name,
    };
  };

  const listMessages: SessionMessagingService['listMessages'] = (sessionId, state) => {
    if (store.getSession(sessionId) === undefined) throw notFound(`session ${sessionId} does not exist`);
    return store.peerMessages.listForSession(sessionId, state === undefined ? undefined : { state });
  };

  const resolveMessage: SessionMessagingService['resolveMessage'] = async (sessionId, messageId, decision, signal) => {
    signal.throwIfAborted();
    if (store.getSession(sessionId) === undefined) throw notFound(`session ${sessionId} does not exist`);
    const existing = store.peerMessages.get(messageId);
    if (existing === undefined || existing.toSessionId !== sessionId) {
      throw notFound(`peer message ${messageId} does not exist in session ${sessionId}`);
    }
    if (decision === 'accept') {
      requireServing();
      if (store.rootSessionId(sessionId) !== sessionId) {
        const hasOpenRun = store.listRuns(sessionId).some((run) => !isTerminalRunStatus(run.status));
        if (!hasOpenRun) throw conflict('session_not_running', `child session ${sessionId} is not running`);
      }
    }
    const result = await store.resolvePeerMessage(messageId, decision, decision === 'accept' ? defaultTerms() : undefined);
    switch (result.kind) {
      case 'not_found':
        throw notFound(`peer message ${messageId} does not exist`);
      case 'not_held':
        throw conflict('peer_message_not_held', `peer message ${messageId} was already ${result.message.state}`);
      case 'inbox_full':
        throw conflict(INBOX_FULL_CODE, inboxFullMessage());
      case 'resolved':
        return { message: result.message };
    }
  };

  return { listActive, send, listMessages, resolveMessage };
};
