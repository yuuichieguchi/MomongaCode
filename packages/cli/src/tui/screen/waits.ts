import type { Measuring } from '@momonga/protocol';
import type { StoredA11y } from './a11y.ts';
import type { Loading, WaitingFacts, WaitingPhase } from './waiting-row.tsx';
import { blockingPrompt, shownRunPhase } from '../transcript.ts';
import type { TranscriptState } from './store.ts';

export type Phase = { kind: 'starting' } | { kind: 'trust'; path: string } | { kind: 'welcome' } | { kind: 'unconnected' } | { kind: 'ready' };

export type WaitState = {
  openedAt: number;
  phase: Phase;
  reconnectingSince: number | undefined;
  loading: Loading | undefined;
  commands: readonly WaitingPhase[];
  measuring: { since: number; state: Measuring } | undefined;
  a11y: StoredA11y;
  adopting: boolean;
};

export type WaitStore = {
  state(): WaitState;
  subscribe(listener: () => void): () => void;
  opened(): void;
  around(step: () => void): void;
  update(change: (before: WaitState) => WaitState): void;
};

export const createWaitStore = (
  initial: WaitState,
  spoken: (state: WaitState) => string | undefined,
  say: (text: string) => void,
  shouldSay: (before: WaitState, after: WaitState, text: string) => boolean = () => true,
): WaitStore => {
  let state = initial;
  let depth = 0;
  const listeners = new Set<() => void>();
  const around = (step: () => void): void => {
    if (depth > 0) {
      step();
      return;
    }
    const before = spoken(state);
    const shownBefore = state;
    depth += 1;
    try {
      step();
    } finally {
      depth -= 1;
      const after = spoken(state);
      if (after !== undefined && after !== before && shouldSay(shownBefore, state, after)) say(after);
      if (state !== shownBefore) for (const listener of [...listeners]) listener();
    }
  };
  return {
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    opened: () => {
      const now = spoken(state);
      if (now !== undefined) say(now);
    },
    around,
    update: (change) =>
      around(() => {
        state = change(state);
      }),
  };
};

export const waitFactsOf = (state: WaitState, run: Pick<TranscriptState, 'approval' | 'queuedApprovals' | 'elicitation' | 'phase'>, panelOwnsEscape: boolean): WaitingFacts => {
  const ready = state.phase.kind === 'ready';
  return {
    startingSince: state.phase.kind === 'starting' ? state.openedAt : undefined,
    prompting: blockingPrompt(run),
    reconnectingSince: ready ? state.reconnectingSince : undefined,
    run: ready ? shownRunPhase(run) : undefined,
    command: state.commands.at(-1),
    measuring: ready ? state.measuring : undefined,
    panelOwnsEscape,
    loading: ready ? state.loading : undefined,
  };
};
