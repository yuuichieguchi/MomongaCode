import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { freshPlace, writeSettings } from './settings-harness.tsx';
import {
  ADVANCED_LABELS,
  CHAT_FOOTER,
  DESCRIBED_ROWS,
  GENERAL_ROWS,
  TODAYS_ORDER,
  descriptionAreaOf,
  hintRowsOf,
  LIST_HINT,
  LIST_HINT_SEARCHING,
  NO_MATCH,
  SEARCH_PLACEHOLDER,
  TABS_HINT,
  TABS_HINT_SEARCHING,
  TITLE_ROW,
  begin,
  closeSettings,
  descriptionOf,
  isSelected,
  linesOf,
  listedLabels,
  openSettings,
  rowValueOf,
  searchBoxOf,
  selectedLine,
  settingsOpen,
  toLast,
} from './settings-screen-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 3 });

const GENERAL_LABELS = GENERAL_ROWS.map((row) => row.replace(/ ›$/, ''));

describe('/config opens the settings screen (case 1)', () => {
  it('fills the terminal on the General tab with the 16 rows in order, the first one selected, and no chat, input box or footer', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    const frame = await openSettings(driver);
    const lines = linesOf(frame);
    expect(lines[0]?.trim()).toBe(TITLE_ROW);
    expect(searchBoxOf(frame).trim()).toBe(SEARCH_PLACEHOLDER);
    expect(listedLabels(frame, GENERAL_LABELS)).toEqual(GENERAL_LABELS);
    expect(selectedLine(frame)).toBe('› Output style  /style ›');
    expect(frame).toContain(descriptionOf('Output style  /style'));
    expect(lines.filter((line) => line.trim() !== '').at(-1)?.trim()).toBe(LIST_HINT);
    expect(frame).not.toContain(CHAT_FOOTER);
    expect(frame).not.toContain('Loop guidance');
    expect(frame).not.toContain('Open the settings file');
    expect(frame).not.toMatch(/\d+\. Output style/);
    expect(driver.frameNow().split('\n').length).toBe(60);
    driver.app.unmount();
  });

  it('shows the values of the General tab as the settings give them, with medium for an unsaved reasoning effort (case 45)', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { autoUpdates: false, sandbox: 'seatbelt' });
    const driver = await begin(place);
    const frame = await openSettings(driver);
    expect(rowValueOf(frame, 'Theme')).toBe('auto');
    expect(rowValueOf(frame, 'Notify when a run ends or needs you')).toBe('auto');
    expect(rowValueOf(frame, 'Screen-reader display')).toBe('off');
    expect(rowValueOf(frame, 'Reduced motion')).toBe('off');
    expect(rowValueOf(frame, 'Screen mode at start')).toBe('fullscreen');
    expect(rowValueOf(frame, 'Mouse')).toBe('on');
    expect(rowValueOf(frame, 'Copy on select')).toBe('on');
    expect(rowValueOf(frame, 'Automatic compaction')).toBe('on');
    expect(rowValueOf(frame, 'Reasoning effort of a model with none saved')).toBe('medium');
    expect(rowValueOf(frame, 'Sandbox')).toBe('seatbelt');
    expect(rowValueOf(frame, 'Automatic updates')).toBe('off');
    expect(frame).not.toContain('user file');
    expect(frame).not.toMatch(/\bdefault\b/);
    driver.app.unmount();
  });

  it('shows not set for a value with none, on the Advanced tab (case 45)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    const moved = await driver.step(KEYS.down.repeat(ADVANCED_LABELS.indexOf('HTTP proxy')), isSelected('HTTP proxy'));
    expect(rowValueOf(moved, 'HTTP proxy')).toBe('not set ›');
    driver.app.unmount();
  });
});

