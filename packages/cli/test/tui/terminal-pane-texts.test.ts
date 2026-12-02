import { describe, expect, it } from 'vitest';
import { createKeyTable, DEFAULT_KEY_TABLE, KEYS } from '../../src/tui/keys/table.ts';
import {
  PANE_TOO_SLOW_CAUSE,
  TERMINAL_ENDED_HOST_STOPPED,
  TERMINAL_NEEDS_FULLSCREEN,
  TERMINAL_NOT_IN_SCREEN_READER,
  TERMINAL_NOT_ON_WINDOWS,
  TERMINAL_RULES_NOTICE,
  TERMINAL_STILL_RUNNING,
  TERMINAL_WINDOW_TOO_SMALL,
  approvalWaitingIndicator,
  couldNotStartTerminal,
  terminalEndedExit,
  terminalEndedSignal,
  terminalEndedUnexpectedly,
} from '../../src/tui/terminal-pane-texts.ts';

describe('the texts of the terminal pane (terminal-pane.md section 9, D12, D20)', () => {
  it.each<[string, string, string]>([
    ['row 5, exit', terminalEndedExit(0), 'Terminal ended (exit 0)'],
    ['row 5, exit with a code', terminalEndedExit(130), 'Terminal ended (exit 130)'],
    ['row 5, a named signal', terminalEndedSignal('SIGHUP'), 'Terminal ended (signal SIGHUP)'],
    ['row 5, a signal with no name (K1)', terminalEndedSignal('64'), 'Terminal ended (signal 64)'],
    ['K2', terminalEndedUnexpectedly('the relay stopped'), 'Terminal ended unexpectedly: the relay stopped'],
    ['U5', TERMINAL_ENDED_HOST_STOPPED, 'Terminal ended (the terminal host stopped)'],
    ['row 7', TERMINAL_STILL_RUNNING, 'A terminal is still running in this session; /terminal close ends it.'],
    ['row 13, scrollback mode', TERMINAL_NEEDS_FULLSCREEN, 'The terminal pane needs fullscreen: /tui fullscreen'],
    ['row 13, screen-reader mode', TERMINAL_NOT_IN_SCREEN_READER, 'The terminal pane is not available in screen-reader mode'],
    ['row 17', TERMINAL_RULES_NOTICE, "Your permission rules do not apply to commands typed in this terminal; the product's home and your keychains stay protected."],
    ['row 19', TERMINAL_NOT_ON_WINDOWS, 'The terminal pane is not available on Windows yet'],
    ['row 20', couldNotStartTerminal('no pty'), 'Could not start a terminal: no pty'],
    ['U4', TERMINAL_WINDOW_TOO_SMALL, 'The window is too small for the terminal pane'],
    ['D12a', PANE_TOO_SLOW_CAUSE, "the pane could not keep up with the terminal's output"],
  ])('%s', (_name, shown, expected) => {
    expect(shown).toBe(expected);
  });

  it('shows the approval indicator with the key of the toggle in force', () => {
    expect(approvalWaitingIndicator(DEFAULT_KEY_TABLE)).toBe('Approval waiting · ctrl+x t');
    const rebound = createKeyTable(KEYS.map((row) => (row.id === 'terminal.toggle' ? { ...row, default: ['ctrl+x y'] } : row)));
    expect(approvalWaitingIndicator(rebound)).toBe('Approval waiting · ctrl+x y');
  });
});
