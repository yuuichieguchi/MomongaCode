import { describe, expect, it, vi } from 'vitest';
import { SCRIPTED_MODEL } from '@momonga/testkit';
import { runView } from '../fake-backend.ts';
import { account, startPlan } from '../fake-plan-gateway.tsx';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { frame } from '../tui-harness.tsx';
import { DARK_REPLY, LIGHT_REPLY, SURFACE_PAINT, background, plainLinesOf, startSurfaces } from './surface-harness.tsx';

import { columnOf, mainPaneOf } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

vi.hoisted(() => {
  process.env['FORCE_COLOR'] = '3';
});

const ANY_BACKGROUND = '\u001b[48;';
const TOP_EDGE = /^ *▗▄+▖$/;
const CTRL_O = '\u000f';
const BACKSPACE = '\u007f';

const rawLineWith = (shown: string, text: string): string => {
  const row = shown.split('\n').find((line) => plainLinesOf(line)[0]?.slice(30).includes(text)) ?? '';
  let visible = 0;
  let i = 0;
  while (i < row.length && visible < 30) {
    if (row[i] === '\u001b' && row[i + 1] === '[') {
      const end = row.indexOf('m', i);
      if (end !== -1) {
        i = end + 1;
        continue;
      }
    }
    visible += 1;
    i += 1;
  }
  return row.slice(i);
};

const ready = (app: Instance): Promise<string> => untilFrame(app, '◇ manual');

const filledReady = async (app: Instance): Promise<void> => {
  expect(await ready(app)).toContain(SURFACE_PAINT.input);
};

const running = async (started: ReturnType<typeof startSurfaces>): Promise<void> => {
  started.app.stdin.write('go');
  await untilFrame(started.app, (shown) => columnOf(shown, 100).some((row) => row.includes('go') && !row.includes('Ask anything')));
  started.app.stdin.write(KEYS.enter);
  await started.backend.called('openSession');
};

const BOTTOM_EDGE = /^ *▝▀+▘$/;

describe('the slash menu on a filled screen', () => {
  it('stands inside the card: one top edge above the menu, no edge between the menu and the draft, one bottom edge below the info row', async () => {
    const { app } = startSurfaces({ reply: DARK_REPLY });
    await ready(app);
    app.stdin.write('/the');
    const open = await untilFrame(app, '/theme');
    const lines = columnOf(plainLinesOf(open).join('\n'), 100);
    const menu = lines.findIndex((line) => line.includes('/theme') && line.includes('›'));
    const draft = lines.findLastIndex((line) => line.includes('/the') && !line.includes('theme'));
    const tops = lines.flatMap((line, index) => (TOP_EDGE.test(line) ? [index] : []));
    const bottoms = lines.flatMap((line, index) => (BOTTOM_EDGE.test(line) ? [index] : []));
    expect(tops).toHaveLength(1);
    expect(bottoms).toHaveLength(1);
    expect(tops[0]).toBeLessThan(menu);
    expect(menu).toBeLessThan(draft);
    expect(bottoms[0]).toBe(draft + 3);
    expect(rawLineWith(open, '/theme')).toContain(SURFACE_PAINT.input);
    for (let row = (tops[0] ?? 0) + 1; row < draft; row += 1) expect(open.split('\n')[row]).toContain('\u001b[48;2;');
    app.stdin.write(BACKSPACE.repeat(4));
    const closed = columnOf(plainLinesOf(await untilFrame(app, (shown) => !shown.includes('/theme'))).join('\n'), 100);
    expect(closed.filter((line) => TOP_EDGE.test(line))).toHaveLength(1);
    app.unmount();
  });

  it('draws the open menu inside one rounded border when outlined', async () => {
    const { app } = startSurfaces({ reply: undefined });
    await ready(app);
    app.stdin.write('/the');
    const lines = columnOf(plainLinesOf(await untilFrame(app, '/theme')).join('\n'), 100);
    const menu = lines.findIndex((line) => line.includes('/theme') && line.includes('›'));
    const draft = lines.findLastIndex((line) => line.includes('/the') && !line.includes('theme'));
    const top = lines.findIndex((line) => line.startsWith('╭'));
    expect(lines.filter((line) => line.startsWith('╭'))).toHaveLength(1);
    expect(top).toBeLessThan(menu);
    for (let row = top + 1; row <= draft + 2; row += 1) expect(lines[row]?.startsWith('│')).toBe(true);
    expect(lines[draft + 3]?.startsWith('╰')).toBe(true);
    app.unmount();
  });
});

describe('a light background', () => {
  it('fills the card and the bubble with black blended into white by the light shares', async () => {
    const started = startSurfaces({ reply: LIGHT_REPLY });
    expect(await ready(started.app)).toContain(background(242, 242, 242));
    started.app.stdin.write('hello there');
    await untilFrame(started.app, 'hello there');
    started.app.stdin.write(KEYS.enter);
    await started.backend.called('openSession');
    await untilFrame(started.app, (shown) => shown.includes(background(235, 238, 247)));
    started.app.unmount();
  });
});

