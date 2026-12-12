import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { systemTiming } from '@momonga/foundation';
import { acceptedReasoningEfforts } from '@momonga/protocol';
import type { AgentProfileView, DetectedLocalServer, RequestProfileView } from '@momonga/protocol';
import { modelSettings } from '@momonga/testkit';
import { dropUpHitAt, dropUpPlacement, firstEnabledDropUpIndex, modelDropUpItems, nextEnabledDropUpIndex } from '../../src/tui/screen/drop-up.tsx';
import type { DropUpItem } from '../../src/tui/screen/drop-up.tsx';
import { capabilitiesOf, listedEntryOf } from '../fake-backend.ts';
import { CHATGPT, account, startPlan } from '../fake-plan-gateway.tsx';
import { ollamaFound } from '../models-shell-harness.ts';
import { infoControlAt, infoLayout } from '../../src/tui/screen/input-box.tsx';
import type { FooterFacts } from '../../src/tui/screen/footer.tsx';
import { displayWidth } from '../../src/tui/screen/wrap.ts';
import type { TerminalEvent } from '../../src/tui/terminal/events.ts';
import { SESSION } from '../fake-backend.ts';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { runStarted, start } from '../tui-harness.tsx';
import { columnOf } from './screen-fakes.ts';
import { freshPlace } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const MODEL_A = 'scripted/alpha';
const MODEL_B = 'scripted/beta';
const MODEL_C = 'scripted/gamma';
const REASONING = { control: 'reasoning_effort', lowest: 'low' } as const;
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

const hitCoords = (app: Instance, snippet: string, offset = 0): { row: number; col: number } => {
  const lines = plainScreenLines(app);
  const index = lines.findLastIndex((line) => line.includes(snippet));
  if (index < 0) throw new Error(`missing "${snippet}" in screen:\n${lines.join('\n')}`);
  const line = lines[index] ?? '';
  return { row: index + 1, col: displayWidth(line.slice(0, line.indexOf(snippet))) + 1 + offset };
};

const prepareModelsPlace = (models: readonly string[], startModel: string) => {
  const place = freshPlace();
  fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
  fs.writeFileSync(
    place.userFile,
    JSON.stringify(
      modelSettings({
        start: startModel,
        models: models.map((id) => ({ provider: 'scripted', id: id.replace(/^scripted\//, '') })),
      }),
      null,
      2,
    ),
  );
  return place;
};

const readStoredSettings = (settingsFile: string): { models: { start?: string; connections: Array<{ provider: string; models: Array<{ id: string; effort?: string }> }> }; permissions?: { defaultMode?: string } } =>
  JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as { models: { start?: string; connections: Array<{ provider: string; models: Array<{ id: string; effort?: string }> }> }; permissions?: { defaultMode?: string } };

const sampleFacts = (effort?: string): FooterFacts => ({
  mode: 'manual',
  tokens: 0,
  contextPercent: 0,
  answer: undefined,
  newline: undefined,
  model: effort === undefined ? { name: 'alpha' } : { name: 'alpha', effort },
});

describe('infoLayout model/effort spans and drop-up placement', () => {
  it('separates model and effort controls and drops effort before model when narrow', () => {
    const facts = sampleFacts('effort: medium');
    const wide = infoLayout(facts, 80, false);
    expect(wide.model?.label).toBe('alpha');
    expect(wide.effort?.label).toBe('medium');
    expect(wide.effort?.from).toBe((wide.model?.to ?? 0) + 2);
    expect(infoControlAt(facts, 80, false, wide.model!.from)).toBe('model');
    expect(infoControlAt(facts, 80, false, wide.effort!.from)).toBe('effort');

    const narrow = infoLayout(facts, 30, false);
    expect(narrow.model?.label).toBe('alpha');
    expect(narrow.effort).toBeUndefined();
    expect(infoControlAt(facts, 30, false, narrow.model!.from)).toBe('model');
  });

  it('right-aligns the drop-up box to anchorEnd and resolves hit regions accurately', () => {
    const items: DropUpItem[] = [
      { id: 'low', label: 'low', active: false },
      { id: 'medium', label: 'medium', active: true },
      { id: 'high', label: 'high', active: false },
    ];
    const placement = dropUpPlacement(items, 80, 68, 30, 8);
    expect(placement.colTo).toBe(68);
    expect(placement.framed).toBe(true);
    expect(placement.totalRows).toBe(5);
    expect(placement.rowFrom).toBe(25);
    expect(placement.rowTo).toBe(29);
    expect(dropUpHitAt(items, 0, placement, 25, placement.colFrom)).toBe('frame');
    expect(dropUpHitAt(items, 0, placement, 29, placement.colFrom)).toBe('frame');
    expect(dropUpHitAt(items, 0, placement, 26, placement.colFrom - 1)).toBe('outside');
    expect(dropUpHitAt(items, 0, placement, 26, placement.colTo)).toBe('outside');
    expect(dropUpHitAt(items, 0, placement, 30, placement.colFrom + 2)).toBe('outside');
    expect(dropUpHitAt(items, 0, placement, 27, placement.colFrom + 2)).toEqual({ kind: 'item', index: 1 });
  });

  it('supports scrolling when items exceed visibleRows', () => {
    const items: DropUpItem[] = Array.from({ length: 8 }, (_, idx) => ({ id: `m${idx}`, label: `model-${idx}`, active: idx === 0 }));
    const placement = dropUpPlacement(items, 80, 68, 30, 6);
    expect(placement.visibleRows).toBe(4);
    expect(placement.rowFrom).toBe(24);
    expect(placement.rowTo).toBe(29);
    expect(dropUpHitAt(items, 0, placement, 28, placement.colFrom + 2)).toBe('more-down');
    expect(dropUpHitAt(items, 2, placement, 25, placement.colFrom + 2)).toBe('more-up');
    expect(dropUpHitAt(items, 2, placement, 26, placement.colFrom + 2)).toEqual({ kind: 'item', index: 2 });
  });

  it('left-aligns the drop-up box to anchor when align is left and clamps inside the card when narrow', () => {
    const items: DropUpItem[] = [
      { id: 'manual', label: 'manual', active: true },
      { id: 'acceptEdits', label: 'acceptEdits', active: false },
      { id: 'plan', label: 'plan', active: false },
      { id: 'auto', label: 'auto', active: false },
    ];
    const modeLayout = infoLayout(sampleFacts('effort: medium'), 80, false);
    const leftPlacement = dropUpPlacement(items, 80, modeLayout.mode!.from, 30, 8, 'left');
    expect(leftPlacement.colFrom).toBe(modeLayout.mode!.from);
    expect(leftPlacement.framed).toBe(true);
    expect(leftPlacement.totalRows).toBe(6);
    expect(leftPlacement.rowTo).toBe(29);
    expect(dropUpHitAt(items, 0, leftPlacement, 25, leftPlacement.colFrom + 2)).toEqual({ kind: 'item', index: 0 });

    const narrow = dropUpPlacement(items, 20, 12, 20, 8, 'left');
    expect(narrow.colFrom).toBeLessThanOrEqual(12);
    expect(narrow.colTo).toBeLessThanOrEqual(20);
  });
});

describe('clicking model and effort in InfoRow opens a drop-up and persists defaults', () => {
  it('switches the session model, writes models.start to settings, and shows the hand-over line on next send', async () => {
    const place = prepareModelsPlace([MODEL_A, MODEL_B, MODEL_C], MODEL_A);
    const { app, backend, terminal } = await start(
      {
        models: [MODEL_A, MODEL_B, MODEL_C],
        reasoning: { [MODEL_A]: REASONING, [MODEL_B]: REASONING, [MODEL_C]: REASONING },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: MODEL_A, effort: 'medium' },
        startedRuns: [{ modelSwitch: { from: MODEL_A, to: MODEL_B } }],
      },
      {},
      { columns: 150, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('alpha  medium'));
      const askRowBefore = hitCoords(app, 'Ask anything').row;
      const chipsRowBefore = hitCoords(app, '▭ project').row;
      const infoRowBefore = hitCoords(app, 'alpha  medium').row;

      const modelHit = hitCoords(app, 'alpha  medium', 1);
      terminal.emit(mouse('move', modelHit.row, modelHit.col, 'none'));
      click(terminal, modelHit.row, modelHit.col);
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ scripted'));
      const openedLines = columnOf(stripVTControlCharacters(opened), 150);
      const dropItemRow = openedLines.findIndex((line) => line.includes('✓ scripted'));
      const infoRowIndex = openedLines.findIndex((line) => line.includes('alpha  medium'));
      expect(dropItemRow).toBeGreaterThanOrEqual(0);
      expect(dropItemRow).toBeLessThan(infoRowIndex);
      expect(hitCoords(app, 'Ask anything').row).toBe(askRowBefore);
      expect(hitCoords(app, '▭ project').row).toBe(chipsRowBefore);
      expect(hitCoords(app, 'alpha  medium').row).toBe(infoRowBefore);
      const rowDirectlyAboveInfo = plainScreenLines(app)[infoRowBefore - 2] ?? '';
      expect(rowDirectlyAboveInfo).toContain('╰');
      expect(rowDirectlyAboveInfo).toContain('╯');

      const scriptedHit = hitCoords(app, '✓ scripted', 1);
      terminal.emit(mouse('move', scriptedHit.row, scriptedHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ alpha') && stripVTControlCharacters(shown).includes('beta'));

      const betaHit = hitCoords(app, 'beta', 2);
      click(terminal, betaHit.row, betaHit.col);
      await untilFrame(app, (shown) => shown.includes('beta  medium') && !stripVTControlCharacters(shown).includes('✓ scripted'));
      await untilOutput(app, 'model: beta (effort: medium); applies from the next run');
      expect(readStoredSettings(place.userFile).models.start).toBe(MODEL_B);
      expect(backend.calls.filter((call) => call === 'openSession')).toHaveLength(1);

      await runStarted(backend, app, 'after switch');
      await untilOutput(app, '── conversation handed over: alpha → beta ──');
    } finally {
      app.unmount();
    }
  });

  it('switches reasoning effort from drop-up, saves the model default to settings, and toggles/closes cleanly', async () => {
    const place = prepareModelsPlace([MODEL_A, MODEL_B], MODEL_A);
    const { app, backend, terminal } = await start(
      {
        models: [MODEL_A, MODEL_B],
        reasoning: { [MODEL_A]: REASONING, [MODEL_B]: REASONING },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: MODEL_A, effort: 'medium' },
      },
      {},
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('alpha  medium'));

      const effortHit = hitCoords(app, 'medium', 1);
      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ medium') && stripVTControlCharacters(shown).includes('high'));

      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('✓ medium'));

      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ medium'));
      const modelHit = hitCoords(app, 'alpha  medium', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ scripted'));

      click(terminal, 3, 40);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('✓ scripted'));

      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ medium'));
      const openCalls = backend.calls.filter((call) => call === 'openSession').length;
      click(terminal, 4, 5);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('✓ medium'));
      expect(backend.calls.filter((call) => call === 'openSession')).toHaveLength(openCalls);

      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ medium'));
      const highHit = hitCoords(app, '  high ', 2);
      click(terminal, highHit.row, highHit.col);
      await untilFrame(app, (shown) => shown.includes('alpha  high') && !stripVTControlCharacters(shown).includes('✓ medium'));
      await untilOutput(app, 'effort: high for alpha; saved');

      const stored = readStoredSettings(place.userFile);
      const alphaEntry = stored.models.connections[0]?.models.find((entry) => entry.id === 'alpha');
      expect(alphaEntry?.effort).toBe('high');
    } finally {
      app.unmount();
    }
  });

  it('supports keyboard navigation (Up/Down/Enter/Esc) and ignores unavailable efforts when model declares none', async () => {
    const place = prepareModelsPlace([MODEL_A, MODEL_B], MODEL_A);
    const { app, terminal } = await start(
      {
        models: [MODEL_A, MODEL_B],
        reasoning: { [MODEL_A]: REASONING },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: MODEL_A, effort: 'medium' },
      },
      {},
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, 'alpha  medium');

      const effortHit = hitCoords(app, 'medium', 1);
      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ medium'));

      app.stdin.write(KEYS.escape);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('✓ medium'));

      click(terminal, effortHit.row, effortHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ medium'));
      const accepted = acceptedReasoningEfforts(REASONING);
      const mediumIndex = accepted.indexOf('medium');
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);
      const nextLevel = accepted[(mediumIndex + 1) % accepted.length]!;
      await untilFrame(app, `alpha  ${nextLevel}`);

      const modelHit = hitCoords(app, `alpha  ${nextLevel}`, 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ scripted'));
      app.stdin.write(KEYS.right);
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('beta') && !shown.includes(`beta  ${nextLevel}`));
      await untilOutput(app, 'model: beta (effort: not available); applies from the next run');
      expect(readStoredSettings(place.userFile).models.start).toBe(MODEL_B);
    } finally {
      app.unmount();
    }
  });
});

