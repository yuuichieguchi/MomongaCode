import { describe, expect, it } from 'vitest';
import { searchBoxOf } from './settings-screen-harness.tsx';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { command, freshPlace, press, startAt, stored, writeSettings } from './settings-harness.tsx';
import type { Started } from './settings-harness.tsx';

const open = (started: Started): Promise<string> => command(started, '/config', 'Search settings…');

const openRow = async (started: Started, label: string, shown: string): Promise<string> => {
  await press(started, label, (frame) => searchBoxOf(frame).startsWith(label));
  return press(started, KEYS.enter, shown);
};

const asksFirst = (frame: string): boolean => frame.includes('Remove') && frame.includes('› 1. No');

const PRICE = { provider: 'acme', model: 'big-1', effectiveFrom: '2026-11-01', inputPerMTok: 1.5, outputPerMTok: 6, currency: 'USD' };

describe('the delete key of the /config collections that go through the shared removal, as on main', () => {
  it('a map entry (environment variables) is removed only after Yes', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { env: { FOO: 'bar', KEEP: 'yes' } });
    const started = await startAt(place);
    await open(started);
    await openRow(started, 'Environment variables', 'Environment variables (user)');
    await press(started, '1', '› 1. FOO=bar');
    await press(started, KEYS.delete, asksFirst);
    await press(started, KEYS.enter, '› 1. FOO=bar');
    expect(stored(place.userFile)).toEqual({ env: { FOO: 'bar', KEEP: 'yes' } });
    await press(started, KEYS.delete, asksFirst);
    await press(started, '2', '› 2. Yes');
    await press(started, KEYS.enter, (frame) => !frame.includes('FOO=bar') && frame.includes('KEEP=yes'));
    expect(stored(place.userFile)).toEqual({ env: { KEEP: 'yes' } });
    started.app.unmount();
  }, TUI_TEST_TIMEOUT_MS);

  it('a form entry (prices) is removed only after Yes', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { pricing: [PRICE] });
    const started = await startAt(place);
    await open(started);
    await openRow(started, 'Prices', '1. acme/big-1');
    await press(started, KEYS.delete, asksFirst);
    await press(started, KEYS.enter, '1. acme/big-1');
    expect(stored(place.userFile)).toEqual({ pricing: [PRICE] });
    await press(started, KEYS.delete, asksFirst);
    await press(started, '2', '› 2. Yes');
    await press(started, KEYS.enter, (frame) => !frame.includes('acme/big-1') && frame.includes('Add'));
    expect(stored(place.userFile)).toEqual({});
    started.app.unmount();
  }, TUI_TEST_TIMEOUT_MS);

  it('an approval by folder is withdrawn with the delete key only after Yes', async () => {
    const place = freshPlace();
    const digest = 'a'.repeat(64);
    writeSettings(place.userFile, { projectApprovals: { '/work/a': { mandate: digest }, '/work/b': { mandate: digest } } });
    const started = await startAt(place);
    await open(started);
    await openRow(started, 'Approvals by folder', '/work/a  mandate approved');
    await press(started, KEYS.delete, 'Withdraw the approvals of /work/a?');
    await press(started, KEYS.enter, '/work/b  mandate approved');
    expect(stored(place.userFile)).toEqual({ projectApprovals: { '/work/a': { mandate: digest }, '/work/b': { mandate: digest } } });
    await press(started, KEYS.delete, 'Withdraw the approvals of /work/a?');
    await press(started, `${KEYS.down}${KEYS.enter}`, (frame) => frame.includes('/work/b  mandate approved') && !frame.includes('/work/a  mandate'));
    expect(stored(place.userFile)).toEqual({ projectApprovals: { '/work/b': { mandate: digest } } });
    started.app.unmount();
  }, TUI_TEST_TIMEOUT_MS);
});