describe('the info row while no model is connected', () => {
  it('stays blank inside the card so the card keeps its height', async () => {
    const { app } = await startPlan({ models: [], accounts: [account({ state: 'registered', active: false, pinnedBy: [] })] }, {}, { columns: 100 });
    const raw = await untilFrame(app, 'no model connected · /login');
    const plain = plainLinesOf(raw).join('\n');
    const lines = columnOf(plain, 100);
    const main = mainPaneOf(plain, 100);
    const draft = lines.findIndex((line) => line.includes('Ask anything'));
    expect(draft).toBeGreaterThanOrEqual(0);
    expect(lines[draft + 1]).toMatch(/^│ +│$/);
    expect(lines[draft + 2]).toMatch(/^│ +│$/);
    expect(lines[draft + 3]?.startsWith('╰')).toBe(true);
    expect(main[draft + 4]).toContain('no model connected · /login');
    app.unmount();
  });
});

describe('screen-reader mode with a background reply', () => {
  it('draws no fill, no edge and no bubble, and echoes the sent message as > text', async () => {
    const started = startSurfaces({ reply: DARK_REPLY, a11y: { screenReaderFlag: true, env: {} } });
    await untilOutput(started.app, 'mode: manual');
    started.app.stdin.write('hello there');
    await untilFrame(started.app, 'hello there');
    started.app.stdin.write(KEYS.enter);
    await started.backend.called('openSession');
    await untilOutput(started.app, '> hello there');
    const written = started.app.frames.join('\n');
    expect(written).not.toContain(ANY_BACKGROUND);
    expect(written).not.toMatch(/[▗▖▝▘▎⎿]/);
    started.app.unmount();
  });
});

describe('screens drawn by the shared row text stay unfilled on a filled screen', () => {
  it('draws the waiting row without a fill while the card is filled', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await filledReady(started.app);
    await running(started);
    const shown = await untilFrame(started.app, 'esc to cancel');
    expect(shown).toContain(SURFACE_PAINT.input);
    expect(rawLineWith(shown, 'esc to cancel')).not.toContain(ANY_BACKGROUND);
    started.app.unmount();
  });

  it('draws the /theme choice panel with no fill but the selection fill on its chosen row', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await filledReady(started.app);
    started.app.stdin.write('/theme');
    await untilFrame(started.app, '/theme');
    started.app.stdin.write(KEYS.enter);
    const shown = await untilFrame(started.app, '5. light-colorblind');
    for (const text of ['2. dark', '3. light', '4. dark-colorblind', '5. light-colorblind']) expect(rawLineWith(shown, text)).not.toContain(ANY_BACKGROUND);
    const chosen = rawLineWith(shown, '1. auto');
    expect(chosen).toContain('›');
    expect(chosen).toContain(background(59, 74, 81));
    started.app.unmount();
  });

  it('draws the tool viewer without a fill', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await filledReady(started.app);
    await running(started);
    started.backend.emit(frame({ type: 'tool.call', callId: 'c1', providerCallId: 'p-c1', name: 'Bash', kind: 'execute', title: 'Bash seq', rawInput: {} }));
    started.backend.emit(frame({ type: 'tool.completed', callId: 'c1', status: 'completed', output: Array.from({ length: 30 }, (_, index) => `out ${index}`).join('\n') }));
    await untilFrame(started.app, 'out 29');
    started.app.stdin.write(CTRL_O);
    const shown = await untilFrame(started.app, 'esc to return');
    for (const text of ['out 0', 'out 1', 'esc to return']) expect(rawLineWith(shown, text)).not.toContain(ANY_BACKGROUND);
    started.app.unmount();
  });

  it('draws the /model screen without a fill', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await filledReady(started.app);
    started.app.stdin.write('/model');
    await untilFrame(started.app, '/model');
    started.app.stdin.write(KEYS.enter);
    const shown = await untilFrame(started.app, 'Model settings');
    expect(rawLineWith(shown, 'Model settings')).not.toContain(ANY_BACKGROUND);
    expect(rawLineWith(shown, SCRIPTED_MODEL)).not.toContain(ANY_BACKGROUND);
    started.app.unmount();
  });

  it('draws the subagent view header without a fill', async () => {
    const started = startSurfaces({ reply: DARK_REPLY });
    await filledReady(started.app);
    await running(started);
    started.app.stdin.write('\u0018b');
    await untilFrame(started.app, (shown) => !shown.includes('MomongaCode'));
    started.backend.following().onChildStarted?.('general-purpose', 'child-1', 0, SCRIPTED_MODEL, undefined);
    await untilFrame(started.app, 'general-purpose · starting');
    started.backend.emit(frame({ type: 'run.status', from: 'RUNNING', to: 'COMPLETED' }));
    started.backend.finish(runView());
    started.app.stdin.write(KEYS.down);
    started.app.stdin.write(KEYS.down);
    started.app.stdin.write(KEYS.enter);
    await untilFrame(started.app, 'Subagent general-purpose');
    started.app.stdin.write('\u0018b');
    const shown = await untilFrame(started.app, (now) => now.includes('MomongaCode') && now.includes('model: scripted-model'));
    expect(rawLineWith(shown, 'model: scripted-model')).not.toContain(ANY_BACKGROUND);
    expect(shown).toContain(SURFACE_PAINT.input);
    started.app.unmount();
  });
});
