import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { cardModelForms, modelForms } from '../../src/tui/screen/footer.tsx';
import { HOME_SUGGESTIONS, homeLayout } from '../../src/tui/screen/home.tsx';
import { ASK_ANYTHING_PLACEHOLDER, branchChipText, folderChipText } from '../../src/tui/screen/input-box.tsx';
import { allocate } from '../../src/tui/screen/layout.ts';
import type { TuiSettingsPort } from '../../src/tui/screen/notify.ts';
import { SIDEBAR_MIN_COLUMNS, SIDEBAR_WIDTH } from '../../src/tui/screen/surface.ts';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import { SESSION, runView } from '../fake-backend.ts';
import { freshHome } from '../fresh-home.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame, runStarted, start, type } from '../tui-harness.tsx';
import { account, startPlan } from '../fake-plan-gateway.tsx';
import { columnOf, mainPaneOf } from './screen-fakes.ts';
import { freshPlace } from './settings-harness.tsx';
import { DARK_REPLY, LIGHT_REPLY, SURFACE_PAINT, startSurfaces } from './surface-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const STARTUP = { version: '0.5.0', home: '/tmp' } as const;
const CTRL_J = '\n';
const CTRL_X_B = '\u0018b';
const CTRL_X_S = '\u0018s';
const PLAIN_MODIFIERS = { ctrl: false, alt: false, shift: false, super: false, hyper: false, meta: false };
const mouse = (kind: 'press' | 'release' | 'move', row: number, col: number, button: 'left' | 'none' = 'left'): TerminalEvent => ({
  type: 'mouse',
  kind,
  button,
  col,
  row,
  ...PLAIN_MODIFIERS,
});
const click = (terminal: { emit(event: TerminalEvent): boolean }, row: number, col: number): void => {
  terminal.emit(mouse('press', row, col));
  terminal.emit(mouse('release', row, col));
};

const plainScreenLines = (app: Instance): string[] => stripVTControlCharacters(app.lastFrame() ?? '').split('\n');

const cardContentLines = (shown: string, columns: number): string[] => {
  const rows = columnOf(stripVTControlCharacters(shown), columns).map((line) => line.trimEnd());
  const bottom = rows.findLastIndex((line) => line.startsWith('╰'));
  const top = rows.findLastIndex((line, index) => index < bottom && line.startsWith('╭'));
  if (top < 0 || bottom <= top + 1) return [];
  return rows.slice(top + 1, bottom).map((line) => line.replace(/^│ ?/, '').replace(/ *│$/, '').trimEnd());
};

const hitCoords = (app: Instance, snippet: string, offset = 0): { row: number; col: number } => {
  const lines = plainScreenLines(app);
  const index = lines.findIndex((line) => line.includes(snippet));
  if (index < 0) throw new Error(`missing "${snippet}" in screen:\n${lines.join('\n')}`);
  const line = lines[index] ?? '';
  return { row: index + 1, col: displayWidth(line.slice(0, line.indexOf(snippet))) + 1 + offset };
};

const gitRepoInFreshHome = (folder: string, branch: string): string => {
  const cwd = path.join(freshHome(), folder);
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  return cwd;
};

const recordingSettings = (initialOverrides: Partial<TuiSettingsPort['initial']> = {}): { port: TuiSettingsPort; saved: { key: string; value: unknown }[] } => {
  const saved: { key: string; value: unknown }[] = [];
  const port: TuiSettingsPort = {
    initial: {
      theme: 'auto',
      notify: 'off',
      screenReader: false,
      reducedMotion: false,
      screen: 'fullscreen',
      mouse: true,
      copyOnSelect: true,
      attachFileMentions: true,
      promptSuggestions: true,
      sidebar: true,
      ...initialOverrides,
    },
    save: async (key, value) => {
      saved.push({ key, value });
    },
  };
  return { port, saved };
};

const ALLOW_ONCE = { optionId: 'o1', name: 'Allow once', kind: 'allow_once' };
const ALWAYS_REJECT = { optionId: 'o2', name: 'Always reject', kind: 'reject_always' };

