import fs from 'node:fs';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { acceptedReasoningEfforts } from '@momonga/protocol';
import { modelSettings } from '@momonga/testkit';
import { dropUpHitAt, dropUpPlacement, firstEnabledDropUpIndex, modelDropUpItems, nextEnabledDropUpIndex } from '../../src/tui/screen/drop-up.tsx';
import type { DropUpItem } from '../../src/tui/screen/drop-up.tsx';
import { capabilitiesOf, listedEntryOf } from '../fake-backend.ts';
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
  imageInput: false,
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
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('alpha  medium'));
      const askRowBefore = hitCoords(app, 'Ask anything').row;
      const chipsRowBefore = hitCoords(app, '▭ project').row;
      const infoRowBefore = hitCoords(app, 'alpha  medium').row;

      const modelHit = hitCoords(app, 'alpha  medium', 1);
      terminal.emit(mouse('move', modelHit.row, modelHit.col, 'none'));
      click(terminal, modelHit.row, modelHit.col);
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ alpha') && stripVTControlCharacters(shown).includes('beta'));
      const openedLines = columnOf(stripVTControlCharacters(opened), 120);
      const dropItemRow = openedLines.findIndex((line) => line.includes('✓ alpha'));
      const infoRowIndex = openedLines.findIndex((line) => line.includes('alpha  medium'));
      expect(dropItemRow).toBeGreaterThanOrEqual(0);
      expect(dropItemRow).toBeLessThan(infoRowIndex);
      expect(hitCoords(app, 'Ask anything').row).toBe(askRowBefore);
      expect(hitCoords(app, '▭ project').row).toBe(chipsRowBefore);
      expect(hitCoords(app, 'alpha  medium').row).toBe(infoRowBefore);
      const rowDirectlyAboveInfo = plainScreenLines(app)[infoRowBefore - 2] ?? '';
      expect(rowDirectlyAboveInfo).toContain('╰');
      expect(rowDirectlyAboveInfo).toContain('╯');

      const betaHit = hitCoords(app, 'beta', 2);
      click(terminal, betaHit.row, betaHit.col);
      await untilFrame(app, (shown) => shown.includes('beta  medium') && !stripVTControlCharacters(shown).includes('✓ alpha'));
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
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ alpha'));

      click(terminal, 3, 40);
      await untilFrame(app, (shown) => !stripVTControlCharacters(shown).includes('✓ alpha'));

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
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ alpha'));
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
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('a · ollama') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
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
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('a · ollama') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ ollama/a (not on server)'));

      const disabledHit = hitCoords(app, 'ollama/a (not on server)', 2);
      terminal.emit(mouse('move', disabledHit.row, disabledHit.col, 'none'));
      click(terminal, disabledHit.row, disabledHit.col);
      expect(backend.calls.filter((call) => call.startsWith('model:'))).toEqual([]);
      expect(stripVTControlCharacters(app.lastFrame() ?? '')).toContain('ollama/a (not on server)');

      app.stdin.write(KEYS.down);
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
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('a · ollama') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      const opened = await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ ollama/a'));
      expect(stripVTControlCharacters(opened)).toContain('ollama/b');
    } finally {
      app.unmount();
    }
  });

  it('shows a footer hint instead of opening drop-up when every configured model is absent from its server (Case 6)', async () => {
    const place = prepareOllamaPlace(['a:latest', 'b:latest'], 'a:latest');
    const { app, terminal } = await start(
      {
        models: [OLLAMA_A, OLLAMA_B],
        settingsPlace: { home: place.home, projectDir: place.project },
        session: { ...SESSION, model: OLLAMA_A },
        detected: [ollamaFound(OLLAMA_ADDR, [])],
      },
      {},
      { columns: 120, rows: 35 },
    );
    try {
      await untilFrame(app, (shown) => shown.includes('◇ manual') && shown.includes('a · ollama') && shown.includes('ollama/a') && !shown.includes('ollama/a:latest'));
      const modelHit = hitCoords(app, 'ollama/a   ↑', 1);
      click(terminal, modelHit.row, modelHit.col);
      const hinted = await untilFrame(app, 'No configured model is on its server · /model');
      expect(stripVTControlCharacters(hinted)).not.toContain('✓ ollama/a');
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
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ alpha') && !stripVTControlCharacters(shown).includes('✓ manual'));
      click(terminal, modeHit.row, modeHit.col);
      await untilFrame(app, (shown) => stripVTControlCharacters(shown).includes('✓ manual') && !stripVTControlCharacters(shown).includes('✓ alpha'));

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
