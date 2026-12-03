import { MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';
import type { RuntimeStore } from '@momonga/store';
import type { ClaimContext } from './worker/claim-context.ts';

export type ModelUse = (model: string, signal: AbortSignal) => Promise<void>;

export type ModelNotices = (signal: AbortSignal) => Promise<ReadonlyMap<string, string>>;

export type ModelWarningSource = { store: Pick<RuntimeStore, 'warnings' | 'rootSessionId'>; notices: ModelNotices };

export type LiveRun = Pick<ClaimContext, 'claim' | 'journal' | 'control' | 'run'>;

export const liveRunModelUse =
  ({ store, notices }: ModelWarningSource, live: LiveRun): ModelUse =>
  async (model, signal) => {
    const text = (await notices(signal)).get(model);
    if (text === undefined) return;
    const shown = store.warnings.show({
      stateSession: store.rootSessionId(live.run.sessionId),
      target: { kind: 'run', claim: live.claim },
      code: MODEL_REASONING_UNDECLARED_CODE,
      candidates: [text],
    });
    if (shown.kind === 'lease_lost') live.control.lost();
    live.journal.sync();
  };

export const claimModelUse = (ctx: ClaimContext): ModelUse => liveRunModelUse({ store: ctx.options.store, notices: (signal) => ctx.options.settings.modelReasoningNotices(signal) }, ctx);

export const openSessionsModelUse =
  ({ store, notices }: ModelWarningSource, sessionIds: () => readonly string[], openSessionIds: () => readonly string[]): ModelUse =>
  async (model, signal) => {
    const text = (await notices(signal)).get(model);
    if (text === undefined) return;
    const open = new Set(openSessionIds());
    for (const sessionId of new Set(sessionIds())) {
      if (store.rootSessionId(sessionId) !== sessionId || !open.has(sessionId)) continue;
      store.warnings.show({ stateSession: sessionId, target: { kind: 'session', sessionId }, code: MODEL_REASONING_UNDECLARED_CODE, candidates: [text] });
    }
  };
