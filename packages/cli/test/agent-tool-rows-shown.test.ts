import { describe, expect, it } from 'vitest';
import type { PublicRunEvent } from '@momonga/protocol';
import { createMapperState, mapRunEvent } from '../src/acp/events.ts';
import type { ClientFeatures } from '../src/acp/events.ts';
import { asChildEvent } from '../src/run/child-events.ts';
import { frameOf } from './acp-harness.ts';
import type { EventPayload } from './acp-harness.ts';
import { runView } from './fake-backend.ts';
import { eventFrame } from './headless-fakes.ts';
import { completedFrame, printWatch, printed } from './shown-fixtures.ts';
import { fold, foldChild, plainOf } from './tui/screen-fakes.ts';

const FEATURES: ClientFeatures = { notices: true, compaction: true, elicitation: { form: false, url: false } };
const SHOWN = { title: 'Run npm test', rawInput: { command: 'npm test' }, locations: [{ path: 'src/a.ts', line: 3 }] };
const CONTENT = [{ type: 'content', content: { type: 'text', text: 'one failing test' } }];

const OWN: readonly Record<string, unknown>[] = [
  { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'execute', kind: 'execute', ...SHOWN },
  { type: 'tool.started', callId: 'c1', idemKey: 'k1' },
  { type: 'tool.updated', callId: 'c1', content: CONTENT },
  { type: 'tool.completed', callId: 'c1', status: 'failed', output: 'one failing test', content: CONTENT },
];

const AGENT: readonly Record<string, unknown>[] = [
  { type: 'agent.tool.call', callId: 'c1', kind: 'execute', ...SHOWN },
  { type: 'agent.tool.started', callId: 'c1' },
  { type: 'agent.tool.updated', callId: 'c1', content: CONTENT },
  { type: 'agent.tool.completed', callId: 'c1', status: 'failed', output: 'one failing test', content: CONTENT },
];

const acp = (payloads: readonly Record<string, unknown>[]): unknown[] => {
  const state = createMapperState();
  return payloads.map((payload, index) => mapRunEvent(frameOf('run-1', index + 1, payload as EventPayload).data, 'live', state, FEATURES));
};

const publicEventsOf = (payloads: readonly Record<string, unknown>[]): PublicRunEvent[] => payloads.map((payload, index) => frameOf('run-1', index + 1, payload as EventPayload).data as PublicRunEvent);

const printedNotes = async (context: Parameters<typeof printed>[0], payloads: readonly Record<string, unknown>[], verbose: boolean): Promise<string> => {
  const run = printed(context, [...payloads.map((payload, index) => eventFrame(index + 1, payload)), completedFrame(payloads.length + 1)], runView({ id: 'run-1', status: 'COMPLETED' }), false);
  await printWatch(run, { verbose });
  return run.stderr.join('');
};

describe('an agent tool call shows on every surface exactly as an own call with the same data', () => {
  it('maps to the same ACP updates for an editor that follows the session', () => {
    const own = acp(OWN);
    expect(own.flat()).toHaveLength(4);
    expect(acp(AGENT)).toEqual(own);
  });

  it('prints the same notes in headless mode, with the failed-call note', async (context) => {
    const own = await printedNotes(context, OWN, false);
    expect(own).toContain('momonga: tool Run npm test failed');
    expect(await printedNotes(context, AGENT, false)).toBe(own);
  });

  it('prints the same notes in headless verbose mode', async (context) => {
    const own = await printedNotes(context, OWN, true);
    expect(await printedNotes(context, AGENT, true)).toBe(own);
  });

  it('carries the child qualifier on the call id and the agent name in the title, as an own call of a child does', () => {
    const shown = (payloads: readonly Record<string, unknown>[]) => publicEventsOf(payloads).map((event) => asChildEvent(event, 'worker')).map((event) => ({ callId: (event as { callId?: unknown } | undefined)?.callId, title: (event as { title?: unknown } | undefined)?.title }));
    const own = shown(OWN);
    expect(own[0]).toEqual({ callId: 'run-1/c1', title: 'worker: Run npm test' });
    expect(shown(AGENT)).toEqual(own);
  });

  it('folds into the same tool row of the transcript', () => {
    const own = fold(OWN);
    expect(own.entries).toHaveLength(1);
    expect(fold(AGENT).entries).toEqual(own.entries);
    expect(fold(AGENT).runningTools).toEqual(own.runningTools);
  });

  it('folds into the same tool row of the transcript when it comes from a child', () => {
    const own = plainOf(foldChild(publicEventsOf(OWN), 'worker')).entries;
    expect(own).toHaveLength(1);
    expect(plainOf(foldChild(publicEventsOf(AGENT), 'worker')).entries).toEqual(own);
  });
});

