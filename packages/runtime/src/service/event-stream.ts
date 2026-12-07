import { encodeSse, isTransientErrno } from '@momonga/foundation';
import { STREAM_FAILED_EVENT, toPublicRunEvent } from '@momonga/protocol';
import type { OpaqueEvent, RunEvent, SessionEvent, StreamFailedFrame } from '@momonga/protocol';
import type { Unsubscribe } from './notifier.ts';
import type { ServiceTimers } from './timers.ts';

export const MAX_PAGE_EVENTS = 200;
export const COALESCE_READ_EVENTS = 2000;
export const MAX_PAGE_BYTES = 1024 * 1024;

const STREAM_FAILED_CODE = 'stream_failed';

const encoder = new TextEncoder();
export const STREAM_HEADERS = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' };

const KEEP_ALIVE_FRAME = encoder.encode(': keep-alive\n\n');

type StoredEvent = RunEvent | SessionEvent | OpaqueEvent;

export type EventSource = {
  read(cursor: number, limit: number): { events: readonly StoredEvent[]; endsAt: number | undefined };
  cursorOf(event: StoredEvent): number;
};

export type StreamNotice = { signal: AbortSignal; frame: Uint8Array };

export type EventCoalesceMode = 'deltas';

export type CoalescedEvent = {
  readonly event: StoredEvent;
  readonly cursor: number;
};

type DeltaEvent = Extract<RunEvent, { type: 'agent.message.delta' | 'agent.thought.delta' }>;

const isDeltaEvent = (event: StoredEvent): event is DeltaEvent =>
  !('opaque' in event) && (event.type === 'agent.message.delta' || event.type === 'agent.thought.delta');

const canCoalesceDelta = (first: DeltaEvent, next: DeltaEvent, combinedBytes: number, nextBytes: number, maxText: number): boolean =>
  first.type === next.type &&
  first.runId === next.runId &&
  first.itemId === next.itemId &&
  first.step === next.step &&
  first.attempt === next.attempt &&
  combinedBytes + nextBytes <= maxText;

/** Coalesce adjacent matching text/thought delta events while preserving the first event's timestamp/seq and the last event's stream cursor. */
export const coalesceDeltaEvents = (
  events: readonly StoredEvent[],
  cursorOf: (event: StoredEvent) => number,
  maxText: number = Math.floor(MAX_PAGE_BYTES / 4),
): CoalescedEvent[] => {
  const groups: CoalescedEvent[] = [];
  let index = 0;
  while (index < events.length) {
    const first = events[index]!;
    if (!isDeltaEvent(first)) {
      groups.push({ event: first, cursor: cursorOf(first) });
      index += 1;
      continue;
    }
    const texts = [first.text];
    let combinedBytes = Buffer.byteLength(first.text, 'utf8');
    let last: StoredEvent = first;
    let nextIndex = index + 1;
    while (nextIndex < events.length) {
      const next = events[nextIndex]!;
      if (!isDeltaEvent(next)) break;
      const nextBytes = Buffer.byteLength(next.text, 'utf8');
      if (!canCoalesceDelta(first, next, combinedBytes, nextBytes, maxText)) break;
      texts.push(next.text);
      combinedBytes += nextBytes;
      last = next;
      nextIndex += 1;
    }
    const coalesced: StoredEvent = texts.length === 1 ? first : { ...first, text: texts.join('') };
    groups.push({ event: coalesced, cursor: cursorOf(last) });
    index = nextIndex;
  }
  return groups;
};

export type EventStreamOptions = {
  source: EventSource;
  cursor: number;
  watch: (wake: () => void) => Unsubscribe;
  timers: ServiceTimers;
  keepAliveMs: number;
  signals: readonly AbortSignal[];
  holderSignals?: readonly AbortSignal[];
  finalFrame?: () => Uint8Array | undefined;
  stopping: StreamNotice;
  onError: (error: unknown) => void;
  opening?: Uint8Array;
  onHolderEnded?: () => void;
  onClosed?: (ending: StreamEnding) => void;
  coalesce?: EventCoalesceMode;
};

export type StreamEnding = { holderEnded: boolean };

type Outcome = 'wake' | 'keepalive' | 'closed';

type Page = { frames: Uint8Array | undefined; complete: boolean };

