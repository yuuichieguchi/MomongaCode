import { describe, expect, it, vi } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { columnOf } from './screen-fakes.ts';
import { inputLineOf } from './keys-shown-screen.tsx';
import type { AtRealTiming } from './keys-shown-screen.tsx';
import { freshPlace } from './settings-harness.tsx';
import { CHAT_FOOTER, begin, chatShown, closeSettings, openSettings, settingsOpen } from './settings-screen-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const ESC = '\u001b';
const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
const click = (col: number, row: number): string => `${ESC}[<0;${col};${row}M${ESC}[<0;${col};${row}m`;

const openedAndClosed = async (screen: 'fullscreen' | 'scrollback'): Promise<AtRealTiming> => {
  const driver = await begin(freshPlace(), { screen: { screen, columns: 100, rows: 30 } });
  await openSettings(driver);
  await closeSettings(driver);
  return driver;
};

for (const screen of ['fullscreen', 'scrollback'] as const) {
  describe(`after the settings screen was open and is closed, in ${screen}, the shared regions and routes act as before`, () => {
    it('draws the header, the input box and the footer again, and the editor takes typed text, ← and →', async () => {
      const driver = await openedAndClosed(screen);
      const frame = driver.frameNow();
      expect(frame).toContain(CHAT_FOOTER);
      expect(inputLineOf(frame, 100, screen).trimEnd()).toBe('Ask anything');
      await driver.step('abc', (shown) => inputLineOf(shown, 100, screen).trimEnd() === 'abc');
      await driver.step(`${KEYS.left}${KEYS.left}x`, (shown) => inputLineOf(shown, 100, screen).trimEnd() === 'axbc');
      driver.app.unmount();
    });

    it('opens the slash menu on / and closes it on Esc (menu route)', async () => {
      const driver = await openedAndClosed(screen);
      await driver.step('/con', (shown) => shown.includes('› /config'));
      await driver.step(KEYS.escape, (shown) => !shown.includes('› /config') && inputLineOf(shown, 100, screen).trimEnd() === '/con');
      driver.app.unmount();
    });

    it('enters the shell draft on ! (shell route)', async () => {
      const driver = await openedAndClosed(screen);
      await driver.step('!', (shown) => shown.includes('! shell: output goes to the model'));
      driver.app.unmount();
    });

    it('sends a message with Enter and draws it in the transcript (transcript region)', async () => {
      const driver = await openedAndClosed(screen);
      const sinceClosed = driver.mark();
      const messageRows = (): number => sinceClosed().flatMap((shown) => columnOf(shown, 100, screen)).filter((row) => row.trim() === '> hello after settings').length;
      await driver.submit('hello after settings');
      await driver.until(() => driver.backend.started.length === 1 && messageRows() >= 1, 'the run started and the message is written');
      await driver.settled();
      if (screen === 'fullscreen') expect(driver.frameNow()).toContain('hello after settings');
      else expect(messageRows()).toBe(1);
      expect(settingsOpen(driver.frameNow())).toBe(false);
      driver.app.unmount();
    });

    it('opens and closes another list overlay at the bottom with the chat above it (overlay route, panel region)', async () => {
      const driver = await openedAndClosed(screen);
      await driver.submit('/mode');
      const list = await driver.untilShown('Permission mode');
      expect(settingsOpen(list)).toBe(false);
      await driver.step(KEYS.escape, chatShown);
      driver.app.unmount();
    });

    it('puts a paste into the input box (typing route)', async () => {
      const driver = await openedAndClosed(screen);
      await driver.step(`${PASTE_START}pasted text${PASTE_END}`, (shown) => inputLineOf(shown, 100, screen).trimEnd() === 'pasted text');
      expect(settingsOpen(driver.frameNow())).toBe(false);
      driver.app.unmount();
    });

    if (screen === 'fullscreen')
      it('places the caret where the input box is clicked, so the settings claim takes no click once the screen is closed (input-caret route)', async () => {
        const driver = await openedAndClosed(screen);
        const typed = await driver.step('abc', (shown) => inputLineOf(shown, 100).trimEnd() === 'abc');
        const rows = typed.split('\n');
        const row = rows.findIndex((line) => line.includes('abc'));
        const col = (rows[row] ?? '').indexOf('abc') + 1;
        driver.app.stdin.write(click(col + 1, row + 1));
        await driver.settled();
        await driver.step('x', (shown) => inputLineOf(shown, 100).trimEnd() === 'axbc');
        expect(settingsOpen(driver.frameNow())).toBe(false);
        driver.app.unmount();
      });

    it('opens the settings screen a second time in the same state as the first', async () => {
      const driver = await openedAndClosed(screen);
      const again = await openSettings(driver);
      expect(again).toContain('› Output style');
      driver.app.unmount();
    });
  });
}
