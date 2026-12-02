import { chmodSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { momongaPaths } from '@momonga/foundation';
import { describe, expect, it, vi } from 'vitest';
import { nodeFiles } from '../../src/node-ports.ts';
import type { CliPorts } from '../../src/ports.ts';
import { createTuiBackend } from '../../src/tui/backend.ts';
import { SWITCH_CHUNK_ROWS } from '../../src/tui/screen/constants.ts';
import { createScreenInput } from '../../src/tui/screen/input.ts';
import { JUMP_TO_BOTTOM, JUMP_TO_BOTTOM_LABEL } from '../../src/tui/screen/transcript-view.tsx';
import type { KeyName, TerminalEvent } from '../../src/tui/terminal/events.ts';
import { fakeHandoverHost } from '../fake-handover-host.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { runView } from '../fake-backend.ts';
import { frame, runStarted, start } from '../tui-harness.tsx';
import { manualClock } from './screen-clock.ts';
import { SCRIPTED_MODEL, createTempDir } from '@momonga/testkit';

const plain = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const named = (name: KeyName, mods: Partial<typeof plain> = {}): TerminalEvent => ({ type: 'key', name, ...plain, ...mods });
const typed = (text: string, mods: Partial<typeof plain> = {}): TerminalEvent => ({ type: 'key', text, ...plain, ...mods });
const mouse = (kind: 'press' | 'release' | 'move', col: number, row: number): TerminalEvent => ({ type: 'mouse', kind, button: 'left', col, row, ...plain });
const wheel = (button: 'wheel-up' | 'wheel-down'): TerminalEvent => ({ type: 'mouse', kind: 'wheel', button, col: 1, row: 1, ...plain });

const linesOf = (text: string | undefined): string[] => (text ?? '').split('\n');

const FOOTER = /^\s*tokens: \d+ · context: /;

const IDLE = /^(?![\s\S]*esc to cancel)(?![\s\S]*enter: steer)[\s\S]*◇ manual/;

const numbered = (count: number, word = 'line'): string => Array.from({ length: count }, (_, index) => `${word} ${index}`).join('\n');

const startWith = async (size: { columns: number; rows: number; screen?: 'fullscreen' | 'scrollback' }, text: string, extra: Parameters<typeof start>[1] = {}) => {
  const started = await start({}, extra, size);
  await untilFrame(started.app, '◇ manual');
  await runStarted(started.backend, started.app, 'go');
  started.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text }));
  started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  started.backend.finish(runView());
  await untilFrame(started.app, IDLE);
  return started;
};