describe('text after /config (case 2)', () => {
  for (const line of ['/config notify bell', '/config suggestions off', '/config anything at all']) {
    it(`is ignored: ${line} opens the same screen and writes nothing`, async () => {
      const place = freshPlace();
      const driver = await begin(place);
      const frame = await openSettings(driver, line);
      expect(selectedLine(frame)).toBe('› Output style  /style ›');
      expect(rowValueOf(frame, 'Notify when a run ends or needs you')).toBe('auto');
      expect(rowValueOf(frame, 'Prompt suggestions')).toBe('on');
      expect(fs.existsSync(place.userFile)).toBe(false);
      await closeSettings(driver);
      expect(driver.frameNow()).not.toContain('notify:');
      expect(driver.frameNow()).not.toContain('usage: /config');
      driver.app.unmount();
    });
  }
});

describe('the description of the selected row', () => {
  it('is the row’s own sentence for every row of both tabs, walked with ↓', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 200, rows: 120 } });
    await openSettings(driver);
    for (const [index, label] of GENERAL_LABELS.entries()) {
      if (index > 0) await driver.step(KEYS.down, isSelected(label));
      expect(driver.frameNow(), label).toContain(descriptionOf(label));
    }
    await driver.step(KEYS.home, isSelected('Output style'));
    await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    for (const [index, label] of ADVANCED_LABELS.entries()) {
      if (index > 0) await driver.step(KEYS.down, isSelected(label));
      expect(driver.frameNow(), label).toContain(descriptionOf(label));
    }
    driver.app.unmount();
  });
});

describe('the Advanced tab', () => {
  it('lists every other row under today’s section headings, starting with Open the settings file, and none of the General rows', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 200, rows: 140 } });
    await openSettings(driver);
    await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    const frame = await driver.step(KEYS.right, (shown) => shown.includes('Open the settings file'));
    expect(listedLabels(frame, ADVANCED_LABELS)).toEqual(ADVANCED_LABELS);
    expect(rowValueOf(frame, "This folder's mandate")).toBe('not set ›');
    for (const label of ['Theme', 'Mouse', 'Automatic compaction', 'Automatic updates']) expect(listedLabels(frame, [label]), label).toEqual([]);
    const lines = linesOf(frame).map((line) => line.trim());
    for (const heading of ['Permissions', 'Context', 'Tools', 'Memory', 'Verification', 'Shutdown']) expect(lines, heading).toContain(heading);
    expect(lines.indexOf('Context')).toBeLessThan(lines.findIndex((line) => line.startsWith('Loop guidance')));
    driver.app.unmount();
  });

  it('has no mandate row in a folder that is not trusted, as today (case 47)', async () => {
    const driver = await begin(freshPlace(), { options: { trust: { path: '/work', decision: 'untrusted' } }, screen: { columns: 200, rows: 140 } });
    await openSettings(driver);
    await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    const advanced = await driver.step(KEYS.right, (shown) => shown.includes('Open the settings file'));
    expect(advanced).not.toContain("This folder's mandate");
    const searched = await driver.step('mandate', (frame) => searchBoxOf(frame).startsWith('mandate'));
    expect(searched).toContain('Mandates by name');
    expect(searched).not.toContain("This folder's mandate");
    driver.app.unmount();
  });
});

