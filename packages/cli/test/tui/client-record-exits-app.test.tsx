import { EventEmitter } from 'node:events';
import { render } from 'ink';
import { systemTiming } from '@momonga/foundation';
import { pollUntil } from '@momonga/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/tui/app.tsx';
import type { TuiOutcome } from '../../src/tui/app.tsx';
import { createScreenInput } from '../../src/tui/screen/input.ts';
import { TerminalFrame } from '../../src/tui/terminal/frame.tsx';
import { createInkStdin } from '../../src/tui/terminal/ink-stdin.ts';
import { createTerminalLayer } from '../../src/tui/terminal/layer.ts';
import { startRecorded, withClientRecordMethods } from '../client/client-fixtures.ts';
import { fakeBackend, runView } from '../fake-backend.ts';
import type { FakeBackendOptions } from '../fake-backend.ts';
import { KEYS, untilFrame, untilOutput } from '../ink-helpers.ts';
import { type } from '../tui-harness.tsx';

const ESC = '\u001b';
const NOW = 10_000_000_000;
const IDLE = /^(?![\s\S]*esc to cancel)[\s\S]*◇ \w+/;
const BOUND = { boundMs: 2000 };

const ofClient = (log: readonly string[]): string[] => log.filter((entry) => !entry.startsWith('opened:'));

const enter = async (app: Parameters<typeof type>[0], text: string): Promise<void> => {
  await type(app, text, text);
  app.stdin.write(KEYS.enter);
};

class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 30;
  written: string[] = [];
  write = (data: string, done?: () => void): boolean => {
    this.written.push(data);
    done?.();
    return true;
  };
}

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

const startOnLayer = (options: FakeBackendOptions = {}) => {
  const terminalInput = new EventEmitter();
  const processListeners = new Map<string, Set<() => void>>();
  const kills: string[] = [];
  const stdout = new FakeStdout();
  const inkStdin = createInkStdin();
  const input = createScreenInput();
  const layer = createTerminalLayer({
    input: { setRawMode: () => undefined, resume: () => undefined, pause: () => undefined, on: (event, listener) => terminalInput.on(event, listener), off: (event, listener) => terminalInput.off(event, listener) },
    output: { writeSync: () => undefined, size: () => ({ columns: stdout.columns, rows: stdout.rows }), onResize: () => () => undefined },
    process: {
      on: (event, listener) => void processListeners.set(event, new Set([...(processListeners.get(event) ?? []), listener])),
      off: (event, listener) => void processListeners.get(event)?.delete(listener),
      kill: (signal) => void kills.push(signal),
      deliverable: () => true,
    },
    timers: systemTiming,
    screen: 'scrollback',
    screenSetByUser: true,
    mouse: true,
    onFailure: (error) => {
      throw error;
    },
    onEvents: (events) => input.push(events),
  });
  layer.start();
  const log: string[] = [];
  const backend = withClientRecordMethods(fakeBackend(options), log);
  const outcomes: TuiOutcome[] = [];
  const instance = render(
    <TerminalFrame layer={layer}>
      <App backend={backend} terminal={{ state: layer.state, subscribe: layer.subscribe, subscribeScreen: layer.subscribeScreen, setScreen: layer.setScreen, setTitle: layer.setTitle, bell: layer.bell, desktopNotification: layer.desktopNotification, enable: layer.enable, disable: layer.disable, setKeysToChild: layer.setKeysToChild, input }} now={Date.now} timers={systemTiming} initialMode={undefined} onExit={(outcome) => outcomes.push(outcome)} />
    </TerminalFrame>,
    { stdin: inkStdin.stream, stdout: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, onRender: () => input.framed() },
  );
  closers.push(() => {
    instance.unmount();
    layer.close();
  });
  const feed = (text: string): boolean => terminalInput.emit('data', Buffer.from(text, 'utf8'));
  const shows = (text: string): Promise<void> => vi.waitFor(() => expect(stdout.written.join('')).toContain(text), { timeout: 3000 });
  const raise = (event: string): void => {
    for (const listener of [...(processListeners.get(event) ?? [])]) listener();
  };
  return { feed, shows, raise, kills, log, backend, outcomes, instance };
};

describe('the terminal UI and its client record at the other ways out (design §3.3, C2 row f)', () => {
  it('/clear before any session is open attaches nothing, and the first session attaches startup', async () => {
    const started = startRecorded({}, { now: () => NOW });
    await untilFrame(started.app, '◇ manual');
    await enter(started.app, '/clear');
    await enter(started.app, 'go');
    await untilOutput(started.app, '> go');
    await started.backend.called('openSession');
    started.backend.finish(runView());
    await untilFrame(started.app, IDLE);
    await pollUntil(() => ofClient(started.log).length > 0, { description: 'the attach of the first session', ...BOUND });
    expect(ofClient(started.log)).toEqual(['attach:startup:session-1']);
    expect(started.log.filter((entry) => entry.startsWith('attach:clear'))).toEqual([]);
    started.app.unmount();
  });

  it('sends no detach when a signal ends the process', async () => {
    const app = startOnLayer();
    await app.shows('◇ manual');
    app.feed('go');
    await app.shows('go');
    app.feed('\r');
    await app.backend.called('openSession');
    app.backend.finish(runView());
    await pollUntil(() => app.log.includes('attach:startup:session-1'), { description: 'the startup attach', ...BOUND });
    app.raise('SIGTERM');
    app.feed(`${ESC}[?1;2c`);
    await vi.waitFor(() => expect(app.kills).toEqual(['SIGTERM']), { timeout: 3000 });
    expect(app.log.filter((entry) => entry.startsWith('detach:'))).toEqual([]);
  });
});