describe('desktop-look InputCard', () => {
  it('places folder and branch chips above the card and drops the branch chip when narrow', async () => {
    const cwd = gitRepoInFreshHome('my-app', 'feat/demo');
    const { app, terminal } = await start(
      { session: { ...SESSION, cwd }, trust: { path: cwd, decision: 'trusted' } },
      {},
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, '⑂ feat/demo');
    const wideCol = columnOf(stripVTControlCharacters(app.lastFrame() ?? ''), 140);
    const chipIndex = wideCol.findIndex((line) => line.includes(folderChipText('my-app')));
    const cardTopIndex = wideCol.findIndex((line) => line.trimStart().startsWith('╭'));
    expect(chipIndex).toBeGreaterThanOrEqual(0);
    expect(cardTopIndex).toBeGreaterThan(chipIndex);
    expect(wideCol[chipIndex]).toContain(branchChipText('feat/demo'));

    terminal.resize(18, 35);
    await untilFrame(app, (shown) => {
      const lines = columnOf(stripVTControlCharacters(shown), 18);
      const row = lines.find((line) => line.includes('▭'));
      return row !== undefined && !row.includes('⑂');
    });
    app.unmount();
  });

  it('shows Ask anything without a > prefix in chat, keeps a blank spacer row on tall screens, and collapses it when tight', async () => {
    expect(
      allocate(6, {
        header: 0,
        waiting: 0,
        inputRows: 1,
        invitation: 0,
        menu: 0,
        subagents: 0,
        footerSecond: 0,
        suggestionHint: 0,
        lines: 0,
        panel: undefined,
        chips: 1,
        spacer: 1,
      }).spacer,
    ).toBe(0);

    const { app, terminal } = await start({}, {}, { columns: 120, rows: 35 });
    await untilFrame(app, '◇ manual');

    const lines = cardContentLines(app.lastFrame() ?? '', 120);
    expect(lines[0]).toBe(ASK_ANYTHING_PLACEHOLDER);
    expect(lines.some((line) => line.startsWith('> '))).toBe(false);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines[1]).toBe('');
    expect(lines.at(-1)).toContain('◇ manual');

    await type(app, 'hello world', 'hello world');
    const typedLines = cardContentLines(app.lastFrame() ?? '', 120);
    expect(typedLines[0]).toBe('hello world');
    expect(typedLines[0]).not.toContain('> ');

    // Resize to 7 rows and add a second line (ctrl+j) so inputExtra consumes the last row before spacer.
    terminal.resize(120, 7);
    app.stdin.write(CTRL_J);
    await type(app, 'line2', 'line2');
    const tightLines = cardContentLines(app.lastFrame() ?? '', 120);
    expect(tightLines[0]).toBe('hello world');
    expect(tightLines[1]).toBe('line2');
    expect(tightLines).toHaveLength(3);
    expect(tightLines[2]).toContain('◇ manual');
    app.unmount();
  });

  it('supports clicking + to insert @, clicking the mode pill to pick mode from a drop-up, and clicking ↑ to submit, as well as hover', async () => {
    const { app, backend, terminal } = await start({}, {}, { columns: 140, rows: 35 });
    await untilFrame(app, '◇ manual');

    const plusHit = hitCoords(app, '+  ◇ manual', 0);
    terminal.emit(mouse('move', plusHit.row, plusHit.col, 'none'));
    click(terminal, plusHit.row, plusHit.col);
    await untilFrame(app, (shown) => cardContentLines(shown, 140)[0] === '@');

    const modeHit = hitCoords(app, '◇ manual', 2);
    terminal.emit(mouse('move', modeHit.row, modeHit.col, 'none'));
    click(terminal, modeHit.row, modeHit.col);
    await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ manual') && stripVTControlCharacters(shown).includes('acceptEdits'));
    const acceptHit = hitCoords(app, '  acceptEdits', 2);
    click(terminal, acceptHit.row, acceptHit.col);
    await untilFrame(app, (shown) => shown.includes('◇ acceptEdits') && !stripVTControlCharacters(shown).includes('✓ manual'));

    await type(app, 'fix it', '@fix it');
    const sendHit = hitCoords(app, ' ↑', 1);
    terminal.emit(mouse('move', sendHit.row, sendHit.col, 'none'));
    click(terminal, sendHit.row, sendHit.col);
    await backend.called('openSession');
    await untilFrame(app, () => backend.started.length === 1);
    expect(backend.started[0]?.text).toBe('@fix it');
    app.unmount();
  });

  it('renders bare effort in cardModelForms while keeping effort: prefix in modelForms', () => {
    expect(cardModelForms({ name: 'qwen3-coder:30b', effort: 'effort: medium' })).toEqual([
      'qwen3-coder:30b  medium',
      'qwen3-coder:30b',
      ...cardModelForms({ name: 'qwen3-coder:30b' }).slice(1),
    ]);
    expect(modelForms({ name: 'qwen3-coder:30b', effort: 'effort: medium' })[0]).toBe('qwen3-coder:30b (effort: medium)');
  });

  it('draws filled cards on dark, light, and 256-color replies, outlined without bg or in ANSI-16, and bare for screen readers', async () => {
    const dark = startSurfaces({ reply: DARK_REPLY });
    const darkFrame = await untilFrame(dark.app, '◇ manual');
    expect(darkFrame).toContain('▗▄');
    expect(darkFrame).toContain('▝▀');
    expect(darkFrame).toContain(SURFACE_PAINT.input);
    expect(columnOf(stripVTControlCharacters(darkFrame), 100).some((row) => row.trimStart().startsWith('╭'))).toBe(false);
    dark.app.unmount();

    const light = startSurfaces({ reply: LIGHT_REPLY });
    const lightFrame = await untilFrame(light.app, '◇ manual');
    expect(lightFrame).toContain('▗▄');
    expect(lightFrame).toContain('\u001b[48;2;242;242;242m');
    light.app.unmount();

    const filled256 = startSurfaces({ reply: DARK_REPLY, colour: { noColor: false, level: 2 } });
    const c256Frame = await untilFrame(filled256.app, '◇ manual');
    expect(c256Frame).toContain('▗▄');
    expect(c256Frame).toContain('\u001b[48;5;');
    filled256.app.unmount();

    const outlinedNoBg = startSurfaces({ reply: undefined });
    const noBgFrame = await untilFrame(outlinedNoBg.app, '◇ manual');
    expect(columnOf(stripVTControlCharacters(noBgFrame), 100).some((row) => row.trimStart().startsWith('╭'))).toBe(true);
    expect(noBgFrame).not.toContain('▗▄');
    outlinedNoBg.app.unmount();

    const outlinedAnsi16 = startSurfaces({ reply: DARK_REPLY, colour: { noColor: false, level: 1 } });
    const ansi16Frame = await untilFrame(outlinedAnsi16.app, '◇ manual');
    expect(columnOf(stripVTControlCharacters(ansi16Frame), 100).some((row) => row.trimStart().startsWith('╭'))).toBe(true);
    expect(ansi16Frame).not.toContain('▗▄');
    outlinedAnsi16.app.unmount();

    const bare = startSurfaces({ reply: DARK_REPLY, a11y: { screenReaderFlag: true, env: {} } });
    const bareFrame = await untilOutput(bare.app, 'mode: manual');
    const barePlain = stripVTControlCharacters(bareFrame);
    expect(barePlain).not.toContain('▗▄');
    expect(barePlain.split('\n').some((row) => row.trimStart().startsWith('╭'))).toBe(false);
    bare.app.unmount();
  });
});

