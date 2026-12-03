import { describe, expect, it } from 'vitest';
import type { Claim, Run } from '@momonga/store';
import type { RunEventPayload, RunState } from '@momonga/protocol';
import { assistantItem } from './inherit-fixtures.ts';
import { FLOOR_TOKENS, UNBOUNDED_WINDOW, chainBuilder, eventsOf, expectedEntries, oracleState, ownState, recordedTokens, referenceHarness, referenceOf, withReader } from './support/reference.ts';
import type { ChainBuilder, ReferenceHarness } from './support/reference.ts';

const CONVERSATION_PINS = { model: 'fm', outputKind: 'conversation', profile: 'agy' };

const rows = (callId: string, title: string, output: string): RunEventPayload[] => [
  { type: 'agent.tool.call', callId, kind: 'execute', title, status: 'in_progress', rawInput: { CommandLine: title } },
  { type: 'agent.tool.started', callId },
  { type: 'agent.tool.completed', callId, status: 'completed', output, content: [{ type: 'content', content: { type: 'text', text: output } }] },
];

const requested = (): RunEventPayload => ({ type: 'model.requested', step: 1, attempt: 1, digest: 'd', body: { model: 'fm', prompt: [] } });

const responded = (output: unknown[]): RunEventPayload =>
  ({ type: 'model.responded', step: 1, attempt: 1, response: { status: 'completed', output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }) as RunEventPayload;

const agentRun = async (h: ReferenceHarness, b: ChainBuilder, task: string, body: (claim: Claim) => void, ending: Parameters<ChainBuilder['end']>[1] = { to: 'COMPLETED' }): Promise<Run> => {
  const run = await b.createRun(task);
  const claim = b.claimNext(run.id);
  if (run.previousRunId !== null) await b.inherit(claim, 'manual');
  b.append(claim, [{ type: 'run.started', attempt: 1, now: h.clock.now(), pins: CONVERSATION_PINS, mode: 'manual' }]);
  body(claim);
  await b.end(claim, ending);
  return h.store.getRun(run.id) as Run;
};

const windowOf = (h: ReferenceHarness, runId: string) => withReader(h.dbPath, (reader) => reader.readInheritedWindow({ runId, windowTokens: UNBOUNDED_WINDOW, floorTokens: FLOOR_TOKENS }));

const nextRun = async (h: ReferenceHarness, b: ChainBuilder): Promise<Run> => {
  const child = await b.createRun('the next task');
  const claim = b.claimNext(child.id);
  expect(await b.inherit(claim, 'manual')).toEqual({ kind: 'inherited' });
  return h.store.getRun(child.id) as Run;
};

const textOf = (state: RunState, index: number): string[] => {
  const item = state.history[index]?.item;
  return item?.type === 'message' && Array.isArray(item.content) ? item.content.flatMap((part) => ('text' in part ? [part.text] : [])) : [];
};

describe("the record of an agent turn: one assistant message holding agy's tool rows as text followed by its answer", () => {
  it('is the same item and the same count in the fold of the run and in the walk of a successor, for rows with an answer', async () => {
    const h = referenceHarness();
    const b = chainBuilder(h);
    const first = await agentRun(h, b, 'run the tests', (claim) => b.append(claim, [requested(), ...rows('c1', 'npm test', 'all passed'), responded([assistantItem('m1', 'The tests pass.')])]));
    const own = ownState(h.store, first.id);
    expect(own.history).toHaveLength(2);
    expect(textOf(own, 1)).toEqual(['tool call c1 execute: npm test\ntool result c1 completed: all passed', 'The tests pass.']);
    const child = await nextRun(h, b);
    const event = referenceOf(h.store, child.id);
    const oracle = oracleState(h.store, child.id);
    expect(event.itemCount).toBe(2);
    expect(oracle.history.slice(0, 2).map((entry) => entry.item)).toEqual(own.history.map((entry) => entry.item));
    const window = windowOf(h, child.id);
    expect(window.entries).toEqual(expectedEntries(oracle.history.filter((entry) => entry.seq < oracle.taskSeq), oracle.evicted, recordedTokens(h.store, h.sessionId)));
    expect(window.entries.map((entry) => ('item' in entry ? entry.item : undefined))).toEqual(own.history.map((entry) => entry.item));
  });

  it('is one message of rows alone when the answer is empty, and no item at all when both are empty', async () => {
    const h = referenceHarness();
    const b = chainBuilder(h);
    const first = await agentRun(h, b, 'edit', (claim) => b.append(claim, [requested(), ...rows('c1', 'ls', 'a b'), responded([])]));
    expect(textOf(ownState(h.store, first.id), 1)).toEqual(['tool call c1 execute: ls\ntool result c1 completed: a b']);
    const second = await agentRun(h, b, 'think', (claim) => b.append(claim, [requested(), responded([])]));
    expect(ownState(h.store, second.id).history.filter((entry) => entry.seq >= ownState(h.store, second.id).taskSeq)).toHaveLength(1);
    const child = await nextRun(h, b);
    const event = referenceOf(h.store, child.id);
    expect(event.itemCount).toBe(oracleState(h.store, child.id).history.length - 1);
    expect(windowOf(h, child.id).entries).toHaveLength(event.itemCount);
  });

  it('rows of a turn that failed before an answer come before its partial text in the synthesised message of the successor', async () => {
    const h = referenceHarness();
    const b = chainBuilder(h);
    await agentRun(
      h,
      b,
      'run it',
      (claim) => b.append(claim, [requested(), ...rows('c1', 'make', 'built'), { type: 'agent.message.delta', step: 1, attempt: 1, itemId: 'p1', text: 'half an answer' }]),
      { to: 'FAILED', code: 'upstream_error' },
    );
    const child = await nextRun(h, b);
    const event = referenceOf(h.store, child.id);
    const synthesised = event.synthesised.find((entry) => entry.item.type === 'message' && entry.item.role === 'assistant');
    const parts = synthesised !== undefined && synthesised.item.type === 'message' && Array.isArray(synthesised.item.content) ? synthesised.item.content.flatMap((part) => ('text' in part ? [part.text] : [])) : [];
    expect(parts).toEqual(['tool call c1 execute: make\ntool result c1 completed: built', 'half an answer']);
    expect(eventsOf(h.store, child.id).length).toBeGreaterThan(0);
  });
});
