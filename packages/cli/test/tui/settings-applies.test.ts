import { describe, expect, it } from 'vitest';
import { SETTING_READ_POINTS, SETTING_READ_POINT_KINDS, settingReadPointOf } from '@momonga/config';
import * as settingsScreen from '../../src/tui/settings-screen.tsx';
import { APPLIES_NEXT_DAEMON_START, APPLIES_NEXT_SESSION, SETTING_ROWS, appliesLaterOf } from '../../src/tui/settings-screen.tsx';

describe('the notice after a write comes from the table of the readers (R5.2.1, R5.3)', () => {
  it('shows nothing for a setting read per operation, applies from the next session for one read at the start, and applies when the daemon next starts for one a running daemon keeps', () => {
    expect(appliesLaterOf('verification.commands')).toBeUndefined();
    expect(appliesLaterOf('memory.forgetAfterDays')).toBeUndefined();
    expect(appliesLaterOf('network.httpsProxy')).toBeUndefined();
    expect(appliesLaterOf('tui.theme')).toBeUndefined();
    expect(appliesLaterOf('context.compactAt')).toBeUndefined();
    expect(appliesLaterOf('tui.mouse')).toBe('applies from the next session');
    expect(appliesLaterOf('daemon.startupStallMs')).toBe('applies when the daemon next starts');
  });

  it('gives the same answer with the table of the readers passed as without it', () => {
    for (const key of ['verification.commands', 'tui.mouse', 'daemon.startupStallMs']) expect(appliesLaterOf(key, SETTING_READ_POINTS)).toBe(appliesLaterOf(key));
  });

  it('states the three kinds of read point with their sentences', () => {
    expect(SETTING_READ_POINT_KINDS).toEqual(['operation', 'start', 'daemon-start']);
    expect(APPLIES_NEXT_SESSION).toBe('applies from the next session');
    expect(APPLIES_NEXT_DAEMON_START).toBe('applies when the daemon next starts');
  });

  it('follows the table: a reader that moves changes the notice', () => {
    expect(appliesLaterOf('verification.commands', { ...SETTING_READ_POINTS, verification: 'start' })).toBe('applies from the next session');
    expect(appliesLaterOf('verification.commands', { ...SETTING_READ_POINTS, verification: 'daemon-start' })).toBe('applies when the daemon next starts');
    expect(appliesLaterOf('tui.mouse', { ...SETTING_READ_POINTS, 'tui.mouse': 'operation' })).toBeUndefined();
  });

  it('has a read point for every setting the screen shows, and the screen holds no flag of its own', () => {
    for (const key of Object.keys(SETTING_ROWS)) expect(SETTING_READ_POINT_KINDS).toContain(settingReadPointOf(key, SETTING_READ_POINTS));
    for (const presentation of Object.values(SETTING_ROWS)) expect(presentation).not.toHaveProperty('appliesNow');
  });

  it('keeps no second label function beside appliesLaterOf', () => {
    expect(settingsScreen).not.toHaveProperty('appliesLabelOf');
  });
});
