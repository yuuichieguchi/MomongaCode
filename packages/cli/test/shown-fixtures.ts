import path from 'node:path';
import { withTempDir } from '@momonga/testkit';
import type { TestContext } from 'vitest';
import type { RunEventFrame } from '../src/client/runtime-client.ts';
import type { RunView } from '../src/client/views.ts';
import { watchRun } from '../src/run/headless.ts';
import type { WatchOptions } from '../src/run/headless.ts';
import { createMapperState, mapRunEvent } from '../src/acp/events.ts';
import type { ClientFeatures } from '../src/acp/events.ts';
import { eventFrame, watchedRun } from './headless-fakes.ts';
import { runView } from './fake-backend.ts';
import type { Watched } from './headless-fakes.ts';
import { frameOf } from './acp-harness.ts';
import type { EventPayload } from './acp-harness.ts';
import type { PermissionOption, PublicRunEvent } from '@momonga/protocol';
import { foldEvent, foldReplayedEvent } from '../src/tui/transcript.ts';
import { createTranscriptStore } from '../src/tui/screen/store.ts';
import type { TranscriptStore } from '../src/tui/screen/store.ts';
import { eventOf, fold } from './tui/screen-fakes.ts';

export const HOOK_RESOLVER_NAME = 'a PermissionRequest hook';

export const OPTIONS: PermissionOption[] = [
  { optionId: 'o1', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'o2', name: 'Reject once', kind: 'reject_once' },
];

export const integrationHooksFile = (home: string, name: string): string => path.join(home, '.momonga', 'hooks', `${name}.json`);
export const integrationMcpFile = (home: string, name: string): string => path.join(home, '.momonga', 'mcp', `${name}.json`);

export const readOnlyHookText = (file: string): string => `This hook comes from ${file}. To change or remove it, edit or delete that file.`;
export const readOnlyServerText = (name: string, file: string): string => `${name} comes from ${file}. To change or remove it, edit or delete that file.`;
export const helperLoginText = (name: string): string => `${name} authenticates with its headersHelper; there is nothing to sign in to.`;

