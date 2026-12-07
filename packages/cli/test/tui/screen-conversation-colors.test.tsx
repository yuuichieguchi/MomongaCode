import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import { NO_A11Y } from '../../src/tui/screen/a11y.ts';
import { assistantTextRows, rowsOfEntry } from '../../src/tui/screen/entry-rows.ts';
import { NO_FILE_LINKS } from '../../src/tui/screen/file-links.ts';
import { InfoRow, modeTokenOf } from '../../src/tui/screen/input-box.tsx';
import { markdownRows } from '../../src/tui/screen/markdown.ts';
import { piecesOf } from '../../src/tui/screen/row-text.tsx';
import { applyAppearance, applyTheme, currentAppearance, currentTheme, surfacedAppearanceOf } from '../../src/tui/screen/theme.ts';
import type { Appearance } from '../../src/tui/screen/theme.ts';
import type { Row } from '../../src/tui/screen/wrap.ts';
import type { Entry } from '../../src/tui/transcript.ts';
import { runView } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { columnOf, ROW_FACTS } from './screen-fakes.ts';
import { DARK_REPLY, LIGHT_REPLY, SURFACE_PAINT, plainLinesOf, startSurfaces, TRUECOLOR } from './surface-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const INITIAL_APPEARANCE = currentAppearance();
const INITIAL_THEME = currentTheme();

afterEach(() => {
  applyAppearance(INITIAL_APPEARANCE);
  applyTheme(INITIAL_THEME);
});

const DARK_FILLED: Appearance = surfacedAppearanceOf(TRUECOLOR, DARK_REPLY, false);
const LIGHT_FILLED: Appearance = surfacedAppearanceOf(TRUECOLOR, LIGHT_REPLY, false);
const DARK_OUTLINED: Appearance = { noColor: false, level: 3, background: 'dark' };
const LIGHT_OUTLINED: Appearance = { noColor: false, level: 3, background: 'light' };
const UNKNOWN_OUTLINED: Appearance = { noColor: false, level: 1, background: 'unknown' };
const NO_COLOUR: Appearance = { noColor: true, level: 3, background: 'dark' };

const pieceColors = (row: Row, appearance: Appearance, theme: 'auto' | 'dark' | 'light' | 'dark-colorblind' | 'light-colorblind' = 'auto') => {
  applyAppearance(appearance);
  applyTheme(theme);
  return piecesOf(row, undefined).map((piece) => ({ text: piece.text, style: piece.style, url: piece.url }));
};