describe('desktop-look HomeView and Chat transition', () => {
  it('renders frameless mascot, bold underlined heading, and 4 suggestion cards, and clears Home on submit', async () => {
    const { app, backend } = await start(
      { session: { ...SESSION, cwd: '/tmp/my-app' } },
      { startup: STARTUP },
      { columns: 100, rows: 35 },
    );
    const shown = await untilFrame(app, (frameText) => stripVTControlCharacters(frameText).includes('What shall we build in my-app?'));
    const plain = stripVTControlCharacters(shown);

    expect(shown).toContain('\u001b[4mmy-app\u001b[24m');
    const lines = plain.split('\n');
    const earLine = lines.find((line) => line.includes('∩   ∩')) ?? '';
    const faceLine = lines.find((line) => line.includes('•ᴥ•')) ?? '';
    const tailLine = lines.findLast((line) => line.includes('╰─╮')) ?? '';
    expect(displayWidth(earLine.slice(0, earLine.indexOf('∩   ∩'))) - displayWidth(faceLine.slice(0, faceLine.indexOf('╭────')))).toBe(5);
    expect(displayWidth(tailLine.slice(0, tailLine.indexOf('╰─╮'))) - displayWidth(faceLine.slice(0, faceLine.indexOf('╭────')))).toBe(7);
    for (const item of HOME_SUGGESTIONS) {
      expect(plain).toContain(item.icon);
      expect(plain).toContain(item.label.split(' ')[0] ?? '');
    }
    const earsRow = plain.split('\n').findIndex((line) => line.includes('∩   ∩'));
    expect(earsRow).toBeGreaterThanOrEqual(0);
    expect(plain.split('\n').slice(0, earsRow).some((line) => line.includes('╭'))).toBe(false);

    await runStarted(backend, app, 'build feature');
    const chat = await untilFrame(app, 'mode: manual (shift+tab)');
    const chatPlain = stripVTControlCharacters(chat);
    expect(chatPlain).not.toContain('What shall we build in my-app?');
    expect(chatPlain.split('\n').find((line) => line.includes('mode: manual (shift+tab)'))).toContain('build feature');
    app.unmount();
  });

  it('supports clicking suggestion cards and navigating them with Tab, Left/Right, Enter, and Esc', async () => {
    const { app, terminal } = await start({}, { startup: STARTUP }, { columns: 100, rows: 35 });
    await untilFrame(app, (frameText) => stripVTControlCharacters(frameText).includes('What shall we build in'));

    app.stdin.write(KEYS.tab);
    app.stdin.write(KEYS.right);
    app.stdin.write(KEYS.left);
    app.stdin.write(KEYS.escape);
    app.stdin.write(KEYS.tab);
    app.stdin.write(KEYS.right);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (shown) => cardContentLines(shown, 100).join(' ').includes(HOME_SUGGESTIONS[1]?.label ?? ''));

    // Clear draft (Ctrl+U) and test mouse hover + click on suggestion card 0.
    app.stdin.write('\u0015');
    await untilFrame(app, ASK_ANYTHING_PLACEHOLDER);
    const card0 = hitCoords(app, 'Explore', 1);
    terminal.emit(mouse('move', card0.row, card0.col, 'none'));
    click(terminal, card0.row, card0.col);
    await untilFrame(app, (shown) => cardContentLines(shown, 100).join(' ').includes(HOME_SUGGESTIONS[0]?.label ?? ''));
    app.unmount();
  });

  it('applies narrow and short fallbacks cleanly on HomeView', async () => {
    expect(homeLayout(42, 35, 'my-app', 0)).toMatchObject({ showFigure: true, showCards: false });
    expect(homeLayout(100, 7, 'my-app', 0)).toMatchObject({ showFigure: false, showCards: false });

    const { app, terminal } = await start({}, { startup: STARTUP }, { columns: 42, rows: 35 });
    const narrowHome = await untilFrame(app, 'What shall we build in');
    expect(stripVTControlCharacters(narrowHome)).not.toContain(HOME_SUGGESTIONS[0]?.icon ?? '⌕');

    terminal.resize(42, 10);
    const shortHome = await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('▗'));
    expect(stripVTControlCharacters(shortHome)).toContain('What shall we build');
    app.unmount();
  });

  it('wraps long startup notices across multiple lines in HomeView', async () => {
    const notice = 'Agent at /very/long/project/subdir/.momonga/agents/broken.md was skipped: the description is missing or empty';
    const { app } = await start({ startupNotices: [notice] }, { startup: STARTUP }, { columns: 100, rows: 35 });
    const frame = await untilFrame(app, 'the description is missing or empty');
    const plain = mainPaneOf(stripVTControlCharacters(frame), 100).map((line) => line.trim()).filter(Boolean).join(' ');
    expect(plain).toContain(`! ${notice}`);
    app.unmount();
  });

  it('shows no invitation line when connected, aligns the 1-line footer to the input card, and shows the newline hint only while typing', async () => {
    const { app } = await startPlan({ accounts: [] });
    const shown = await untilFrame(app, '◇ manual');
    const lines = mainPaneOf(stripVTControlCharacters(shown), 100);
    const cardBottomRow = lines.findLastIndex((line) => line.trimStart().startsWith('╰') || line.trimStart().startsWith('▝') || line.trimStart().startsWith('▀'));
    const footerRow = lines.findLastIndex((line) => line.trimStart().startsWith('tokens:'));
    expect(shown).not.toContain('Use your ChatGPT plan in this app.');
    expect(shown).not.toContain('image input: paste a file path');
    expect(footerRow).toBe(cardBottomRow + 1);
    expect(lines[footerRow]?.search(/\S/)).toBe(lines[cardBottomRow]?.search(/\S/));
    expect(lines[footerRow]).not.toContain('new line');

    await type(app, 'hello', 'hello');
    const typed = await untilFrame(app, 'new line');
    const typedLines = mainPaneOf(stripVTControlCharacters(typed), 100);
    const typedFooter = typedLines[typedLines.findLastIndex((line) => line.trimStart().startsWith('tokens:'))] ?? '';
    expect(typedFooter).toContain('new line');
    expect(typedFooter.trimEnd().length).toBe((typedLines[cardBottomRow] ?? '').trimEnd().length);
    app.unmount();
  });
});

