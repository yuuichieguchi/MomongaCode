import { TerminalHostClosedError, isTerminalDimension } from '@momonga/terminal';
import type { AttachmentMessage, AttachmentOwner, TerminalAttachment } from '@momonga/terminal';
import type { TerminalPaneAttachRequest, TerminalPaneLocation, TerminalPaneOpened, TerminalPanePort } from '../src/tui/backend.ts';

export type FakeTerminalSent = { op: 'input'; bytes: Uint8Array } | { op: 'resize'; cols: number; rows: number } | { op: 'take'; cols: number; rows: number };

export type FakeTerminalAttachment = {
  readonly location: TerminalPaneLocation;
  readonly request: TerminalPaneAttachRequest;
  readonly signal: AbortSignal;
  readonly sent: FakeTerminalSent[];
  unsent: number;
  push(message: AttachmentMessage, bytes?: Uint8Array | string): void;
  closeConnection(): void;
  disposed(): boolean;
};

export type FakeLookupAnswer = { kind: 'live'; location: TerminalPaneLocation } | { kind: 'none' } | { kind: 'fail'; error: Error };

export type FakeOpenAnswer = { kind: 'opened'; opened: TerminalPaneOpened } | { kind: 'fail'; error: Error };

export type FakeTerminalPane = TerminalPanePort & {
  readonly lookups: string[];
  readonly opens: { sessionId: string; size: { cols: number; rows: number } }[];
  readonly closes: string[];
  readonly attachments: FakeTerminalAttachment[];
  answerLookup(sessionId: string, answer: FakeLookupAnswer): void;
  answerOpen(answer: FakeOpenAnswer): void;
  failAttach(error: Error | undefined): void;
  attachment(index: number): Promise<FakeTerminalAttachment>;
};

export const terminalLocation = (terminalId: string): TerminalPaneLocation => ({ terminalId, socket: `/run/terminal-host-${terminalId}.sock`, version: '1.2.3' });

const bytesOf = (given: Uint8Array | string | undefined): Uint8Array | undefined => (typeof given === 'string' ? new TextEncoder().encode(given) : given);

export const fakeTerminalPane = (later: () => Promise<void>): FakeTerminalPane => {
  const lookups: string[] = [];
  const opens: FakeTerminalPane['opens'] = [];
  const closes: string[] = [];
  const attachments: FakeTerminalAttachment[] = [];
  const lookupAnswers = new Map<string, FakeLookupAnswer>();
  const waiting: { index: number; resolve(attachment: FakeTerminalAttachment): void }[] = [];
  let openAnswer: FakeOpenAnswer = { kind: 'fail', error: new Error('the fake terminal pane was given no open answer') };
  let attachFailure: Error | undefined;

  const recordAttachment = (attachment: FakeTerminalAttachment): void => {
    attachments.push(attachment);
    for (const each of waiting.filter((one) => one.index === attachments.length - 1)) {
      waiting.splice(waiting.indexOf(each), 1);
      each.resolve(attachment);
    }
  };

  return {
    lookups,
    opens,
    closes,
    attachments,
    answerLookup: (sessionId, answer) => void lookupAnswers.set(sessionId, answer),
    answerOpen: (answer) => {
      openAnswer = answer;
    },
    failAttach: (error) => {
      attachFailure = error;
    },
    attachment: (index) => {
      const known = attachments[index];
      if (known !== undefined) return Promise.resolve(known);
      const promised = Promise.withResolvers<FakeTerminalAttachment>();
      waiting.push({ index, resolve: promised.resolve });
      return promised.promise;
    },
    lookup: async (sessionId, signal) => {
      lookups.push(sessionId);
      await later();
      signal.throwIfAborted();
      const answer = lookupAnswers.get(sessionId) ?? { kind: 'none' };
      if (answer.kind === 'fail') throw answer.error;
      return answer.kind === 'live' ? answer.location : undefined;
    },
    open: async (sessionId, size, signal) => {
      opens.push({ sessionId, size });
      await later();
      signal.throwIfAborted();
      if (openAnswer.kind === 'fail') throw openAnswer.error;
      return openAnswer.opened;
    },
    close: async (sessionId, signal) => {
      closes.push(sessionId);
      await later();
      signal.throwIfAborted();
      return true;
    },
    live: async (signal) => {
      await later();
      signal.throwIfAborted();
      return new Set([...lookupAnswers].flatMap(([sessionId, answer]) => (answer.kind === 'live' ? [sessionId] : [])));
    },
    attach: async (location, request, owner: AttachmentOwner, signal): Promise<TerminalAttachment> => {
      await later();
      signal.throwIfAborted();
      if (attachFailure !== undefined) throw attachFailure;
      if (!isTerminalDimension(request.cols) || !isTerminalDimension(request.rows)) throw new Error(`the fake host refuses the size ${request.cols}x${request.rows}`);
      let gone = false;
      const shut = (): void => {
        if (gone) return;
        gone = true;
        owner.onClose(new TerminalHostClosedError('the connection to the terminal host closed'));
      };
      const sent: FakeTerminalSent[] = [];
      const fake: FakeTerminalAttachment = {
        location,
        request,
        signal,
        sent,
        unsent: 0,
        push: (message, bytes) => {
          if (gone) throw new Error('the fake attachment is closed');
          owner.onMessage(message, bytesOf(bytes));
        },
        closeConnection: shut,
        disposed: () => gone,
      };
      signal.addEventListener('abort', shut, { once: true });
      recordAttachment(fake);
      return {
        input: (bytes) => void sent.push({ op: 'input', bytes }),
        resize: (cols, rows) => void sent.push({ op: 'resize', cols, rows }),
        take: (cols, rows) => void sent.push({ op: 'take', cols, rows }),
        unsentBytes: () => fake.unsent,
      };
    },
  };
};