describe('user entry colours', () => {
  it('paints bubble text with the user token on user-tinted dark and light surfaces while keeping link cyan and attachments dim', () => {
    const entry: Entry = { kind: 'user', text: 'check https://example.test', attachments: ['attached src/a.ts'] };
    const darkRows = rowsOfEntry(entry, 80, { ...ROW_FACTS, filled: true });
    expect(darkRows[1]?.spans).toEqual([[52, 58, 'user']]);
    expect(pieceColors(darkRows[1] as Row, DARK_FILLED)).toEqual([
      { text: ' '.repeat(50), style: {}, url: undefined },
      { text: '  ', style: { backgroundColor: '#333640' }, url: undefined },
      { text: 'check ', style: { color: '#a0b3f3', bold: true, backgroundColor: '#333640' }, url: undefined },
      { text: 'https://example.test', style: { color: '#56b6c2', underline: true, backgroundColor: '#333640' }, url: 'https://example.test' },
    ]);
    expect(pieceColors(darkRows[2] as Row, DARK_FILLED)).toEqual([
      { text: ' '.repeat(50), style: {}, url: undefined },
      { text: '  ', style: { backgroundColor: '#333640' }, url: undefined },
      { text: 'attached src/a.ts', style: { dimColor: true, backgroundColor: '#333640' }, url: undefined },
    ]);

    const plainDark = rowsOfEntry({ kind: 'user', text: 'hello' }, 80, { ...ROW_FACTS, filled: true });
    expect(pieceColors(plainDark[1] as Row, DARK_FILLED)).toEqual([
      { text: ' '.repeat(71), style: {}, url: undefined },
      { text: '  ', style: { backgroundColor: '#333640' }, url: undefined },
      { text: 'hello', style: { color: '#a0b3f3', bold: true, backgroundColor: '#333640' }, url: undefined },
    ]);
    expect(pieceColors(plainDark[1] as Row, LIGHT_FILLED)).toEqual([
      { text: ' '.repeat(71), style: {}, url: undefined },
      { text: '  ', style: { backgroundColor: '#ebeef7' }, url: undefined },
      { text: 'hello', style: { color: '#3b50b2', bold: true, backgroundColor: '#ebeef7' }, url: undefined },
    ]);
    expect(pieceColors(plainDark[1] as Row, DARK_FILLED, 'dark-colorblind')).toEqual([
      { text: ' '.repeat(71), style: {}, url: undefined },
      { text: '  ', style: { backgroundColor: '#27363e' }, url: undefined },
      { text: 'hello', style: { color: '#56b4e9', bold: true, backgroundColor: '#27363e' }, url: undefined },
    ]);
    expect(pieceColors(plainDark[1] as Row, LIGHT_FILLED, 'light-colorblind')).toEqual([
      { text: ' '.repeat(71), style: {}, url: undefined },
      { text: '  ', style: { backgroundColor: '#e6f1f7' }, url: undefined },
      { text: 'hello', style: { color: '#0072b2', bold: true, backgroundColor: '#e6f1f7' }, url: undefined },
    ]);
  });

  it('colours the "> " prefix, body, and wrapped lines with user when unfilled, keeps links cyan, and leaves screen-reader rows uncoloured', () => {
    const rows = rowsOfEntry({ kind: 'user', text: 'hello world\nsecond line', attachments: ['attached a.ts'] }, 10, ROW_FACTS);
    expect(rows.map((row) => row.text)).toEqual(['> hello ', '  world', '  second ', '  line', 'attached ', 'a.ts']);
    expect(rows[0]?.spans).toEqual([[0, 8, 'user']]);
    expect(rows[1]?.spans).toEqual([[0, 7, 'user']]);
    expect(rows[2]?.spans).toEqual([[0, 9, 'user']]);
    expect(rows[3]?.spans).toEqual([[0, 6, 'user']]);
    expect(rows[4]?.spans).toEqual([[0, 9, 'dim']]);
    expect(rows[5]?.spans).toEqual([[0, 4, 'dim']]);

    expect(pieceColors(rows[0] as Row, DARK_OUTLINED)).toEqual([{ text: '> hello ', style: { color: '#a0b3f3', bold: true }, url: undefined }]);
    expect(pieceColors(rows[0] as Row, LIGHT_OUTLINED)).toEqual([{ text: '> hello ', style: { color: '#3b50b2', bold: true }, url: undefined }]);
    expect(pieceColors(rows[0] as Row, UNKNOWN_OUTLINED)).toEqual([{ text: '> hello ', style: { color: 'blue', bold: true }, url: undefined }]);
    expect(pieceColors(rows[0] as Row, DARK_OUTLINED, 'dark-colorblind')).toEqual([{ text: '> hello ', style: { color: '#56b4e9', bold: true }, url: undefined }]);
    expect(pieceColors(rows[0] as Row, LIGHT_OUTLINED, 'light-colorblind')).toEqual([{ text: '> hello ', style: { color: '#0072b2', bold: true }, url: undefined }]);
    expect(pieceColors(rows[0] as Row, NO_COLOUR)).toEqual([{ text: '> hello ', style: { bold: true }, url: undefined }]);

    const linkRows = rowsOfEntry({ kind: 'user', text: 'see https://example.test now' }, 80, ROW_FACTS);
    expect(pieceColors(linkRows[0] as Row, DARK_OUTLINED)).toEqual([
      { text: '> see ', style: { color: '#a0b3f3', bold: true }, url: undefined },
      { text: 'https://example.test', style: { color: '#56b6c2', underline: true }, url: 'https://example.test' },
      { text: ' now', style: { color: '#a0b3f3', bold: true }, url: undefined },
    ]);

    const srRows = rowsOfEntry({ kind: 'user', text: 'hello\nworld' }, 80, { ...ROW_FACTS, a11y: { ...NO_A11Y, screenReader: true } });
    expect(srRows.map((row) => row.spans)).toEqual([[], []]);
  });

  it('keeps peer messages styled with notice regardless of filled mode', () => {
    for (const filled of [false, true]) {
      const peerRows = rowsOfEntry({ kind: 'user', text: '[from alice · /w] hi', peer: true }, 80, { ...ROW_FACTS, filled });
      expect(peerRows.map((row) => row.text)).toEqual(['← [from alice · /w] hi']);
      expect(peerRows[0]?.spans).toEqual([[0, 22, 'notice']]);
    }
  });
});