describe('desktop-look Sidebar', () => {
  it('auto-shows at >=100 cols and hides below 100 cols, and persists ctrl+x b and /tui sidebar toggles', async () => {
    const { port, saved } = recordingSettings();
    const { app, terminal } = await start({}, { tuiSettings: port }, { columns: SIDEBAR_MIN_COLUMNS, rows: 35 });
    await untilFrame(app, 'MomongaCode');
    const initialLines = plainScreenLines(app);
    expect(initialLines.some((line) => line.slice(0, SIDEBAR_WIDTH).includes('MomongaCode'))).toBe(true);
    expect(initialLines.some((line) => line.slice(0, SIDEBAR_WIDTH).includes('New conversation'))).toBe(true);

    terminal.resize(SIDEBAR_MIN_COLUMNS - 1, 35);
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('New conversation'));

    terminal.resize(130, 35);
    await untilFrame(app, 'New conversation');

    app.stdin.write(CTRL_X_B);
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('New conversation'));
    expect(saved.at(-1)).toEqual({ key: 'sidebar', value: false });

    app.stdin.write(CTRL_X_B);
    await untilFrame(app, 'New conversation');
    expect(saved.at(-1)).toEqual({ key: 'sidebar', value: true });

    await type(app, '/tui sidebar off', '/tui sidebar off');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('New conversation'));
    expect(saved.at(-1)).toEqual({ key: 'sidebar', value: false });

    await type(app, '/tui sidebar on', '/tui sidebar on');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'New conversation');
    expect(saved.at(-1)).toEqual({ key: 'sidebar', value: true });
    app.unmount();
  });

  it('shows v<version> at the sidebar bottom instead of model/provider, leaves main footer untouched, and keeps v<version> when unconnected', async () => {
    const { app, terminal } = await start({}, { startup: STARTUP }, { columns: SIDEBAR_MIN_COLUMNS, rows: 35 });
    const shown = await untilFrame(app, `v${STARTUP.version}`);
    const sidebarLines = sidebarColumnOf(shown);
    expect(sidebarLines.at(-2)).toBe(`v${STARTUP.version}`);
    expect(sidebarLines.some((line) => line.includes('scripted-model') || line.includes('scripted'))).toBe(false);
    expect(mainPaneOf(stripVTControlCharacters(shown), SIDEBAR_MIN_COLUMNS).some((line) => line.includes(`v${STARTUP.version}`))).toBe(false);
    expect(cardContentLines(shown, SIDEBAR_MIN_COLUMNS).at(-1)).toContain('scripted-model');

    // Narrow or toggled off: sidebar hides and main pane footer does not add the version.
    terminal.resize(SIDEBAR_MIN_COLUMNS - 1, 35);
    await untilFrame(app, (frameText) => !stripVTControlCharacters(frameText).includes('New conversation'));
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain(`v${STARTUP.version}`);

    terminal.resize(120, 35);
    await untilFrame(app, `v${STARTUP.version}`);
    app.stdin.write(CTRL_X_B);
    await untilFrame(app, (frameText) => !stripVTControlCharacters(frameText).includes('New conversation'));
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain(`v${STARTUP.version}`);
    app.stdin.write(CTRL_X_B);
    const restored = await untilFrame(app, `v${STARTUP.version}`);
    expect(sidebarColumnOf(restored).at(-2)).toBe(`v${STARTUP.version}`);
    app.unmount();

    // Unconnected: sidebar bottom shows v<version> (not "no model"), while main footer keeps existing "no model connected · /login".
    const unconnected = await startPlan({ models: [], accounts: [account({ state: 'registered', active: false, pinnedBy: [] })] }, { startup: STARTUP }, { columns: 100, rows: 35 });
    const raw = await untilFrame(unconnected.app, 'no model connected · /login');
    const unconnectedSidebar = sidebarColumnOf(raw);
    expect(unconnectedSidebar.at(-2)).toBe(`v${STARTUP.version}`);
    expect(unconnectedSidebar.some((line) => line.includes('no model'))).toBe(false);
    expect(mainPaneOf(stripVTControlCharacters(raw), 100).some((line) => line.includes('no model connected · /login'))).toBe(true);
    unconnected.app.unmount();
  });

  it('supports ctrl+x s focus navigation, mouse clicks on actions, sessions, and agents without Resume/Commands or Home flicker, live ● indicator, and AgentList suppression', async () => {
    const place = freshPlace();
    const { app, backend, terminal } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        conversations: [
          {
            session: { id: 'sess-prev', createdAt: 1000 },
            firstPrompt: 'earlier task',
            runs: [
              {
                id: 'r-prev',
                frames: [
                  frame({ type: 'user.message', text: 'earlier task' }),
                  frame({ type: 'agent.message.delta', step: 1, itemId: 'm1', text: 'prev answer' }),
                  frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
                ],
              },
            ],
          },
        ],
      },
      { startup: STARTUP },
      { columns: 140, rows: 35 },
    );
    const initial = await untilFrame(app, 'earlier task');
    const initialPlain = stripVTControlCharacters(initial);
    expect(initialPlain).not.toContain('↺  Resume');
    expect(initialPlain).not.toContain('≡  Commands');
    expect(initialPlain).toContain('+  New conversation');
    expect(initialPlain).toContain('◇  Settings');

    // Focus sidebar via ctrl+x s, move down to ◇ Settings (index 0=search, 1=New, 2=Settings), activate with Enter.
    app.stdin.write(CTRL_X_S);
    app.stdin.write(KEYS.down);
    app.stdin.write(KEYS.down);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'Search settings…');
    app.stdin.write(KEYS.escape);
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('Search settings…'));

    // Start a run + child subagent: live ● appears in sidebar, and bottom AgentList is suppressed while sidebar is shown.
    await runStarted(backend, app, 'work');
    backend.following().onChildStarted('explore', 'sub-1', 0, 'm', undefined);
    const duringRun = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('●') && stripVTControlCharacters(shown).includes('explore'));
    expect(mainPaneOf(duringRun, 140).some((line) => line.includes('● main'))).toBe(false);

    // Hide sidebar with ctrl+x b: bottom AgentList becomes visible.
    app.stdin.write(CTRL_X_B);
    const hiddenSidebar = await untilFrame(app, (shown) => mainPaneOf(shown, 140, 'fullscreen', false).some((line) => line.includes('● main')));
    expect(stripVTControlCharacters(hiddenSidebar)).not.toContain('New conversation');
    app.stdin.write(CTRL_X_B);
    await untilFrame(app, 'New conversation');

    // Clicking the subagent row in the sidebar opens the subagent view.
    const subHit = hitCoords(app, 'explore:', 2);
    click(terminal, subHit.row, subHit.col);
    await untilFrame(app, 'Subagent explore');
    app.unmount();
  });

  it('switches sessions from the sidebar without flashing HomeView while loading', async () => {
    const place = freshPlace();
    const { app, backend, terminal } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        conversations: [
          {
            session: { id: 'sess-prev', createdAt: 1000 },
            firstPrompt: 'earlier task',
            runs: [
              {
                id: 'r-prev',
                frames: [
                  frame({ type: 'user.message', text: 'earlier task' }),
                  frame({ type: 'agent.message.delta', step: 1, itemId: 'm1', text: 'prev answer' }),
                  frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
                ],
              },
            ],
          },
        ],
      },
      { startup: STARTUP },
      { columns: 140, rows: 35 },
    );
    await untilFrame(app, 'earlier task');
    await runStarted(backend, app, 'work');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView());
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('●'));

    const beforeSwitch = app.frames.length;
    const prevHit = hitCoords(app, 'earlier task', 2);
    click(terminal, prevHit.row, prevHit.col);
    await untilFrame(app, 'prev answer');
    const switchFrames = app.frames.slice(beforeSwitch).map((shown) => stripVTControlCharacters(shown));
    expect(switchFrames.some((shown) => shown.includes('What shall we build in'))).toBe(false);
    app.unmount();
  });

  it('keeps the order of the sessions in the sidebar when one of them is clicked, in every frame of each switch', async () => {
    const place = freshPlace();
    const stored = (id: string, createdAt: number, prompt: string, answer: string) => ({
      session: { id, createdAt },
      firstPrompt: prompt,
      runs: [
        {
          id: `r-${id}`,
          frames: [
            frame({ type: 'user.message', text: prompt }),
            frame({ type: 'agent.message.delta', step: 1, itemId: 'm1', text: answer }),
            frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
          ],
        },
      ],
    });
    const { app, terminal } = await start(
      {
        settingsPlace: { home: place.home, projectDir: place.project },
        conversations: [stored('sess-c', 3000, 'third task', 'answer c'), stored('sess-b', 2000, 'second task', 'answer b'), stored('sess-a', 1000, 'first task', 'answer a')],
      },
      { startup: STARTUP },
      { columns: 140, rows: 35 },
    );
    const titles = ['third task', 'second task', 'first task'];
    const sidebarRowsOfTitles = (shown: string): number[][] => {
      const lines = stripVTControlCharacters(shown)
        .split('\n')
        .map((line) => line.slice(0, SIDEBAR_WIDTH));
      return titles.map((title) => lines.flatMap((line, index) => (line.includes(title) ? [index] : [])));
    };
    const orderOf = (shown: string): number[] => {
      const found = sidebarRowsOfTitles(shown);
      for (const rows of found) expect(rows).toHaveLength(1);
      const order = found.map((rows) => rows[0] ?? -1);
      expect(order[0]).toBeLessThan(order[1] ?? -1);
      expect(order[1]).toBeLessThan(order[2] ?? -1);
      return order;
    };
    const listed = await untilFrame(app, (shown) => sidebarRowsOfTitles(shown).every((rows) => rows.length === 1));
    const initialOrder = orderOf(listed);

    const switchTo = async (title: string, answer: string): Promise<void> => {
      const before = app.frames.length;
      const hit = hitCoords(app, title, 2);
      click(terminal, hit.row, hit.col);
      await untilFrame(app, answer);
      for (const shown of app.frames.slice(before)) {
        if (sidebarRowsOfTitles(shown).some((rows) => rows.length > 0)) orderOf(shown);
      }
      expect(orderOf(app.lastFrame() ?? '')).toEqual(initialOrder);
    };
    await switchTo('first task', 'answer a');
    await switchTo('second task', 'answer b');
    app.unmount();
  });
});

