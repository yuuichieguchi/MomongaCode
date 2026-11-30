import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, RUN_API_SCHEMAS, completionMutates, reconciliationMutates } from '@momonga/protocol';

type Call = Parameters<typeof completionMutates>[0];
type Event = Parameters<typeof completionMutates>[1];

const unclassified = { sideEffect: 'write', rejected: false, effectUnclassified: true } as Call;
const changed = { observedTrees: { from: 'tree-a', to: 'tree-b' } };
const same = { observedTrees: { from: 'tree-a', to: 'tree-a' } };
const listed = { files: [{ path: 'notes.txt', access: 'write' }] };

const judge = (call: Call, event: Record<string, unknown>): boolean => completionMutates(call, event as Event);

describe('completionMutates of a classified call keeps the rule of today', () => {
  const write: Call = { sideEffect: 'write', rejected: false };
  const readOnly: Call = { sideEffect: 'read_only', rejected: false };
  const cases: { name: string; call: Call; event: Record<string, unknown>; mutates: boolean }[] = [
    { name: 'write completed', call: write, event: { status: 'completed' }, mutates: true },
    { name: 'write failed', call: write, event: { status: 'failed' }, mutates: true },
    { name: 'write failed unchanged', call: write, event: { status: 'failed', workspaceUnchanged: true }, mutates: false },
    { name: 'write denied', call: write, event: { status: 'failed', denial: { reason: 'x' } }, mutates: false },
    { name: 'write rejected', call: { ...write, rejected: true }, event: { status: 'completed' }, mutates: false },
    { name: 'write completed with equal trees', call: write, event: { status: 'completed', ...same }, mutates: true },
    { name: 'read only completed', call: readOnly, event: { status: 'completed' }, mutates: false },
    { name: 'read only completed with different trees', call: readOnly, event: { status: 'completed', ...changed }, mutates: false },
    { name: 'read only mutated', call: readOnly, event: { status: 'completed', mutated: true }, mutates: true },
    { name: 'read only basis', call: { sideEffect: 'write', basis: 'read_only', rejected: false }, event: { status: 'completed' }, mutates: false },
  ];
  for (const { name, call, event, mutates } of cases) it(name, () => expect(judge(call, event)).toBe(mutates));
});

describe('completionMutates of an unclassified call counts only an observed change', () => {
  const cases: { name: string; call: Call; event: Record<string, unknown>; mutates: boolean }[] = [
    { name: 'completed without observation', call: unclassified, event: { status: 'completed' }, mutates: false },
    { name: 'failed without observation', call: unclassified, event: { status: 'failed' }, mutates: false },
    { name: 'completed with equal trees', call: unclassified, event: { status: 'completed', ...same }, mutates: false },
    { name: 'failed with equal trees', call: unclassified, event: { status: 'failed', ...same }, mutates: false },
    { name: 'completed with different trees', call: unclassified, event: { status: 'completed', ...changed }, mutates: true },
    { name: 'failed with different trees', call: unclassified, event: { status: 'failed', ...changed }, mutates: true },
    { name: 'completed with equal trees and a listed file', call: unclassified, event: { status: 'completed', ...same, ...listed }, mutates: true },
    { name: 'completed with equal trees and an empty file list', call: unclassified, event: { status: 'completed', ...same, files: [] }, mutates: false },
    { name: 'completed with a listed file and no trees', call: unclassified, event: { status: 'completed', ...listed }, mutates: false },
    { name: 'failed unchanged with different trees', call: unclassified, event: { status: 'failed', workspaceUnchanged: true, ...changed }, mutates: true },
    { name: 'read only basis with different trees', call: { ...unclassified, basis: 'read_only' } as Call, event: { status: 'completed', ...changed }, mutates: true },
    { name: 'read only basis denied with different trees', call: { ...unclassified, basis: 'read_only' } as Call, event: { status: 'failed', denial: { reason: 'x' }, ...changed }, mutates: false },
    { name: 'equal trees with only a read file', call: unclassified, event: { status: 'completed', ...same, files: [{ path: 'notes.txt', access: 'read' }] }, mutates: false },
    { name: 'equal trees with a read and a written file', call: unclassified, event: { status: 'completed', ...same, files: [{ path: 'a.txt', access: 'read' }, { path: 'b.txt', access: 'write' }] }, mutates: true },
    { name: 'failed unchanged with equal trees', call: unclassified, event: { status: 'failed', workspaceUnchanged: true, ...same }, mutates: false },
    { name: 'failed unchanged without observation', call: unclassified, event: { status: 'failed', workspaceUnchanged: true }, mutates: false },
    { name: 'denied with different trees', call: unclassified, event: { status: 'failed', denial: { reason: 'x' }, ...changed }, mutates: false },
    { name: 'rejected with different trees', call: { ...unclassified, rejected: true }, event: { status: 'completed', ...changed }, mutates: false },
    { name: 'mutated flag without observation', call: unclassified, event: { status: 'completed', mutated: true }, mutates: false },
  ];
  for (const { name, call, event, mutates } of cases) it(name, () => expect(judge(call, event)).toBe(mutates));
});

describe('reconciliationMutates', () => {
  it('keeps the rule of today for a classified write', () => {
    const write: Call = { sideEffect: 'write', rejected: false };
    expect(reconciliationMutates(write, 'already_applied')).toBe(true);
    expect(reconciliationMutates(write, 'unknown')).toBe(true);
    expect(reconciliationMutates(write, 'not_applied')).toBe(false);
  });

  it('never counts the reconciliation of an unclassified call', () => {
    for (const outcome of ['already_applied', 'not_applied', 'unknown'] as const) expect(reconciliationMutates(unclassified, outcome), outcome).toBe(false);
  });
});

describe('the fact is an event of its own, tool.unclassified, and tool.call stays as it is', () => {
  const ajv = new Ajv2020.default({ strict: true, allErrors: true });
  addFormats.default(ajv);
  const acceptsEvent = ajv.compile(RUN_API_SCHEMAS.PublicRunEvent);
  const envelope = { id: 7, runId: 'r1', sessionId: 's1', seq: 4, step: 1, createdAt: 1_800_000_000_000 };
  const toolCall = { ...envelope, type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'mcp__srv__look', kind: 'other', sideEffect: 'write', title: 'srv: look', rawInput: {} };

  it('is a run event type', () => {
    expect(EVENT_TYPES as readonly string[]).toContain('tool.unclassified');
  });

  it('accepts tool.unclassified with its callId and refuses it without one or with another field', () => {
    expect(acceptsEvent({ ...envelope, seq: 5, type: 'tool.unclassified', callId: 'c1' })).toBe(true);
    expect(acceptsEvent({ ...envelope, seq: 5, type: 'tool.unclassified' })).toBe(false);
    expect(acceptsEvent({ ...envelope, seq: 5, type: 'tool.unclassified', callId: 'c1', extra: true })).toBe(false);
  });

  it('accepts a tool.call as before and still refuses one carrying effectUnclassified', () => {
    expect(acceptsEvent(toolCall)).toBe(true);
    expect(acceptsEvent({ ...toolCall, effectUnclassified: true })).toBe(false);
  });
});
