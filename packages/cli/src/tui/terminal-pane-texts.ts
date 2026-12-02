import type { KeyTable } from './keys/table.ts';

export const terminalEndedExit = (code: number): string => `Terminal ended (exit ${code})`;

export const terminalEndedSignal = (signal: string): string => `Terminal ended (signal ${signal})`;

export const terminalEndedUnexpectedly = (cause: string): string => `Terminal ended unexpectedly: ${cause}`;

export const TERMINAL_ENDED_HOST_STOPPED = 'Terminal ended (the terminal host stopped)';

export const TERMINAL_STILL_RUNNING = 'A terminal is still running in this session; /terminal close ends it.';

export const TERMINAL_NEEDS_FULLSCREEN = 'The terminal pane needs fullscreen: /tui fullscreen';

export const TERMINAL_NOT_IN_SCREEN_READER = 'The terminal pane is not available in screen-reader mode';

export const TERMINAL_RULES_NOTICE = "Your permission rules do not apply to commands typed in this terminal; the product's home and your keychains stay protected.";

export const TERMINAL_NOT_ON_WINDOWS = 'The terminal pane is not available on Windows yet';

export const couldNotStartTerminal = (cause: string): string => `Could not start a terminal: ${cause}`;

export const TERMINAL_WINDOW_TOO_SMALL = 'The window is too small for the terminal pane';

export const PANE_TOO_SLOW_CAUSE = "the pane could not keep up with the terminal's output";

export const approvalWaitingIndicator = (keys: KeyTable): string => `Approval waiting · ${keys.keyHint('terminal.toggle')}`;