const SCROLL_TERMINAL = { columns: 140, rows: 24 } as const;
const wheel = (button: 'wheel-up' | 'wheel-down', row: number, col: number): TerminalEvent => ({ type: 'mouse', kind: 'wheel', button, col, row, ...PLAIN_MODIFIERS });
const taskTitle = (index: number): string => `task ${String(index).padStart(2, '0')}`;
const storedTask = (index: number) => ({
  session: { id: `sess-${String(index).padStart(2, '0')}`, createdAt: 10_000 - index },
  firstPrompt: taskTitle(index),
  runs: [
    {
      id: `r-${index}`,
      frames: [
        frame({ type: 'user.message', text: taskTitle(index) }),
        frame({ type: 'agent.message.delta', step: 1, itemId: 'm1', text: `answer ${String(index).padStart(2, '0')}` }),
        frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }),
      ],
    },
  ],
});
const FOURTEEN_TASKS = Array.from({ length: 14 }, (_, index) => storedTask(index));
const sidebarColumnOf = (shown: string): string[] =>
  stripVTControlCharacters(shown)
    .split('\n')
    .map((line) => {
      const sidebar = line.slice(0, SIDEBAR_WIDTH);
      const content = sidebar.length === SIDEBAR_WIDTH && sidebar.endsWith('│') ? sidebar.slice(0, -1) : sidebar;
      return content.trim();
    });
const sessionsBodyOf = (shown: string): string[] => {
  const column = sidebarColumnOf(shown);
  const heading = column.findIndex((line) => line.startsWith('Sessions in'));
  const agents = column.findIndex((line) => line === 'Agents');
  return column.slice(heading + 1, agents - 1);
};
const agentsRowsOf = (shown: string): string[] => {
  const column = sidebarColumnOf(shown);
  const agents = column.findIndex((line) => line === 'Agents');
  return column.slice(agents, agents + 2);
};
const tasksFrom = (first: number, count: number): string[] => Array.from({ length: count }, (_, offset) => taskTitle(first + offset));
const startWithTasks = (extra: Parameters<typeof start>[0] = {}) => {
  const place = freshPlace();
  return start({ settingsPlace: { home: place.home, projectDir: place.project }, conversations: FOURTEEN_TASKS, session: { createdAt: 100_000 }, ...extra }, { startup: STARTUP }, SCROLL_TERMINAL);
};