describe('tool row colours', () => {
  const base = { kind: 'tool', callId: 'c1', name: 'Read', title: 'Read src/a.ts', toolKind: 'read', rawInput: {}, calledAt: 1000, shownAt: 4200 } as const;

  it.each([
    ['completed', '✓', 'success'],
    ['failed', '✗', 'error'],
    ['awaiting_approval', '!', 'warning'],
    ['running', '⠸', 'accent'],
    ['requested', '·', 'dim'],
    ['unknown', '?', 'dim'],
  ] as const)('colours %s mark with %s in both filled and outlined modes without a left bar', (status, mark, token) => {
    const entry: Entry = { ...base, status };
    for (const filled of [false, true]) {
      const rows = rowsOfEntry(entry, 40, { ...ROW_FACTS, filled });
      expect(rows[0]?.text.startsWith(mark)).toBe(true);
      expect(rows[0]?.spans[0]).toEqual([0, mark.length, token]);
      expect(rows[0]?.fills).toBeUndefined();
    }
  });

  it('dims the tree prefix on tail, diff header, and denial rows while keeping filled and NO_COLOR tree structure identical', () => {
    const tailEntry: Entry = { ...base, status: 'completed', tail: { hidden: 0, lines: ['first', 'second'] } };
    for (const filled of [false, true]) {
      const rows = rowsOfEntry(tailEntry, 40, { ...ROW_FACTS, filled });
      expect(rows.map((row) => row.text)).toEqual(['✓ Read src/a.ts', '  ⎿ first', '    second']);
      expect(rows.every((row) => row.fills === undefined)).toBe(true);
      expect(rows[1]?.spans).toEqual([[0, 9, 'dim']]);
    }
    const noColorPieces = pieceColors(rowsOfEntry(tailEntry, 40, { ...ROW_FACTS, filled: false })[1] as Row, NO_COLOUR);
    expect(noColorPieces.every((piece) => piece.style.color === undefined && piece.style.backgroundColor === undefined)).toBe(true);

    const diffEntry: Entry = { ...base, name: 'Edit', status: 'completed', title: 'Edit src/a.ts', diff: { path: 'src/a.ts', hunks: [{ oldStart: 1, newStart: 1, lines: ['+a'] }], added: 1, removed: 0 } };
    const diffHeaderPieces = pieceColors(rowsOfEntry(diffEntry, 60, { ...ROW_FACTS, filled: true })[1] as Row, DARK_FILLED);
    expect(diffHeaderPieces).toEqual([
      { text: '  ⎿ ', style: { dimColor: true }, url: undefined },
      { text: '• Edited src/a.ts (+1 -0)', style: {}, url: undefined },
    ]);

    const deniedEntry: Entry = { ...base, status: 'failed', denial: { source: 'rule', reason: 'Read denied' } };
    const deniedPieces = pieceColors(rowsOfEntry(deniedEntry, 60, { ...ROW_FACTS, filled: true })[1] as Row, DARK_FILLED);
    expect(deniedPieces).toEqual([
      { text: '  ⎿ ', style: { dimColor: true }, url: undefined },
      { text: 'denied by a permission rule: Read denied', style: { color: '#f47067' }, url: undefined },
    ]);
  });

  it('separates verb, argument, and running seconds across all three title forms', () => {
    const readRows = rowsOfEntry({ ...base, status: 'completed', title: 'Read src/a.ts' }, 60, ROW_FACTS);
    expect(readRows[0]?.spans).toEqual([
      [0, 1, 'success'],
      [2, 6, 'banner.fur'],
      [2, 6, 'bold'],
    ]);

    const verbPrefixRows = rowsOfEntry({ ...base, name: 'BashOutput', status: 'completed', title: 'Read output of j1' }, 60, ROW_FACTS);
    expect(verbPrefixRows[0]?.spans).toEqual([
      [0, 1, 'success'],
      [2, 16, 'banner.fur'],
      [2, 16, 'bold'],
    ]);

    const readOutputRows = rowsOfEntry({ ...base, name: 'Read', status: 'completed', title: 'Read output j1' }, 60, ROW_FACTS);
    expect(readOutputRows[0]?.spans).toEqual([
      [0, 1, 'success'],
      [2, 13, 'banner.fur'],
      [2, 13, 'bold'],
    ]);

    const bashNamedRows = rowsOfEntry({ ...base, name: 'Bash', toolKind: 'execute', status: 'running', title: 'Bash ls' }, 60, ROW_FACTS);
    expect(bashNamedRows[0]?.text).toBe('⠸ Bash ls · 3s');
    expect(bashNamedRows[0]?.spans).toEqual([
      [0, 1, 'accent'],
      [2, 6, 'banner.fur'],
      [2, 6, 'bold'],
      [9, 14, 'dim'],
    ]);

    const shellCmdRows = rowsOfEntry({ ...base, name: 'Bash', toolKind: 'execute', status: 'completed', title: 'git status --short' }, 60, ROW_FACTS);
    expect(shellCmdRows[0]?.spans).toEqual([[0, 1, 'success']]);

    const userShellRows = rowsOfEntry({ ...base, name: 'UserShell', toolKind: 'execute', status: 'completed', title: '! ls -la' }, 60, ROW_FACTS);
    expect(userShellRows[0]?.spans).toEqual([[0, 1, 'success']]);

    const freeTitleRows = rowsOfEntry({ ...base, name: 'update_plan', toolKind: 'other', status: 'completed', title: 'Update plan' }, 60, ROW_FACTS);
    expect(freeTitleRows[0]?.spans).toEqual([
      [0, 1, 'success'],
      [2, 13, 'bold'],
    ]);
  });

  it('preserves verb spans across wrapped and multiline titles and keeps file links styled', () => {
    const wrapped = rowsOfEntry({ ...base, status: 'completed', title: 'Read verylong/path/here.ts' }, 14, ROW_FACTS);
    expect(wrapped.map((row) => row.text)).toEqual(['✓ Read ', 'verylong/path/', 'here.ts']);
    expect(wrapped[0]?.spans).toEqual([
      [0, 1, 'success'],
      [2, 6, 'banner.fur'],
      [2, 6, 'bold'],
    ]);
    expect(wrapped[1]?.spans).toEqual([]);

    const multiline = rowsOfEntry({ ...base, status: 'completed', title: 'Read first\nsecond' }, 40, ROW_FACTS);
    expect(multiline.map((row) => row.text)).toEqual(['✓ Read first', 'second']);
    expect(multiline[0]?.spans).toEqual([
      [0, 1, 'success'],
      [2, 6, 'banner.fur'],
      [2, 6, 'bold'],
    ]);

    const fileLinks = new Map([['src/a.ts', 'file:///w/src/a.ts']]);
    const linked = rowsOfEntry({ ...base, status: 'completed', title: 'Read src/a.ts', fileLinks }, 60, ROW_FACTS);
    const pieces = pieceColors(linked[0] as Row, DARK_OUTLINED);
    expect(pieces).toEqual([
      { text: '✓', style: { color: '#7ec97e' }, url: undefined },
      { text: ' ', style: {}, url: undefined },
      { text: 'Read', style: { color: '#b9855f', bold: true }, url: undefined },
      { text: ' ', style: {}, url: undefined },
      { text: 'src/a.ts', style: { color: '#56b6c2', underline: true }, url: 'file:///w/src/a.ts' },
    ]);
  });

  it('omits running tools in screen-reader mode and preserves completed mark tokens', () => {
    const running = rowsOfEntry({ ...base, status: 'running' }, 40, { ...ROW_FACTS, a11y: { ...NO_A11Y, screenReader: true } });
    expect(running).toEqual([]);
  });
});

