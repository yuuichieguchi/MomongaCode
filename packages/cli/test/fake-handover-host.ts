import type { HandoverHost } from '../src/handover/host.ts';

export type FakeHandoverHost = HandoverHost & { readonly relaunchedResuming: readonly string[]; readonly removed: readonly string[] };

export const fakeHandoverHost = (given: Partial<HandoverHost> = {}): FakeHandoverHost => {
  const relaunchedResuming: string[] = [];
  const removed: string[] = [];
  return {
    args: [],
    started: undefined,
    mover: { attach: () => () => undefined, learned: async () => undefined, check: async () => undefined, refuse: () => undefined, standing: () => 'cannot-move' },
    removeRecord: (file) => void removed.push(file),
    relaunchResuming: async (sessionId) => {
      relaunchedResuming.push(sessionId);
      return 'relayed';
    },
    relaunchedResuming,
    removed,
    ...given,
  };
};