const invertedSidebarRowsOf = (shown: string): string[] =>
  shown.split('\n').flatMap((line) => {
    let inverse = false;
    let column = 0;
    let lit = '';
    for (let at = 0; at < line.length && column < SIDEBAR_WIDTH; ) {
      const sgr = /^\u001b\[([0-9;]*)m/.exec(line.slice(at));
      if (sgr !== null) {
        for (const code of (sgr[1] ?? '').split(';')) {
          if (code === '7') inverse = true;
          if (code === '27' || code === '0' || code === '') inverse = false;
        }
        at += sgr[0].length;
        continue;
      }
      const other = /^\u001b(\[[0-9;?]*[A-Za-z]|\][^\u0007]*\u0007)/.exec(line.slice(at));
      if (other !== null) {
        at += other[0].length;
        continue;
      }
      const char = String.fromCodePoint(line.codePointAt(at) ?? 32);
      if (inverse) lit += char;
      column += displayWidth(char);
      at += char.length;
    }
    return lit.trim() === '' ? [] : [lit.trim()];
  });

const startWithTwoSubagents = async () => {
  const place = freshPlace();
  const started = await start({ settingsPlace: { home: place.home, projectDir: place.project } }, { startup: STARTUP }, { columns: 140, rows: 35 });
  await runStarted(started.backend, started.app, 'work');
  started.backend.following().onChildStarted('explore', 'sub-1', 0, 'm', undefined);
  started.backend.following().onChildStarted('review', 'sub-2', 0, 'm', undefined);
  await untilFrame(started.app, (shown) => sidebarColumnOf(shown).some((line) => line.includes('explore')) && sidebarColumnOf(shown).some((line) => line.includes('review')));
  return started;
};

const focusSidebarRow = async (app: Instance, label: string): Promise<void> => {
  app.stdin.write(CTRL_X_S);
  for (let press = 0; press < 30; press += 1) {
    const shown = app.lastFrame() ?? '';
    if (invertedSidebarRowsOf(shown).some((row) => row.includes(label))) return;
    const before = invertedSidebarRowsOf(shown).join('\n');
    app.stdin.write(KEYS.down);
    await untilFrame(app, (next) => invertedSidebarRowsOf(next).join('\n') !== before);
  }
  throw new Error(`the sidebar focus never reached "${label}"`);
};

describe('desktop-look Sidebar focus when the focused agent ends', () => {
  it('moves the sidebar focus to the agent that takes the place of a focused subagent that ends', async () => {
    const { app, backend } = await startWithTwoSubagents();
    await focusSidebarRow(app, 'explore');
    expect(invertedSidebarRowsOf(app.lastFrame() ?? '').filter((row) => row.includes('explore') || row.includes('review'))).toEqual([expect.stringContaining('explore')]);

    backend.following().onChildEnded('explore', 'sub-1', { kind: 'failed', error: new Error('ended') });
    const after = await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('explore')));
    expect(invertedSidebarRowsOf(after).filter((row) => row.includes('review') || row.includes('main'))).toEqual([expect.stringContaining('review')]);

    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'Subagent review');
    app.unmount();
  });

  it('moves the sidebar focus to the last agent when the focused last subagent ends', async () => {
    const { app, backend } = await startWithTwoSubagents();
    backend.following().onChildEnded('explore', 'sub-1', { kind: 'failed', error: new Error('ended') });
    await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('explore')));
    await focusSidebarRow(app, 'review');

    backend.following().onChildEnded('review', 'sub-2', { kind: 'failed', error: new Error('ended') });
    const after = await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('review')));
    expect(invertedSidebarRowsOf(after).filter((row) => row.includes('main'))).toEqual([expect.stringContaining('main')]);

    app.stdin.write(KEYS.enter);
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('Subagent ') && stripVTControlCharacters(shown).includes('work'));
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).not.toContain('Subagent ');
    app.unmount();
  });

  it('keeps the sidebar focus on the place of the focused subagent after an earlier one ended, and gives it to the one that slid into that place when it ends too', async () => {
    const place = freshPlace();
    const { app, backend } = await start({ settingsPlace: { home: place.home, projectDir: place.project } }, { startup: STARTUP }, { columns: 140, rows: 35 });
    await runStarted(backend, app, 'work');
    const agents = ['a1', 'a2', 'a3', 'a4', 'a5'];
    agents.forEach((agent, index) => backend.following().onChildStarted(agent, `sub-${index + 1}`, 0, 'm', undefined));
    await untilFrame(app, (shown) => agents.every((agent) => sidebarColumnOf(shown).some((line) => line.includes(agent))));
    const agentRows = (shown: string) => invertedSidebarRowsOf(shown).filter((row) => row.includes('main') || agents.some((agent) => row.includes(agent)));

    await focusSidebarRow(app, 'a3');
    expect(agentRows(app.lastFrame() ?? '')).toEqual([expect.stringContaining('a3')]);

    backend.following().onChildEnded('a1', 'sub-1', { kind: 'failed', error: new Error('ended') });
    const afterFirst = await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('a1')));
    expect(agentRows(afterFirst)).toEqual([expect.stringContaining('a3')]);

    backend.following().onChildEnded('a3', 'sub-3', { kind: 'failed', error: new Error('ended') });
    const afterThird = await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('a3')));
    expect(agentRows(afterThird)).toEqual([expect.stringContaining('a4')]);

    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'Subagent a4');
    app.unmount();
  });

  it('keeps the focus on the agent that slid into the place of an ended one when another agent above it ends', async () => {
    const place = freshPlace();
    const { app, backend } = await start({ settingsPlace: { home: place.home, projectDir: place.project } }, { startup: STARTUP }, { columns: 140, rows: 35 });
    await runStarted(backend, app, 'work');
    const agents = ['b1', 'b2', 'b3', 'b4'];
    agents.forEach((agent, index) => backend.following().onChildStarted(agent, `sub-${index + 1}`, 0, 'm', undefined));
    await untilFrame(app, (shown) => agents.every((agent) => sidebarColumnOf(shown).some((line) => line.includes(agent))));
    const agentRows = (shown: string) => invertedSidebarRowsOf(shown).filter((row) => row.includes('main') || agents.some((agent) => row.includes(agent)));

    await focusSidebarRow(app, 'b2');
    expect(agentRows(app.lastFrame() ?? '')).toEqual([expect.stringContaining('b2')]);

    backend.following().onChildEnded('b2', 'sub-2', { kind: 'failed', error: new Error('ended') });
    const afterSecond = await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('b2')));
    expect(agentRows(afterSecond)).toEqual([expect.stringContaining('b3')]);

    backend.following().onChildEnded('b1', 'sub-1', { kind: 'failed', error: new Error('ended') });
    const afterFirst = await untilFrame(app, (shown) => !sidebarColumnOf(shown).some((line) => line.includes('b1')));
    expect(agentRows(afterFirst)).toEqual([expect.stringContaining('b3')]);

    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'Subagent b3');
    app.unmount();
  });
});

