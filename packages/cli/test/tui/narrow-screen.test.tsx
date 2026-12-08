import { describe, expect, it } from 'vitest';
import { startPlan } from '../fake-plan-gateway.tsx';
import { untilFrame } from '../ink-helpers.ts';
import { start } from '../tui-harness.tsx';

const NARROW = { columns: 40, rows: 24 };

const linesOf = (text: string): string[] => text.split('\n');

describe('the screens at 40 columns (real-use-33)', () => {
  it('drops footer segments whole and keeps the start screen inside the width', async () => {
    const { app } = await start({}, { startup: { version: '1.2.3', home: '/home/someone' } }, NARROW);
    const shown = linesOf(await untilFrame(app, '◇ manual'));
    expect(shown.at(-1)).toBe('tokens: 0 · context: unknown');
    expect(shown.find((line) => line.includes('↑'))).toBe('│ +  ◇ manual      scripted-model   ↑  │');
    expect(shown.every((line) => [...line].length <= NARROW.columns)).toBe(true);
    app.unmount();
  });

  it('shows no invitation line on a connected 40-column screen and keeps every line inside the width', async () => {
    const { app, backend } = await startPlan({ accounts: [] }, { startup: { version: '1.2.3', home: '/home/none' } }, NARROW);
    await backend.called('openSession');
    const shown = await untilFrame(app, '◇ manual');
    expect(shown).not.toContain('Use your ChatGPT plan');
    expect(linesOf(shown).filter((line) => !line.includes('↑'))).not.toContainEqual(expect.stringContaining('…'));
    expect(linesOf(shown).find((line) => line.includes('↑'))).toBe('│ +  ◇ manual      scripted-model   ↑  │');
    expect(linesOf(shown).every((line) => [...line].length <= NARROW.columns)).toBe(true);
    app.unmount();
  });
});
