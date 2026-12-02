import { describe, expect, it, vi } from 'vitest';
import type { ReasoningCapability } from '@momonga/protocol';
import { startPlan, submitLine } from '../fake-plan-gateway.tsx';
import { KEYS, TUI_TEST_TIMEOUT_MS, untilFrame, untilOutput } from '../ink-helpers.ts';
import type { Instance } from '../ink-helpers.ts';
import { pollUntil } from '@momonga/testkit';
import { columnOf, mainPaneOf } from './screen-fakes.ts';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const SERVER = 'ollama-127.0.0.1-18477';
const THINK = `${SERVER}/think-c:latest`;
const PLAIN = `${SERVER}/plain-b:latest`;
const MORE = ['alpha-a', 'bravo-b', 'charlie-c', 'delta-d', 'echo-e', 'foxtrot-f', 'golf-g', 'hotel-h', 'india-i'].map((name) => `${SERVER}/${name}:latest`);
const MODELS = [THINK, PLAIN, ...MORE];
const REASONING: ReasoningCapability = { control: 'reasoning_effort', lowest: 'none' };


const HINT_AT: Readonly<Record<number, string>> = { 80: "enter to choose · up/down to move · type to filter · tab: also use at every…", 120: "enter to choose · up/down to move · type to filter · tab: also use at every sta…" };
const LIST_ROWS = [
  "Models",
  "a change applies from the next run",
  "filter:",
  "›  1. ollama-127.0.0.1-18477/think-c (current)  local",
  "   2. ollama-127.0.0.1-18477/plain-b            local",
  "   3. ollama-127.0.0.1-18477/alpha-a            local",
  "   4. ollama-127.0.0.1-18477/bravo-b            local",
  "   5. ollama-127.0.0.1-18477/charlie-c          local",
  "   6. ollama-127.0.0.1-18477/delta-d            local",
  "   7. ollama-127.0.0.1-18477/echo-e             local",
  "   8. ollama-127.0.0.1-18477/foxtrot-f          local",
  "   9. ollama-127.0.0.1-18477/golf-g             local",
  "  10. ollama-127.0.0.1-18477/hotel-h            local",
  "  11. ollama-127.0.0.1-18477/india-i            local",
  "  12. Model settings…"
];
const PICKER = ['Reasoning effort', '  1. none', '  2. minimal', '  3. low', '› 4. medium  in use', '  5. high', '  6. xhigh', '  7. max', 'up/down to move · enter to choose · tab: this session only · esc: go back'].join('\n');
const MODE = '+  ◇ manual';
const THINK_WITH_EFFORT = 'ollama-127.0.0.1-18477/think-c  medium';
const THINK_SHOWN = 'ollama-127.0.0.1-18477/think-c';
const PLAIN_SHOWN = 'ollama-127.0.0.1-18477/plain-b';
const INFO_THINK_80 = `${MODE}${' '.repeat(22)}${THINK_WITH_EFFORT}`;
const INFO_THINK_120 = `${MODE}${' '.repeat(26)}${THINK_WITH_EFFORT}`;
const INFO_PLAIN_80 = `${MODE}${' '.repeat(30)}${PLAIN_SHOWN}`;
const INFO_PLAIN_120 = `${MODE}${' '.repeat(34)}${PLAIN_SHOWN}`;
const INFO_START: Readonly<Record<number, string>> = { 80: INFO_THINK_80, 120: INFO_THINK_120 };
const INFO_PLAIN: Readonly<Record<number, string>> = { 80: INFO_PLAIN_80, 120: INFO_PLAIN_120 };
const FOOTER_AT: Readonly<Record<number, string>> = {
  80: `tokens: 0 · context: 0%${' '.repeat(37)}ctrl+j: new line`,
  120: `tokens: 0 · context: 0%${' '.repeat(47)}ctrl+j: new line`,
};
const LINE_PLAIN: Readonly<Record<number, readonly string[]>> = {
  80: ['model: ollama-127.0.0.1-18477/plain-b (effort: not available); applies from', 'the next run'],
  120: ['model: ollama-127.0.0.1-18477/plain-b (effort: not available); applies from the', 'next run'],
};
const LINE_THINK: Readonly<Record<number, readonly string[]>> = {
  80: ['model: ollama-127.0.0.1-18477/think-c (effort: medium); applies from the next', 'run'],
  120: ['model: ollama-127.0.0.1-18477/think-c (effort: medium); applies from the next run'],
};

