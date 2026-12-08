import { HANDOVER_TERMINAL_ENV } from './constants.ts';
import type { HandoverTerminal, TerminalLayer } from './layer.ts';
import { isTerminalModeName, SCREEN_MODES } from './modes.ts';
import type { ScreenMode } from './modes.ts';
import type { NegotiationState } from './negotiation.ts';

const HANDOVER_TERMINAL_VERSION = 1;

export const handoverTerminalValue = (terminal: HandoverTerminal): string =>
  JSON.stringify({
    v: HANDOVER_TERMINAL_VERSION,
    screen: terminal.screen,
    modes: terminal.modes,
    ...(terminal.backgroundColor === undefined ? {} : { backgroundColor: terminal.backgroundColor }),
    ...(terminal.synchronizedOutput === true ? { synchronizedOutput: true } : {}),
  });

const isScreenMode = (value: unknown): value is ScreenMode => SCREEN_MODES.some((mode) => mode === value);

const jsonOf = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

export const parseHandoverTerminal = (value: string | undefined): HandoverTerminal | undefined => {
  if (value === undefined) return undefined;
  const parsed = jsonOf(value);
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const { v, screen, modes, backgroundColor, synchronizedOutput } = Object.fromEntries(Object.entries(parsed));
  if (v !== HANDOVER_TERMINAL_VERSION || !isScreenMode(screen) || !Array.isArray(modes)) return undefined;
  if (backgroundColor !== undefined && backgroundColor !== null && typeof backgroundColor !== 'string') return undefined;
  if (synchronizedOutput !== undefined && typeof synchronizedOutput !== 'boolean') return undefined;
  const names = modes.filter(isTerminalModeName);
  if (names.length !== modes.length) return undefined;
  return {
    screen,
    modes: names,
    ...(backgroundColor === undefined ? {} : { backgroundColor }),
    ...(synchronizedOutput === true ? { synchronizedOutput: true } : {}),
  };
};

export const takeHandoverTerminal = (env: Record<string, string | undefined>): HandoverTerminal | undefined => {
  const value = env[HANDOVER_TERMINAL_ENV];
  delete env[HANDOVER_TERMINAL_ENV];
  return parseHandoverTerminal(value);
};

type StartableLayer = Pick<TerminalLayer, 'adopt' | 'leaveEveryMode' | 'start'>;

export const startWithHandoverTerminal = (layer: StartableLayer, terminal: HandoverTerminal | undefined, negotiation: NegotiationState): 'adopted' | 'lost' => {
  if (terminal === undefined) {
    layer.leaveEveryMode();
    layer.start();
    return 'lost';
  }
  layer.adopt(terminal, negotiation);
  return 'adopted';
};

export const startFromHandover = (layer: StartableLayer, env: Record<string, string | undefined>, negotiation: NegotiationState): 'adopted' | 'lost' =>
  startWithHandoverTerminal(layer, takeHandoverTerminal(env), negotiation);