describe('live server availability in model drop-up', () => {
  const OLLAMA_ADDR = 'http://127.0.0.1:11434';
  const OLLAMA_A = 'ollama/a:latest';
  const OLLAMA_B = 'ollama/b:latest';
  const OLLAMA_C = 'ollama/c:latest';

  const prepareOllamaPlace = (ids: readonly string[], startId: string) => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: `ollama/${startId}`,
          models: ids.map((id) => ({ adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id })),
        }),
        null,
        2,
      ),
    );
    return place;
  };

  it('computes enabled indices and filters modelDropUpItems across all availability cases', () => {
    const entries = [listedEntryOf(OLLAMA_A, capabilitiesOf()), listedEntryOf(OLLAMA_B, capabilitiesOf()), listedEntryOf(OLLAMA_C, capabilitiesOf())];
    const shown = (id: string) => id.replace(/:latest$/, '');

    expect(modelDropUpItems(entries, OLLAMA_A, shown, { notListed: new Set([OLLAMA_B]), unreachable: new Set() })).toEqual([
      { id: OLLAMA_A, label: 'ollama/a', active: true },
      { id: OLLAMA_C, label: 'ollama/c', active: false },
    ]);

    const currentMissing = modelDropUpItems(entries, OLLAMA_A, shown, { notListed: new Set([OLLAMA_A, OLLAMA_C]), unreachable: new Set() });
    expect(currentMissing).toEqual([
      { id: OLLAMA_A, label: 'ollama/a (not on server)', active: true, disabled: true },
      { id: OLLAMA_B, label: 'ollama/b', active: false },
    ]);
    expect(firstEnabledDropUpIndex(currentMissing, 0)).toBe(1);
    expect(nextEnabledDropUpIndex(currentMissing, 1, 'down')).toBe(1);
    expect(nextEnabledDropUpIndex(currentMissing, 1, 'up')).toBe(1);

    expect(modelDropUpItems(entries, OLLAMA_A, shown, { notListed: new Set(), unreachable: new Set([OLLAMA_A, OLLAMA_B, OLLAMA_C]) })).toEqual([
      { id: OLLAMA_A, label: 'ollama/a', active: true },
      { id: OLLAMA_B, label: 'ollama/b', active: false },
      { id: OLLAMA_C, label: 'ollama/c', active: false },
    ]);

    const allMissing = modelDropUpItems(entries, OLLAMA_A, shown, { notListed: new Set([OLLAMA_A, OLLAMA_B, OLLAMA_C]), unreachable: new Set() });
    expect(allMissing).toEqual([{ id: OLLAMA_A, label: 'ollama/a (not on server)', active: true, disabled: true }]);
    expect(firstEnabledDropUpIndex(allMissing, 0)).toBeUndefined();
  });

  it('hides missing non-current models and keeps present models selectable (Case 2)', async () => {
    const place = prepareOllamaPlace(['a:latest', 'b:latest', 'c:latest'], 'a:latest');
    const { app, terminal } = await start(
      {
        models: [OLLAMA_A, OLLAMA_B, OLLAMA_C],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: OLLAMA_A },
        detected: [ollamaFound(OLLAMA_ADDR, ['a:latest', 'c:latest'])],
      },
      {},
      { columns: 140, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ Ollama'));
      const ollamaHit = hitCoords(app, '✓ Ollama', 1);
      terminal.emit(mouse('move', ollamaHit.row, ollamaHit.col, 'none'));
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ ollama/a'));
      const plain = stripVTControlCharacters(opened);
      expect(plain).toContain('ollama/c');
      expect(plain).not.toContain('ollama/b');
    } finally {
      app.unmount();
    }
  });

  it('shows current missing model disabled, highlights next available model, and ignores click/hover/enter on disabled row (Case 3)', async () => {
    const place = prepareOllamaPlace(['a:latest', 'b:latest'], 'a:latest');
    const { app, backend, terminal } = await start(
      {
        models: [OLLAMA_A, OLLAMA_B],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: OLLAMA_A },
        detected: [ollamaFound(OLLAMA_ADDR, ['b:latest'])],
      },
      {},
      { columns: 180, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ Ollama'));
      const ollamaHit = hitCoords(app, '✓ Ollama', 1);
      terminal.emit(mouse('move', ollamaHit.row, ollamaHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ ollama/a (not on server)'));

      const disabledHit = hitCoords(app, 'ollama/a (not on server)', 2);
      terminal.emit(mouse('move', disabledHit.row, disabledHit.col, 'none'));
      click(terminal, disabledHit.row, disabledHit.col);
      expect(backend.calls.filter((call) => call.startsWith('model:'))).toEqual([]);
      expect(stripVTControlCharacters(app.lastFrame() ?? '')).toContain('ollama/a (not on server)');

      app.stdin.write(KEYS.right);
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('ollama/b') && !stripVTControlCharacters(shown).includes('(not on server)'));
      await untilOutput(app, 'model: ollama/b (effort: not available); applies from the next run');
      expect(readStoredSettings(place.userFile).models.start).toBe(OLLAMA_B);
    } finally {
      app.unmount();
    }
  });

  it('keeps models selectable in drop-up when the server is unreachable (Case 4)', async () => {
    const place = prepareOllamaPlace(['a:latest', 'b:latest'], 'a:latest');
    const { app, terminal } = await start(
      {
        models: [OLLAMA_A, OLLAMA_B],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: OLLAMA_A },
        detected: [],
      },
      {},
      { columns: 140, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ Ollama'));
      const ollamaHit = hitCoords(app, '✓ Ollama', 1);
      terminal.emit(mouse('move', ollamaHit.row, ollamaHit.col, 'none'));
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ ollama/a'));
      expect(stripVTControlCharacters(opened)).toContain('ollama/b');
    } finally {
      app.unmount();
    }
  });

  it('opens drop-up with + Add a model selected when every configured model is absent from its server (Case 6)', async () => {
    const place = prepareOllamaPlace(['a:latest', 'b:latest'], 'a:latest');
    const { app, terminal } = await start(
      {
        models: [OLLAMA_A, OLLAMA_B],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: OLLAMA_A },
        detected: [ollamaFound(OLLAMA_ADDR, [])],
      },
      {},
      { columns: 190, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      const opened = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('+ Add a model') && plain.includes('✓ Ollama');
      });
      expect(stripVTControlCharacters(opened)).not.toContain('✓ ollama/a');

      // + Add a model is initially selected so Enter drills into its choices
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Search this computer for model servers'));

      // Hovering Ollama still shows ollama/a (not on server) disabled
      const ollamaHit = hitCoords(app, '✓ Ollama', 1);
      terminal.emit(mouse('move', ollamaHit.row, ollamaHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('ollama/a (not on server)'));
    } finally {
      app.unmount();
    }
  });
});