const rowsOf = (frame: string, columns: number): string[] => columnOf(frame, columns).map((line) => line.trimEnd());
const INFO_ROW = /^│ (.*?) *↑ *│$/;
const infoOf = (frame: string, columns: number): string => rowsOf(frame, columns).map((line) => INFO_ROW.exec(line)?.[1] ?? '').find((info) => info !== '') ?? '';
const footerOf = (frame: string, columns: number): string => mainPaneOf(frame, columns).map((line) => line.trim()).find((line) => line.startsWith('tokens: ')) ?? '';
const blockOf = (frame: string, columns: number, title: string, end: string): string => {
  const lines = rowsOf(frame, columns).map((line) => line.replace(/^│ ?/, '').replace(/ *│$/, ''));
  const start = lines.indexOf(title);
  const last = lines.findIndex((line, index) => index > start && line.includes(end));
  return lines.slice(start, last + 1).join('\n');
};

const started = async (columns: number, options: { session?: string; reasoning?: boolean; modelPending?: Promise<void> } = {}) => {
  const run = await startPlan({ session: { model: options.session ?? THINK }, models: MODELS, billing: Object.fromEntries(MODELS.map((model) => [model, 'local' as const])), reasoning: options.reasoning === false ? {} : { [THINK]: REASONING }, ...(options.modelPending === undefined ? {} : { listedProbing: true, modelPending: options.modelPending }) }, {}, { columns, rows: 40 });
  await untilFrame(run.app, 'context: 0%');
  return run;
};

const lineOf = (frame: string, columns: number): string[] => {
  const lines = rowsOf(frame, columns);
  const at = lines.findIndex((line) => line.startsWith('model: '));
  const end = lines.findIndex((line, index) => index > at && line === '');
  return at === -1 ? [] : lines.slice(at, end === -1 ? at + 1 : end);
};

const listOf = async (app: Instance, columns: number): Promise<string> => {
  await submitLine(app, '/model');
  return blockOf(await untilFrame(app, (frame) => frame.includes('Model settings…') && frame.includes('enter to choose')), columns, 'Models', 'enter to choose');
};