describe('the layout of the full screen', () => {
  it('fills the terminal exactly: the transcript from the top, the input box above the one footer row', async () => {
    const { app } = await start({}, {}, { columns: 80, rows: 12 });
    const lines = linesOf(await untilFrame(app, 'context: 0%'));
    expect(lines).toHaveLength(12);
    expect(lines[5]).toMatch(/^ ▭ project/);
    expect(lines[6]).toMatch(/^╭─+╮$/);
    expect(lines[7]).toMatch(/^│ Ask anything +│$/);
    expect(lines[8]).toMatch(/^│ +│$/);
    expect(lines[9]).toMatch(/^│ \+  ◇ manual +scripted-model   ↑  │$/);
    expect(lines[10]).toMatch(/^╰─+╯$/);
    expect(lines[11]).toMatch(/^  tokens: 0 · context: 0% +ctrl\+j: new line *$/);
    app.unmount();
  });

  it('keeps the input where it is when the transcript grows past the viewport, and shows the end of the transcript', async () => {
    const { app } = await startWith({ columns: 60, rows: 12 }, numbered(40));
    const lines = linesOf(app.lastFrame());
    expect(lines).toHaveLength(12);
    expect(lines.slice(1, 5).map((line) => line.replace(/ *[│█]$/, ''))).toEqual(Array.from({ length: 4 }, (_, index) => `line ${36 + index}`));
    expect(lines[7]).toMatch(/^│ Ask anything +│$/);
    expect(lines[9]).toContain('◇ manual');
    expect(lines[11]).toMatch(FOOTER);
    app.unmount();
  });

  it('gives the transcript one row at the smallest size', async () => {
    const { app } = await startWith({ columns: 20, rows: 7 }, numbered(9));
    const lines = linesOf(await untilFrame(app, (shown) => shown.startsWith('line 8')));
    expect(lines).toHaveLength(7);
    expect(lines.slice(0, 1).map((line) => line.replace(/ *[│█]$/, ''))).toEqual(['line 8']);
    expect(lines[2]).toMatch(/^│ Ask anything +│$/);
    expect(lines[4]?.startsWith('│ +  ◇ manual')).toBe(true);
    expect(lines[6]?.trim().startsWith('tokens: 0')).toBe(true);
    app.unmount();
  });

  it('draws nothing of its own while the terminal layer reports the window too small, and keeps its state', async () => {
    const { app, terminal } = await startWith({ columns: 60, rows: 12 }, numbered(3));
    terminal.shrink(true);
    await untilFrame(app, (shown) => shown.trim() === '');
    terminal.shrink(false);
    expect(linesOf(await untilFrame(app, 'line 2'))).toHaveLength(12);
    app.unmount();
  });

  it('puts the waiting row above the input while a run works and takes it from the viewport', async () => {
    const clock = manualClock(5000);
    const { app, backend } = await start({}, { now: clock.now, timers: clock.timers }, { columns: 60, rows: 12 });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    const lines = linesOf(await untilFrame(app, 'esc to cancel'));
    expect(lines).toHaveLength(12);
    expect(lines[3]).toBe('⠋ waiting for the model 0s · esc to cancel');
    expect(lines[4]).toMatch(/^ ▭ project/);
    expect(lines[5]).toMatch(/^╭─+╮$/);
    expect(lines[8]).toContain('◇ manual');
    expect(lines[10]).toMatch(FOOTER);
    expect(lines[11]).toBe('  enter: steer after the next tool call · tab: queue for …');
    app.unmount();
  });

  it('adds one blank row between the waiting row and the chips row when tall enough, and drops only the blank row when resized down', async () => {
    const clock = manualClock(5000);
    const { app, backend, terminal } = await start({}, { now: clock.now, timers: clock.timers }, { columns: 60, rows: 18 });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    const tall = linesOf(await untilFrame(app, 'esc to cancel'));
    const waitingIdx = tall.findIndex((line) => line.startsWith('⠋ waiting for the model'));
    expect(waitingIdx).toBeGreaterThanOrEqual(0);
    expect(tall[waitingIdx + 1]?.trim()).toBe('');
    expect(tall[waitingIdx + 2]).toMatch(/^ ▭ project/);

    terminal.resize(60, 12);
    const tight = linesOf(
      await untilFrame(app, (shown) => {
        const rows = linesOf(shown);
        const idx = rows.findIndex((line) => line.includes('waiting for the model'));
        return rows.length === 12 && idx >= 0 && /^ ▭ project/.test(rows[idx + 1] ?? '');
      }),
    );
    expect(tight.length).toBe(12);
    app.unmount();
  });

  it('shows a prompt panel in the place of the input box and gives it the rows it needs', async () => {
    const { app, backend } = await start({}, {}, { columns: 80, rows: 16 });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash ls', rawInput: { command: 'ls' } }));
    backend.emit(frame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'asks', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }], shown: { title: 'approval', input: {} } }));
    const lines = linesOf(await untilFrame(app, (now) => now.includes('Permission requested: Bash ls') && now.includes('to choose')));
    expect(lines).toHaveLength(16);
    expect(lines.filter((line) => line.includes('Ask anything'))).toEqual([]);
    expect(lines.slice(8, 15).map((line) => line.replace(/^│ /, '').replace(/ *│$/, ''))).toEqual([expect.stringMatching(/^╭─+╮$/), 'Permission requested: Bash ls', 'asks', '', '[ Allow once ]', '1-9 or enter to choose · left/right to move · ctrl+c: cancel the run', expect.stringMatching(/^╰─+╯$/)]);
    expect(lines[15]).toMatch(FOOTER);
    app.unmount();
  });

  it('fills the transcript in every frame when a panel shrinks, with no blank row above the panel', async () => {
    const { app, backend } = await start({}, {}, { columns: 60, rows: 16 });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: numbered(40) }));
    const askFor = (callId: string, approvalId: string, options: readonly unknown[]): void => {
      backend.emit(frame({ type: 'tool.call', callId, providerCallId: callId, name: 'Bash', kind: 'execute', title: `Bash ${callId}`, rawInput: { command: 'ls' } }));
      backend.emit(frame({ type: 'tool.permission.requested', approvalId, callId, subjectDigest: 'd', reason: 'asks', options, shown: { title: 'approval', input: {} } }));
    };
    const ALLOW = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
    const REJECT = { optionId: 'o3', name: 'Reject once', kind: 'reject_once' };
    askFor('c1', 'ap1', [ALLOW, REJECT, { optionId: 'o4', name: 'Always reject', kind: 'reject_always' }, { optionId: 'o5', name: 'Allow always', kind: 'allow_always' }, { optionId: 'o6', name: 'Skip', kind: 'reject_once' }, { optionId: 'o7', name: 'Stop', kind: 'reject_once' }]);
    askFor('c2', 'ap2', [ALLOW, REJECT]);
    await untilFrame(app, (now) => now.includes('Permission requested: Bash c1') && now.includes('to choose'));
    const before = app.frames.length;
    app.stdin.write(KEYS.enter);
    backend.emit(frame({ type: 'tool.permission.resolved', approvalId: 'ap1', optionId: 'o1' }));
    await untilFrame(app, (now) => now.includes('Permission requested: Bash c2') && now.includes('to choose'));
    for (const shown of app.frames.slice(before).map(linesOf)) {
      expect(shown).toHaveLength(16);
      expect(shown.filter((line) => line.trim() === '')).toEqual([]);
    }
    app.unmount();
  });

  it('lists main and the running subagents below the footer, one row each, with the hint of the keys', async () => {
    let now = 1000;
    const { app, backend } = await start({}, { now: () => now }, { columns: 60, rows: 30 });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    backend.following().onChildStarted('reviewer', 'child-1', 0, SCRIPTED_MODEL, undefined);
    now = 13_000;
    backend.following().onChildStarted('tester', 'child-2', 0, SCRIPTED_MODEL, undefined);
    const lines = linesOf(await untilFrame(app, 'tester · starting · 0s'));
    expect(lines).toHaveLength(30);
    expect(lines.slice(24)).toEqual([expect.stringMatching(FOOTER), expect.stringContaining('enter: steer after the next tool call'), '● main', '  reviewer · starting · 12s', '  tester · starting · 0s', 'down on an empty input: choose a view · enter: open']);
    backend.following().onChildEnded('reviewer', 'child-1', { kind: 'finished', run: runView({ id: 'child-1' }) });
    const after = linesOf(await untilFrame(app, (shown) => !shown.includes('reviewer')));
    expect(after.slice(25)).toEqual([expect.stringMatching(FOOTER), expect.stringContaining('enter: steer after the next tool call'), '● main', '  tester · starting · 0s', 'down on an empty input: choose a view · enter: open']);
    app.unmount();
  });

  it('shows a notice of the terminal layer as an entry of the transcript', async () => {
    const { app, terminal } = await start({}, {}, { columns: 80, rows: 12 });
    await untilFrame(app, '◇ manual');
    terminal.request({ type: 'notice', text: 'The paste was larger than 1 MiB and was not inserted.' });
    expect(linesOf(await untilFrame(app, 'The paste was larger'))[1]).toBe('The paste was larger than 1 MiB and was not inserted.');
    app.unmount();
  });
});