describe('clicking mode pill in InfoRow opens a drop-up for the current session', () => {
  it('opens a left-aligned mode drop-up, selects by click and keyboard without saving permissions.defaultMode, toggles, switches, and closes on Shift+Tab', async () => {
    const place = prepareModelsPlace([MODEL_A, MODEL_B], MODEL_A);
    const { app, terminal } = await start(
      {
        models: [MODEL_A, MODEL_B],
        reasoning: { [MODEL_A]: REASONING, [MODEL_B]: REASONING },
        settingsPlace: { home: place.home, projectDir: place.project },
        classifierViews: {
          [MODEL_A]: { model: MODEL_A, key: { classifier: MODEL_A, codeDigest: 'c1', datasetDigest: 'd1' }, measurement: 'not_measured' },
        },
        session: {
          ...SESSION,
          model: MODEL_A,
          effort: 'medium',
        },
      },
      {},
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('alpha  medium'));
      const modeHit = hitCoords(app, '◇ manual', 2);
      click(terminal, modeHit.row, modeHit.col);
      const opened = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('✓ manual') && plain.includes('acceptEdits') && plain.includes('plan') && plain.includes('auto');
      });
      const openedPlain = stripVTControlCharacters(opened);
      expect(openedPlain).not.toContain('bypassPermissions');

      const openedLines = columnOf(openedPlain, 120);
      const boxTopLine = openedLines.find((line) => line.includes('╭') && line.includes('─'));
      const infoLine = openedLines.find((line) => line.includes('◇ manual'));
      expect(boxTopLine).toBeDefined();
      expect(infoLine).toBeDefined();
      expect(boxTopLine!.indexOf('╭')).toBe(infoLine!.indexOf('◇ manual'));
      expect(openedLines[openedLines.indexOf(infoLine!) - 1]).toContain('╰');

      click(terminal, modeHit.row, modeHit.col);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('✓ manual'));

      click(terminal, modeHit.row, modeHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ manual'));
      const modelHit = hitCoords(app, 'alpha  medium', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ scripted') && !stripVTControlCharacters(shown).includes('✓ manual'));
      click(terminal, modeHit.row, modeHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ manual') && !stripVTControlCharacters(shown).includes('✓ scripted'));

      const planHit = hitCoords(app, '  plan', 2);
      click(terminal, planHit.row, planHit.col);
      await untilFrame(app, (shown) => shown.includes('◇ plan') && !stripVTControlCharacters(shown).includes('✓ manual'));
      expect(readStoredSettings(place.userFile).permissions?.defaultMode).toBeUndefined();

      const planModeHit = hitCoords(app, '◇ plan', 2);
      click(terminal, planModeHit.row, planModeHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ plan'));
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('◇ auto') && !stripVTControlCharacters(shown).includes('✓ plan'));
      await untilFrame(app, 'has not been measured for this version');
      expect(readStoredSettings(place.userFile).permissions?.defaultMode).toBeUndefined();

      const autoHit = hitCoords(app, '◇ auto', 2);
      click(terminal, autoHit.row, autoHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ auto'));
      app.stdin.write(KEYS.shiftTab);
      await untilFrame(app, (shown) => shown.includes('◇ manual') && !stripVTControlCharacters(shown).includes('✓ auto'));
    } finally {
      app.unmount();
    }
  });

  it('includes bypassPermissions when bypassAllowed is true, allows switching while busy, and ignores unconnected clicks', async () => {
    const place = prepareModelsPlace([MODEL_A], MODEL_A);
    const { app, backend, terminal } = await start(
      {
        models: [MODEL_A],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: MODEL_A, bypassAllowed: true },
      },
      {},
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, '◇ manual');
      await runStarted(backend, app, 'working');
      await untilFrame(app, 'esc to cancel');

      const modeHit = hitCoords(app, '◇ manual', 2);
      click(terminal, modeHit.row, modeHit.col);
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('bypassPermissions'));
      expect(stripVTControlCharacters(opened)).toContain('✓ manual');

      const bypassHit = hitCoords(app, '  bypassPermissions', 2);
      click(terminal, bypassHit.row, bypassHit.col);
      await untilFrame(app, (shown) => shown.includes('◇ bypassPermissions') && !stripVTControlCharacters(shown).includes('✓ manual'));
    } finally {
      app.unmount();
    }

    const unconnected = await start({ models: [] }, {}, { columns: 120, rows: 35 });
    try {
      await untilFrame(unconnected.app, 'Connect a model to start');
      unconnected.app.stdin.write(KEYS.escape);
      const askFrame = await untilFrame(unconnected.app, 'Ask anything');
      expect(stripVTControlCharacters(askFrame)).not.toContain('◇ manual');
      const askHit = hitCoords(unconnected.app, 'Ask anything');
      click(unconnected.terminal, askHit.row + 2, askHit.col + 3);
      unconnected.app.stdin.write('/help');
      await untilFrame(unconnected.app, '/help');
      expect(stripVTControlCharacters(unconnected.app.lastFrame() ?? '')).not.toContain('✓ manual');
      expect(stripVTControlCharacters(unconnected.app.lastFrame() ?? '')).not.toContain('acceptEdits');
    } finally {
      unconnected.app.unmount();
    }
  });
});