export const callFrame = (seq: number, runId = 'run-1'): RunEventFrame => eventFrame(seq, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash npm test', rawInput: {} }, runId);

export const askedFrame = (seq: number, announced: { hooksMayAnswer?: boolean } = {}, runId = 'run-1'): RunEventFrame =>
  eventFrame(seq, { type: 'tool.permission.requested', approvalId: 'ap-1', callId: 'c1', subjectDigest: 'd', reason: 'shell commands require approval', options: OPTIONS, shown: { title: 'approval', input: {} }, ...announced }, runId);

export const waitsFrame = (seq: number, runId = 'run-1'): RunEventFrame => eventFrame(seq, { type: 'run.status', from: 'RUNNING', to: 'WAITING_HUMAN' }, runId);
export const goesOnFrame = (seq: number, runId = 'run-1'): RunEventFrame => eventFrame(seq, { type: 'run.status', from: 'WAITING_HUMAN', to: 'QUEUED' }, runId);
export const completedFrame = (seq: number, runId = 'run-1'): RunEventFrame => eventFrame(seq, { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }, runId);
export const resolvedFrame = (seq: number, resolvedBy: string | undefined, optionId = 'o1', runId = 'run-1'): RunEventFrame =>
  eventFrame(seq, { type: 'tool.permission.resolved', approvalId: 'ap-1', optionId, ...(resolvedBy === undefined ? {} : { resolvedBy }) }, runId);
export const hooksEndedFrame = (seq: number, runId = 'run-1'): RunEventFrame => eventFrame(seq, { type: 'tool.permission.hooks_ended', approvalId: 'ap-1' }, runId);

export const printWatch = (run: Watched, extra: Partial<WatchOptions> = {}): Promise<number> =>
  watchRun(run.ports, run.paths, { client: run.client, runId: 'run-1', format: 'text', verbose: false, interrupt: new AbortController().signal, onInterrupt: 'cancel', ...extra });

export const printed = (context: TestContext, frames: readonly RunEventFrame[], ended: RunView, staysOpen: boolean): Watched => watchedRun(withTempDir(context, { asHome: true }), frames, ended, { staysOpen });

export type GateReached = { leaving: boolean };

export type GatedStream = { run: Watched; reachedGate: Promise<GateReached>; open: () => void };

export const gatedPrint = (context: TestContext, before: readonly RunEventFrame[], after: readonly RunEventFrame[], ended: RunView): GatedStream => {
  const run = watchedRun(withTempDir(context, { asHome: true }), [], ended, { staysOpen: false });
  const reached = Promise.withResolvers<GateReached>();
  const gate = Promise.withResolvers<void>();
  Object.assign(run.client, {
    streamEvents: async function* (_runId: string, stream: { signal?: AbortSignal } = {}) {
      for (const each of before) yield each;
      reached.resolve({ leaving: stream.signal?.aborted === true });
      await new Promise<void>((resolve, reject) => {
        const abort = (): void => reject(stream.signal?.reason as Error);
        if (stream.signal?.aborted === true) abort();
        else stream.signal?.addEventListener('abort', abort, { once: true });
        void gate.promise.then(resolve);
      });
      for (const each of after) yield each;
      stream.signal?.throwIfAborted();
      const aborted = Promise.withResolvers<never>();
      stream.signal?.addEventListener('abort', () => aborted.reject(stream.signal?.reason), { once: true });
      if (stream.signal?.aborted === true) aborted.reject(stream.signal.reason);
      await aborted.promise;
    },
  });
  return { run, reachedGate: reached.promise, open: () => gate.resolve() };
};

export type HookRecord = { hookEvent: string; command: string; outcome: string; exitCode?: number; mode?: 'awaited' | 'async' | 'rewake'; message?: string; systemMessage?: string };

export const hookCompleted = (record: HookRecord): Record<string, unknown> => ({ type: 'hook.completed', durationMs: 1, ...record });

export const transcriptNoticesOf = (records: readonly HookRecord[]): string[] =>
  fold(records.map(hookCompleted)).entries.flatMap((entry) => (entry.kind === 'notice' ? [entry.text] : []));

const ACP_NOTICES: ClientFeatures = { notices: true, compaction: false, elicitation: { form: false, url: false } };

export const acpNoticesOf = (records: readonly HookRecord[]): string[] => {
  const state = createMapperState();
  return records.flatMap((record, index) =>
    mapRunEvent(frameOf('run-1', index + 1, hookCompleted(record) as EventPayload).data, 'live', state, ACP_NOTICES).flatMap((effect) => {
      const update = (effect as { kind: string; update?: { sessionUpdate?: string; title?: string } }).update;
      return effect.kind === 'update' && update?.sessionUpdate === 'notice' && update.title !== undefined ? [update.title] : [];
    }),
  );
};

export const printNoticesOf = async (context: TestContext, records: readonly HookRecord[], ended: RunView): Promise<string> => {
  const run = printed(context, [...records.map((record, index) => eventFrame(index + 1, hookCompleted(record))), completedFrame(records.length + 1)], ended, false);
  await printWatch(run);
  return run.stderr.join('');
};

export const printedWithChild = async (context: TestContext, childFrames: readonly RunEventFrame[]): Promise<string> => {
  const child = 'run-child';
  const run = printed(context, [eventFrame(1, { type: 'tool.waiting', callId: 'c0', awaits: { kind: 'run', runId: child, sessionId: 'session-2', agent: 'explore' } }), completedFrame(2)], runView({ id: 'run-1', status: 'COMPLETED' }), false);
  const rootStream = run.client.streamEvents.bind(run.client);
  Object.assign(run.client, {
    streamEvents: async function* (runId: string, options: { signal?: AbortSignal }) {
      if (runId !== child) {
        yield* rootStream(runId, options);
        return;
      }
      for (const each of childFrames) yield each;
    },
  });
  await printWatch(run, { onInterrupt: 'detach' });
  return run.stderr.join('');
};

export const printedChild = (context: TestContext, resolvedBy: string): Promise<string> =>
  printedWithChild(context, [callFrame(1, 'run-child'), askedFrame(2, { hooksMayAnswer: true }, 'run-child'), resolvedFrame(3, resolvedBy, 'o2', 'run-child'), completedFrame(4, 'run-child')]);

export const printChildNoticesOf = (context: TestContext, records: readonly HookRecord[]): Promise<string> =>
  printedWithChild(context, [...records.map((record, index) => eventFrame(index + 1, hookCompleted(record), 'run-child')), completedFrame(records.length + 1, 'run-child')]);

const noticeTextsOf = (store: TranscriptStore): string[] =>
  Array.from({ length: store.count() }, (_, index) => store.at(index).entry).flatMap((entry) => (entry.kind === 'notice' ? [entry.text] : []));

export const replayedNoticesOf = (records: readonly HookRecord[]): string[] => {
  const store = createTranscriptStore();
  for (const record of records) foldReplayedEvent(store, eventOf(hookCompleted(record)), 1, () => undefined);
  return noticeTextsOf(store);
};

export type SessionPayload = Record<string, unknown> & { type: string };

export const sessionEventOf = (id: number, payload: SessionPayload): PublicRunEvent => ({ id, sessionId: 's', createdAt: 1, ...payload }) as unknown as PublicRunEvent;

export const sessionFrameOf = (id: number, payload: SessionPayload, sessionId: string): RunEventFrame => ({ id, event: payload.type, data: { id, sessionId, createdAt: 1, ...payload } }) as unknown as RunEventFrame;

export const sessionFoldedOf = (payloads: readonly SessionPayload[]): { level: string; text: string }[] => {
  const store = createTranscriptStore();
  payloads.forEach((payload, index) => foldEvent(store, sessionEventOf(index + 1, payload)));
  return Array.from({ length: store.count() }, (_, index) => store.at(index).entry).flatMap((entry) => (entry.kind === 'notice' ? [{ level: entry.level, text: entry.text }] : []));
};

export const runFoldedOf = (payloads: readonly SessionPayload[]): { level: string; text: string }[] =>
  fold(payloads).entries.flatMap((entry) => (entry.kind === 'notice' ? [{ level: entry.level, text: entry.text }] : []));