describe('the viewport on the screen', () => {
  const top = (app: Awaited<ReturnType<typeof start>>['app']): string => (linesOf(app.lastFrame())[1] ?? '').replace(/ *[│█]$/, '');

  it('scrolls by half a viewport, by three rows a wheel notch, to the top and back to the end, and marks the way back', async () => {
    const { app, terminal } = await startWith({ columns: 60, rows: 12 }, numbered(40));
    expect(top(app)).toBe('line 36');
    expect(terminal.emit(named('pageup'))).toBe(true);
    await untilFrame(app, 'line 34');
    expect(top(app)).toBe('line 34');
    expect(linesOf(app.lastFrame())[4]).toContain(JUMP_TO_BOTTOM);
    terminal.emit(wheel('wheel-up'));
    await untilFrame(app, 'line 31');
    expect(top(app)).toBe('line 31');
    terminal.emit(wheel('wheel-down'));
    await untilFrame(app, (shown) => !shown.includes('line 31'));
    expect(top(app)).toBe('line 34');
    terminal.emit(named('home', { ctrl: true }));
    await untilFrame(app, '> go');
    expect(top(app)).toBe('> go');
    terminal.emit(named('pagedown'));
    await untilFrame(app, (shown) => !shown.includes('> go'));
    expect(top(app)).toBe('line 1');
    expect(terminal.emit(named('end'))).toBe(true);
    await untilFrame(app, 'line 39');
    expect(app.lastFrame()).not.toContain(JUMP_TO_BOTTOM);
    terminal.emit(named('end'));
    expect(app.lastFrame()).toContain('line 39');
    app.unmount();
  });

  it('follows the end again after /clear, with no jump marker, when the view was scrolled', async () => {
    const { app, terminal, backend } = await startWith({ columns: 60, rows: 12 }, numbered(40));
    terminal.emit(named('pageup'));
    await untilFrame(app, JUMP_TO_BOTTOM);
    app.stdin.write('/clear');
    await untilFrame(app, '/clear');
    app.stdin.write(KEYS.enter);
    await backend.called('openSession');
    await untilFrame(app, (shown) => !shown.includes('line 34'));
    await runStarted(backend, app, 'again');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: numbered(30, 'fresh') }));
    await untilFrame(app, 'fresh 29');
    expect(app.lastFrame()).not.toContain(JUMP_TO_BOTTOM);
    app.unmount();
  });

  it('stays where it was scrolled to while the transcript grows, and follows the end again after the jump marker is clicked', async () => {
    const { app, terminal, backend } = await startWith({ columns: 60, rows: 12 }, numbered(40));
    terminal.emit(named('pageup'));
    await untilFrame(app, 'line 34');
    await runStarted(backend, app, 'more');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm2', text: 'fresh answer' }));
    await backend.called('openSession');
    await untilFrame(app, 'esc to cancel');
    expect((linesOf(app.lastFrame())[1] ?? '').startsWith('line 34')).toBe(true);
    expect(app.lastFrame()).not.toContain('fresh answer');
    const marker = linesOf(app.lastFrame()).findIndex((line) => line.includes(JUMP_TO_BOTTOM));
    terminal.emit(mouse('press', 3, marker + 1));
    await untilFrame(app, 'fresh answer');
    app.unmount();
  });

  it('pads jump to bottom with one space on each side at column 0 and keeps one blank row above the chips row while idle and busy, dropping the gap when resized down', async () => {
    const clock = manualClock(5000);
    const { app, terminal, backend } = await startWith({ columns: 60, rows: 18 }, numbered(40), { now: clock.now, timers: clock.timers });
    terminal.emit(named('pageup'));
    await untilFrame(app, JUMP_TO_BOTTOM_LABEL);
    const idleLines = linesOf(app.lastFrame());
    const idleMarker = idleLines.findIndex((line) => line.includes(JUMP_TO_BOTTOM));
    expect(idleMarker).toBeGreaterThanOrEqual(0);
    expect(idleLines[idleMarker]?.startsWith(JUMP_TO_BOTTOM_LABEL)).toBe(true);
    expect(idleLines[idleMarker + 1]?.trim()).toBe('');
    expect(idleLines[idleMarker + 2]).toMatch(/^ ▭ project/);

    await runStarted(backend, app, 'more');
    const busyLines = linesOf(await untilFrame(app, 'esc to cancel'));
    const busyMarker = busyLines.findIndex((line) => line.includes(JUMP_TO_BOTTOM));
    expect(busyMarker).toBeGreaterThanOrEqual(0);
    expect(busyLines[busyMarker]?.startsWith(JUMP_TO_BOTTOM_LABEL)).toBe(true);
    expect(busyLines[busyMarker + 1]).toMatch(/^⠋ waiting for the model/);
    expect(busyLines[busyMarker + 2]?.trim()).toBe('');
    expect(busyLines[busyMarker + 3]).toMatch(/^ ▭ project/);

    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilFrame(app, (shown) => !shown.includes('to cancel'));
    terminal.resize(60, 12);
    const tightLines = linesOf(
      await untilFrame(app, (shown) => {
        const rows = linesOf(shown);
        const idx = rows.findIndex((line) => line.includes(JUMP_TO_BOTTOM));
        return rows.length === 12 && idx >= 0 && /^ ▭ project/.test(rows[idx + 1] ?? '');
      }),
    );
    const tightMarker = tightLines.findIndex((line) => line.includes(JUMP_TO_BOTTOM));
    expect(tightLines[tightMarker]?.startsWith(JUMP_TO_BOTTOM_LABEL)).toBe(true);

    terminal.emit(mouse('press', 3, tightMarker + 1));
    await untilFrame(app, (shown) => !shown.includes(JUMP_TO_BOTTOM));
    app.unmount();
  });

  it('leaves the viewport keys to the editor while the input holds text, except the Ctrl chords', async () => {
    const { app, terminal } = await startWith({ columns: 60, rows: 12 }, numbered(40));
    app.stdin.write('draft');
    await untilFrame(app, 'draft');
    terminal.emit(named('pageup'));
    terminal.emit(named('home'));
    app.stdin.write('X');
    const edited = await untilFrame(app, 'Xdraft');
    expect(edited).not.toContain('> go');
    terminal.emit(named('end'));
    app.stdin.write('Y');
    await untilFrame(app, 'XdraftY');
    terminal.emit(named('home', { ctrl: true }));
    await untilFrame(app, '> go');
    app.unmount();
  });

  it('rewraps at the new width after a resize, keeps the entry at the top and no row wider than the terminal', async () => {
    const paragraph = Array.from({ length: 30 }, (_, index) => `word${index}`).join(' ');
    const { app, terminal } = await startWith({ columns: 60, rows: 12 }, `${paragraph}\n${numbered(30)}`);
    terminal.emit(named('home', { ctrl: true }));
    await untilFrame(app, '> go');
    terminal.emit(wheel('wheel-down'));
    await untilFrame(app, (shown) => !shown.includes('> go'));
    terminal.resize(30, 12);
    const narrow = linesOf(await untilFrame(app, (shown) => linesOf(shown).every((line) => line.length <= 30) && shown.includes('word')));
    expect(narrow).toHaveLength(12);
    expect(narrow[1]).toContain('word');
    terminal.resize(96, 12);
    const wide = linesOf(await untilFrame(app, (shown) => linesOf(shown).some((line) => line.length > 60) && shown.includes('word29')));
    expect(wide[1]).toContain('word29');
    expect(wide[2]?.startsWith('line 0')).toBe(true);
    app.unmount();
  });
});