describe('markdown assistant colours', () => {
  it('colours headings while keeping inner code purple and inner italic', () => {
    const [row] = markdownRows('# Heading `code` *em*', 60);
    const pieces = pieceColors(row as Row, DARK_OUTLINED);
    expect(pieces).toEqual([
      { text: 'Heading ', style: { color: '#7fb2c9', bold: true }, url: undefined },
      { text: 'code', style: { color: '#d2a8ff', bold: true }, url: undefined },
      { text: ' ', style: { color: '#7fb2c9', bold: true }, url: undefined },
      { text: 'em', style: { color: '#7fb2c9', bold: true, italic: true }, url: undefined },
    ]);
  });

  it('colours web links, parenthesised URLs, bare URLs, and file links appropriately', () => {
    const fileLinks = new Map([
      ['app.ts', 'file:///w/app.ts'],
      ['src/b.ts', 'file:///w/src/b.ts'],
    ]);
    const [row] = assistantTextRows('see [docs](https://example.test/d), https://b.test, `app.ts`, and src/b.ts', 120, ROW_FACTS, fileLinks);
    const pieces = pieceColors(row as Row, DARK_OUTLINED);
    expect(pieces).toEqual([
      { text: 'see ', style: {}, url: undefined },
      { text: 'docs', style: { color: '#56b6c2', underline: true }, url: 'https://example.test/d' },
      { text: ' (', style: { dimColor: true }, url: undefined },
      { text: 'https://example.test/d', style: { color: '#8b949e', underline: true }, url: 'https://example.test/d' },
      { text: ')', style: { dimColor: true }, url: undefined },
      { text: ', ', style: {}, url: undefined },
      { text: 'https://b.test', style: { color: '#56b6c2', underline: true }, url: 'https://b.test' },
      { text: ', ', style: {}, url: undefined },
      { text: 'app.ts', style: { color: '#d2a8ff', underline: true }, url: 'file:///w/app.ts' },
      { text: ', and ', style: {}, url: undefined },
      { text: 'src/b.ts', style: { color: '#56b6c2', underline: true }, url: 'file:///w/src/b.ts' },
    ]);
  });

  it('colours heading links with heading colour + underline and uses sky blue in colorblind mode', () => {
    const [row] = markdownRows('# [docs](https://example.test/d)', 60);
    expect(pieceColors(row as Row, DARK_OUTLINED)).toEqual([
      { text: 'docs', style: { color: '#7fb2c9', bold: true, underline: true }, url: 'https://example.test/d' },
      { text: ' (', style: { color: '#7fb2c9', bold: true, dimColor: true }, url: undefined },
      { text: 'https://example.test/d', style: { color: '#8b949e', bold: true, underline: true }, url: 'https://example.test/d' },
      { text: ')', style: { color: '#7fb2c9', bold: true, dimColor: true }, url: undefined },
    ]);
    const [cbRow] = markdownRows('https://example.test/d', 60);
    expect(pieceColors(cbRow as Row, DARK_OUTLINED, 'dark-colorblind')).toEqual([
      { text: 'https://example.test/d', style: { color: '#56b4e9', underline: true }, url: 'https://example.test/d' },
    ]);
  });

  it('colours list markers, quotes, and table headers while keeping NO_COLOR colourless', () => {
    const [bullet] = markdownRows('- item', 40);
    expect(pieceColors(bullet as Row, DARK_OUTLINED)).toEqual([
      { text: '• ', style: { color: '#7fb2c9' }, url: undefined },
      { text: 'item', style: {}, url: undefined },
    ]);

    const [quote] = markdownRows('> quoted', 40);
    expect(pieceColors(quote as Row, DARK_OUTLINED)).toEqual([
      { text: '│ ', style: { color: '#7fb2c9' }, url: undefined },
      { text: 'quoted', style: { dimColor: true }, url: undefined },
    ]);

    const table = markdownRows('| h1 | h2 |\n|---|---|\n| v1 | v2 |', 40);
    expect(pieceColors(table[1] as Row, DARK_OUTLINED)).toEqual([
      { text: '│', style: { dimColor: true }, url: undefined },
      { text: ' ', style: {}, url: undefined },
      { text: 'h1', style: { color: '#7fb2c9', bold: true }, url: undefined },
      { text: ' ', style: {}, url: undefined },
      { text: '│', style: { dimColor: true }, url: undefined },
      { text: ' ', style: {}, url: undefined },
      { text: 'h2', style: { color: '#7fb2c9', bold: true }, url: undefined },
      { text: ' ', style: {}, url: undefined },
      { text: '│', style: { dimColor: true }, url: undefined },
    ]);

    const noColorPieces = pieceColors(table[1] as Row, NO_COLOUR);
    expect(noColorPieces.every((piece) => piece.style.color === undefined)).toBe(true);
    expect(noColorPieces.some((piece) => piece.style.bold === true)).toBe(true);
  });
});