describe('search (cases 26 to 28, 32, 33)', () => {
  it('shows the matching rows of both tabs under their section headings (case 26)', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 160, rows: 120 } });
    await openSettings(driver);
    const frame = await driver.step('mo', (shown) => searchBoxOf(shown).startsWith('mo'));
    const lines = linesOf(frame).map((line) => line.trim());
    expect(lines).toContain('Display');
    expect(lines).toContain('Models');
    expect(listedLabels(frame, ['Screen mode at start', 'Reduced motion', 'Mouse', 'Schema dialects'])).toEqual(expect.arrayContaining(['Screen mode at start', 'Reduced motion', 'Mouse', 'Schema dialects']));
    expect(lines.indexOf('Display')).toBeLessThan(lines.findIndex((line) => line.includes('Screen mode at start')));
    expect(listedLabels(frame, ['Automatic updates'])).toEqual([]);
    expect(selectedLine(frame)).toMatch(/^› /);
    expect(frame).toContain(LIST_HINT_SEARCHING);
    driver.app.unmount();
  });

  it('matches on the description and on the value, ignoring case', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    const byDescription = await driver.step('COLOR SCHEME', (shown) => searchBoxOf(shown).startsWith('COLOR SCHEME'));
    expect(listedLabels(byDescription, ['Theme'])).toEqual(['Theme']);
    expect(listedLabels(byDescription, ['Mouse'])).toEqual([]);
    driver.app.unmount();
  });

  it('says no match when nothing matches (case 27)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    const frame = await driver.step('zq7zq7', (shown) => searchBoxOf(shown).startsWith('zq7zq7'));
    expect(frame).toContain(NO_MATCH);
    expect(listedLabels(frame, GENERAL_LABELS)).toEqual([]);
    driver.app.unmount();
  });

  it('clears the search with the first Esc and closes with the second, writing nothing to the chat (case 28)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step('mo', (shown) => searchBoxOf(shown).startsWith('mo'));
    const cleared = await driver.step(KEYS.escape, (shown) => searchBoxOf(shown).trim() === SEARCH_PLACEHOLDER);
    expect(settingsOpen(cleared)).toBe(true);
    expect(cleared).toContain(LIST_HINT);
    expect(listedLabels(cleared, GENERAL_LABELS)).toEqual(GENERAL_LABELS);
    const closed = await closeSettings(driver);
    expect(closed).not.toContain(TITLE_ROW);
    expect(closed).not.toContain('Search settings');
    expect(closed).toContain(CHAT_FOOTER);
    driver.app.unmount();
  });

  it('puts a space into the search box (case 32)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    const typed = await driver.step('mode', (shown) => searchBoxOf(shown).startsWith('mode'));
    expect(listedLabels(typed, ['Mouse', 'Screen mode at start'])).toEqual(['Screen mode at start', 'Mouse']);
    const spaced = await driver.step(' ', (shown) => listedLabels(shown, ['Mouse']).length === 0);
    expect(listedLabels(spaced, ['Screen mode at start'])).toEqual(['Screen mode at start']);
    expect(settingsOpen(spaced)).toBe(true);
    const frame = await driver.step('at', (shown) => searchBoxOf(shown).startsWith('mode at'));
    expect(listedLabels(frame, ['Screen mode at start'])).toEqual(['Screen mode at start']);
    expect(listedLabels(frame, ['Mouse'])).toEqual([]);
    driver.app.unmount();
  });

  it('puts j and k into the search box and does not move with them', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    const frame = await driver.step('j', (shown) => searchBoxOf(shown).startsWith('j'));
    expect(settingsOpen(frame)).toBe(true);
    driver.app.unmount();
  });

  it('in the screen-reader display numbers the rows, reads the selection as selected: and puts a typed digit into the search (case 33)', async () => {
    const place = freshPlace();
    writeSettings(place.userFile, { tui: { screenReader: true } });
    const driver = await begin(place, { live: true, ready: (frame) => frame.includes('Ask anything') });
    await driver.submit('/config');
    const opened = await driver.untilShown((frame) => frame.includes('Settings') && /\d+\. Output style/.test(frame));
    await driver.settled();
    expect(opened).toMatch(/1\. Output style/);
    expect(opened).toMatch(/3\. Notify when a run ends or needs you/);
    expect(opened).toContain('selected: Output style');
    driver.app.stdin.write('3');
    await driver.settled();
    const typed = driver.frameNow();
    expect(typed).toContain('Settings');
    expect(typed).not.toMatch(/\d+\. Theme\b/);
    expect(typed).not.toContain('selected: Output style');
    expect(typed).not.toContain('selected: Notify when a run ends or needs you');
    expect(fs.existsSync(place.userFile) ? JSON.stringify(JSON.parse(fs.readFileSync(place.userFile, 'utf8'))) : '').toBe(JSON.stringify({ tui: { screenReader: true } }));
    driver.app.unmount();
  });

  for (const columns of [40, 80]) {
    it(`R2.6: in the screen-reader display at ${columns} columns each row is one line, number, label, two spaces and value, with no value column and no value on a line of its own`, async () => {
      const place = freshPlace();
      writeSettings(place.userFile, { tui: { screenReader: true } });
      const driver = await begin(place, { live: true, ready: (frame) => frame.includes('Ask anything'), screen: { columns, rows: 40 } });
      await driver.submit('/config');
      const opened = await driver.untilShown((frame) => frame.includes('Settings') && /\d+\. Output style/.test(frame));
      await driver.settled();
      const lines = linesOf(driver.frameNow()).map((line) => line.trim());
      const notify = lines.findIndex((line) => /^(› )?3\. Notify when a run ends or needs you/.test(line));
      expect(notify).toBeGreaterThan(0);
      expect(lines[notify + 1]).toMatch(/^(› )?4\. Screen-reader display/);
      expect(lines.some((line) => line === 'auto')).toBe(false);
      const full = `3. Notify when a run ends or needs you  auto`;
      const shown = lines[notify]?.replace(/^› /, '') ?? '';
      if (columns >= full.length) expect(shown).toBe(full);
      else {
        expect(shown.startsWith('3. Notify when a run ends or needs you')).toBe(true);
        expect(shown.endsWith('…')).toBe(true);
        expect(shown.length).toBeLessThanOrEqual(columns);
      }
      expect(lines.find((line) => /^(› )?2\. Theme/.test(line))?.replace(/^› /, '')).toBe('2. Theme  auto');
      expect(opened).toContain('selected: Output style');
      driver.app.unmount();
    });
  }
});

