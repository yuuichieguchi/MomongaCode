import { describe, expect, it, vi } from 'vitest';
import { afterMicrotasks } from '@momonga/testkit';
import type { TuiMovePort, TuiSurface } from '../../src/tui/handover.ts';
import { TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import type { ModedTerminalApp } from './terminal-app.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import { realTuiPort } from './settings-screen-harness.tsx';
import { ask, begin, firstViolations, inBuffer } from './scrollback-live-region-support.tsx';
import type { Watched } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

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

type Held = { app: ModedTerminalApp; watched: Watched; during: string };

const escaped = (bytes: string): string => JSON.stringify(bytes);

const heldThrough = async (screenReader: boolean, screen: 'scrollback' | 'fullscreen'): Promise<Held> => {
  const place = freshPlace();
  if (screenReader) writeSettings(place.userFile, { tui: { screenReader: true } });
  const move = moving();
  const { app, watched } = await begin({ place, screen, size: { columns: 60, rows: 20 }, ports: { tuiSettings: await realTuiPort(place), move: move.port } });
  await ask(app, 'tell me');
  if (screenReader) await app.settled();
  else await app.type('', (lines) => lines.some((line) => line.includes('esc to cancel')), 'the waiting row is drawn');
  await move.surface().suspend();
  const from = app.bytes().length;
  const answer = runFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: 'answer row 01\n\n' });
  app.backend.emit(runFrame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Bash', kind: 'execute', title: 'Bash: npm test', rawInput: {} }));
  app.backend.emit(runFrame({ type: 'tool.started', callId: 'c1', idemKey: 'k' }));
  app.backend.emit(runFrame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'npm test passed' }));
  app.backend.emit(answer);
  await vi.waitFor(() => expect(Object.values(move.surface().snapshot()?.lastSeq ?? {}).some((seq) => seq >= answer.id)).toBe(true));
  if (screenReader) await vi.waitFor(() => expect((move.surface().snapshot()?.notes ?? []).map((note) => note.text)).toContain('responding'));
  await afterMicrotasks();
  const during = app.bytes().slice(from);
  move.surface().resume();
  await inBuffer(app, 'answer row 01');
  if (screenReader) await app.settled();
  return { app, watched, during };
};

describe('an update handover attempt that holds the screen while run events arrive, on the real renderer', () => {
  it('in the screen-reader display nothing is written during the hold, and after resume each wait line is printed once before its entry', async () => {
    const { app, watched, during } = await heldThrough(true, 'scrollback');
    const lines = app.everyLine().map((line) => line.trimEnd());
    const dump = `bytes during the hold: ${escaped(during)}\nbuffer:\n${lines.map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n')}`;
    expect(during, dump).toBe('');
    const texts = ['running Bash: npm test', '✓ Bash: npm test', 'responding', 'answer row 01'];
    expect(texts.map((text) => lines.filter((line) => line === text).length), dump).toEqual([1, 1, 1, 1]);
    const at = texts.map((text) => lines.indexOf(text));
    expect(at.every((index, position) => position === 0 || index > (at[position - 1] ?? -1)), dump).toBe(true);
    expect(app.screen().at(-1), dump).toBe('');
    expect(firstViolations(watched)).toEqual([]);
  });

});