describe('selection and copy on the screen', () => {
  it('copies the dragged text on release, says so in the footer until the next key, and clears the selection on Esc', async () => {
    const { app, terminal, backend } = await startWith({ columns: 80, rows: 12 }, 'alpha beta gamma\ndelta');
    terminal.emit(mouse('press', 7, 3));
    terminal.emit(mouse('move', 5, 4));
    terminal.emit(mouse('release', 5, 4));
    await backend.called('copy:beta gamma\ndelta');
    const copied = await untilFrame(app, 'Copied 16 characters');
    expect(linesOf(copied)[11]).toMatch(/^  tokens: 0 · context: 0% +Copied 16 characters *$/);
    expect(terminal.emit(named('escape'))).toBe(true);
    await untilFrame(app, (frame) => !frame.includes('Copied 16 characters') && /^  tokens: 0 · context: 0% +ctrl\+j: new line *$/.test(linesOf(frame)[11] ?? ''));
    terminal.emit(named('escape'));
    expect(backend.calls.filter((call) => call.startsWith('cancel:'))).toEqual([]);
    app.unmount();
  });

  it('selects the word under a double click and the line under a triple click', async () => {
    let now = 0;
    const { terminal, backend, app } = await startWith({ columns: 60, rows: 12 }, 'alpha beta gamma', { now: () => now });
    for (const kind of ['press', 'release', 'press', 'release'] as const) terminal.emit(mouse(kind, 8, 3));
    await backend.called('copy:beta');
    now += 100;
    terminal.emit(mouse('press', 8, 3));
    terminal.emit(mouse('release', 8, 3));
    await backend.called('copy:alpha beta gamma');
    app.unmount();
  });

  it('keeps the highlight and copies on Ctrl+Shift+C when copying on selection is turned off', async () => {
    const { app, terminal, backend } = await startWith({ columns: 80, rows: 12 }, 'alpha beta gamma', { copyOnSelect: false });
    terminal.emit(mouse('press', 1, 3));
    terminal.emit(mouse('move', 5, 3));
    terminal.emit(mouse('release', 5, 3));
    expect(backend.calls.filter((call) => call.startsWith('copy:'))).toEqual([]);
    expect(terminal.emit(typed('c', { ctrl: true, shift: true }))).toBe(true);
    await backend.called('copy:alpha');
    await untilFrame(app, 'Copied 5 characters');
    app.unmount();
  });

  it('opens a link on a click without movement and writes it as an OSC 8 link around its text', async () => {
    const { app, terminal, backend } = await startWith({ columns: 60, rows: 12 }, 'see https://example.test/page now');
    expect(app.lastFrame()).toContain('\u001b]8;;https://example.test/page\u0007https://example.test/page\u001b]8;;\u0007');
    terminal.emit(mouse('press', 8, 3));
    terminal.emit(mouse('release', 8, 3));
    await vi.waitFor(() => expect(backend.openedUrls).toEqual(['https://example.test/page']));
    expect(backend.calls.filter((call) => call.startsWith('copy:'))).toEqual([]);
    app.unmount();
  });

  it('makes no link of text that starts like a URL and does not parse, and a click on it opens nothing and throws nothing', async () => {
    const { app, terminal, backend } = await startWith({ columns: 60, rows: 12 }, 'see http://[ and https://example.test/page now');
    expect(app.lastFrame()).toContain('see http://[ and ');
    expect(app.lastFrame()).not.toContain('\u001b]8;;http://[');
    expect(() => {
      terminal.emit(mouse('press', 8, 3));
      terminal.emit(mouse('release', 8, 3));
    }).not.toThrow();
    terminal.emit(mouse('press', 20, 3));
    terminal.emit(mouse('release', 20, 3));
    await vi.waitFor(() => expect(backend.openedUrls).toEqual(['https://example.test/page']));
    app.unmount();
  });
});

