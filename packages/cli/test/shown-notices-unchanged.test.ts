import { describe, expect, it } from 'vitest';
import { createMapperState, mapRunEvent } from '../src/acp/events.ts';
import type { ClientFeatures } from '../src/acp/events.ts';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import type { SessionView } from '../src/client/views.ts';
import { mcpWarningSource } from '../src/tui/notices.ts';
import { foldLiveEvent, foldReplayedEvent } from '../src/tui/transcript.ts';
import { createTranscriptStore } from '../src/tui/screen/store.ts';
import type { PublicRunEvent } from '@momonga/protocol';
import { runView } from './fake-backend.ts';
import { eventFrame } from './headless-fakes.ts';
import { frameOf } from './acp-harness.ts';
import type { EventPayload } from './acp-harness.ts';
import { askedFrame, completedFrame, printWatch, printed, resolvedFrame } from './shown-fixtures.ts';
import { fold, plainOf } from './tui/screen-fakes.ts';

const ACP_NOTICES: ClientFeatures = { notices: true, compaction: false, elicitation: { form: false, url: false } };
const COMPLETED = runView({ id: 'run-1', status: 'COMPLETED' });
const DROPPED = 'Dropped a queued async hook "notify.sh" (PostToolUse): the queue of 256 is full.';
const WAKE = 'Hook "wake.sh" woke the session:\nnew message from worker 3';

describe('the queue-full warning, a notice of level warning, is shown as any notice warning (design 7, 9.3)', () => {
  it('TUI transcript', () => {
    expect(fold([{ type: 'notice', level: 'warning', message: DROPPED }]).entries).toEqual([{ kind: 'notice', level: 'warning', text: DROPPED }]);
  });

  it('-p', async (context) => {
    const run = printed(context, [eventFrame(1, { type: 'notice', level: 'warning', message: DROPPED }), completedFrame(2)], COMPLETED, false);
    await printWatch(run);
    expect(run.stderr.join('')).toContain(`momonga: warning: ${DROPPED}\n`);
  });

  it('ACP', () => {
    const effects = mapRunEvent(frameOf('run-1', 1, { type: 'notice', level: 'warning', message: DROPPED } as EventPayload).data, 'live', createMapperState(), ACP_NOTICES);
    expect(effects).toEqual([expect.objectContaining({ kind: 'update', update: expect.objectContaining({ sessionUpdate: 'notice', severity: 'warning', title: DROPPED }) })]);
  });
});

describe('warnings of mcp files and name collisions travel in the MCP warnings of the runtime to the TUI start-up (design 2.4; main: notices.ts:42)', () => {
  it('shows each warning the runtime gives, exactly', async () => {
    const warnings = ['Ignored /home/u/.momonga/mcp/bad.json: Unexpected end of JSON input', 'MCP server "host" in /home/u/.momonga/mcp/b.json was skipped: the name is already defined in /home/u/.momonga/mcp/a.json.'];
    const runtime = { mcpWarnings: async () => warnings } as unknown as RuntimeClient;
    expect(await mcpWarningSource({ runtime, session: { id: 'session-1' } as SessionView })).toEqual(warnings);
  });
});

const prompt = (text: string): PublicRunEvent => ({ id: 1, runId: 'run-1', sessionId: 'session-1', seq: 1, step: 1, createdAt: 1, type: 'user.message', text }) as PublicRunEvent;

describe('the prompt of a run a wake started is shown as the prompt of a run queued typed input started (design 8)', () => {
  it('TUI transcript, live: a user entry with the text, no peer style', () => {
    const store = createTranscriptStore();
    foldLiveEvent(store, prompt(WAKE), 1);
    expect(plainOf(store).entries).toEqual([{ kind: 'user', text: WAKE }]);
  });

  it('TUI transcript, replayed', () => {
    const store = createTranscriptStore();
    foldReplayedEvent(store, prompt(WAKE), 1, () => undefined);
    expect(plainOf(store).entries).toEqual([{ kind: 'user', text: WAKE }]);
  });

  it('ACP: the prompt in history, nothing live', () => {
    const history = mapRunEvent(prompt(WAKE), 'history', createMapperState(), ACP_NOTICES);
    expect(history).toEqual([{ kind: 'update', update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: WAKE }, messageId: 'run-1/user' } }]);
    expect(mapRunEvent(prompt(WAKE), 'live', createMapperState(), ACP_NOTICES)).toEqual([]);
  });

  it('-p prints no prompt', async (context) => {
    const run = printed(context, [eventFrame(1, { type: 'user.message', text: WAKE }), completedFrame(2)], COMPLETED, false);
    await printWatch(run);
    expect(run.stderr.join('') + run.stdout.join('')).not.toContain('woke the session');
  });
});

describe('the TUI approval prompt only disappears when a hook resolves it (design 6.3)', () => {
  const ask = askedFrame(1, { hooksMayAnswer: true }).data as unknown as Record<string, unknown>;
  const call = { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash npm test', rawInput: {} };
  const resolved = (by: string): Record<string, unknown> => resolvedFrame(2, by).data as unknown as Record<string, unknown>;

  it('closes the prompt and adds what a resolution by the terminal UI adds', () => {
    expect(fold([call, ask]).approval?.approvalId).toBe('ap-1');
    const byHook = fold([call, ask, resolved('hook')]);
    const byTui = fold([call, ask, resolved('tui')]);
    expect(byHook.approval).toBeUndefined();
    expect(byHook.entries).toEqual(byTui.entries);
  });
});

describe('MCP tools deferred from the first run: the load display is main\'s (design 10.4)', () => {
  it('TUI shows the tools loaded', () => {
    expect(fold([{ type: 'tool.loaded', names: ['mcp__host__send'] }]).entries).toEqual([{ kind: 'info', text: 'tools loaded: mcp__host__send' }]);
  });

  it('-p prints nothing for it', async (context) => {
    const run = printed(context, [eventFrame(1, { type: 'tool.loaded', names: ['mcp__host__send'] }), completedFrame(2)], COMPLETED, false);
    await printWatch(run);
    expect(run.stderr.join('')).not.toContain('mcp__host__send');
  });

  it('ACP shows nothing for it', () => {
    expect(mapRunEvent(frameOf('run-1', 1, { type: 'tool.loaded', names: ['mcp__host__send'] } as EventPayload).data, 'live', createMapperState(), ACP_NOTICES)).toEqual([]);
  });
});