describe('desktop-look Sidebar sections scroll on their own', () => {
  it('scrolls only the Sessions section with the wheel over it, three rows a notch, and shows how many are hidden', async () => {
    const { app, terminal } = await startWithTasks();
    const first = await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    expect(sessionsBodyOf(first)).toEqual([...tasksFrom(0, 9), '↓ 5 more below']);
    const agentsBefore = agentsRowsOf(first);
    expect(agentsBefore).toEqual(['Agents', '◆  main']);

    const over = hitCoords(app, taskTitle(2), 1);
    terminal.emit(wheel('wheel-down', over.row, over.col));
    const down = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 3 more above');
    expect(sessionsBodyOf(down)).toEqual(['↑ 3 more above', ...tasksFrom(3, 8), '↓ 3 more below']);
    expect(agentsRowsOf(down)).toEqual(agentsBefore);

    terminal.emit(wheel('wheel-up', over.row, over.col));
    const up = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === taskTitle(0));
    expect(sessionsBodyOf(up)).toEqual([...tasksFrom(0, 9), '↓ 5 more below']);
    expect(agentsRowsOf(up)).toEqual(agentsBefore);
    app.unmount();
  });

  it('moves a section by one page when its "more below" mark is clicked', async () => {
    const { app, terminal } = await startWithTasks();
    await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    const mark = hitCoords(app, '↓ 5 more below', 1);
    click(terminal, mark.row, mark.col);
    const paged = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 5 more above');
    expect(sessionsBodyOf(paged)).toEqual(['↑ 5 more above', ...tasksFrom(5, 9)]);
    app.unmount();
  });

  it('follows the focus with ctrl+x s and down past the last shown session, and opens it with enter', async () => {
    const { app } = await startWithTasks();
    await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    app.stdin.write(CTRL_X_S);
    for (let press = 0; press < 3 + 9; press += 1) app.stdin.write(KEYS.down);
    const followed = await untilFrame(app, (shown) => sessionsBodyOf(shown).includes(taskTitle(9)));
    expect(sessionsBodyOf(followed)).toEqual(['↑ 2 more above', ...tasksFrom(2, 8), '↓ 4 more below']);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'answer 09');
    app.unmount();
  });

  it("reveals an old session opened with /resume by scrolling the least needed, and keeps the person's wheel position when the listing is read again", async () => {
    const { app, backend, terminal } = await startWithTasks();
    await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    await type(app, '/resume sess-13', '/resume sess-13');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'answer 13');
    const revealed = await untilFrame(app, (shown) => sessionsBodyOf(shown).includes(taskTitle(13)));
    expect(sessionsBodyOf(revealed)).toEqual(['↑ 5 more above', ...tasksFrom(5, 9)]);

    const over = hitCoords(app, taskTitle(7), 1);
    terminal.emit(wheel('wheel-up', over.row, over.col));
    const wheeled = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 2 more above');
    expect(sessionsBodyOf(wheeled)).toEqual(['↑ 2 more above', ...tasksFrom(2, 8), '↓ 4 more below']);

    await type(app, 'more work', 'more work');
    app.stdin.write(KEYS.enter);
    await untilOutput(app, 'more work');
    backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    backend.finish(runView({ sessionId: 'sess-13' }));
    const reread = await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('●'));
    expect(sessionsBodyOf(reread)).toEqual(['↑ 2 more above', ...tasksFrom(2, 8), '↓ 4 more below']);
    app.unmount();
  });

  it("keeps the person's wheel position when they scroll before the listing read after a /resume arrives", async () => {
    let holding = false;
    let heldReads = 0;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sessionsHeld = (): Promise<void> | undefined => {
      if (!holding) return undefined;
      heldReads += 1;
      return held;
    };
    const { app, terminal } = await startWithTasks({ sessionsHeld });
    await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    holding = true;
    await type(app, '/resume sess-13', '/resume sess-13');
    app.stdin.write(KEYS.enter);
    await untilFrame(app, 'answer 13');
    expect(heldReads).toBeGreaterThan(0);
    expect(sessionsBodyOf(app.lastFrame() ?? '')).toEqual([...tasksFrom(0, 9), '↓ 5 more below']);

    const over = hitCoords(app, taskTitle(2), 1);
    terminal.emit(wheel('wheel-down', over.row, over.col));
    const wheeled = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 3 more above');
    expect(sessionsBodyOf(wheeled)).toEqual(['↑ 3 more above', ...tasksFrom(3, 8), '↓ 3 more below']);

    holding = false;
    release();
    await type(app, 'after the listing', 'after the listing');
    expect(sessionsBodyOf(app.lastFrame() ?? '')).toEqual(['↑ 3 more above', ...tasksFrom(3, 8), '↓ 3 more below']);
    app.unmount();
  });

  it('scrolls to the top when a new conversation is started while the list is scrolled down', async () => {
    const { app, backend, terminal } = await startWithTasks();
    await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    const over = hitCoords(app, taskTitle(2), 1);
    terminal.emit(wheel('wheel-down', over.row, over.col));
    await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 3 more above');

    const fresh = hitCoords(app, '+  New conversation', 1);
    click(terminal, fresh.row, fresh.col);
    await backend.called('session-stream-open:session-2');
    await runStarted(backend, app, 'brand new idea');
    const top = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === 'brand new idea' || sessionsBodyOf(shown)[0]?.startsWith('brand new idea') === true);
    expect(sessionsBodyOf(top).slice(1)).toEqual([...tasksFrom(0, 8), '↓ 6 more below']);
    app.unmount();
  });
  it('scrolls only the Agents section with the wheel over it, and moves it one page when its mark is clicked', async () => {
    const { app, terminal } = await startWithTasksAndTwelveSubagents();
    const first = app.lastFrame() ?? '';
    expect(agentsBodyOf(first)).toEqual(['◆  main', ...subagentRows(1, 3), '↓ 9 more below']);
    const sessionsBefore = sessionsBodyOf(first);

    const over = hitCoords(app, subagentName(2), 1);
    terminal.emit(wheel('wheel-down', over.row, over.col));
    const down = await untilFrame(app, (shown) => agentsBodyOf(shown)[0] === '↑ 3 more above');
    expect(agentsBodyOf(down)).toEqual(['↑ 3 more above', ...subagentRows(3, 3), '↓ 7 more below']);
    expect(sessionsBodyOf(down)).toEqual(sessionsBefore);

    const mark = hitCoords(app, '↓ 7 more below', 1);
    click(terminal, mark.row, mark.col);
    const paged = await untilFrame(app, (shown) => agentsBodyOf(shown)[0] === '↑ 6 more above');
    expect(agentsBodyOf(paged)).toEqual(['↑ 6 more above', ...subagentRows(6, 3), '↓ 4 more below']);
    expect(sessionsBodyOf(paged)).toEqual(sessionsBefore);

    const lastMark = hitCoords(app, '↓ 4 more below', 1);
    click(terminal, lastMark.row, lastMark.col);
    const clamped = await untilFrame(app, (shown) => agentsBodyOf(shown)[0] === '↑ 9 more above');
    expect(agentsBodyOf(clamped)).toEqual(['↑ 9 more above', ...subagentRows(9, 4)]);
    expect(sessionsBodyOf(clamped)).toEqual(sessionsBefore);
    app.unmount();
  });

  it('follows ctrl+x s and down into a hidden agent and opens it with enter', async () => {
    const { app } = await startWithTasksAndTwelveSubagents();
    await focusSidebarRow(app, subagentName(8));
    const focused = app.lastFrame() ?? '';
    expect(agentsBodyOf(focused)).toEqual(['↑ 6 more above', ...subagentRows(6, 3), '↓ 4 more below']);
    expect(invertedSidebarRowsOf(focused).filter((row) => row.includes('main') || TWELVE_SUBAGENTS.some((agent) => row.includes(agent)))).toEqual([subagentRow(8)]);

    app.stdin.write(KEYS.enter);
    await untilFrame(app, `Subagent ${subagentName(8)}`);
    app.unmount();
  });

  it("keeps each section's scroll position, clamped, when the terminal is resized", async () => {
    const { app, terminal } = await startWithTasks();
    await untilFrame(app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
    const over = hitCoords(app, taskTitle(2), 1);
    terminal.emit(wheel('wheel-down', over.row, over.col));
    await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 3 more above');
    terminal.emit(wheel('wheel-down', over.row, over.col));
    const end = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 5 more above');
    expect(sessionsBodyOf(end)).toEqual(['↑ 5 more above', ...tasksFrom(5, 9)]);

    terminal.resize(140, 30);
    const tall = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === taskTitle(0));
    expect(sessionsBodyOf(tall)).toEqual(tasksFrom(0, 14));

    terminal.resize(140, 27);
    const middle = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 2 more above');
    expect(sessionsBodyOf(middle)).toEqual(['↑ 2 more above', ...tasksFrom(2, 12)]);

    terminal.resize(140, 24);
    const back = await untilFrame(app, (shown) => sessionsBodyOf(shown)[0] === '↑ 5 more above');
    expect(sessionsBodyOf(back)).toEqual(['↑ 5 more above', ...tasksFrom(5, 9)]);
    expect(agentsBodyOf(back)).toEqual(['◆  main']);
    app.unmount();
  });
});

