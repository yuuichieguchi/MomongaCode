import { describe, expect, it, vi } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { TITLE_ROW, realTuiPort } from './settings-screen-harness.tsx';
import { KITTY_ESCAPE, ask, begin, delta, emit, finish, inBuffer, onScreen } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const PLAIN_WAITS = new Set(['waiting for the model', 'responding', 'reconnecting to the daemon']);
const isWaitLine = (line: string): boolean => PLAIN_WAITS.has(line.trimEnd()) || /^running \S/.test(line.trimEnd()) || /^waiting for subagent /.test(line.trimEnd());
const waitLines = (lines: readonly string[]): string[] => lines.filter(isWaitLine).map((line) => line.trimEnd());
const rowOf = (lines: readonly string[], text: string): number => lines.findIndex((line) => line.trimEnd() === text);
const dumpOf = (lines: readonly string[]): string => `buffer:\n${lines.map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n')}`;
const repeatedInARow = (said: readonly string[]): string[] => said.filter((line, index) => index > 0 && said[index - 1] === line);

const started = async (reader: boolean, screen: 'scrollback' | 'fullscreen' = 'scrollback') => {
  const place = freshPlace();
  if (reader) writeSettings(place.userFile, { tui: { screenReader: true } });
  return begin({ place, screen, size: { columns: 60, rows: 20 }, ports: { tuiSettings: await realTuiPort(place) } });
};

const toggleScreenReader = async (app: ModedTerminalApp): Promise<void> => {
  await app.type('/config', (lines) => onScreen(lines, '/config'), 'the command is typed');
  await app.type(KEYS.enter, (lines) => onScreen(lines, TITLE_ROW), 'the settings screen opened');
  await app.type('Screen-reader display', (lines) => onScreen(lines, 'Screen-reader display'), 'the search finds the row');
  await app.type(KEYS.down, (lines) => lines.some((line) => /› Screen-reader display|selected: Screen-reader display/.test(line)), 'the row is selected');
  const valueOf = (lines: readonly string[]): string => lines.map((line) => /Screen-reader display\s{2,}(on|off)$/.exec(line)?.[1]).find((value) => value !== undefined) ?? '';
  const before = valueOf(app.screen());
  await app.type(before === 'on' ? KEYS.left : KEYS.right, (lines) => valueOf(lines) !== '' && valueOf(lines) !== before, 'the value changed');
  await app.type(KITTY_ESCAPE, () => true, 'the search is cleared');
  await app.type(KITTY_ESCAPE, (lines) => !onScreen(lines, TITLE_ROW), 'the settings screen closed');
};

