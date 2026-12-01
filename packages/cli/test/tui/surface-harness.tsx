import { systemTiming } from '@momonga/foundation';
import { App } from '../../src/tui/app.tsx';
import type { AskedA11y } from '../../src/tui/screen/a11y.ts';
import type { ColourHost } from '../../src/tui/screen/theme.ts';
import type { TerminalState } from '../../src/tui/terminal/layer.ts';
import type { ScreenMode } from '../../src/tui/terminal/modes.ts';
import { fakeBackend } from '../fake-backend.ts';
import type { FakeBackendOptions } from '../fake-backend.ts';
import { renderObservable, settleAtOnce } from '../ink-helpers.ts';
import { fakeScreenTerminal } from './screen-fakes.ts';

export const DARK_REPLY = 'rgb:1e1e/1e1e/1e1e';
export const LIGHT_REPLY = 'rgb:ffff/ffff/ffff';
export const TRUECOLOR: ColourHost = { noColor: false, level: 3 };

const ANSI = /\u001b\[[0-9;:?]*[A-Za-z]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

export const plainLinesOf = (frame: string | undefined): string[] => (frame ?? '').split('\n').map((line) => line.replace(ANSI, '').trimEnd());

export const background = (red: number, green: number, blue: number): string => `\u001b[48;2;${red};${green};${blue}m`;

export const SURFACE_PAINT = {
  input: background(46, 46, 46),
  user: background(50, 50, 50),
  tool: background(37, 37, 37),
  chip: background(39, 39, 39),
  accentDark: background(127, 178, 201),
} as const;

export type SurfaceStart = {
  readonly reply: string | undefined;
  readonly colour?: ColourHost;
  readonly a11y?: AskedA11y;
  readonly backend?: FakeBackendOptions;
  readonly screen?: ScreenMode;
};

export const startSurfaces = ({ reply, colour = TRUECOLOR, a11y, backend: backendOptions = {}, screen = 'fullscreen' }: SurfaceStart) => {
  const backend = fakeBackend(backendOptions);
  const terminal = fakeScreenTerminal({ columns: 100, rows: 30, screen });
  let reported = reply;
  let seen: TerminalState | undefined;
  let shown: TerminalState | undefined;
  const state = (): TerminalState => {
    const inner = terminal.state();
    if (inner !== seen || shown?.backgroundColor !== reported) {
      seen = inner;
      shown = { ...inner, backgroundColor: reported };
    }
    return shown as TerminalState;
  };
  const app = renderObservable(
    <App
      backend={backend}
      terminal={{ ...terminal, state }}
      initialMode={undefined}
      now={Date.now}
      timers={settleAtOnce(systemTiming)}
      colour={colour}
      {...(a11y === undefined ? {} : { a11y })}
      onExit={() => undefined}
    />,
  );
  return {
    app,
    backend,
    terminal,
    report: (next: string | undefined): void => {
      reported = next;
      terminal.resize(100, 30);
    },
  };
};