export const eventStreamResponse = (options: EventStreamOptions): Response => {
  const { source, timers, keepAliveMs } = options;
  let cursor = options.cursor;
  let finished = false;
  let cancelled = false;
  let aborted = false;
  let wakeRequested = false;
  let keepAliveDue = false;
  let keepAliveHandle: unknown;
  let keepAliveArmed = false;
  let settleWait: ((outcome: Outcome) => void) | undefined;
  let opening = options.opening;
  let holderEnded = false;
  const holderSignals = options.holderSignals ?? [];

  const endByHolder = (): void => {
    if (holderEnded) return;
    holderEnded = true;
    options.onHolderEnded?.();
  };

  const unsubscribe = options.watch(() => {
    wakeRequested = true;
    settleWait?.('wake');
  });

  let stoppingDue = options.stopping.signal.aborted;
  const onStopping = (): void => {
    stoppingDue = true;
    endByHolder();
    settleWait?.('wake');
  };
  if (stoppingDue) endByHolder();
  else options.stopping.signal.addEventListener('abort', onStopping, { once: true });

  const onAbort = (): void => {
    aborted = true;
    settleWait?.('closed');
  };

  const onHolderAbort = (): void => {
    aborted = true;
    endByHolder();
    settleWait?.('closed');
  };

  const disarmKeepAlive = (): void => {
    if (!keepAliveArmed) return;
    keepAliveArmed = false;
    timers.clearTimeout(keepAliveHandle);
  };

  const armKeepAlive = (): void => {
    if (keepAliveArmed) return;
    keepAliveArmed = true;
    keepAliveHandle = timers.setTimeout(() => {
      keepAliveArmed = false;
      keepAliveDue = true;
      settleWait?.('keepalive');
    }, keepAliveMs);
  };

  const finish = (): void => {
    if (finished) return;
    finished = true;
    disarmKeepAlive();
    unsubscribe();
    for (const signal of options.signals) signal.removeEventListener('abort', onAbort);
    for (const signal of holderSignals) signal.removeEventListener('abort', onHolderAbort);
    options.stopping.signal.removeEventListener('abort', onStopping);
    settleWait?.('closed');
    options.onClosed?.({ holderEnded });
  };

  for (const signal of options.signals) {
    if (signal.aborted) aborted = true;
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  for (const signal of holderSignals) {
    if (signal.aborted) {
      aborted = true;
      endByHolder();
    } else signal.addEventListener('abort', onHolderAbort, { once: true });
  }

  const nextPage = (): Page => {
    const readLimit = options.coalesce === 'deltas' ? COALESCE_READ_EVENTS : MAX_PAGE_EVENTS;
    const { events, endsAt } = source.read(cursor, readLimit);
    const items = options.coalesce === 'deltas' ? coalesceDeltaEvents(events, source.cursorOf) : events.map((event) => ({ event, cursor: source.cursorOf(event) }));
    const frames: Uint8Array[] = [];
    let bytes = 0;
    for (const item of items) {
      const frame = encoder.encode(encodeSse({ id: String(item.cursor), event: item.event.type, data: JSON.stringify(toPublicRunEvent(item.event)) }));
      if (frames.length > 0 && bytes + frame.byteLength > MAX_PAGE_BYTES) break;
      frames.push(frame);
      bytes += frame.byteLength;
      cursor = item.cursor;
    }
    const complete = endsAt !== undefined && cursor >= endsAt;
    if (frames.length === 0) return { frames: undefined, complete };
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const frame of frames) {
      joined.set(frame, offset);
      offset += frame.byteLength;
    }
    return { frames: joined, complete };
  };

  const waitForSignal = (): Promise<Outcome> =>
    new Promise<Outcome>((resolve) => {
      settleWait = (outcome) => {
        settleWait = undefined;
        resolve(outcome);
      };
    });

  const pullPage = async (controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
    if (opening !== undefined) {
      controller.enqueue(opening);
      opening = undefined;
      return;
    }
    for (;;) {
      if (cancelled) return;
      if (aborted) {
        finish();
        const frame = options.finalFrame?.();
        if (frame !== undefined) controller.enqueue(frame);
        controller.close();
        return;
      }
      if (stoppingDue) {
        stoppingDue = false;
        controller.enqueue(options.stopping.frame);
        return;
      }
      wakeRequested = false;
      const page = nextPage();
      if (page.frames !== undefined) {
        disarmKeepAlive();
        keepAliveDue = false;
        controller.enqueue(page.frames);
      }
      if (page.complete) {
        finish();
        controller.close();
        return;
      }
      if (page.frames !== undefined) return;
      if (wakeRequested) continue;
      if (keepAliveDue) {
        keepAliveDue = false;
        controller.enqueue(KEEP_ALIVE_FRAME);
        return;
      }
      armKeepAlive();
      await waitForSignal();
    }
  };

  const body = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      try {
        await pullPage(controller);
      } catch (error) {
        finish();
        options.onError(error);
        if (isTransientErrno(error)) {
          controller.error(error);
          return;
        }
        const failed: StreamFailedFrame = { code: STREAM_FAILED_CODE, message: `the stream of events could not go on: ${error instanceof Error ? error.message : String(error)}` };
        controller.enqueue(encoder.encode(encodeSse({ event: STREAM_FAILED_EVENT, data: JSON.stringify(failed) })));
        controller.close();
      }
    },
    cancel: () => {
      cancelled = true;
      finish();
    },
  });

  return new Response(body, { status: 200, headers: STREAM_HEADERS });
};