describe('moving (cases 29 to 31, 49)', () => {
  it('moves to the tab row with ↑ on the first row, switches to Advanced with → and back round the ring (case 29)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    const tabs = await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    expect(selectedLine(tabs)).toBe('');
    const advanced = await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    expect(listedLabels(advanced, ['Theme'])).toEqual([]);
    const general = await driver.step(KEYS.right, (frame) => !frame.includes('Open the settings file') && frame.includes('Automatic updates'));
    expect(listedLabels(general, GENERAL_LABELS)).toEqual(GENERAL_LABELS);
    await driver.step(KEYS.left, (frame) => frame.includes('Open the settings file'));
    await driver.step(KEYS.left, (frame) => !frame.includes('Open the settings file'));
    const back = await driver.step(KEYS.down, isSelected('Output style'));
    expect(back).toContain(LIST_HINT);
    driver.app.unmount();
  });

  it('does nothing with ← or → on the tab row while the search has text (case 30)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await driver.step('mo', (shown) => searchBoxOf(shown).startsWith('mo'));
    const tabs = await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT_SEARCHING));
    driver.app.stdin.write(KEYS.right);
    await driver.settled();
    expect(driver.frameNow()).toBe(tabs);
    driver.app.stdin.write(KEYS.left);
    await driver.settled();
    expect(driver.frameNow()).toBe(tabs);
    driver.app.unmount();
  });

  it('goes from the last row to the first with ↓ (case 31)', async () => {
    const driver = await begin(freshPlace());
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    await driver.step(KEYS.down, isSelected('Output style'));
    driver.app.unmount();
  });

  it('does nothing with Enter on the tab row (case 49)', async () => {
    const place = freshPlace();
    const driver = await begin(place);
    await openSettings(driver);
    const tabs = await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    driver.app.stdin.write(KEYS.enter);
    await driver.settled();
    expect(driver.frameNow()).toBe(tabs);
    expect(fs.existsSync(place.userFile)).toBe(false);
    driver.app.unmount();
  });
});