const agentsBodyOf = (shown: string): string[] => {
  const column = sidebarColumnOf(shown);
  const heading = column.findIndex((line) => line === 'Agents');
  const end = column.findIndex((line, index) => index > heading && line === '');
  return column.slice(heading + 1, end);
};
const subagentName = (index: number): string => `g${String(index).padStart(2, '0')}`;
const subagentRow = (index: number): string => `◇  ${subagentName(index)}: starting`;
const subagentRows = (first: number, count: number): string[] => Array.from({ length: count }, (_, offset) => subagentRow(first + offset));
const TWELVE_SUBAGENTS = Array.from({ length: 12 }, (_, index) => subagentName(index + 1));
const startWithTasksAndTwelveSubagents = async () => {
  const started = await startWithTasks();
  await untilFrame(started.app, (shown) => sessionsBodyOf(shown).includes('↓ 5 more below'));
  await runStarted(started.backend, started.app, 'work');
  TWELVE_SUBAGENTS.forEach((agent, index) => started.backend.following().onChildStarted(agent, `sub-${index + 1}`, 0, 'm', undefined));
  await untilFrame(started.app, (shown) => agentsBodyOf(shown).includes('↓ 9 more below'));
  return started;
};

describe('desktop-look filled prompt cards and O3(b)', () => {
  it('renders filled vertical list cards for trust and approvals and outlined cards for pickers, with two-click O3(b) on enter lists', async () => {
    const trusted = startSurfaces({ reply: DARK_REPLY, backend: { trust: { path: '/work/project', decision: null } } });
    const trustCard = await untilFrame(trusted.app, 'Do you trust the files in /work/project?');
    expect(trustCard).toContain('▗▄');
    expect(trustCard).toContain('▝▀');
    expect(trustCard).toContain(SURFACE_PAINT.input);
    const trustPlain = stripVTControlCharacters(trustCard).split('\n');
    expect(trustPlain.some((line) => line.includes('› 1. Yes, I trust this folder'))).toBe(true);
    expect(trustPlain.some((line) => line.includes('  2. No, continue without its project settings'))).toBe(true);
    expect(trustPlain.some((line) => line.includes('Yes, I trust this folder') && line.includes('No, continue without its project settings'))).toBe(false);
    trusted.app.unmount();

    const { app, backend, terminal } = startSurfaces({ reply: DARK_REPLY });
    await untilFrame(app, '◇ manual');

    // /mode opens an outlined list (╭─╰) with decideOn: 'enter' -> first click highlights, second confirms.
    await type(app, '/mode', '/mode');
    app.stdin.write(KEYS.enter);
    const modePicker = await untilFrame(app, 'Permission mode');
    const pickerPlain = columnOf(stripVTControlCharacters(modePicker), 100);
    expect(pickerPlain.some((line) => line.trimStart().startsWith('╭'))).toBe(true);
    expect(modePicker).not.toContain(SURFACE_PAINT.input);

    const acceptHit = hitCoords(app, 'acceptEdits', 1);
    click(terminal, acceptHit.row, acceptHit.col);
    await untilFrame(app, (shown) => stripVTControlCharacters(shown).split('\n').some((row) => row.includes('›') && row.includes('acceptEdits')));
    expect(stripVTControlCharacters(app.lastFrame() ?? '')).toContain('Permission mode');

    click(terminal, acceptHit.row, acceptHit.col);
    await untilFrame(app, '◇ acceptEdits');

    // Run + tool approval opens a filled card with vertical numbered choices.
    await runStarted(backend, app, 'run check');
    backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'c1', name: 'Bash', kind: 'execute', title: 'Bash c1', rawInput: { command: 'npm test' } }));
    backend.emit(frame({ type: 'tool.permission.requested', approvalId: 'ap1', callId: 'c1', subjectDigest: 'd', reason: 'asks', options: [ALLOW_ONCE, ALWAYS_REJECT], shown: { title: 'approval', input: {} } }));
    const approval = await untilFrame(app, (shown) => shown.includes('Permission requested: Bash c1') && shown.includes('Allow once') && shown.includes('Always reject'));
    expect(approval).toContain('▗▄');
    expect(approval).toContain('▝▀');
    expect(approval).toContain(SURFACE_PAINT.input);
    const approvalLines = stripVTControlCharacters(approval).split('\n');
    expect(approvalLines.some((line) => line.includes('› 1. Allow once'))).toBe(true);
    expect(approvalLines.some((line) => line.includes('  2. Always reject'))).toBe(true);
    expect(approvalLines.some((line) => line.includes('Allow once') && line.includes('Always reject'))).toBe(false);

    // Click Always reject on vertical row, wait for approve call, then emit resolution.
    const rejectHit = hitCoords(app, 'Always reject', 1);
    click(terminal, rejectHit.row, rejectHit.col);
    await untilFrame(app, 'sending...');
    await backend.called('approve:ap1:o2');
    expect(backend.calls.filter((call) => call.startsWith('approve:'))).toEqual(['approve:ap1:o2']);

    backend.emit(frame({ type: 'tool.permission.resolved', approvalId: 'ap1', callId: 'c1', outcome: 'selected', optionId: 'o2' }));
    await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('Permission requested: Bash c1'));
    app.unmount();
  });
});