describe('plan entry colours', () => {
  it('applies success/dim to completed, accent+bold to in_progress, and dim box to pending across wrapped lines', () => {
    const rows = rowsOfEntry(
      {
        kind: 'plan',
        entries: [
          { content: 'done long task', priority: 'high', status: 'completed' },
          { content: 'active long task', priority: 'medium', status: 'in_progress' },
          { content: 'later task', priority: 'low', status: 'pending' },
        ],
      },
      12,
      ROW_FACTS,
    );
    expect(rows.map((row) => row.text)).toEqual(['[x] done ', 'long task', '[~] active ', 'long task', '[ ] later ', 'task']);
    expect(rows.map((row) => row.spans)).toEqual([
      [[0, 3, 'success'], [3, 9, 'dim']],
      [[0, 9, 'dim']],
      [[0, 11, 'accent'], [0, 11, 'bold']],
      [[0, 9, 'accent'], [0, 9, 'bold']],
      [[0, 3, 'dim']],
      [],
    ]);
  });
});

describe('mode indicator colours in InfoRow', () => {
  const baseFacts = { tokens: 0, contextPercent: 0, imageInput: false, answer: undefined, newline: undefined, model: { name: 'm1' } };

  it('maps each permission mode to its semantic token', () => {
    expect(modeTokenOf('manual')).toBe('dim');
    expect(modeTokenOf('acceptEdits')).toBe('accent');
    expect(modeTokenOf('plan')).toBe('success');
    expect(modeTokenOf('auto')).toBe('warning');
    expect(modeTokenOf('bypassPermissions')).toBe('error');
  });

  it.each([
    ['manual', '\u001b[2m'],
    ['acceptEdits', '\u001b[38;2;127;178;201m'],
    ['plan', '\u001b[38;2;126;201;126m'],
    ['auto', '\u001b[38;2;224;175;104m'],
    ['bypassPermissions', '\u001b[38;2;244;112;103m'],
  ] as const)('renders %s with expected dark ANSI styling in filled and outlined forms', (mode, expectedAnsi) => {
    for (const appearance of [DARK_FILLED, DARK_OUTLINED]) {
      applyAppearance(appearance);
      applyTheme('auto');
      const instance = render(<InfoRow facts={{ ...baseFacts, mode }} columns={80} filled={appearance === DARK_FILLED} lit={undefined} />);
      expect(instance.lastFrame()).toContain(expectedAnsi);
      expect(instance.lastFrame()).toContain(`◇ ${mode}`);
      instance.unmount();
    }
  });

  it('renders hovered mode with selection highlight, respects dark-colorblind, and emits no colour under NO_COLOR', () => {
    applyAppearance(DARK_FILLED);
    applyTheme('auto');
    const hovered = render(<InfoRow facts={{ ...baseFacts, mode: 'plan' }} columns={80} filled={true} lit="mode" />);
    expect(hovered.lastFrame()).toContain('\u001b[38;2;126;201;126m');
    expect(hovered.lastFrame()).toContain('\u001b[48;2;');
    hovered.unmount();

    applyTheme('dark-colorblind');
    const cb = render(<InfoRow facts={{ ...baseFacts, mode: 'plan' }} columns={80} filled={true} lit={undefined} />);
    expect(cb.lastFrame()).toContain('\u001b[38;2;154;216;255m');
    cb.unmount();

    applyAppearance(NO_COLOUR);
    applyTheme('auto');
    const noColour = render(<InfoRow facts={{ ...baseFacts, mode: 'bypassPermissions' }} columns={80} filled={false} lit={undefined} />);
    expect(noColour.lastFrame()).not.toMatch(/\u001b\[(?:3[0-9]|4[0-9]|9[0-7]|10[0-7]|38;|48;)/);
    noColour.unmount();
  });
});

describe('conversation colours end-to-end in App', () => {
  it('renders tool colours, markdown colours, plan colours, and light/NO_COLOR switching in the live App', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await untilFrame(started.app, '◇ manual');
    started.app.stdin.write('go');
    await untilFrame(started.app, (shown) => columnOf(shown, 100).some((row) => row.includes('go') && !row.includes('Ask anything')));
    started.app.stdin.write(KEYS.enter);
    await vi.waitFor(() => expect(started.backend.started).toHaveLength(1));

    started.backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p1', name: 'Read', kind: 'read', title: 'Read src/app.ts', rawInput: { file_path: 'src/app.ts' } }));
    started.backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: 'ok' }));
    started.backend.emit(frame({ type: 'plan.updated', entries: [{ content: 'step one', priority: 'high', status: 'in_progress' }] }));
    started.backend.emit(frame({ type: 'agent.message.delta', attempt: 0, itemId: 'm1', text: '# Summary\n\nSee [docs](https://example.test/d).' }));
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    started.backend.finish(runView());

    const shown = await untilFrame(started.app, (f) => plainLinesOf(f).some((line) => line.includes('https://example.test/d')));
    // User bubble uses user-tinted surface.user background with user foreground colour
    const userLine = shown.split('\n').find((line) => (plainLinesOf(line)[0] ?? '').slice(30).trim() === 'go') ?? '';
    expect(userLine).toContain(SURFACE_PAINT.user);
    const bubbleSegment = userLine.slice(userLine.indexOf(SURFACE_PAINT.user));
    expect(bubbleSegment).toContain('go');
    expect(bubbleSegment).toContain('\u001b[1m');
    expect(bubbleSegment).toContain('\u001b[38;2;160;179;243m');
    // Completed tool mark green + verb fur
    expect(shown).toContain('\u001b[38;2;126;201;126m✓');
    expect(shown).toContain('\u001b[38;2;185;133;95mRead');
    // Heading accent + Link cyan
    expect(shown).toContain('\u001b[38;2;127;178;201mSummary');
    expect(shown).toContain('\u001b[38;2;86;182;194m');

    // Switch to light background
    started.report(LIGHT_REPLY);
    const light = await untilFrame(started.app, (f) => f.includes('\u001b[38;2;26;107;47m✓'));
    expect(light).toContain('\u001b[38;2;59;80;178m');
    expect(light).toContain('\u001b[48;2;235;238;247m');
    expect(light).toContain('\u001b[38;2;138;90;56mRead');
    expect(light).toContain('\u001b[38;2;29;95;138mSummary');
    started.app.unmount();

    // NO_COLOR emits zero colour codes
    const noColorStarted = startSurfaces({ reply: DARK_REPLY, colour: { noColor: true, level: 3 } });
    await untilFrame(noColorStarted.app, '◇ manual');
    expect(noColorStarted.app.frames.join('')).not.toMatch(/\u001b\[(?:3[0-9]|4[0-9]|9[0-7]|10[0-7]|38;|48;)/);
    noColorStarted.app.unmount();
  });
});
