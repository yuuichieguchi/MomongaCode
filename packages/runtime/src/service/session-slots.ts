export type SessionSlots = {
  inFlight(): number;
  ended(): Promise<void>;
  abortAll(reason: string): Promise<void>;
};

export type SessionSlotRegistry = SessionSlots & {
  start(sessionId: string): AbortSignal | undefined;
  finish(sessionId: string): void;
  stop(sessionId: string): boolean;
};

type RunningSlot = { stop: AbortController; ended: Promise<void>; finished: () => void };

export const createSessionSlots = (): SessionSlotRegistry => {
  const running = new Map<string, RunningSlot>();
  const ended = async (): Promise<void> => {
    await Promise.all([...running.values()].map((slot) => slot.ended));
  };
  return {
    inFlight: () => running.size,
    ended,
    abortAll: (reason) => {
      for (const slot of running.values()) slot.stop.abort(reason);
      return ended();
    },
    start: (sessionId) => {
      if (running.has(sessionId)) return undefined;
      const stop = new AbortController();
      let finished: () => void = () => undefined;
      const ended = new Promise<void>((resolve) => {
        finished = resolve;
      });
      running.set(sessionId, { stop, ended, finished });
      return stop.signal;
    },
    finish: (sessionId) => {
      running.get(sessionId)?.finished();
      running.delete(sessionId);
    },
    stop: (sessionId) => {
      const slot = running.get(sessionId);
      slot?.stop.abort();
      return slot !== undefined;
    },
  };
};