describe('two-pane cascading model drop-up across subscriptions, local servers, and API keys', () => {
  const OLLAMA_ADDR = 'http://127.0.0.1:11434';
  const LM_STUDIO_ADDR = 'http://127.0.0.1:1234/v1';

  const CLAUDE_PROFILE: RequestProfileView = {
    ...CHATGPT,
    id: 'claude-code',
    kind: 'externalCli',
    loginLabel: 'Use Claude Code',
    externalCli: { command: 'claude', loginCommand: 'claude', installHint: 'install claude' },
    messages: { ...CHATGPT.messages, pickerLabel: 'Anthropic (Claude Code subscription)', identityLabel: 'Claude Code' },
  };

  const GROK_PROFILE: RequestProfileView = {
    ...CHATGPT,
    id: 'grok',
    kind: 'oauth',
    loginLabel: 'Continue with Grok',
    messages: { ...CHATGPT.messages, pickerLabel: 'xAI (Grok subscription)', identityLabel: 'Grok' },
  };

  const ANTIGRAVITY_PROFILE: AgentProfileView = {
    id: 'antigravity',
    kind: 'acpAgent',
    connected: true,
    loginLabel: 'Use Google Antigravity',
    messages: {
      pickerLabel: 'Google (Antigravity subscription)',
      description: 'desc',
      planInUseLabel: 'Using Google Antigravity plan',
      signInRequiredMessage: 'Not signed in',
      inviteTitle: 'Use Google Antigravity',
    },
  };

  const REAL_TIMING = { now: Date.now, timers: systemTiming };

  it('opens providers only directly above the model button, opens models to the right on hover without shifting providers, and adds+switches unconfigured models in the right margin', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'chatgpt/gpt-6-luna',
          models: [
            { adapter: 'open-responses', provider: 'chatgpt', plan: { profile: 'chatgpt' }, id: 'gpt-6-luna' },
            { adapter: 'chat-completions', provider: 'openai-api', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY', id: 'gpt-4o-mini' },
          ],
        }),
        null,
        2,
      ),
    );

    const { app, backend, terminal } = await startPlan(
      {
        models: ['chatgpt/gpt-6-luna', 'openai-api/gpt-4o-mini'],
        planTargets: { 'chatgpt/gpt-6-luna': { profile: 'chatgpt', account: 'chatgpt' } },
        profiles: [CHATGPT, CLAUDE_PROFILE, GROK_PROFILE],
        accounts: [
          account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' }),
          account({ profile: 'claude-code', label: 'claude-code', active: true, state: 'active' }),
          account({ profile: 'grok', label: 'grok', active: true, state: 'active' }),
        ],
        catalogs: {
          chatgpt: {
            readAt: '2026-12-04T00:00:00.000Z',
            models: [
              { slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 200000, maxOutputTokens: 16384 },
              { slug: 'gpt-6-codex', displayName: 'GPT-6 Codex', usable: true, contextWindow: 200000, maxOutputTokens: 16384 },
            ],
          },
          'claude-code': {
            readAt: '2026-12-04T00:00:00.000Z',
            models: [
              { slug: 'claude-opus-4-6', displayName: 'Opus 4.6', usable: true, contextWindow: 200000, maxOutputTokens: 16384 },
              { slug: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', usable: true, contextWindow: 200000, maxOutputTokens: 16384 },
              { slug: 'claude-disabled', displayName: 'Disabled', usable: false, reason: 'unavailable' },
            ],
          },
          grok: {
            readAt: '2026-12-04T00:00:00.000Z',
            models: [{ slug: 'grok-4.7', displayName: 'Grok 4.7', usable: true, contextWindow: 131072, maxOutputTokens: 16384 }],
          },
        },
        detected: [ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b', 'llama3.2:latest'])],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'chatgpt/gpt-6-luna' },
        dismissed: { 'invite:chatgpt': 'x', 'invite:claude-code': 'x', 'invite:grok': 'x' },
      },
      {},
      { columns: 190, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('gpt-6-luna'));
      const modelHit = hitCoords(app, 'gpt-6-luna   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);

      // Clicking model button opens ONLY the provider list directly above it (no models box yet)
      const opened = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('OpenAI') && plain.includes('Anthropic') && plain.includes('xAI') && plain.includes('Ollama') && plain.includes('openai-api (API)');
      });
      expect(stripVTControlCharacters(opened)).not.toContain('gpt-6-codex');
      const openAiInitial = hitCoords(app, 'OpenAI', 1);
      expect(openAiInitial.col).toBeGreaterThanOrEqual(modelHit.col - 25);

      // Hover OpenAI -> models pane opens to the RIGHT while OpenAI stays at exact same coordinates
      terminal.emit(mouse('move', openAiInitial.row, openAiInitial.col, 'none'));
      const hoveredOpenAi = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('gpt-6-codex'));
      expect(stripVTControlCharacters(hoveredOpenAi)).toContain('✓ gpt-6-luna');
      const openAiAfterHover = hitCoords(app, 'OpenAI', 1);
      expect(openAiAfterHover).toEqual(openAiInitial);
      const codexHit = hitCoords(app, 'gpt-6-codex', 5);
      expect(codexHit.col).toBeGreaterThan(openAiInitial.col);
      expect(codexHit.col).toBeGreaterThan(158); // Extends into terminal right margin beyond centered 96-col card (offset 62 + width 96 = 158)
      expect(hitCoords(app, '✓ gpt-6-luna', 2).row).toBe(openAiInitial.row);

      // Hover Anthropic -> right pane updates immediately to Claude models, aligned vertically with Anthropic row
      const anthropicHit = hitCoords(app, 'Anthropic', 1);
      terminal.emit(mouse('move', anthropicHit.row, anthropicHit.col, 'none'));
      const hoveredAnthropic = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('claude-opus-4-6') && plain.includes('claude-sonnet-4-6') && plain.includes('claude-disabled (unavailable)');
      });
      expect(stripVTControlCharacters(hoveredAnthropic)).not.toContain('gpt-6-codex');
      expect(hitCoords(app, 'claude-opus-4-6', 2).row).toBe(anthropicHit.row);

      // Hovering & clicking disabled model keeps it unchosen
      const disabledHit = hitCoords(app, 'claude-disabled (unavailable)', 2);
      terminal.emit(mouse('move', disabledHit.row, disabledHit.col, 'none'));
      click(terminal, disabledHit.row, disabledHit.col);
      expect(stripVTControlCharacters(app.lastFrame() ?? '')).toContain('claude-sonnet-4-6');

      // Hover Ollama -> right pane shows local Ollama models
      const ollamaHit = hitCoords(app, 'Ollama', 1);
      terminal.emit(mouse('move', ollamaHit.row, ollamaHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('ollama/llama3.2'));

      // Hover Anthropic again and click unconfigured claude-sonnet-4-6 in right margin -> addTarget + switch + models.start
      terminal.emit(mouse('move', anthropicHit.row, anthropicHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('claude-sonnet-4-6'));
      const sonnetHit = hitCoords(app, 'claude-sonnet-4-6', 6);
      expect(sonnetHit.col).toBeGreaterThan(158);
      click(terminal, sonnetHit.row, sonnetHit.col);

      await untilFrame(app, (shown) => shown.includes('claude-sonnet-4-6') && !stripVTControlCharacters(shown).includes('Anthropic'));
      await untilOutput(app, 'model: claude-sonnet-4-6');
      expect(backend.planCalls.some((call) => call.route === 'accounts/claude-code/targets')).toBe(true);
      expect(readStoredSettings(place.userFile).models.start).toBe('claude-code/claude-sonnet-4-6');
    } finally {
      app.unmount();
    }
  });

  it('auto-adds a detected Ollama model on click without confirmation and prompts for window when LM Studio omits contextWindow', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'ollama/qwen3.5:4b',
          models: [{ adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id: 'qwen3.5:4b' }],
        }),
        null,
        2,
      ),
    );

    const lmServer: DetectedLocalServer = {
      kind: 'lmstudio',
      provider: 'lmstudio',
      address: LM_STUDIO_ADDR,
      models: [{ id: 'mistral-7b', tools: 'yes', ceiling: 32768 }],
    };

    const { app, terminal } = await startPlan(
      {
        models: ['ollama/qwen3.5:4b'],
        detected: [ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b', 'llama3.2:latest']), lmServer],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'ollama/qwen3.5:4b' },
        dismissed: { 'invite:chatgpt': 'x' },
      },
      {},
      { columns: 170, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/qwen3.5:4b'));
      const modelHit = hitCoords(app, 'ollama/qwen3.5:4b   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Ollama'));
      expect(stripVTControlCharacters(opened)).not.toContain('ollama/llama3.2');

      const ollamaHit = hitCoords(app, 'Ollama', 1);
      terminal.emit(mouse('move', ollamaHit.row, ollamaHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('ollama/llama3.2'));

      const llamaHit = hitCoords(app, 'ollama/llama3.2', 2);
      click(terminal, llamaHit.row, llamaHit.col);
      await untilFrame(app, (shown) => shown.includes('ollama/llama3.2') && !stripVTControlCharacters(shown).includes('Ollama'));
      await untilOutput(app, 'model: ollama/llama3.2');
      expect(readStoredSettings(place.userFile).models.start).toBe('ollama/llama3.2:latest');

      // Now open again, hover LM Studio, verify mistral-7b aligns with LM Studio row, click -> prompts for context window, then adds & switches
      const modelHit2 = hitCoords(app, 'ollama/llama3.2   ↑', 1);
      click(terminal, modelHit2.row, modelHit2.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('LM Studio'));
      const lmHit = hitCoords(app, 'LM Studio', 1);
      terminal.emit(mouse('move', lmHit.row, lmHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('lmstudio/mistral-7b'));
      const mistralHit = hitCoords(app, 'lmstudio/mistral-7b', 2);
      expect(mistralHit.row).toBe(lmHit.row);
      click(terminal, mistralHit.row, mistralHit.col);

      await untilFrame(app, 'Context window');
      app.stdin.write('16384');
      app.stdin.write(KEYS.enter);

      await untilFrame(app, (shown) => shown.includes('lmstudio/mistral-7b') && !shown.includes('Context window'));
      await untilOutput(app, 'model: lmstudio/mistral-7b');
      expect(readStoredSettings(place.userFile).models.start).toBe('lmstudio/mistral-7b');
    } finally {
      app.unmount();
    }
  });

  it('auto-adds a detected Phollama model on click without prompting for context window', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'ollama/qwen3.5:4b',
          models: [{ adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id: 'qwen3.5:4b' }],
        }),
        null,
        2,
      ),
    );

    const phollamaServer: DetectedLocalServer = {
      kind: 'phollama',
      provider: 'phollama',
      address: 'http://127.0.0.1:11435/v1',
      models: [{ id: 'qwen4:35b-a3b', tools: 'unknown', contextWindow: 32768, ceiling: 131072 }],
    };

    const { app, terminal } = await startPlan(
      {
        models: ['ollama/qwen3.5:4b'],
        detected: [ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b']), phollamaServer],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'ollama/qwen3.5:4b' },
        dismissed: { 'invite:chatgpt': 'x' },
      },
      {},
      { columns: 170, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/qwen3.5:4b'));
      const modelHit = hitCoords(app, 'ollama/qwen3.5:4b   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Phollama'));

      const phollamaHit = hitCoords(app, 'Phollama', 1);
      terminal.emit(mouse('move', phollamaHit.row, phollamaHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('phollama/qwen4:35b-a3b'));

      const qwenHit = hitCoords(app, 'phollama/qwen4:35b-a3b', 2);
      click(terminal, qwenHit.row, qwenHit.col);
      await untilFrame(app, (shown) => shown.includes('phollama/qwen4:35b-a3b') && !stripVTControlCharacters(shown).includes('Phollama'));
      await untilOutput(app, 'model: phollama/qwen4:35b-a3b');
      expect(readStoredSettings(place.userFile).models.start).toBe('phollama/qwen4:35b-a3b');
    } finally {
      app.unmount();
    }
  });

  it('shows multi-account labels and disabled paused/expired accounts, lazily loads ACP on hover/selection, and falls back to configured models on catalog failure', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'chatgpt/gpt-6-luna',
          models: [{ adapter: 'open-responses', provider: 'chatgpt', plan: { profile: 'chatgpt' }, id: 'gpt-6-luna' }],
        }),
        null,
        2,
      ),
    );

    const { app, backend, terminal } = await startPlan(
      {
        models: ['chatgpt/gpt-6-luna'],
        planTargets: { 'chatgpt/gpt-6-luna': { profile: 'chatgpt', account: 'work' } },
        profiles: [CHATGPT, CLAUDE_PROFILE, GROK_PROFILE],
        agentProfiles: [ANTIGRAVITY_PROFILE],
        accounts: [
          account({ profile: 'chatgpt', label: 'work', active: true, state: 'active' }),
          account({ profile: 'chatgpt', label: 'personal', active: false, state: 'active', paused: {} }),
          account({ profile: 'claude-code', label: 'claude-code', active: true, state: 'needs_sign_in' }),
          account({ profile: 'grok', label: 'grok', active: true, state: 'needs_sign_in' }),
        ],
        agentAccounts: {
          profiles: [ANTIGRAVITY_PROFILE],
          accounts: [
            {
              profile: 'antigravity',
              label: 'antigravity',
              active: true,
              pinnedBy: [],
              state: 'active',
              models: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro' }],
              reported: [],
            },
          ],
        },
        catalogFailures: { work: new Error('catalog unavailable') },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'chatgpt/gpt-6-luna' },
        dismissed: { 'invite:chatgpt': 'x', 'invite:claude-code': 'x', 'invite:grok': 'x', 'invite:antigravity': 'x' },
      },
      {},
      { columns: 170, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('gpt-6-luna'));
      const modelHit = hitCoords(app, 'gpt-6-luna   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);

      // Initially only providers shown; paused/expired oauth disabled; unconfigured needs_sign_in externalCli hidden; ACP not yet called
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return (
          plain.includes('OpenAI (work)') &&
          plain.includes('OpenAI (personal) (paused by limit)') &&
          plain.includes('xAI (sign-in required)') &&
          !plain.includes('Anthropic (sign-in required)') &&
          plain.includes('Google')
        );
      });
      const agentCallsBefore = backend.planCalls.filter((call) => call.route === 'agent-accounts').length;

      // Hover OpenAI (work) -> shows catalog error AND keeps configured gpt-6-luna on the right
      const workHit = hitCoords(app, 'OpenAI (work)', 1);
      terminal.emit(mouse('move', workHit.row, workHit.col, 'none'));
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('catalog unavailable') && plain.includes('✓ gpt-6-luna');
      });

      // Hover Google (ACP) -> triggers lazy agentRow fetch and caches it
      const googleHit = hitCoords(app, 'Google', 1);
      terminal.emit(mouse('move', googleHit.row, googleHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Gemini 3 Pro'));
      const agentCallsAfter = backend.planCalls.filter((call) => call.route === 'agent-accounts').length;
      expect(agentCallsAfter).toBeGreaterThan(agentCallsBefore);

      // Hover away to OpenAI (work) and back to Google -> cached, no second ACP fetch
      terminal.emit(mouse('move', workHit.row, workHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('catalog unavailable'));
      terminal.emit(mouse('move', googleHit.row, googleHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Gemini 3 Pro'));
      expect(backend.planCalls.filter((call) => call.route === 'agent-accounts').length).toBe(agentCallsAfter);
    } finally {
      app.unmount();
    }
  });

  it('discovers signed-in ACP subscriptions (Google Antigravity) even when no ACP model is saved in settings.json', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'ollama/qwen3.5:4b',
          models: [{ adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id: 'qwen3.5:4b' }],
        }),
        null,
        2,
      ),
    );

    const unconnectedAntigravity: AgentProfileView = { ...ANTIGRAVITY_PROFILE, connected: false };

    const { app, terminal } = await startPlan(
      {
        models: ['ollama/qwen3.5:4b'],
        detected: [ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b'])],
        agentProfiles: [unconnectedAntigravity],
        agentAccounts: {
          profiles: [unconnectedAntigravity],
          accounts: [
            {
              profile: 'antigravity',
              label: 'antigravity',
              active: true,
              pinnedBy: [],
              state: 'active',
              models: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro' }],
              reported: [],
            },
          ],
        },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'ollama/qwen3.5:4b' },
        dismissed: { 'invite:antigravity': 'x' },
      },
      {},
      { columns: 160, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/qwen3.5:4b'));
      const modelHit = hitCoords(app, 'ollama/qwen3.5:4b   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);

      // Background ACP probe discovers signed-in Google Antigravity and adds it to provider list
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('Google') && plain.includes('Ollama');
      });

      const googleHit = hitCoords(app, 'Google', 1);
      terminal.emit(mouse('move', googleHit.row, googleHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Gemini 3 Pro'));
    } finally {
      app.unmount();
    }
  });

  it('uses single-pane drill-down on narrow terminals and supports keyboard & wheel navigation across both panes', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'chatgpt/gpt-6-luna',
          models: [{ adapter: 'open-responses', provider: 'chatgpt', plan: { profile: 'chatgpt' }, id: 'gpt-6-luna' }],
        }),
        null,
        2,
      ),
    );

    const manyCatalog = Array.from({ length: 12 }, (_, idx) => ({
      slug: `model-${String(idx).padStart(2, '0')}`,
      displayName: `Model ${idx}`,
      usable: true as const,
      contextWindow: 128000,
      maxOutputTokens: 16384,
    }));

    // 1. Narrow terminal single-pane drill-down (< 30 inner cols)
    const narrow = await startPlan(
      {
        models: ['chatgpt/gpt-6-luna'],
        planTargets: { 'chatgpt/gpt-6-luna': { profile: 'chatgpt', account: 'chatgpt' } },
        profiles: [CHATGPT, GROK_PROFILE],
        accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' }), account({ profile: 'grok', label: 'grok', active: true, state: 'active' })],
        catalogs: {
          chatgpt: { readAt: '2026-12-04T00:00:00.000Z', models: [{ slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 128000, maxOutputTokens: 16384 }] },
          grok: { readAt: '2026-12-04T00:00:00.000Z', models: manyCatalog },
        },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'chatgpt/gpt-6-luna' },
        dismissed: { 'invite:chatgpt': 'x', 'invite:grok': 'x' },
      },
      {},
      { columns: 30, rows: 20 },
      REAL_TIMING,
    );

    try {
      await untilFrame(narrow.app, (shown) => shown.includes('…luna'));
      const modelHit = hitCoords(narrow.app, '…luna', 1);
      click(narrow.terminal, modelHit.row, modelHit.col);
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('OpenAI') && stripVTControlCharacters(shown).includes('xAI'));
      // Narrow screen: only providers pane shown until drilling in
      expect(stripVTControlCharacters(narrow.app.lastFrame() ?? '')).not.toContain('model-00');

      narrow.app.stdin.write(KEYS.down);
      narrow.app.stdin.write(KEYS.enter);
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('← xAI') && stripVTControlCharacters(shown).includes('model-00'));

      // Wheel scroll inside narrow models pane
      const m00 = hitCoords(narrow.app, 'model-00', 1);
      narrow.terminal.emit({ type: 'mouse', kind: 'wheel', button: 'wheel-down', row: m00.row, col: m00.col, ...PLAIN_MODIFIERS });
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('model-04') && stripVTControlCharacters(shown).includes('↑ 3 more'));

      // Left key returns to providers
      narrow.app.stdin.write(KEYS.left);
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('OpenAI') && !stripVTControlCharacters(shown).includes('← xAI'));

      // Esc closes
      narrow.app.stdin.write(KEYS.escape);
      await untilFrame(narrow.app, (shown) => !stripVTControlCharacters(shown).includes('OpenAI'));
    } finally {
      narrow.app.unmount();
    }

    // 2. Wide terminal keyboard & wheel navigation across both panes (with models pane in right margin)
    const wide = await startPlan(
      {
        models: ['chatgpt/gpt-6-luna'],
        planTargets: { 'chatgpt/gpt-6-luna': { profile: 'chatgpt', account: 'chatgpt' } },
        profiles: [CHATGPT, GROK_PROFILE],
        accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' }), account({ profile: 'grok', label: 'grok', active: true, state: 'active' })],
        catalogs: {
          chatgpt: { readAt: '2026-12-04T00:00:00.000Z', models: [{ slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 128000, maxOutputTokens: 16384 }] },
          grok: { readAt: '2026-12-04T00:00:00.000Z', models: manyCatalog },
        },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'chatgpt/gpt-6-luna' },
        dismissed: { 'invite:chatgpt': 'x', 'invite:grok': 'x' },
      },
      {},
      { columns: 160, rows: 25 },
      REAL_TIMING,
    );

    try {
      await untilFrame(wide.app, (shown) => shown.includes('◇ manual') && shown.includes('gpt-6-luna   ↑'));
      const modelHit = hitCoords(wide.app, 'gpt-6-luna   ↑', 1);
      click(wide.terminal, modelHit.row, modelHit.col);
      const openedWide = await untilFrame(wide.app, (shown) => stripVTControlCharacters(shown).includes('OpenAI') && stripVTControlCharacters(shown).includes('xAI'));
      expect(stripVTControlCharacters(openedWide)).not.toContain('gpt-6-luna)');

      // Down moves to xAI on provider pane, Right opens models pane to the right and focuses it
      wide.app.stdin.write(KEYS.down);
      wide.app.stdin.write(KEYS.right);
      await untilFrame(wide.app, (shown) => stripVTControlCharacters(shown).includes('model-00'));

      // Wheel scroll on right pane (in right margin) while provider pane stays open
      const m00 = hitCoords(wide.app, 'model-00', 4);
      expect(m00.col).toBeGreaterThan(143);
      wide.terminal.emit({ type: 'mouse', kind: 'wheel', button: 'wheel-down', row: m00.row, col: m00.col, ...PLAIN_MODIFIERS });
      await untilFrame(wide.app, (shown) => stripVTControlCharacters(shown).includes('model-06'));

      // Down + Enter picks model-01
      wide.app.stdin.write(KEYS.down);
      wide.app.stdin.write(KEYS.enter);
      await untilFrame(wide.app, (shown) => shown.includes('model-01') && !stripVTControlCharacters(shown).includes('OpenAI'));
      await untilOutput(wide.app, 'model: model-01');
      expect(readStoredSettings(place.userFile).models.start).toBe('grok/model-01');
    } finally {
      wide.app.unmount();
    }
  });
});