describe('file links in the full screen', () => {
  const projectWith = (name: string): string => {
    const cwd = realpathSync(createTempDir());
    writeFileSync(path.join(cwd, name), '<html></html>');
    return cwd;
  };

  const answered = async (cwd: string, text: string) => {
    const started = await start({ session: { cwd }, fileLinksIn: { home: cwd } }, {}, { columns: 60, rows: 12 });
    await untilFrame(started.app, '◇ manual');
    await runStarted(started.backend, started.app, 'go');
    started.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text }));
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    started.backend.finish(runView());
    await untilFrame(started.app, IDLE);
    return started;
  };

  it('writes a file the answer names as an OSC 8 file link once the answer is complete, and a click opens it as a file', async () => {
    const cwd = projectWith('gomoku.html');
    const url = pathToFileURL(path.join(cwd, 'gomoku.html')).href;
    const { app, terminal, backend } = await answered(cwd, 'Open `gomoku.html` now');
    await untilFrame(app, `\u001b]8;;${url}\u0007gomoku.html\u001b]8;;\u0007`);
    terminal.emit(mouse('press', 8, 3));
    terminal.emit(mouse('release', 8, 3));
    await vi.waitFor(() => expect(backend.openUrlCalls.map((call) => ({ url: call.url.href, kind: call.kind }))).toEqual([{ url, kind: 'file' }]));
    app.unmount();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('a click on a file link whose file was deleted shows one note, opens nothing and throws nothing', async () => {
    const cwd = projectWith('gomoku.html');
    const file = path.join(cwd, 'gomoku.html');
    const { app, terminal, backend } = await answered(cwd, 'Open `gomoku.html` now');
    await untilFrame(app, `\u001b]8;;${pathToFileURL(file).href}\u0007`);
    rmSync(file);
    expect(() => {
      terminal.emit(mouse('press', 8, 3));
      terminal.emit(mouse('release', 8, 3));
    }).not.toThrow();
    await untilFrame(app, 'no longer exists');
    expect(backend.openUrlCalls).toEqual([]);
    app.unmount();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('a name that is no file stays plain text', async () => {
    const cwd = projectWith('gomoku.html');
    const { app } = await answered(cwd, 'Open `missing.html` now');
    expect(app.lastFrame()).toContain('Open missing.html now');
    expect(app.lastFrame()).not.toContain('\u001b]8;;file:');
    app.unmount();
    rmSync(cwd, { recursive: true, force: true });
  });
});

describe('the two screen modes', () => {
  const countOf = (text: string, word: string): number => text.split(word).length - 1;

  it('/tui names the mode, and a name it does not know changes nothing', async () => {
    const { app, terminal } = await start({}, {}, { columns: 80, rows: 12 });
    await untilFrame(app, '◇ manual');
    app.stdin.write('/tui');
    await untilFrame(app, '/tui');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'screen: fullscreen');
    app.stdin.write('/tui inline');
    await untilFrame(app, '/tui inline');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'unknown screen mode inline; available: fullscreen, scrollback');
    expect(terminal.screens).toEqual([]);
    app.unmount();
  });

  it('writes the whole conversation to the terminal in chunks of at most 200 rows when it switches to scrollback, and comes back', async () => {
    const { app, terminal } = await startWith({ columns: 60, rows: 12 }, numbered(450, 'row'));
    app.stdin.write('/tui scrollback');
    await untilFrame(app, '/tui scrollback');
    const switched = app.frames.length;
    app.stdin.write(KEYS.enter);
    await untilOutput(app, (shown) => shown.includes('row 449\n') && shown.includes('screen: scrollback'));
    expect(terminal.screens).toEqual(['scrollback']);
    const handed = app.frames.slice(switched);
    const steps = handed.map((shown) => countOf(shown, 'row ')).filter((step) => step > 0);
    expect(Math.max(...steps)).toBeLessThanOrEqual(SWITCH_CHUNK_ROWS);
    expect(steps.length).toBeGreaterThanOrEqual(Math.ceil(450 / SWITCH_CHUNK_ROWS));
    expect(steps.reduce((sum, step) => sum + step, 0)).toBe(450);
    const written = handed.join('');
    expect(written.indexOf('row 10\n')).toBeLessThan(written.indexOf('row 400\n'));
    expect(linesOf(app.lastFrame() ?? '').at(-1)).toMatch(FOOTER);
    app.stdin.write('/tui fullscreen');
    await untilFrame(app, '/tui fullscreen');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'screen: fullscreen');
    expect(terminal.screens).toEqual(['scrollback', 'fullscreen']);
    app.unmount();
  });

  it('in scrollback mode writes each settled entry once and keeps the open one in the live region', async () => {
    const { app, backend } = await start({}, {}, { columns: 60, rows: 12, screen: 'scrollback' });
    await untilFrame(app, '◇ manual');
    await runStarted(backend, app, 'go');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'streaming' }));
    await untilFrame(app, 'streaming');
    backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: ' answer' }));
    await untilFrame(app, 'streaming answer');
    const beforeEnd = app.frames.length;
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilFrame(app, IDLE);
    const wholeLines = (frames: readonly string[], line: string): number => frames.flatMap((shown) => linesOf(shown)).filter((shown) => shown.trimEnd() === line).length;
    expect(wholeLines(app.frames, '> go')).toBe(1);
    await untilFrame(app, () => wholeLines(app.frames.slice(beforeEnd), 'streaming answer') === 1);
    expect(wholeLines(app.frames.slice(beforeEnd), 'streaming answer')).toBe(1);
    expect(wholeLines(app.frames.slice(beforeEnd), 'streaming')).toBe(0);
    expect(linesOf(app.lastFrame()).at(-1)).toMatch(FOOTER);
    app.unmount();
  });

  it('follows a switch the terminal layer makes itself', async () => {
    const { app, terminal } = await startWith({ columns: 60, rows: 12 }, numbered(30));
    expect(linesOf(app.lastFrame())).toHaveLength(12);
    terminal.setScreen('scrollback');
    await untilFrame(app, (shown) => shown.includes('line 0\n') && shown.includes('line 29'));
    app.unmount();
  });
});