describe("MomongaCode's own tool call shows on every surface as it did before agent rows were read", () => {
  it('maps to the same ACP updates, byte for byte', () => {
    expect(JSON.stringify(acp(OWN))).toBe(
      JSON.stringify([
        [{ kind: 'update', update: { sessionUpdate: 'tool_call', toolCallId: 'run-1/c1', title: 'Run npm test', name: 'execute', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' }, locations: [{ path: 'src/a.ts', line: 3 }] } }],
        [{ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'run-1/c1', status: 'in_progress' } }],
        [{ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'run-1/c1', content: CONTENT } }],
        [{ kind: 'update', update: { sessionUpdate: 'tool_call_update', toolCallId: 'run-1/c1', status: 'failed', content: CONTENT, rawOutput: 'one failing test' } }],
      ]),
    );
  });

  it('prints the same headless notes', async (context) => {
    expect(await printedNotes(context, OWN, false)).toBe('momonga: tool Run npm test failed\n');
    expect(await printedNotes(context, OWN, true)).toBe('momonga: execute Run npm test\nmomonga: tool Run npm test failed\n');
  });

  it('carries the same child qualifier and title', () => {
    const shown = publicEventsOf(OWN).map((event) => asChildEvent(event, 'worker') as Record<string, unknown> | undefined);
    expect(shown.map((event) => [event?.['callId'], event?.['title']])).toEqual([
      ['run-1/c1', 'worker: Run npm test'],
      ['run-1/c1', undefined],
      ['run-1/c1', undefined],
      ['run-1/c1', undefined],
    ]);
  });

  it('folds into the same transcript row at each stage', () => {
    expect(fold(OWN.slice(0, 1)).entries).toEqual([{ kind: 'tool', callId: 'c1', name: 'execute', title: 'Run npm test', toolKind: 'execute', rawInput: { command: 'npm test' }, status: 'requested', calledAt: 1, shownAt: 1 }]);
    expect(fold(OWN.slice(0, 2)).entries).toEqual([{ kind: 'tool', callId: 'c1', name: 'execute', title: 'Run npm test', toolKind: 'execute', rawInput: { command: 'npm test' }, status: 'running', calledAt: 1, shownAt: 1, startedAt: 1 }]);
    expect(fold(OWN.slice(0, 3)).entries).toEqual([expect.objectContaining({ status: 'running', output: 'one failing test', shownAt: 1 })]);
    expect(fold(OWN).entries).toEqual([expect.objectContaining({ status: 'failed', output: 'one failing test', stored: { runId: 'r', callId: 'c1' } })]);
    expect(fold(OWN).entries[0]).not.toHaveProperty('denial');
  });
});

const OTHER_CONTENT = [
  { type: 'terminal', terminalId: 'term-1' },
  { type: 'content', content: { type: 'image', data: 'aGk=', mimeType: 'image/png' } },
  { type: 'diff', path: 'src/new.ts', newText: 'created' },
];

const withContent = (content: readonly unknown[]): readonly Record<string, unknown>[] => [
  { type: 'agent.tool.call', callId: 'c1', kind: 'execute', ...SHOWN, content },
  { type: 'agent.tool.started', callId: 'c1', content },
  { type: 'agent.tool.updated', callId: 'c1', content },
  { type: 'agent.tool.completed', callId: 'c1', status: 'completed', output: 'one failing test', content },
];

const TEXT_ONLY = withContent([...CONTENT, { type: 'diff', path: 'src/new.ts', oldText: null, newText: 'created' }]);
const MIXED = withContent([OTHER_CONTENT[0], ...CONTENT, OTHER_CONTENT[1], OTHER_CONTENT[2]]);

describe('content of an agent tool call that no own row carries is left out on every surface, and a diff with no oldText is a new file', () => {
  it('maps to the ACP updates of its text entry alone, live and on replay', () => {
    expect(acp(MIXED)).toEqual(acp(TEXT_ONLY));
    const replayed = (payloads: readonly Record<string, unknown>[]) => {
      const state = createMapperState();
      return payloads.map((payload, index) => mapRunEvent(frameOf('run-1', index + 1, payload as EventPayload).data, 'history', state, FEATURES));
    };
    expect(replayed(MIXED)).toEqual(replayed(TEXT_ONLY));
  });

  it('prints the headless notes of its text entry alone', async (context) => {
    expect(await printedNotes(context, MIXED, true)).toBe(await printedNotes(context, TEXT_ONLY, true));
  });

  it('folds into the transcript row of its text entry alone, also from a child', () => {
    expect(fold(MIXED).entries).toEqual(fold(TEXT_ONLY).entries);
    expect(plainOf(foldChild(publicEventsOf(MIXED), 'worker')).entries).toEqual(plainOf(foldChild(publicEventsOf(TEXT_ONLY), 'worker')).entries);
  });
});
