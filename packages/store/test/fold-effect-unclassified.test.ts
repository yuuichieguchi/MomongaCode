import { describe, expect, it } from 'vitest';
import type { RunEventPayload, RunState } from '@momonga/protocol';
import { decodeRunState, encodeRunState } from '../src/codec.ts';
import { claimed, foldOf, task } from './inherit-fixtures.ts';
import { enqueue, harness, mustClaim, newSession, rawDb } from './helpers.ts';

const lastMutationOf = (state: RunState): unknown => (state as unknown as { lastMutationSeq: unknown }).lastMutationSeq;

const toolCall = (callId: string): RunEventPayload =>
  ({ type: 'tool.call', callId, providerCallId: callId, name: 'mcp__srv__look', kind: 'other', sideEffect: 'write', title: 'srv: look', rawInput: {} }) as unknown as RunEventPayload;

const unclassifiedOf = (callId: string): RunEventPayload => ({ type: 'tool.unclassified', callId }) as unknown as RunEventPayload;

const mcpCall = (callId: string, unclassified: boolean): RunEventPayload[] => (unclassified ? [toolCall(callId), unclassifiedOf(callId)] : [toolCall(callId)]);

const started = (callId: string): RunEventPayload => ({ type: 'tool.started', callId, idemKey: `k-${callId}`, basis: 'rule' }) as unknown as RunEventPayload;

const completed = (callId: string, extra: Record<string, unknown> = {}): RunEventPayload =>
  ({ type: 'tool.completed', callId, status: 'completed', output: 'ok', ...extra }) as unknown as RunEventPayload;

const reconciled = (callId: string, outcome: string): RunEventPayload => ({ type: 'tool.reconciled', callId, outcome, output: '' }) as unknown as RunEventPayload;

const changedTrees = { observedTrees: { from: 'tree-a', to: 'tree-b' } };
const equalTrees = { observedTrees: { from: 'tree-a', to: 'tree-a' } };
const listedFile = { files: [{ path: '/work/a/notes.txt', access: 'write' }] };

const lead = [task('look it up'), ...claimed()];

describe('the fold counts an unclassified call only with an observed change', () => {
  it.each([
    ['without an observation', completed('m1')],
    ['with equal trees', completed('m1', equalTrees)],
    ['reconciled unknown', reconciled('m1', 'unknown')],
    ['reconciled already_applied', reconciled('m1', 'already_applied')],
  ])('keeps lastMutationSeq at 0 %s', (_name, ending) => {
    expect(lastMutationOf(foldOf([...lead, ...mcpCall('m1', true), started('m1'), ending]))).toBe(0);
  });

  it.each([
    ['with different trees', completed('m1', changedTrees)],
    ['with equal trees and a listed file', completed('m1', { ...equalTrees, ...listedFile })],
  ])('moves lastMutationSeq to the completion %s', (_name, ending) => {
    expect(lastMutationOf(foldOf([...lead, ...mcpCall('m1', true), started('m1'), ending]))).toBe(7);
  });

  it('judges a call written without the field by the rule of today', () => {
    expect(lastMutationOf(foldOf([...lead, ...mcpCall('m1', false), started('m1'), completed('m1')]))).toBe(6);
  });

  it('keeps the fact on the pending call, and the snapshot codec keeps it', () => {
    const state = foldOf([...lead, ...mcpCall('m1', true)]);
    expect((state.pendingCalls['m1'] as unknown as Record<string, unknown>)['effectUnclassified']).toBe(true);
    const decoded = decodeRunState('r', JSON.parse(JSON.stringify(encodeRunState(state))));
    expect(decoded?.pendingCalls['m1']).toEqual(state.pendingCalls['m1']);
  });

  it('keeps a pending call without the field without the key', () => {
    const state = foldOf([...lead, ...mcpCall('m1', false)]);
    expect('effectUnclassified' in (state.pendingCalls['m1'] as object)).toBe(false);
    expect(decodeRunState('r', JSON.parse(JSON.stringify(encodeRunState(state))))?.pendingCalls['m1']).toEqual(state.pendingCalls['m1']);
  });
});

const startRun = async () => {
  const env = harness();
  const session = newSession(env.store, '/work/a');
  const run = await enqueue(env.store, session.id);
  const claim = mustClaim(env.store, 'w1');
  return { ...env, run, claim };
};

const ledgerMutates = (dbPath: string, runId: string): unknown[] =>
  rawDb(dbPath)
    .prepare("SELECT payload_json FROM execution_ledger WHERE run_id = ? AND kind IN ('tool.completed', 'tool.reconciled') ORDER BY entry_seq")
    .all(runId)
    .map((row) => (JSON.parse(String(row['payload_json'])) as { mutates: unknown }).mutates);

describe('the store keeps the fact on the event and its ledger reaches the same judgement', () => {
  it('stores tool.unclassified right after its tool.call and reads both back on the fold and the stream reads', async () => {
    const { store, run, claim } = await startRun();
    expect(store.append(claim, mcpCall('m1', true)).kind).toBe('ok');
    const kinds = (events: readonly { type: string }[]) => events.filter((event) => event.type.startsWith('tool.')).map((event) => [event.type, (event as unknown as { callId?: string }).callId]);
    expect(kinds(store.readRunEvents(run.id, 0, 20))).toEqual([['tool.call', 'm1'], ['tool.unclassified', 'm1']]);
    expect(kinds(store.readRunEventStream(run.id, 0, 20) as unknown as { type: string }[])).toEqual([['tool.call', 'm1'], ['tool.unclassified', 'm1']]);
  });

  it('writes mutates false for an unobserved unclassified completion and reconciliation, true for an observed change', async () => {
    const { store, dbPath, run, claim } = await startRun();
    const appended = store.append(claim, [
      ...mcpCall('m1', true),
      completed('m1'),
      ...mcpCall('m2', true),
      reconciled('m2', 'unknown'),
      ...mcpCall('m3', true),
      completed('m3', changedTrees),
    ]);
    expect(appended.kind).toBe('ok');
    expect(ledgerMutates(dbPath, run.id)).toEqual([false, false, true]);
  });

  it('writes mutates true for a completion of a call without the field', async () => {
    const { store, dbPath, run, claim } = await startRun();
    expect(store.append(claim, [...mcpCall('m1', false), completed('m1')]).kind).toBe('ok');
    expect(ledgerMutates(dbPath, run.id)).toEqual([true]);
  });
});
