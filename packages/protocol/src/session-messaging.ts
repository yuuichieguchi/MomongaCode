import type { InboxDelivery, PermissionMode } from './run-types.ts';
import type { Stored } from './stored-value.ts';

export const SESSION_INBOUND_POLICIES = ['auto', 'accept', 'hold', 'refuse'] as const;

export type SessionInboundPolicy = (typeof SESSION_INBOUND_POLICIES)[number];

export const DEFAULT_SESSION_INBOUND_POLICY: SessionInboundPolicy = 'auto';

export const SESSION_LIVE_STATES = ['idle', 'running', 'waiting_human'] as const;

export type SessionLiveState = (typeof SESSION_LIVE_STATES)[number];

export const SESSION_RELATIONS = ['peer', 'child', 'parent', 'sibling'] as const;

export type SessionRelation = (typeof SESSION_RELATIONS)[number];

export const PEER_MESSAGE_STATES = ['held', 'delivered', 'rejected', 'expired'] as const;

export type PeerMessageState = (typeof PEER_MESSAGE_STATES)[number];

export const PEER_MESSAGE_DECISIONS = ['accept', 'reject'] as const;

export type PeerMessageDecision = (typeof PEER_MESSAGE_DECISIONS)[number];

export const SEND_MESSAGE_OUTCOMES = ['delivered', 'queued', 'held', 'refused'] as const;

export type SendSessionMessageOutcome = (typeof SEND_MESSAGE_OUTCOMES)[number];

export const PEER_MESSAGE_MAX_BYTES = 32 * 1024;

export const PEER_MESSAGE_MAX_SENDS_PER_RUN = 20;

export const PEER_MESSAGE_PREVIEW_CHARS = 160;

export const SESSION_NAME_MAX_CHARS = 80;

export type PeerSenderMetadata = {
  sessionId: string;
  name: string | null;
  cwd: string;
  runId?: string;
  tainted: boolean;
  trusted: boolean;
};

export type ActiveSessionView = {
  id: string;
  name: string | null;
  summary: string;
  cwd: string;
  state: SessionLiveState;
  relation: SessionRelation;
  inbound: SessionInboundPolicy;
  permissionMode: Stored<PermissionMode>;
  createdAt: number;
  updatedAt: number;
};

export type PeerMessageView = {
  id: string;
  fromSessionId: string | null;
  fromName: string | null;
  fromCwd: string;
  fromRunId: string | null;
  toSessionId: string;
  delivery: Stored<InboxDelivery>;
  text: string;
  state: Stored<PeerMessageState>;
  tainted: boolean;
  trusted: boolean;
  reason: string | null;
  createdAt: number;
  settledAt: number | null;
};

export type ActiveSessionsResponse = { sessions: ActiveSessionView[] };

export type SendSessionMessageRequest = {
  to: string;
  text: string;
  delivery?: InboxDelivery;
  fromSessionId?: string;
};

export type SendSessionMessageResult = {
  id: string;
  outcome: SendSessionMessageOutcome;
  toSessionId: string;
  toName: string | null;
  reason?: string;
};

export type PeerMessagesResponse = { messages: PeerMessageView[] };

export type ResolvePeerMessageRequest = { decision: PeerMessageDecision };

export type ResolvePeerMessageResponse = { message: PeerMessageView };
