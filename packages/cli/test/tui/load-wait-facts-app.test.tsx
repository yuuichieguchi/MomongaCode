import { describe, expect, it, vi } from 'vitest';
import type { PublicRunEvent } from '@momonga/protocol';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import type { TuiMovePort, TuiSurface } from '../../src/tui/handover.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { TUI_TEST_TIMEOUT_MS, untilOutput } from '../ink-helpers.ts';
import { start } from '../tui-harness.tsx';
import { manualClock } from './screen-clock.ts';
import { turnTimers } from './turn-timers.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const NOW = 10_000_000_000;
const SESSION_ID = 'eeeeeeee55555555';
const LOADING = /^loading the conversation \d+ of \d+ events$/;
const LOADING_ROW = 'loading the conversation';
const OTHER_WAITS = /^(?:waiting for the model|responding|reconnecting to the daemon|running \S.*)$/;
const APPROVALS = 3;

const settingsOf = (screenReader: boolean): TuiSettingsPort => ({ initial: { theme: 'auto', notify: 'off', screenReader, reducedMotion: true, screen: 'fullscreen', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true }, save: async () => undefined });

const framesOf = (runId: string, events: readonly Record<string, unknown>[]): RunEventFrame[] =>
  events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { runId, sessionId: SESSION_ID, step: 1, createdAt: 1000, id: index + 1, seq: index + 1, ...event } as PublicRunEvent }));

const usage = (count: number): Record<string, unknown>[] => Array.from({ length: count }, () => ({ type: 'usage.updated', inputTokens: 1, outputTokens: 1, totalTokens: 2 }));

const answeredApproval = (index: number): Record<string, unknown>[] => [
  { type: 'tool.call', callId: `c${index}`, providerCallId: `p${index}`, name: 'Bash', kind: 'execute', title: `Bash: step ${index}`, rawInput: {} },
  { type: 'tool.permission.requested', approvalId: `ap${index}`, callId: `c${index}`, subjectDigest: 'd', reason: 'asks', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }], shown: { title: 'approval', input: {} } },
  ...usage(200),
  { type: 'tool.permission.resolved', approvalId: `ap${index}`, callId: `c${index}`, optionId: 'o1', decision: 'allow' },
  { type: 'tool.started', callId: `c${index}`, idemKey: `k${index}` },
  { type: 'tool.completed', callId: `c${index}`, status: 'completed', output: `step ${index} done` },
];

const EVENTS: Record<string, unknown>[] = [
  { type: 'user.message', text: 'long ago' },
  ...Array.from({ length: APPROVALS }, (_, index) => answeredApproval(index + 1)).flat(),
  ...usage(500),
  { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'the last answer' },
  { type: 'run.status', from: 'RUNNING', to: 'COMPLETED' },
];

const CONVERSATION: FakeConversation = { session: { id: SESSION_ID, createdAt: NOW }, firstPrompt: 'long ago', runs: [{ id: 'long-1', frames: framesOf('long-1', EVENTS) }] };

const moving = () => {
  const surfaces: TuiSurface[] = [];
  const port: TuiMovePort = {
    attach: (surface) => {
      surfaces.push(surface);
      return () => undefined;
    },
    check: () => undefined,
    probe: () => undefined,
  };
  return { port, surface: (): TuiSurface | undefined => surfaces.at(-1) };
};

const loadThrough = async (screenReader: boolean) => {
  const time = manualClock(NOW);
  const clock = turnTimers(time);
  const move = moving();
  const started = await start({ conversations: [CONVERSATION] }, { reopen: { kind: 'id', id: SESSION_ID }, now: time.now, timers: clock.timers, tuiSettings: settingsOf(screenReader), move: move.port });
  const { app } = started;
  await untilOutput(app, LOADING_ROW);
  const loaded = (): boolean => app.frames.some((shown) => shown.includes('the last answer'));
  for (let turn = 0; turn < 20 && !loaded(); turn += 1) {
    await vi.waitFor(() => expect(clock.waiting() > 0 || loaded()).toBe(true));
    clock.turn();
  }
  await untilOutput(app, 'the last answer');
  return { app, move };
};

const linesOf = (frames: readonly string[]): string[] => frames.flatMap((shown) => shown.split('\n').map((line) => line.trimEnd()));

const repeatedInARow = (said: readonly string[]): string[] => said.filter((line, index) => index > 0 && said[index - 1] === line);

describe('the wait facts while a conversation is loaded read the shown state, not the live one', () => {
  it('in the screen-reader display a loading line is said only when its count changes, and no other wait line is said during the load, in the output and in the handover notes', async () => {
    const { app, move } = await loadThrough(true);
    const said = linesOf(app.frames).filter((line) => LOADING.test(line) || OTHER_WAITS.test(line));
    const notes = (move.surface()?.snapshot()?.notes ?? []).map((note) => note.text).filter((text) => LOADING.test(text) || OTHER_WAITS.test(text));
    app.unmount();
    const dump = `said: ${JSON.stringify(said)}\nnotes: ${JSON.stringify(notes)}`;
    expect(said.filter((line) => OTHER_WAITS.test(line)), dump).toEqual([]);
    expect(repeatedInARow(said), dump).toEqual([]);
    expect(new Set(said).size, dump).toBe(said.length);
    expect(notes, dump).toEqual(said);
  });

  it('in fullscreen without the screen-reader display every frame of the load shows the loading row', async () => {
    const { app } = await loadThrough(false);
    const frames = [...app.frames];
    app.unmount();
    const firstLoading = frames.findIndex((shown) => shown.includes(LOADING_ROW));
    const loaded = frames.findIndex((shown) => shown.includes('the last answer'));
    const during = frames.slice(firstLoading, loaded).map((shown, index) => ({ index: firstLoading + index, shown })).filter(({ shown }) => !shown.includes(LOADING_ROW));
    expect(during.map(({ index, shown }) => `frame ${index}:\n${shown}`)).toEqual([]);
  });
});
