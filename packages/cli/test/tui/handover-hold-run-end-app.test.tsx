import { describe, expect, it, vi } from 'vitest';
import { afterMicrotasks } from '@momonga/testkit';
import type { TuiMovePort, TuiSurface } from '../../src/tui/handover.ts';
import { runView } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const READY = 'mode: manual';
const BUSY = 'esc to cancel';
const ROWS = ['answer row 01', 'answer row 02', 'answer row 03', 'answer row 04 last'];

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
  return {
    port,
    surface: (): TuiSurface => {
      const found = surfaces.at(-1);
      if (found === undefined) throw new Error('the app attached no surface');
      return found;
    },
  };
};

const deltaFrame = (text: string) => frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text });

const opened = async (screen: 'scrollback' | 'fullscreen') => {
  const move = moving();
  const started = await start({}, { move: move.port }, { columns: 80, rows: 30, screen });
  await untilFrame(started.app, READY);
  await runStarted(started.backend, started.app, 'one');
  started.backend.emit(deltaFrame(`${ROWS[0]}\n\n`));
  started.backend.emit(deltaFrame(`${ROWS[1]}\n\n`));
  await untilOutput(started.app, ROWS[1] ?? '');
  return { ...started, move };
};

const endWhileHeld = async ({ backend, move }: Awaited<ReturnType<typeof opened>>, whileHeld: () => Promise<void> = afterMicrotasks): Promise<void> => {
  await move.surface().suspend();
  backend.emit(deltaFrame(`${ROWS[2]}\n\n`));
  backend.emit(deltaFrame(ROWS[3] ?? ''));
  backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
  backend.finish(runView());
  await whileHeld();
  move.surface().resume();
};

const firstIndexes = (output: string): number[] => ROWS.map((row) => output.indexOf(row));

describe.each(['scrollback', 'fullscreen'] as const)('a run that ends while a handover attempt holds the screen, in %s mode, after the attempt fails', (screen) => {
  it('shows the answer last rows after the earlier ones and the run is over', async () => {
    const started = await opened(screen);
    await endWhileHeld(started);
    const idle = await untilFrame(started.app, (now) => now.includes(READY) && !now.includes(BUSY) && started.app.frames.join('\n').includes(ROWS[3] ?? ''));
    const output = started.app.frames.join('\n');
    started.app.unmount();
    const at = firstIndexes(output);
    expect(at.every((index, position) => index >= 0 && (position === 0 || index > (at[position - 1] ?? -1))), `output order ${JSON.stringify(at)}; last frame:\n${idle}`).toBe(true);
  });

  it('with a message queued before the attempt, the run it becomes is followed after the first ends, and its approval and waiting row are intact after resume', async () => {
    const started = await opened(screen);
    const { app, backend } = started;
    await type(app, 'two', '> two');
    app.stdin.write(KEYS.tab);
    await untilFrame(app, 'queued  two');
    backend.deliverInbox('row-1');
    backend.succeed('run-1', runView({ id: 'run-2', ordinal: 2, status: 'QUEUED', previousRunId: 'run-1' }));
    await endWhileHeld(started, () => vi.waitFor(() => expect(backend.followed).toContain('run-2')));
    backend.emit(frame({ runId: 'run-2', type: 'user.message', text: 'two', source: 'queue' }));
    backend.emit(frame({ runId: 'run-2', type: 'tool.call', callId: 'c2', providerCallId: 'p2', name: 'Bash', kind: 'execute', title: 'Bash: second', rawInput: {} }));
    backend.emit(frame({ runId: 'run-2', type: 'tool.permission.requested', approvalId: 'ap2', callId: 'c2', subjectDigest: 'd', reason: 'asks', options: [{ optionId: 'o1', name: 'Allow once', kind: 'allow_once' }], shown: { title: 'approval', input: {} } }));
    await untilFrame(app, (now) => now.includes('Permission requested: Bash: second') && now.includes('Allow once'));
    backend.emit(frame({ runId: 'run-2', type: 'tool.permission.resolved', approvalId: 'ap2', callId: 'c2', optionId: 'o1', decision: 'allow' }));
    const running = await untilFrame(app, /running Bash: second \d+s · esc to cancel/);
    const output = app.frames.join('\n');
    app.unmount();
    const at = firstIndexes(output);
    expect(at.every((index, position) => index >= 0 && (position === 0 || index > (at[position - 1] ?? -1))), `output order ${JSON.stringify(at)}; last frame:\n${running}`).toBe(true);
  });
});
