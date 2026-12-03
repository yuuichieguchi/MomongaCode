import { describe, expect, it } from 'vitest';
import type { RunEvent, RunEventPayload } from '@momonga/protocol';
import { renderRead } from '../../src/history/render.ts';

const envelope = (seq: number) => ({ id: seq, runId: 'run-a', sessionId: 'session-a', seq, step: 1, leaseToken: 1, createdAt: 1_800_000_000_000 });

const eventsOf = (payloads: readonly RunEventPayload[]): RunEvent[] => payloads.map((payload, index) => ({ ...payload, ...envelope(index + 1) }) as RunEvent);

const linesOf = (payloads: readonly RunEventPayload[], deniedCalls: ReadonlySet<string> = new Set<string>()): string[] => {
  const { output } = renderRead({
    page: { runId: 'run-a', project: '/work/a', origin: 'trusted', events: eventsOf(payloads), callPaths: {}, nextSeq: null },
    deniedCalls: new Set(deniedCalls),
    redact: (text) => text,
    ownRun: true,
    offset: 0,
    offsetSeq: undefined,
    budgetChars: 100_000,
    continuation: () => 'more',
  });
  return output.split('\n').filter((line) => /^\[\d+\] /.test(line) || line.startsWith('tool update ') || line === '{"CommandLine":"echo ok"}');
};

describe("MomongaCode's own tool rows in a read of the history", () => {
  it('keep the lines they had before agent rows were read', () => {
    expect(
      linesOf([
        { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'echo ok', rawInput: { CommandLine: 'echo ok' }, locations: [{ path: '/work/a' }] },
        { type: 'tool.started', callId: 'c1', idemKey: 'k1' },
        { type: 'tool.updated', callId: 'c1', content: [{ type: 'text', text: 'partial' }] },
        { type: 'tool.completed', callId: 'c1', status: 'failed', output: 'boom', truncated: true },
      ]),
    ).toEqual(['[1] tool call c1 Bash: echo ok', '{"CommandLine":"echo ok"}', '[2] tool started c1', '[3] tool update c1: partial', '[4] tool result c1 failed (the recorded output was truncated): boom']);
  });
});

describe("an agent's tool rows in a read of the history use the lines of MomongaCode's own tool rows", () => {
  it('fills each line from the agent row, with the ACP kind as the name and rawInput as the input', () => {
    expect(
      linesOf([
        { type: 'agent.tool.call', callId: 'agy-1', kind: 'execute', title: 'echo ok', status: 'in_progress', rawInput: { CommandLine: 'echo ok' } },
        { type: 'agent.tool.started', callId: 'agy-1' },
        { type: 'agent.tool.updated', callId: 'agy-1', status: 'pending', content: [{ type: 'content', content: { type: 'text', text: 'waiting' } }] },
        { type: 'agent.tool.completed', callId: 'agy-1', status: 'completed', output: 'ok' },
      ]),
    ).toEqual(['[1] tool call agy-1 execute: echo ok', '{"CommandLine":"echo ok"}', '[2] tool started agy-1', '[3] tool update agy-1: waiting', '[4] tool result agy-1 completed: ok']);
  });

  it('leaves out what the agent row does not carry', () => {
    expect(
      linesOf([
        { type: 'agent.tool.call', callId: 'agy-2', title: 'look' },
        { type: 'agent.tool.updated', callId: 'agy-2', title: 'look again' },
      ]),
    ).toEqual(['[1] tool call agy-2: look', '[2] tool update agy-2: ']);
  });

  it('withholds every row of an agent call on a denied path, as it withholds an own call', () => {
    const agent: RunEventPayload[] = [
      { type: 'agent.tool.call', callId: 'agy-env', kind: 'read', title: 'Read the settings', locations: [{ path: '/work/a/.env' }] },
      { type: 'agent.tool.completed', callId: 'agy-env', status: 'completed', output: 'TOKEN=quokkasecret' },
    ];
    const own: RunEventPayload[] = [
      { type: 'tool.call', callId: 'own-env', providerCallId: 'own-env', name: 'Read', kind: 'read', title: 'Read the settings', locations: [{ path: '/work/a/.env' }] },
      { type: 'tool.completed', callId: 'own-env', status: 'completed', output: 'TOKEN=wombatsecret' },
    ];
    expect(linesOf(agent, new Set(['agy-env']))).toEqual([]);
    expect(linesOf(own, new Set(['own-env']))).toEqual([]);
  });

  it('shows the output an in_progress update carries, also when that update is the one that starts the call', () => {
    const progress = (text: string) => [{ type: 'content', content: { type: 'text', text } }];
    expect(
      linesOf([
        { type: 'agent.tool.call', callId: 'agy-3', kind: 'execute', title: 'npm test' },
        { type: 'agent.tool.started', callId: 'agy-3', content: progress('koala progress') },
        { type: 'agent.tool.updated', callId: 'agy-3', status: 'in_progress', content: progress('emu progress') },
        { type: 'agent.tool.completed', callId: 'agy-3', status: 'completed', output: '' },
      ]),
    ).toEqual(['[1] tool call agy-3 execute: npm test', '[2] tool started agy-3', 'tool update agy-3: koala progress', '[3] tool update agy-3: emu progress', '[4] tool result agy-3 completed: ']);
  });

  it('shows a terminal and an image as nothing, and a diff with no oldText as a diff with oldText null, next to a text entry', () => {
    const text = { type: 'content', content: { type: 'text', text: 'koala' } };
    const rowsWith = (content: unknown[]): RunEventPayload[] => [
      { type: 'agent.tool.call', callId: 'agy-4', kind: 'edit', title: 'write', content },
      { type: 'agent.tool.started', callId: 'agy-4', content },
      { type: 'agent.tool.updated', callId: 'agy-4', content },
      { type: 'agent.tool.completed', callId: 'agy-4', status: 'completed', output: 'ok', content },
    ];
    expect(linesOf(rowsWith([{ type: 'terminal', terminalId: 't1' }, text, { type: 'content', content: { type: 'image', data: 'aGk=', mimeType: 'image/png' } }, { type: 'diff', path: '/w/new.ts', newText: 'x' }]))).toEqual(linesOf(rowsWith([text, { type: 'diff', path: '/w/new.ts', oldText: null, newText: 'x' }])));
  });
});
