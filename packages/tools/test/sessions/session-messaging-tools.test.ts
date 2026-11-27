import { describe, expect, it } from 'vitest';
import type { ActiveSessionView, SendSessionMessageResult } from '@momonga/protocol';
import { createSessionMessagingTools, LIST_SESSIONS_TOOL_NAME, PEER_MESSAGE_MAX_BYTES, SEND_MESSAGE_TOOL_NAME, ToolExecutionError, ToolInputError } from '@momonga/tools';
import type { SessionMessagingToolPort } from '@momonga/tools';
import type { ToolContext, ToolPending, ToolResult } from '../../src/types.ts';

const ctx = {
  runId: 'run-1',
  sessionId: 'sess-1',
  callId: 'call-1',
  step: 1,
  cwd: '/work/a',
  signal: new AbortController().signal,
  updateOutput: () => undefined,
} as unknown as ToolContext;

const sampleSessions: ActiveSessionView[] = [
  {
    id: 'sess-2',
    name: 'worker',
    summary: 'refactor auth',
    cwd: '/work/a',
    state: 'running',
    relation: 'peer',
    inbound: 'auto',
    permissionMode: 'manual',
    createdAt: 100,
    updatedAt: 200,
  },
  {
    id: 'sess-3',
    name: null,
    summary: 'locked session',
    cwd: '/work/b',
    state: 'idle',
    relation: 'peer',
    inbound: 'refuse',
    permissionMode: 'plan',
    createdAt: 100,
    updatedAt: 150,
  },
];

const completedOutput = (res: ToolResult | ToolPending): string => {
  if (res.status !== 'completed') throw new Error(`expected completed tool result, got ${res.status}`);
  return res.output;
};

describe('ListSessions & SendMessage tools', () => {
  it('lists visible live sessions including inbound=refuse and clarifies self-exclusion', async () => {
    const port: SessionMessagingToolPort = {
      listActive: async () => sampleSessions,
      send: async () => {
        throw new Error('unused');
      },
    };
    const [listTool] = createSessionMessagingTools({ port, self: { id: 'sess-1', name: 'lead' } });
    expect(listTool?.name).toBe(LIST_SESSIONS_TOOL_NAME);
    expect(listTool?.description).toContain('excluding this session');
    expect(listTool?.conciseDescription).toContain('excluding this session');

    const output = completedOutput(await listTool!.execute({}, ctx, undefined));
    expect(output.startsWith('Other live sessions (excluding this session id=sess-1, name=lead):\n')).toBe(true);
    expect(output).toContain('id=sess-2');
    expect(output).toContain('name=worker');
    expect(output).toContain('id=sess-3');
    expect(output).toContain('inbound=refuse');

    const emptyPort: SessionMessagingToolPort = { listActive: async () => [], send: port.send };
    const [emptyWithSelf] = createSessionMessagingTools({ port: emptyPort, self: { id: 'sess-1', name: null } });
    expect(completedOutput(await emptyWithSelf!.execute({}, ctx, undefined))).toBe(
      'No other live sessions are currently open (this session: id=sess-1, name=(unnamed)).',
    );

    const [withoutSelf] = createSessionMessagingTools({ port });
    expect(completedOutput(await withoutSelf!.execute({}, ctx, undefined)).startsWith('Other live sessions (excluding this session):\n')).toBe(true);

    const [emptyWithoutSelf] = createSessionMessagingTools({ port: emptyPort });
    expect(completedOutput(await emptyWithoutSelf!.execute({}, ctx, undefined))).toBe('No other live sessions are currently open.');
  });

  it('sends async messages and formats delivered, queued, held, and refused outcomes', async () => {
    const outcomes: SendSessionMessageResult[] = [
      { id: 'm1', outcome: 'delivered', toSessionId: 'sess-2', toName: 'worker' },
      { id: 'm2', outcome: 'queued', toSessionId: 'sess-2', toName: 'worker' },
      { id: 'm3', outcome: 'held', toSessionId: 'sess-3', toName: null, reason: 'sender folder differs' },
      { id: 'm4', outcome: 'refused', toSessionId: 'sess-4', toName: 'blocked', reason: 'receiving session refuses incoming messages' },
    ];
    let idx = 0;
    const port: SessionMessagingToolPort = {
      listActive: async () => sampleSessions,
      send: async () => outcomes[idx++]!,
    };
    const [, sendTool] = createSessionMessagingTools({ port });
    expect(sendTool?.name).toBe(SEND_MESSAGE_TOOL_NAME);
    expect(sendTool?.description).toContain('No inbox-reading'.replace('No ', 'no '));
    expect(sendTool?.conciseDescription).toContain('No inbox/wait tool exists');

    const deliveredOutput = completedOutput(await sendTool!.execute({ to: 'worker', text: 'hi' }, ctx, undefined));
    expect(deliveredOutput).toContain('Message delivered to worker (sess-2) (id=m1).');
    expect(deliveredOutput).toContain('arrive here automatically');
    const queuedOutput = completedOutput(await sendTool!.execute({ to: 'worker', text: 'later', delivery: 'queue' }, ctx, undefined));
    expect(queuedOutput).toContain('Message queued for worker (sess-2)');
    expect(queuedOutput).toContain('arrive here automatically');
    expect(completedOutput(await sendTool!.execute({ to: 'sess-3', text: 'cross' }, ctx, undefined))).toContain('Message held for approval by sess-3 (messageId=m3): sender folder differs.');
    expect(completedOutput(await sendTool!.execute({ to: 'blocked', text: 'nope' }, ctx, undefined))).toContain('Message refused by blocked (sess-4)');
  });

  it('validates blank/oversize text and maps port failures to ToolExecutionError', async () => {
    const port: SessionMessagingToolPort = {
      listActive: async () => [],
      send: async () => {
        throw new Error('no active visible session matches "missing"');
      },
    };
    const [, sendTool] = createSessionMessagingTools({ port });
    await expect(sendTool!.execute({ to: 'sess-2', text: '   ' }, ctx, undefined)).rejects.toBeInstanceOf(ToolInputError);
    await expect(sendTool!.execute({ to: 'sess-2', text: 'x'.repeat(PEER_MESSAGE_MAX_BYTES + 1) }, ctx, undefined)).rejects.toBeInstanceOf(ToolInputError);
    await expect(sendTool!.execute({ to: 'missing', text: 'hello' }, ctx, undefined)).rejects.toBeInstanceOf(ToolExecutionError);
  });
});
