import { describe, expect, it, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { FRAME_BOUND_MS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { RECONNECTING_TEXT } from '../../src/tui/screen/waiting-row.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { realTuiPort } from './settings-screen-harness.tsx';
import { ask, begin, delta, inBuffer, onScreen } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const RESPONDING_ROW = /responding \d+s · esc to cancel/;
const PLAIN_WAITS = new Set(['waiting for the model', 'responding', RECONNECTING_TEXT]);
const waitLines = (lines: readonly string[]): string[] => lines.map((line) => line.trimEnd()).filter((line) => PLAIN_WAITS.has(line) || /^running \S/.test(line));
const dumpOf = (lines: readonly string[]): string => lines.map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n');
const childFrame = (event: Record<string, unknown>) => runFrame({ runId: 'child-1', ...event });

const DROPPED = {
  'agent.message.delta': { type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: 'child row 01\n\n' },
  'model.requested': { type: 'model.requested', attempt: 0, digest: 'd' },
  'run.status': { type: 'run.status', from: 'QUEUED', to: 'RUNNING' },
} as const;

const KEPT = { type: 'tool.started', callId: 'tc', idemKey: 'k1' } as const;
const KEPT_CALL = { type: 'tool.call', callId: 'tc', providerCallId: 'p', name: 'Bash', kind: 'execute', title: 'Bash: child', rawInput: {} } as const;

const reconnectedWithSubagent = async (screen: 'scrollback' | 'fullscreen', reader = false): Promise<ModedTerminalApp> => {
  const place = freshPlace();
  if (reader) writeSettings(place.userFile, { tui: { screenReader: true } });
  const { app } = await begin({ place, screen, size: { columns: 60, rows: 20 }, ports: { tuiSettings: await realTuiPort(place) } });
  await ask(app, QUESTION);
  await delta(app, 'm1', 'answer row 01\n\n');
  await inBuffer(app, 'answer row 01');
  const follow = app.backend.following();
  follow.onChildStarted('reviewer', 'child-1', 0, 'scripted-model', undefined);
  follow.onChildEvent(childFrame({ type: 'user.message', text: 'review it' }), 'reviewer');
  await app.type('', (lines) => onScreen(lines, 'reviewer'), 'the subagent is listed');
  if (!reader) await app.type('', (lines) => lines.some((line) => RESPONDING_ROW.test(line)), 'the waiting row says responding');
  follow.onReconnecting(1);
  if (reader) await inBuffer(app, RECONNECTING_TEXT);
  else await app.type('', (lines) => onScreen(lines, RECONNECTING_TEXT), 'the waiting row says reconnecting');
  return app;
};

const reconnectEnds = (app: ModedTerminalApp): Promise<string[]> =>
  app.type('', (lines) => !onScreen(lines, RECONNECTING_TEXT) && lines.some((line) => RESPONDING_ROW.test(line)), 'the waiting row says responding again');

describe('a subagent event that arrives after a reconnect ends the reconnecting wait', () => {
  it.each(Object.keys(DROPPED) as (keyof typeof DROPPED)[])('fullscreen: one subagent %s ends reconnecting and the waiting row says responding again', async (type) => {
    const app = await reconnectedWithSubagent('fullscreen');
    app.backend.following().onChildEvent(childFrame(DROPPED[type]), 'reviewer');
    const lines = await reconnectEnds(app);
    expect(onScreen(lines, RECONNECTING_TEXT), dumpOf(lines)).toBe(false);
  });

  it('scrollback: one subagent agent.message.delta ends reconnecting and the waiting row says responding again', async () => {
    const app = await reconnectedWithSubagent('scrollback');
    app.backend.following().onChildEvent(childFrame(DROPPED['agent.message.delta']), 'reviewer');
    const lines = await reconnectEnds(app);
    expect(onScreen(lines, RECONNECTING_TEXT), dumpOf(lines)).toBe(false);
  });

  it('screen reader: one subagent agent.message.delta says responding after reconnecting, before any later answer row', async () => {
    const app = await reconnectedWithSubagent('scrollback', true);
    app.backend.following().onChildEvent(childFrame(DROPPED['agent.message.delta']), 'reviewer');
    const expected = ['waiting for the model', 'responding', RECONNECTING_TEXT, 'responding'];
    await pollUntil(async () => waitLines(app.everyLine()).length >= expected.length, { description: 'the end of reconnecting is said', boundMs: FRAME_BOUND_MS }).catch(() => undefined);
    await app.settled();
    expect(waitLines(app.everyLine()), dumpOf(app.everyLine())).toEqual(expected);
    await delta(app, 'm2', 'answer row 02\n\n');
    await inBuffer(app, 'answer row 02');
    await app.settled();
    const lines = app.everyLine();
    expect(waitLines(lines), dumpOf(lines)).toEqual(expected);
    expect(lines.map((line) => line.trimEnd()).lastIndexOf('responding'), dumpOf(lines)).toBeLessThan(lines.findIndex((line) => line.includes('answer row 02')));
  });

  it('control: a subagent tool.started, which is folded, ends reconnecting', async () => {
    const app = await reconnectedWithSubagent('fullscreen');
    app.backend.following().onChildEvent(childFrame(KEPT_CALL), 'reviewer');
    app.backend.following().onChildEvent(childFrame(KEPT), 'reviewer');
    const lines = await app.type('', (shown) => !onScreen(shown, RECONNECTING_TEXT), 'reconnecting is gone');
    expect(onScreen(lines, RECONNECTING_TEXT), dumpOf(lines)).toBe(false);
  });
});