describe('the event path of the screen', () => {
  it('hands an event to the claims in the order of their priority and drops what nobody claims', () => {
    const input = createScreenInput();
    const seen: string[] = [];
    const stop = input.claim('transcript', (event) => (seen.push('transcript'), event.type === 'key' && 'name' in event && event.name === 'pageup'));
    input.claim('typing', (event) => (seen.push('typing'), event.type === 'mouse'));
    input.push([named('pageup'), typed('a'), mouse('press', 1, 1), typed('b')]);
    expect(seen).toEqual(['transcript', 'transcript', 'typing', 'transcript', 'typing', 'transcript', 'typing']);
    stop();
    input.push([named('pageup')]);
    expect(seen.at(-1)).toBe('typing');
    expect(seen).toHaveLength(8);
  });
});

describe('the clipboard of the TUI backend', () => {
  it('pipes the text to the clipboard program the host has and writes nothing to the terminal', async () => {
    const directory = createTempDir();
    try {
      const program = path.join(directory, 'pbcopy');
      writeFileSync(program, '');
      chmodSync(program, 0o755);
      const written: string[] = [];
      const piped: { file: string; args: readonly string[]; payload: string }[] = [];
      const capture = { write: (chunk: string | Uint8Array) => (written.push(String(chunk)), true) };
      const ports = { version: '1', env: { PATH: directory }, home: '/home/alice', cwd: '/home/alice', clock: { now: () => 0, sleep: async () => undefined }, stdout: capture, stderr: capture, terminal: { stdin: process.stdin, stdout: capture }, files: nodeFiles, handover: fakeHandoverHost() } as unknown as CliPorts;
      const backend = createTuiBackend(ports, momongaPaths('/home/alice', process.platform, process.env), {}, { load: async () => [], append: async () => undefined }, [], {
        pipe: async (file, args, payload) => void piped.push({ file, args, payload }),
        capture: async () => undefined,
        stop: () => undefined,
      });
      expect(await backend.copyToClipboard('héllo')).toEqual({ kind: 'copied', characters: 5 });
      expect(piped).toEqual([{ file: program, args: [], payload: 'héllo' }]);
      expect(written).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