describe('real-length server model names at real widths', () => {
  for (const columns of [80, 120]) {
    it(`the footer after start, ${columns} columns`, async () => {
      const { app } = await started(columns);
      const shown = await untilFrame(app, 'context: 0%');
      expect(infoOf(shown, columns)).toBe(INFO_START[columns]);
      expect(footerOf(shown, columns)).toBe(FOOTER_AT[columns]);
      app.unmount();
    });

    it(`the /model list of 11 server rows before and after filtering, ${columns} columns`, async () => {
      const { app } = await started(columns);
      const before = await listOf(app, columns);
      app.stdin.write('plain');
      const after = blockOf(await untilFrame(app, 'filter: plain'), columns, 'Models', 'enter to choose');
      expect([before, after]).toEqual([[...LIST_ROWS, HINT_AT[columns]].join('\n'), ['Models', 'a change applies from the next run', 'filter: plain', '›  1. ollama-127.0.0.1-18477/plain-b            local', HINT_AT[columns]].join('\n')]);
      app.unmount();
    });

    it(`a switch to a model with no reasoning control: the line and the footer, ${columns} columns`, async () => {
      const { app } = await started(columns);
      await listOf(app, columns);
      app.stdin.write(`${KEYS.down}${KEYS.enter}`);
      const frame = await untilOutput(app, (now) => rowsOf(now, columns).some((line) => line.startsWith('model: ')));
      const settled = await untilFrame(app, (now) => infoOf(now, columns) === INFO_PLAIN[columns]);
      expect([lineOf(frame, columns), infoOf(settled, columns)]).toEqual([LINE_PLAIN[columns], INFO_PLAIN[columns]]);
      app.unmount();
    });

    it(`a switch to a model with a reasoning control: picker, line and footer, ${columns} columns`, async () => {
      const { app } = await started(columns, { session: PLAIN });
      await listOf(app, columns);
      app.stdin.write(`${KEYS.enter}`);
      const picker = blockOf(await untilFrame(app, (frame) => frame.includes('Reasoning effort') && frame.includes('up/down to move')), columns, 'Reasoning effort', 'up/down to move');
      app.stdin.write(KEYS.tab);
      const frame = await untilOutput(app, (now) => rowsOf(now, columns).some((line) => line.startsWith('model: ')));
      const settled = await untilFrame(app, (now) => infoOf(now, columns) === INFO_START[columns]);
      expect([picker, lineOf(frame, columns), infoOf(settled, columns)]).toEqual([PICKER, LINE_THINK[columns], INFO_START[columns]]);
      app.unmount();
    });
  }

  const INFOS: Readonly<Record<number, readonly [string, string, string]>> = {
    120: [INFO_THINK_120, INFO_PLAIN_120, `${MODE}${' '.repeat(34)}${THINK_SHOWN}`],
    80: [INFO_THINK_80, INFO_PLAIN_80, `${MODE}${' '.repeat(30)}${THINK_SHOWN}`],
    60: [`${MODE}  ${THINK_WITH_EFFORT}`, `${MODE}${' '.repeat(10)}${PLAIN_SHOWN}`, `${MODE}${' '.repeat(10)}${THINK_SHOWN}`],
  };

  for (const columns of [120, 80, 60]) {
    it(`the footer names the session model with its effort, alone without a reasoning control, and alone while its capabilities are not read, ${columns} columns`, async () => {
      const shown: string[] = [];
      for (const [index, session] of ([THINK, PLAIN] as const).entries()) {
        const { app } = await started(columns, { session });
        const expected = INFOS[columns]?.[index] ?? '';
        shown.push(infoOf(await untilFrame(app, (frame) => infoOf(frame, columns) === expected), columns));
        app.unmount();
      }
      const pending = Promise.withResolvers<void>();
      const { app } = await startPlan({ session: { model: THINK }, models: MODELS, billing: Object.fromEntries(MODELS.map((model) => [model, 'local' as const])), reasoning: { [THINK]: REASONING }, listedProbing: true, modelPending: pending.promise }, {}, { columns, rows: 40 });
      shown.push(infoOf(await untilFrame(app, 'context: unknown'), columns));
      pending.resolve();
      app.unmount();
      expect(shown).toEqual(INFOS[columns]);
    });
  }

  it('the working-run sentence at 80 columns', async () => {
    const columns = 80;
    const { app, backend } = await started(columns, { session: PLAIN });
    await submitLine(app, 'long task');
    await pollUntil(() => backend.started.length === 1, { description: 'run', boundMs: 3000 });
    await listOf(app, columns);
    app.stdin.write(KEYS.enter);
    await untilFrame(app, (frame) => frame.includes('Reasoning effort') && frame.includes('up/down to move'));
    app.stdin.write(KEYS.tab);
    const frame = await untilOutput(app, (now) => rowsOf(now, columns).some((line) => line.startsWith('model: ')));
    const lines = rowsOf(frame, columns);
    const at = lines.findIndex((line) => line.startsWith('model: '));
    expect(lines.slice(at, at + 3)).toEqual(['model: ollama-127.0.0.1-18477/think-c (effort: medium); the run that is', 'working keeps ollama-127.0.0.1-18477/plain-b, the next run uses', 'ollama-127.0.0.1-18477/think-c']);
    app.unmount();
  });
});
