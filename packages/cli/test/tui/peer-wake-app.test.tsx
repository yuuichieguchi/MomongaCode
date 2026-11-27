import { describe, expect, it } from 'vitest';
import { SESSION, runView } from '../fake-backend.ts';
import { untilFrame } from '../ink-helpers.ts';
import { frame, runStarted, start } from '../tui-harness.tsx';

const READY_RE = /mode: \w+ \(shift\+tab\)/;
const BUSY_HINT = 'esc: stop';

const completedPeerFrames = (runId: string, senderName: string, prompt: string, reply: string) => [
  frame({
    type: 'user.message',
    runId,
    step: 0,
    text: prompt,
    peerSender: { sessionId: 'sess-peer', name: senderName, cwd: SESSION.cwd, tainted: false, trusted: true },
  }),
  frame({ type: 'agent.message.delta', runId, step: 1, text: reply }),
  frame({ type: 'run.status', runId, from: 'RUNNING', to: 'COMPLETED' }),
];

describe('TUI peer-triggered run catch-up', () => {
  it('replays an unseen peer-triggered root run that is already COMPLETED when inbox.changed arrives while idle', async () => {
    const { backend, app } = await start({}, {}, { columns: 140, rows: 40 });
    await runStarted(backend, app, 'initial prompt');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilFrame(app, (now) => !now.includes(BUSY_HINT) && READY_RE.test(now));

    backend.addExternalRun(
      runView({ id: 'run-peer-completed', status: 'COMPLETED', lastSeq: 3 }),
      completedPeerFrames('run-peer-completed', 'bob', 'apple -> elephant', 'Sent reply "tomato".'),
    );

    const shown = await untilFrame(app, (now) => now.includes('Sent reply "tomato".'));
    expect(shown).toContain('> initial prompt');
    expect(shown).toContain('← [from bob');
    expect(shown).toContain('Sent reply "tomato".');
    expect(backend.followed).toContain('run-peer-completed');
    app.unmount();
  });

  it('catches up unseen peer-triggered root runs when inbox.changed arrived while a run was busy', async () => {
    const { backend, app } = await start({}, {}, { columns: 140, rows: 40 });
    await runStarted(backend, app, 'send shiritori start');
    await untilFrame(app, BUSY_HINT);

    // Reply run arrives while current run is still active (busyRef === true).
    backend.addExternalRun(
      runView({ id: 'run-peer-while-busy', status: 'COMPLETED', lastSeq: 3 }),
      completedPeerFrames('run-peer-while-busy', 'bob', 'got your word!', 'Continued shiritori.'),
    );

    // Finish the active run; TUI must pick up the queued/pending external wake instead of dropping it.
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());

    const shown = await untilFrame(app, (now) => now.includes('Continued shiritori.'));
    expect(shown).toContain('> send shiritori start');
    expect(shown).toContain('← [from bob');
    expect(shown).toContain('Continued shiritori.');
    expect(backend.followed).toContain('run-peer-while-busy');
    app.unmount();
  });
});
