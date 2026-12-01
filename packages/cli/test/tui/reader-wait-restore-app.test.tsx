import { describe, expect, it, vi } from 'vitest';
import { afterMicrotasks } from '@momonga/testkit';
import type { RunEventFrame } from '../../src/client/runtime-client.ts';
import { HANDOVER_FORMAT } from '../../src/handover/record.ts';
import type { TuiRecord } from '../../src/handover/record.ts';
import type { TuiMovePort, TuiSnapshot, TuiSurface } from '../../src/tui/handover.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import type { FakeConversation } from '../fake-backend.ts';
import { TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { base, frame, runStarted, start, startStillStarting } from '../tui-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const READER: TuiSettingsPort = { initial: { theme: 'auto', notify: 'off', screenReader: true, reducedMotion: false, screen: 'fullscreen', mouse: true, copyOnSelect: true, attachFileMentions: true, promptSuggestions: true }, save: async () => undefined };
const SCREEN = { columns: 80, rows: 30, screen: 'fullscreen' } as const;
const PROMPT = 'go';

const moving = () => {
  const surfaces: TuiSurface[] = [];
  const port: TuiMovePort = { attach: (surface) => {
      surfaces.push(surface);
      return () => undefined;
    }, check: () => undefined, probe: () => undefined };
  return {
    port,
    surface: (): TuiSurface => {
      const found = surfaces.at(-1);
      if (found === undefined) throw new Error('the app attached no surface');
      return found;
    },
  };
};

const recordOf = (snapshot: TuiSnapshot | undefined): TuiRecord => {
  if (snapshot === undefined) throw new Error('the app gave no snapshot');
  return { format: HANDOVER_FORMAT, fromVersion: '1.2.3', toVersion: '1.2.4', ...snapshot };
};

const printedLines = (frames: readonly string[]): string[] => frames.flatMap((shown) => shown.split('\n').map((line) => line.trimEnd()));

const firstAt = (lines: readonly string[], text: string): number => lines.findIndex((line) => line === text);

const orderOf = (lines: readonly string[]): string[] => {
  const wanted = ['responding', 'running Bash: npm test', '✓ Bash: npm test', 'answer row 01'];
  return wanted.map((text) => ({ text, at: firstAt(lines, text) })).filter((found) => found.at >= 0).sort((left, right) => left.at - right.at).map((found) => found.text);
};

describe('the wait lines of the screen-reader display after a restore (S10)', () => {
  it('a restored conversation shows each wait line before the entry it announces, as it was live', async () => {
    const oldMove = moving();
    const old = await start({}, { move: oldMove.port, tuiSettings: READER }, SCREEN);
    await untilOutput(old.app, 'mode: manual');
    await runStarted(old.backend, old.app, PROMPT);
    const events: Record<string, unknown>[] = [
      { type: 'model.requested', attempt: 0, digest: 'd' },
      { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} },
      { type: 'tool.started', callId: 'c1', idemKey: 'k' },
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'npm test passed' },
      { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'answer row 01\n\n' },
    ];
    const emitted: RunEventFrame[] = events.map((event, index) => {
      const made = frame({ ...event, id: index + 1, seq: index + 1 });
      return { ...made, id: index + 1 };
    });
    for (const sent of emitted) old.backend.emit(sent);
    await untilOutput(old.app, 'answer row 01');
    const live = orderOf(printedLines([old.app.lastFrame() ?? '']));
    const given = oldMove.surface().snapshot();
    old.app.unmount();
    if (given === undefined) throw new Error('the old process gave no snapshot');
    const snapshot: TuiSnapshot = given;
    expect(live).toEqual(['running Bash: npm test', '✓ Bash: npm test', 'responding', 'answer row 01']);

    const conversation: FakeConversation = {
      session: { id: snapshot.session, createdAt: 1 },
      firstPrompt: PROMPT,
      runs: [{ id: base.runId, status: 'RUNNING', frames: [...emitted.map((sent) => ({ ...sent, data: { ...sent.data, sessionId: snapshot.session } }) as RunEventFrame)] }],
    };
    const freshMove = moving();
    const attached = Promise.withResolvers<void>();
    const fresh = await startStillStarting({ conversations: [conversation] }, { move: freshMove.port, tuiSettings: READER, adoption: { record: recordOf(snapshot), attached: () => attached.resolve() } }, SCREEN);
    await attached.promise;
    await untilOutput(fresh.app, 'answer row 01');
    const restoredLines = printedLines([fresh.app.lastFrame() ?? '']);
    const restored = orderOf(restoredLines);
    fresh.app.unmount();
    expect(restored, `restored screen:\n${restoredLines.join('\n')}\nrecorded notes: ${JSON.stringify(snapshot.notes)}`).toEqual(live);
  });

  it('a phase change folded while a handover attempt holds the screen has its wait line before its entry once the attempt resumes', async () => {
    const move = moving();
    const started = await start({}, { move: move.port, tuiSettings: READER }, SCREEN);
    await untilOutput(started.app, 'mode: manual');
    await runStarted(started.backend, started.app, PROMPT);
    await move.surface().suspend();
    started.backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} }));
    started.backend.emit(frame({ type: 'tool.started', callId: 'c1', idemKey: 'k' }));
    started.backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'npm test passed' }));
    started.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'answer row 01\n\n' }));
    move.surface().resume();
    const shown = await untilFrame(started.app, (now) => now.includes('answer row 01') && now.includes('running Bash: npm test') && now.split('\n').some((line) => line.trimEnd() === 'responding'));
    started.app.unmount();
    expect(orderOf(printedLines([shown])), `screen after resume:\n${shown}`).toEqual(['running Bash: npm test', '✓ Bash: npm test', 'responding', 'answer row 01']);
  });

  it('a record written the old way, with each wait line anchored at the event that started its phase, is restored as recorded: every note once, after that event entry, and every entry once', async () => {
    const events: Record<string, unknown>[] = [
      { type: 'model.requested', attempt: 0, digest: 'd' },
      { type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} },
      { type: 'tool.started', callId: 'c1', idemKey: 'k' },
      { type: 'tool.completed', callId: 'c1', status: 'completed', output: 'npm test passed' },
      { type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'answer row 01\n\n' },
    ];
    const frames: RunEventFrame[] = events.map((event, index) => ({ id: index + 1, event: String(event['type']), data: { ...base, ...event, id: index + 1, seq: index + 1 } }) as RunEventFrame);
    const conversation: FakeConversation = { session: { id: base.sessionId, createdAt: 1 }, firstPrompt: PROMPT, runs: [{ id: base.runId, frames }] };
    const record = recordOf({
      kind: 'tui',
      session: base.sessionId,
      lastSeq: { [base.runId]: 5 },
      neg: 'unknown',
      hint: 'ctrl+j',
      size: { columns: SCREEN.columns, rows: SCREEN.rows },
      view: { key: null, rowOffset: 0, following: true },
      toggles: { thoughts: {} },
      input: { text: '', cursor: 0, historyIndex: null, draft: '', pastes: [], pasteCount: 0 },
      attachments: [],
      notes: [
        { anchor: { runId: base.runId, seq: 2 }, kind: 'info', level: 'info', text: 'running Bash: npm test' },
        { anchor: { runId: base.runId, seq: 5 }, kind: 'info', level: 'info', text: 'responding' },
      ],
    });
    const move = moving();
    const attached = Promise.withResolvers<void>();
    const fresh = await startStillStarting({ conversations: [conversation] }, { move: move.port, tuiSettings: READER, adoption: { record, attached: () => attached.resolve() } }, SCREEN);
    await attached.promise;
    const shown = await untilFrame(fresh.app, (now) => now.includes('answer row 01') && now.includes('responding'));
    fresh.app.unmount();
    const lines = printedLines([shown]);
    const dump = `restored screen:\n${shown}`;
    expect(['running Bash: npm test', 'responding', '✓ Bash: npm test', '  npm test passed', 'answer row 01'].map((text) => lines.filter((line) => line === text).length), dump).toEqual([1, 1, 1, 1, 1]);
    expect(orderOf(lines), dump).toEqual(['✓ Bash: npm test', 'running Bash: npm test', 'answer row 01', 'responding']);
  });

  it('a handover attempt in the screen-reader display writes nothing while it holds the screen, records the wait line before its event, and draws each line once before its entry when it fails', async () => {
    const move = moving();
    const started = await start({}, { move: move.port, tuiSettings: { ...READER, initial: { ...READER.initial, screen: 'scrollback' } } }, { ...SCREEN, screen: 'scrollback' });
    const { app, backend } = started;
    await untilOutput(app, 'mode: manual');
    await runStarted(backend, app, PROMPT);
    await untilOutput(app, 'waiting for the model');
    await move.surface().suspend();
    const written = app.frames.length;
    const printedBefore = move.surface().snapshot()?.printed;
    const call = frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} });
    backend.emit(call);
    backend.emit(frame({ type: 'tool.started', callId: 'c1', idemKey: 'k' }));
    backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'npm test passed' }));
    const answer = frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'answer row 01\n\n' });
    backend.emit(answer);
    const notesOf = () => move.surface().snapshot()?.notes ?? [];
    await vi.waitFor(() => expect(notesOf().map((note) => note.text)).toContain('responding'));
    await afterMicrotasks();
    expect(app.frames.slice(written).filter((shown) => shown.trim() !== ''), 'frames with content written while the attempt held the screen').toEqual([]);
    const held = move.surface().snapshot();
    expect(held?.printed).toBe(printedBefore);
    const anchorOf = (text: string) => notesOf().find((note) => note.text === text)?.anchor?.seq ?? Number.POSITIVE_INFINITY;
    expect([anchorOf('running Bash: npm test') < call.id, anchorOf('responding') < answer.id], JSON.stringify(held?.notes)).toEqual([true, true]);
    move.surface().resume();
    await untilOutput(app, 'answer row 01');
    const after = printedLines(app.frames.slice(written));
    app.unmount();
    const dump = `after resume:\n${after.join('\n')}`;
    expect(['running Bash: npm test', '✓ Bash: npm test', 'responding', 'answer row 01'].map((text) => after.filter((line) => line === text).length), dump).toEqual([1, 1, 1, 1]);
    expect(orderOf(after), dump).toEqual(['running Bash: npm test', '✓ Bash: npm test', 'responding', 'answer row 01']);
  });
});