describe('middle truncation and full-name tooltips in model selection UIs', () => {
  const REAL_TIMING = { now: Date.now, timers: systemTiming };
  const OLLAMA_ADDR = 'http://127.0.0.1:11434';
  const SRV_ADDR = 'http://127.0.0.1:11435';
  const SRV_PROVIDER = 'srv-127.0.0.1-11435';
  const SRV_QWEN = `${SRV_PROVIDER}/qwen3.5:4b`;
  const SRV_LLAMA = `${SRV_PROVIDER}/llama3.2:latest`;
  const SRV_SHORT = `${SRV_PROVIDER}/short`;

  const makeLongPlace = () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: SRV_QWEN,
          models: [
            { adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id: 'qwen3.5:4b' },
            { adapter: 'ollama', provider: SRV_PROVIDER, baseUrl: SRV_ADDR, id: 'qwen3.5:4b' },
            { adapter: 'ollama', provider: SRV_PROVIDER, baseUrl: SRV_ADDR, id: 'llama3.2:latest' },
            { adapter: 'ollama', provider: SRV_PROVIDER, baseUrl: SRV_ADDR, id: 'short' },
          ],
        }),
        null,
        2,
      ),
    );
    return place;
  };

  it('middle-truncates long model rows in narrow right pane and shows full-name tooltip on hover and keyboard navigation', async () => {
    const place = makeLongPlace();
    const detectedServer: DetectedLocalServer = {
      kind: 'generic',
      provider: SRV_PROVIDER,
      address: SRV_ADDR,
      models: [
        { id: 'qwen3.5:4b', tools: 'yes', contextWindow: 32768 },
        { id: 'llama3.2:latest', tools: 'yes', contextWindow: 131072 },
        { id: 'short', tools: 'yes', contextWindow: 8192 },
      ],
    };

    const { app, terminal } = await startPlan(
      {
        models: ['ollama/qwen3.5:4b', 'ollama/llama3.2:latest', SRV_QWEN, SRV_LLAMA, SRV_SHORT],
        detected: [ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b']), detectedServer],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: SRV_QWEN },
        dismissed: { 'invite:chatgpt': 'x' },
      },
      {},
      { columns: 150, rows: 30 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes(SRV_QWEN));
      const modelBtn = hitCoords(app, `${SRV_QWEN}   ↑`, 1);
      click(terminal, modelBtn.row, modelBtn.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes(`✓ ${SRV_PROVIDER}`));

      const srvHit = hitCoords(app, `✓ ${SRV_PROVIDER}`, 1);
      terminal.emit(mouse('move', srvHit.row, srvHit.col, 'none'));

      // Right pane is clamped (~22 cols -> 16 text cols), so both long models middle-truncate distinctly
      const opened = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('srv-127…en3.5:4b') && plain.includes('srv-127…2:latest');
      });
      expect(stripVTControlCharacters(opened)).not.toContain('srv-127.0.0.1-11435/…');
      expect(stripVTControlCharacters(opened)).not.toContain('srv-127.0.0.1-11435/llama3.2');

      // Hovering truncated model row shows full-name tooltip above the panes
      const llamaRow = hitCoords(app, 'srv-127…2:latest', 2);
      terminal.emit(mouse('move', llamaRow.row, llamaRow.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('srv-127.0.0.1-11435/llama3.2:latest'));
      const tipRow = hitCoords(app, 'srv-127.0.0.1-11435/llama3.2:latest').row;
      const paneTopRow = hitCoords(app, 'srv-127…en3.5:4b').row - 1;
      expect(tipRow).toBeLessThan(paneTopRow);

      // Hovering non-truncated row ('Ollama' in left pane) clears tooltip
      const ollamaRow = hitCoords(app, 'Ollama', 1);
      terminal.emit(mouse('move', ollamaRow.row, ollamaRow.col, 'none'));
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('srv-127.0.0.1-11435/llama3.2:latest'));

      // Hover srv-127.0.0.1-11435 again, then truncated model row, then focus-out clears tooltip immediately
      terminal.emit(mouse('move', srvHit.row, srvHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('srv-127…2:latest'));
      const llamaRow2 = hitCoords(app, 'srv-127…2:latest', 2);
      terminal.emit(mouse('move', llamaRow2.row, llamaRow2.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('srv-127.0.0.1-11435/llama3.2:latest'));
      terminal.emit({ type: 'focus', direction: 'out' });
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('srv-127.0.0.1-11435/llama3.2:latest'));

      // Keyboard navigation onto truncated row shows tooltip, moving left to non-truncated provider clears it, Esc closes everything
      app.stdin.write(KEYS.up);
      await untilFrame(app, (shown) => {
        const lines = stripVTControlCharacters(shown).split('\n');
        return lines.slice(0, paneTopRow).some((line) => line.includes('srv-127.0.0.1-11435/qwen3.5:4b'));
      });
      app.stdin.write(KEYS.left);
      await untilFrame(app, (shown) => {
        const lines = stripVTControlCharacters(shown).split('\n');
        return !lines.slice(0, paneTopRow).some((line) => line.includes('srv-127.0.0.1-11435/qwen3.5:4b'));
      });
      app.stdin.write(KEYS.right);
      await untilFrame(app, (shown) => {
        const lines = stripVTControlCharacters(shown).split('\n');
        return lines.slice(0, paneTopRow).some((line) => line.includes('srv-127.0.0.1-11435/qwen3.5:4b'));
      });
      app.stdin.write(KEYS.escape);
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return !plain.includes('srv-127…en3.5:4b') && !plain.split('\n').slice(0, paneTopRow).some((line) => line.includes('srv-127.0.0.1-11435/qwen3.5:4b'));
      });
    } finally {
      app.unmount();
    }
  });

  it('shows tooltip on disabled truncated model row without selecting it and on truncated InfoRow model hover', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    const LONG_MODEL = 'srv-127.0.0.1-11435/qwen3.5:4b-instruct-fp16';
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: LONG_MODEL,
          models: [
            { adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id: 'qwen3.5:4b-instruct-fp16' },
            { adapter: 'ollama', provider: SRV_PROVIDER, baseUrl: SRV_ADDR, id: 'qwen3.5:4b-instruct-fp16' },
            { adapter: 'ollama', provider: SRV_PROVIDER, baseUrl: SRV_ADDR, id: 'llama3.2:latest' },
          ],
        }),
        null,
        2,
      ),
    );

    const detectedServer: DetectedLocalServer = {
      kind: 'generic',
      provider: SRV_PROVIDER,
      address: SRV_ADDR,
      models: [{ id: 'llama3.2:latest', tools: 'yes', contextWindow: 131072 }],
    };

    const { app, terminal } = await startPlan(
      {
        models: ['ollama/qwen3.5:4b-instruct-fp16', LONG_MODEL, SRV_LLAMA],
        detected: [ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b-instruct-fp16']), detectedServer],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: LONG_MODEL },
        dismissed: { 'invite:chatgpt': 'x' },
      },
      {},
      { columns: 42, rows: 24 },
      REAL_TIMING,
    );

    try {
      // Narrow InfoRow (42 cols) middle-truncates LONG_MODEL; hovering shows wrapped full-name tooltip
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('…') && shown.includes('fp16'));
      const infoHit = hitCoords(app, 'fp16', 0);
      terminal.emit(mouse('move', infoHit.row, infoHit.col, 'none'));
      await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('srv-127.0.0.1-11435/qwen3.5:4b-instruc') && plain.includes('t-fp16');
      });

      // Moving off InfoRow clears the tooltip
      terminal.emit(mouse('move', 2, 2, 'none'));
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('srv-127.0.0.1-11435/qwen3.5:4b-instruc'));

      // Re-resize wide enough for two-pane with clamped right pane (150 cols) and hover disabled (not on server) row
      terminal.resize(150, 30);
      await untilFrame(app, (shown) => shown.includes(LONG_MODEL));
      const modelBtn = hitCoords(app, `${LONG_MODEL}   ↑`, 1);
      click(terminal, modelBtn.row, modelBtn.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes(`✓ ${SRV_PROVIDER}`));

      const srvHit = hitCoords(app, `✓ ${SRV_PROVIDER}`, 1);
      terminal.emit(mouse('move', srvHit.row, srvHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('not on server)'));

      const disabledRow = hitCoords(app, 'not on server)', 0);
      terminal.emit(mouse('move', disabledRow.row, disabledRow.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes(`${LONG_MODEL} (not on server)`));

      // Moving outside clears hover tooltip
      terminal.emit(mouse('move', 2, 2, 'none'));
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes(`${LONG_MODEL} (not on server)`));
    } finally {
      app.unmount();
    }
  });

  it('keeps mode and effort drop-ups trailing-truncated with no tooltip', async () => {
    const place = prepareModelsPlace([MODEL_A, MODEL_B], MODEL_A);
    const { app, terminal } = await start(
      {
        models: [MODEL_A, MODEL_B],
        reasoning: { [MODEL_A]: REASONING, [MODEL_B]: REASONING },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: MODEL_A, effort: 'medium' },
      },
      {},
      { columns: 120, rows: 30 },
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('alpha  medium'));
      const modeHit = hitCoords(app, 'manual', 1);
      click(terminal, modeHit.row, modeHit.col);
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('acceptEdits'));
      const acceptHit = hitCoords(app, 'acceptEdits', 1);
      terminal.emit(mouse('move', acceptHit.row, acceptHit.col, 'none'));
      const plain = stripVTControlCharacters(app.lastFrame() ?? '');
      // Mode drop-up fits all labels and shows no extra floating tooltip box above the pane
      expect(opened).toBeTruthy();
      expect(plain.match(/╭─+╮/g)?.length).toBe(1);
    } finally {
      app.unmount();
    }
  });
});