describe('the wait lines of the screen-reader display (S10)', () => {
  it('a shell command typed with ! has its wait line above its own entry and output, once', async () => {
    const { app } = await started(true);
    await app.type('!ls', (lines) => onScreen(lines, '! ls') || onScreen(lines, '!ls'), 'the shell draft is typed');
    await app.type(KEYS.enter, () => true, 'the command is run');
    await inBuffer(app, 'out of ls');
    await app.settled();
    const lines = app.everyLine();
    expect(waitLines(lines), dumpOf(lines)).toEqual(['running ! ls']);
    expect(rowOf(lines, 'running ! ls'), dumpOf(lines)).toBeLessThan(rowOf(lines, '✓ ! ls'));
  });

  it('a reconnect while responding says reconnecting once, then responding once again when it ends, never the same line twice in a row, and the first responding stands above the answer', async () => {
    const { app } = await started(true);
    await ask(app, QUESTION);
    await delta(app, 'm1', 'answer row 01\n\n');
    await inBuffer(app, 'answer row 01');
    app.backend.following().onReconnecting(1);
    await inBuffer(app, 'reconnecting to the daemon');
    await delta(app, 'm1', 'answer row 02\n\n');
    await finish(app);
    await inBuffer(app, 'answer row 02');
    await app.settled();
    const lines = app.everyLine();
    const said = waitLines(lines);
    expect(said, dumpOf(lines)).toEqual(['waiting for the model', 'responding', 'reconnecting to the daemon', 'responding']);
    expect(repeatedInARow(said), dumpOf(lines)).toEqual([]);
    expect(rowOf(lines, 'responding'), dumpOf(lines)).toBeLessThan(rowOf(lines, 'answer row 01'));
  });

  it('two tools running: one line per change of the text, each line of a tool call above that tool entry', async () => {
    const { app } = await started(true);
    await ask(app, QUESTION);
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: one', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'c1', idemKey: 'k1' });
    await emit(app, { type: 'tool.call', callId: 'c2', providerCallId: 'p2', name: 'Bash', kind: 'execute', title: 'Bash: two', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'c2', idemKey: 'k2' });
    await emit(app, { type: 'tool.completed', callId: 'c2', status: 'completed', output: 'two done' });
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'one done' });
    await finish(app);
    await inBuffer(app, 'one done');
    await app.settled();
    const lines = app.everyLine();
    const said = waitLines(lines);
    expect(said, dumpOf(lines)).toEqual(['waiting for the model', 'running Bash: one', 'running Bash: two +1', 'running Bash: one']);
    expect(repeatedInARow(said), dumpOf(lines)).toEqual([]);
    expect(rowOf(lines, 'running Bash: one'), dumpOf(lines)).toBeLessThan(rowOf(lines, '✓ Bash: one'));
    expect(rowOf(lines, 'running Bash: two +1'), dumpOf(lines)).toBeLessThan(rowOf(lines, '✓ Bash: two'));
  });

  it('the display switched on mid-answer omits responding after the printed rows and resumes on the next phase change; switched on during model wait says it once', async () => {
    const { app } = await started(false);
    await ask(app, QUESTION);
    await delta(app, 'm1', 'answer row 01\n\n');
    await inBuffer(app, 'answer row 01');
    await toggleScreenReader(app);
    await delta(app, 'm1', 'answer row 02\n\n');
    await inBuffer(app, 'answer row 02');
    await app.settled();
    expect(waitLines(app.everyLine()), dumpOf(app.everyLine())).toEqual([]);
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: next', rawInput: {} });
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'next out' });
    await delta(app, 'm2', 'answer row 03\n\n');
    await finish(app);
    await inBuffer(app, 'answer row 03');
    await app.settled();
    expect(waitLines(app.everyLine()), dumpOf(app.everyLine())).toEqual(['running Bash: next', 'responding']);

    const { app: modelApp } = await started(false);
    await ask(modelApp, QUESTION);
    await toggleScreenReader(modelApp);
    await delta(modelApp, 'm1', 'answer row 04\n\n');
    await finish(modelApp);
    await inBuffer(modelApp, 'answer row 04');
    await modelApp.settled();
    expect(waitLines(modelApp.everyLine()), dumpOf(modelApp.everyLine())).toEqual(['waiting for the model', 'responding']);
  });

  it('switched off after a run stops further wait lines', async () => {
    const { app } = await started(true);
    await ask(app, QUESTION);
    await delta(app, 'm1', 'answer row 01\n\n');
    await finish(app);
    await inBuffer(app, 'answer row 01');
    await toggleScreenReader(app);
    await ask(app, 'second');
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: after', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'c1', idemKey: 'k1' });
    await delta(app, 'm2', 'answer row 02\n\n');
    await finish(app);
    await inBuffer(app, 'answer row 02');
    expect(waitLines(app.everyLine()), dumpOf(app.everyLine())).toEqual(['waiting for the model', 'responding']);
  });

  it.each(['scrollback', 'fullscreen'] as const)('in %s mode without the screen-reader display no wait line is printed into the conversation; the text is only on the waiting row right above the input box', async (screen) => {
    const { app } = await started(false, screen);
    await ask(app, QUESTION);
    await emit(app, { type: 'model.requested', attempt: 0, digest: 'd' });
    await emit(app, { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'c1', idemKey: 'k' });
    const running = await app.type('', (lines) => lines.some((line) => line.includes('running Bash: npm test') && line.includes('esc to cancel')), 'the waiting row names the tool');
    const waitingRow = running.findIndex((line) => line.includes('running Bash: npm test') && line.includes('esc to cancel'));
    expect(running[waitingRow + 1]?.trim(), dumpOf(running)).toBe('');
    expect(running[waitingRow + 2]?.startsWith(' ▭ '), dumpOf(running)).toBe(true);
    expect(running[waitingRow + 3]?.startsWith('╭'), dumpOf(running)).toBe(true);
    await emit(app, { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'npm test passed' });
    await delta(app, 'm1', 'answer row 01\n\n');
    const responding = await app.type('', (lines) => lines.some((line) => /responding \d+s · esc to cancel/.test(line)), 'the waiting row says responding');
    const respondingRow = responding.findIndex((line) => /responding \d+s · esc to cancel/.test(line));
    expect(responding[respondingRow + 1]?.trim(), dumpOf(responding)).toBe('');
    expect(responding[respondingRow + 2]?.startsWith(' ▭ '), dumpOf(responding)).toBe(true);
    expect(responding[respondingRow + 3]?.startsWith('╭'), dumpOf(responding)).toBe(true);
    await finish(app);
    await app.type('', (lines) => !lines.some((line) => line.includes('esc to cancel')), 'the run is over');
    const lines = app.everyLine();
    expect(waitLines(lines), dumpOf(lines)).toEqual([]);
  });

  it('a shown subagent conversation gets no wait line of its own, and the main conversation lines are not printed into it', async () => {
    const { app } = await started(true);
    await ask(app, QUESTION);
    await delta(app, 'm1', 'main row 01\n\n');
    const follow = app.backend.following();
    follow.onChildStarted('reviewer', 'child-1', 0, 'scripted-model', undefined);
    follow.onChildEvent(runFrame({ runId: 'child-1', type: 'user.message', text: 'review it' }), 'reviewer');
    await app.type('', (lines) => onScreen(lines, 'reviewer'), 'the subagent is listed');
    await app.type(KEYS.down, () => true, 'the list is entered');
    await app.type(KEYS.down, () => true, 'the subagent is chosen');
    await app.type(KEYS.enter, (lines) => onScreen(lines, 'reviewer · starting (shown)'), 'the subagent is shown');
    follow.onChildEvent(runFrame({ runId: 'child-1', type: 'model.requested', attempt: 0, digest: 'd' }), 'reviewer');
    follow.onChildEvent(runFrame({ runId: 'child-1', type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: 'child row 01\n\n' }), 'reviewer');
    await inBuffer(app, 'child row 01');
    await emit(app, { type: 'tool.call', callId: 'mt', providerCallId: 'p', name: 'Bash', kind: 'execute', title: 'Bash: main tool', rawInput: {} });
    await emit(app, { type: 'tool.started', callId: 'mt', idemKey: 'k' });
    await app.settled();
    const lines = app.everyLine();
    expect(waitLines(lines.slice(rowOf(lines, '> review it'))), dumpOf(lines)).toEqual([]);
  });

  it('on run start the initial waiting for the model line is printed once and after the > prompt across QUEUED -> RUNNING -> model.requested', async () => {
    const { app } = await started(true);
    await ask(app, QUESTION);
    await emit(app, { type: 'run.status', from: 'QUEUED', to: 'RUNNING' });
    await emit(app, { type: 'model.requested', attempt: 0, digest: 'd' });
    await delta(app, 'm1', 'answer row 01\n\n');
    await finish(app);
    await inBuffer(app, 'answer row 01');
    await app.settled();
    const lines = app.everyLine();
    expect(waitLines(lines), dumpOf(lines)).toEqual(['waiting for the model', 'responding']);
    expect(rowOf(lines, `> ${QUESTION}`), dumpOf(lines)).toBeLessThan(rowOf(lines, 'waiting for the model'));
  });
});