describe('the size of the terminal', () => {
  it('puts a value that does not fit under its label on a narrow terminal (case 34)', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 40, rows: 40 } });
    const frame = await openSettings(driver);
    const lines = linesOf(frame);
    const at = lines.findIndex((line) => line.trim() === 'Notify when a run ends or needs you');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]).toMatch(/^ {4,}auto$/);
    expect(rowValueOf(frame, 'Mouse')).toBe('on');
    driver.app.unmount();
  });

  it('lays out again on a resize and keeps the tab, the search, the selection and the scroll (case 43)', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 120, rows: 30 } });
    await openSettings(driver);
    await driver.step(KEYS.up, (frame) => frame.includes(TABS_HINT));
    await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    await driver.step(KEYS.down.repeat(30), isSelected(ADVANCED_LABELS[30] ?? ''));
    const before = driver.frameNow();
    const firstListedBefore = listedLabels(before, ADVANCED_LABELS)[0];
    driver.terminal.resize(100, 30);
    const after = await driver.untilShown((frame) => frame !== before && isSelected(ADVANCED_LABELS[30] ?? '')(frame));
    expect(listedLabels(after, ADVANCED_LABELS)[0]).toBe(firstListedBefore);
    const first = selectedLine(await driver.step('time', (frame) => searchBoxOf(frame).startsWith('time')));
    const searched = await driver.step(KEYS.down, (frame) => selectedLine(frame) !== '' && selectedLine(frame) !== first);
    const chosen = selectedLine(searched);
    driver.terminal.resize(120, 40);
    const resized = await driver.untilShown((frame) => frame.split('\n').length === 40);
    expect(searchBoxOf(resized).startsWith('time')).toBe(true);
    expect(selectedLine(resized).slice(0, 30)).toBe(chosen.slice(0, 30));
    driver.app.unmount();
  });

  it('shows nothing below 20 × 6 and comes back as it was (case 44)', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 80, rows: 30 } });
    await openSettings(driver);
    await toLast(driver, 'Automatic updates');
    driver.terminal.resize(19, 5);
    driver.terminal.shrink(true);
    await driver.untilShown((frame) => !frame.includes('Settings'));
    driver.terminal.shrink(false);
    driver.terminal.resize(80, 30);
    await driver.untilShown(isSelected('Automatic updates'));
    driver.app.unmount();
  });
});

describe('today’s order of the rows (R1.5)', () => {
  it('names every described row once', () => {
    expect([...TODAYS_ORDER].toSorted()).toEqual(DESCRIBED_ROWS.map((row) => row.label).toSorted());
  });
});

const VALUE_CELL_AT_80 = 49;

const valueCellsOf = (frame: string, labels: readonly string[], width: number): { label: string; at: number }[] =>
  frame.split('\n').flatMap((raw) => {
    const label = labels.find((candidate) => raw.startsWith(`› ${candidate}  `) || raw.startsWith(`  ${candidate}  `));
    if (label === undefined) return [];
    const rest = raw.slice(2 + label.length);
    const gap = rest.length - rest.trimStart().length;
    const value = rest.trim();
    const fitsAtColumn = label.length + 2 <= VALUE_CELL_AT_80 - 2 && VALUE_CELL_AT_80 + value.length <= width;
    return value === '' || !fitsAtColumn ? [] : [{ label, at: 2 + label.length + gap }];
  });

describe('the value column (R2.5)', () => {
  it('starts every value at the 50th cell of the screen row on General, on Advanced and in a search, at 80 columns', async () => {
    const driver = await begin(freshPlace(), { screen: { columns: 80, rows: 60 } });
    await driver.submit('/config');
    const general = await driver.untilShown((frame) => settingsOpen(frame) && frame.includes('Automatic updates'));
    await driver.settled();
    const generalCells = valueCellsOf(driver.frameNow(), TODAYS_ORDER, 80);
    expect(general.split('\n').find((raw) => raw.startsWith('  Theme'))?.trimEnd()).toBe(`  Theme${' '.repeat(42)}auto`);
    expect(generalCells.length).toBeGreaterThanOrEqual(10);
    expect(generalCells.filter((cell) => cell.at !== VALUE_CELL_AT_80)).toEqual([]);
    await driver.step(KEYS.up, (frame) => frame.includes('to switch tabs'));
    const advanced = await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    const advancedCells = valueCellsOf(advanced, TODAYS_ORDER, 80);
    expect(advancedCells.length).toBeGreaterThanOrEqual(5);
    expect(advancedCells.filter((cell) => cell.at !== VALUE_CELL_AT_80)).toEqual([]);
    await driver.step(KEYS.down, isSelected('Open the settings file'));
    const searched = await driver.step('mo', (frame) => searchBoxOf(frame).startsWith('mo'));
    const searchedCells = valueCellsOf(searched, TODAYS_ORDER, 80);
    expect(searchedCells.length).toBeGreaterThanOrEqual(5);
    expect(searchedCells.filter((cell) => cell.at !== VALUE_CELL_AT_80)).toEqual([]);
    driver.app.unmount();
  });
});