describe('+ Add a model at the top of the model drop-up', () => {
  const REAL_TIMING = { now: Date.now, timers: systemTiming };
  const OLLAMA_ADDR = 'http://127.0.0.1:11434';
  const SECOND_ADDR = 'http://127.0.0.1:11435';

  const CLAUDE_PROFILE: RequestProfileView = {
    ...CHATGPT,
    id: 'claude-code',
    kind: 'externalCli',
    loginLabel: 'Use Claude Code',
    externalCli: { command: 'claude', loginCommand: 'claude', installHint: 'install claude' },
    messages: { ...CHATGPT.messages, pickerLabel: 'Anthropic (Claude Code subscription)', identityLabel: 'Claude Code' },
  };

  it('keeps the active provider initially selected, expands + Add a model on hover/arrow, switches + saves models.start on address/search add, and cancels cleanly on Esc', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'ollama/qwen3.5:4b',
          models: [{ adapter: 'ollama', provider: 'ollama', baseUrl: OLLAMA_ADDR, id: 'qwen3.5:4b' }],
        }),
        null,
        2,
      ),
    );

    const primaryServer = ollamaFound(OLLAMA_ADDR, ['qwen3.5:4b', 'llama3.2:latest']);
    const secondaryServer: DetectedLocalServer = {
      kind: 'ollama',
      provider: 'srv-127.0.0.1-11435',
      address: SECOND_ADDR,
      models: [{ id: 'qwen4:35b-a3b', tools: 'yes', contextWindow: 32768 }],
    };

    const { app, terminal } = await startPlan(
      {
        models: ['ollama/qwen3.5:4b'],
        profiles: [CHATGPT, CLAUDE_PROFILE],
        accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' })],
        catalogs: {
          chatgpt: { readAt: '2026-12-04T00:00:00.000Z', models: [{ slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 128000, maxOutputTokens: 16384 }] },
        },
        detect: async (request) => {
          if (request.typed.includes(SECOND_ADDR)) return [secondaryServer];
          if (request.typed.length === 0) return [primaryServer];
          return [];
        },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'ollama/qwen3.5:4b' },
        dismissed: { 'invite:chatgpt': 'x', 'invite:claude-code': 'x' },
      },
      {},
      { columns: 210, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('ollama/qwen3.5:4b'));
      const modelHit = hitCoords(app, 'ollama/qwen3.5:4b   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      const opened = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return plain.includes('+ Add a model') && plain.includes('✓ Ollama');
      });
      // Active provider is selected initially; right pane is not open yet
      const openedLines = stripVTControlCharacters(opened).split('\n');
      const addRow = openedLines.findIndex((line) => line.includes('+ Add a model'));
      const ollamaRow = openedLines.findIndex((line) => line.includes('✓ Ollama'));
      expect(addRow).toBeGreaterThanOrEqual(0);
      expect(addRow).toBeLessThan(ollamaRow);
      expect(stripVTControlCharacters(opened)).not.toContain('Search this computer for model servers');

      // Hovering + Add a model expands all add ways into the right pane
      const addHit = hitCoords(app, '+ Add a model', 1);
      terminal.emit(mouse('move', addHit.row, addHit.col, 'none'));
      const expanded = await untilFrame(app, (shown) => {
        const plain = stripVTControlCharacters(shown);
        return (
          plain.includes('Sign in with a subscription') &&
          plain.includes('Search this computer for model servers') &&
          plain.includes('Type the address of a model server') &&
          plain.includes('Use a service with an API key') &&
          plain.includes('Run a program as a model server') &&
          plain.includes('Use the Apple on-device model')
        );
      });
      expect(expanded).toBeTruthy();

      // Clicking "Type the address of a model server" and cancelling with Esc leaves model & settings unchanged
      const addressHit = hitCoords(app, 'Type the address of a model server', 2);
      click(terminal, addressHit.row, addressHit.col);
      await untilFrame(app, (shown) => shown.includes('Address (for example'));
      app.stdin.write(KEYS.escape);
      await untilFrame(app, (shown) => !shown.includes('Address (for example'));
      expect(readStoredSettings(place.userFile).models.start).toBe('ollama/qwen3.5:4b');

      // Re-open, move up via keyboard to + Add a model, open right pane, and complete "Type the address of a model server"
      const modelHit2 = hitCoords(app, 'ollama/qwen3.5:4b   ↑', 1);
      click(terminal, modelHit2.row, modelHit2.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('+ Add a model') && stripVTControlCharacters(shown).includes('✓ Ollama'));
      // From Ollama (index 2) -> Up to OpenAI (index 1) -> Up to + Add a model (index 0) -> Right to expand
      app.stdin.write(KEYS.up);
      app.stdin.write(KEYS.up);
      app.stdin.write(KEYS.right);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Type the address of a model server'));

      const addressHit2 = hitCoords(app, 'Type the address of a model server', 2);
      click(terminal, addressHit2.row, addressHit2.col);
      await untilFrame(app, (shown) => shown.includes('Address (for example'));
      app.stdin.write(SECOND_ADDR);
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('qwen4:35b-a3b'));
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('Yes'));
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);

      await untilFrame(app, (shown) => shown.includes('qwen4:35b-a3b') && !shown.includes('Yes'));
      await untilOutput(app, 'model: srv-127.0.0.1-11435/qwen4:35b-a3b');
      expect(readStoredSettings(place.userFile).models.start).toBe('srv-127.0.0.1-11435/qwen4:35b-a3b');

      // Re-open, hover + Add a model, pick "Search this computer for model servers", add ollama/llama3.2:latest, switch + save models.start
      const modelHit3 = hitCoords(app, 'qwen4:35b-a3b   ↑', 1);
      click(terminal, modelHit3.row, modelHit3.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('+ Add a model'));
      const addHit3 = hitCoords(app, '+ Add a model', 1);
      terminal.emit(mouse('move', addHit3.row, addHit3.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Search this computer for model servers'));
      const searchHit = hitCoords(app, 'Search this computer for model servers', 2);
      click(terminal, searchHit.row, searchHit.col);
      await untilFrame(app, (shown) => shown.includes(OLLAMA_ADDR));
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('ollama/llama3.2'));
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('Yes'));
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);

      await untilFrame(app, (shown) => shown.includes('ollama/llama3.2') && !shown.includes('Yes'));
      await untilOutput(app, 'model: ollama/llama3.2');
      expect(readStoredSettings(place.userFile).models.start).toBe('ollama/llama3.2:latest');
    } finally {
      app.unmount();
    }
  });

  it('opens Sign in with a subscription, switches + saves models.start on fake subscription pick, and supports narrow single-pane drill-down', async () => {
    const place = freshPlace();
    fs.mkdirSync(path.dirname(place.userFile), { recursive: true });
    fs.writeFileSync(
      place.userFile,
      JSON.stringify(
        modelSettings({
          start: 'chatgpt/gpt-6-luna',
          models: [{ adapter: 'open-responses', provider: 'chatgpt', plan: { profile: 'chatgpt' }, id: 'gpt-6-luna' }],
        }),
        null,
        2,
      ),
    );

    const { app, terminal } = await startPlan(
      {
        models: ['chatgpt/gpt-6-luna'],
        planTargets: { 'chatgpt/gpt-6-luna': { profile: 'chatgpt', account: 'chatgpt' } },
        profiles: [CHATGPT, CLAUDE_PROFILE],
        accounts: [
          account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' }),
          account({ profile: 'claude-code', label: 'claude-code', active: true, state: 'active', pinnedBy: [] }),
        ],
        catalogs: {
          chatgpt: { readAt: '2026-12-04T00:00:00.000Z', models: [{ slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 128000, maxOutputTokens: 16384 }] },
          'claude-code': { readAt: '2026-12-04T00:00:00.000Z', models: [{ slug: 'claude-opus-4-6', displayName: 'Opus 4.6', usable: true, contextWindow: 200000, maxOutputTokens: 16384 }] },
        },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'chatgpt/gpt-6-luna' },
        dismissed: { 'invite:chatgpt': 'x', 'invite:claude-code': 'x' },
      },
      {},
      { columns: 210, rows: 35 },
      REAL_TIMING,
    );

    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('gpt-6-luna'));
      const modelHit = hitCoords(app, 'gpt-6-luna   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('+ Add a model'));

      const addHit = hitCoords(app, '+ Add a model', 1);
      terminal.emit(mouse('move', addHit.row, addHit.col, 'none'));
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('Sign in with a subscription'));

      const signInHit = hitCoords(app, 'Sign in with a subscription', 2);
      click(terminal, signInHit.row, signInHit.col);
      await untilFrame(app, (shown) => shown.includes('Sign in with a subscription') && shown.includes('Anthropic (Claude Code subscription)'));

      // Select Anthropic (Claude Code subscription) -> catalog picker -> claude-opus-4-6 -> switches + saves models.start
      app.stdin.write(KEYS.down);
      app.stdin.write(KEYS.enter);
      await untilFrame(app, (shown) => shown.includes('claude-opus-4-6'));
      app.stdin.write(KEYS.enter);

      await untilFrame(app, (shown) => shown.includes('claude-opus-4-6') && !shown.includes('Anthropic (Claude Code subscription)'));
      await untilOutput(app, 'model: claude-opus-4-6');
      expect(readStoredSettings(place.userFile).models.start).toBe('claude-code/claude-opus-4-6');
    } finally {
      app.unmount();
    }

    // Narrow terminal single-pane drill-down on + Add a model and regression check on mode drop-up marks
    const narrow = await startPlan(
      {
        models: ['chatgpt/gpt-6-luna'],
        planTargets: { 'chatgpt/gpt-6-luna': { profile: 'chatgpt', account: 'chatgpt' } },
        profiles: [CHATGPT],
        accounts: [account({ profile: 'chatgpt', label: 'chatgpt', active: true, state: 'active' })],
        catalogs: {
          chatgpt: { readAt: '2026-12-04T00:00:00.000Z', models: [{ slug: 'gpt-6-luna', displayName: 'GPT-6 Luna', usable: true, contextWindow: 128000, maxOutputTokens: 16384 }] },
        },
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: 'chatgpt/gpt-6-luna' },
        dismissed: { 'invite:chatgpt': 'x' },
      },
      {},
      { columns: 30, rows: 20 },
      REAL_TIMING,
    );

    try {
      await untilFrame(narrow.app, (shown) => shown.includes('…luna'));
      const modelHit = hitCoords(narrow.app, '…luna', 1);
      click(narrow.terminal, modelHit.row, modelHit.col);
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('+ Add a model') && stripVTControlCharacters(shown).includes('OpenAI'));

      narrow.app.stdin.write(KEYS.up);
      narrow.app.stdin.write(KEYS.enter);
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('← Add a model') && stripVTControlCharacters(shown).includes('Sign in'));

      narrow.app.stdin.write(KEYS.left);
      await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('+ Add a model') && !stripVTControlCharacters(shown).includes('← Add a model'));

      narrow.app.stdin.write(KEYS.escape);
      await untilFrame(narrow.app, (shown) => !stripVTControlCharacters(shown).includes('+ Add a model'));

      // Shared DropUpView regression: mode drop-up still uses ✓ and blank marks without +
      const modeHit = hitCoords(narrow.app, 'manual', 1);
      click(narrow.terminal, modeHit.row, modeHit.col);
      const modeOpened = await untilFrame(narrow.app, (shown) => stripVTControlCharacters(shown).includes('✓ manual'));
      const plainMode = stripVTControlCharacters(modeOpened);
      expect(plainMode).toContain('│ ✓ manual      │');
      expect(plainMode).toContain('│   acceptEdits │');
      expect(plainMode).toContain('│   plan        │');
      expect(plainMode).toContain('│   auto        │');
    } finally {
      narrow.app.unmount();
    }
  });
});
