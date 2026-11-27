import type { ActiveSessionView, InboxDelivery, SendSessionMessageResult } from '@momonga/protocol';

export type SessionMessagingToolSendInput = {
  to: string;
  text: string;
  delivery?: InboxDelivery;
};

export type SessionMessagingToolPort = {
  listActive(signal: AbortSignal): Promise<ActiveSessionView[]>;
  send(input: SessionMessagingToolSendInput, signal: AbortSignal): Promise<SendSessionMessageResult>;
};

export type SessionMessagingSelf = {
  id: string;
  name: string | null;
};

export type SessionMessagingToolsOptions = {
  port: SessionMessagingToolPort;
  self?: SessionMessagingSelf;
};