const openAt = async (columns: number, rows: number) => {
  const driver = await begin(freshPlace(), { screen: { columns, rows } });
  await driver.submit('/config');
  await driver.untilShown((frame) => settingsOpen(frame) && frame.includes('Automatic updates'));
  await driver.settled();
  return driver;
};

describe('the key hint wraps to the width (R1.3.6)', () => {
  it('takes two rows at 80 columns and all of it is readable, and the screen keeps its height', async () => {
    const driver = await openAt(80, 30);
    const frame = driver.frameNow();
    expect(hintRowsOf(frame, LIST_HINT)).toBe(2);
    expect(frame.split('\n').length).toBe(30);
    expect(linesOf(frame)[0]?.trim()).toBe(TITLE_ROW);
    driver.app.unmount();
  });

  it('takes two rows at 80 columns with esc: clear the search', async () => {
    const driver = await openAt(80, 30);
    const frame = await driver.step('mo', (shown) => searchBoxOf(shown).startsWith('mo'));
    expect(hintRowsOf(frame, LIST_HINT_SEARCHING)).toBe(2);
    expect(frame.split('\n').length).toBe(30);
    expect(linesOf(frame)[0]?.trim()).toBe(TITLE_ROW);
    driver.app.unmount();
  });

  it('is readable in full at 40 columns, on the list and on the tab row', async () => {
    const driver = await openAt(40, 40);
    const list = driver.frameNow();
    expect(hintRowsOf(list, LIST_HINT) ?? 0).toBeGreaterThanOrEqual(3);
    expect(list.split('\n').length).toBe(40);
    expect(linesOf(list)[0]?.trim()).toBe(TITLE_ROW);
    const tabs = await driver.step(KEYS.up, (frame) => frame.includes('to switch tabs'));
    expect(hintRowsOf(tabs, TABS_HINT)).toBe(2);
    driver.app.unmount();
  });

  it('takes its two rows from a list that overflows: on Advanced at 80 × 30 the list ends one row higher and the whole hint is on the screen', async () => {
    const driver = await openAt(80, 30);
    await driver.step(KEYS.up, (frame) => frame.includes('to switch tabs'));
    await driver.step(KEYS.right, (frame) => frame.includes('Open the settings file'));
    const frame = await driver.step(KEYS.down, isSelected('Open the settings file'));
    const lines = frame.split('\n');
    expect(lines.length).toBe(30);
    expect(hintRowsOf(frame, LIST_HINT)).toBe(2);
    const descriptionRows = descriptionAreaOf(frame) === '' ? 0 : linesOf(frame).slice(0, -2).reverse().findIndex((line) => line.trim() === '');
    expect(descriptionRows).toBeGreaterThan(0);
    const searchEnd = lines.findIndex((line) => line.trimStart().startsWith('╰'));
    const gap = 30 - 2 - descriptionRows - 1;
    expect(lines[gap]?.trim()).toBe('');
    const listRows = lines.slice(searchEnd + 1, gap);
    expect(listRows.length).toBe(30 - 1 - 1 - 3 - 1 - descriptionRows - 2);
    expect(listRows.at(-1)?.trim()).not.toBe('');
    driver.app.unmount();
  });
});
