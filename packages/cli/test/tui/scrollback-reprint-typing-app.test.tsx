import { describe, expect, it, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { FRAME_BOUND_MS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { ask, begin, clearsIn, delta, expectOnceInOrder, finish, firstViolations, inBuffer, label, labels, onScreen } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 4 });

const QUESTION = 'tell me';
const KINDS = ['answer', 'retry', 'code', 'cell', 'plan', 'note'] as const;
const ROWS_PER_ANSWER = 40;
const TYPED = 'abcdef';

describe('a reprint longer than one chunk while the person types (S5, S2.7)', () => {
  it('one width change clears the screen and the history once although characters are typed between the chunks of the reprint', async () => {
    const { app, watched } = await begin();
    await ask(app, QUESTION);
    for (const [answer, kind] of KINDS.entries()) {
      await delta(app, `m${answer + 1}`, labels(kind, 1, ROWS_PER_ANSWER).map((row) => `${row}\n\n`).join(''));
      await inBuffer(app, label(kind, ROWS_PER_ANSWER));
    }
    await finish(app);
    const from = app.bytes().length;
    await app.resize(36, 12);
    await pollUntil(async () => clearsIn(app, from).length > 0, { description: 'the reprint started', boundMs: FRAME_BOUND_MS });
    let typed = '';
    for (const kind of KINDS.slice(1)) {
      await pollUntil(async () => {
        await app.type('', () => true, 'the writes are applied');
        return app.everyLine().some((line) => line.includes(label(kind, 1)));
      }, { description: `${label(kind, 1)} is printed again`, boundMs: FRAME_BOUND_MS });
      typed += TYPED[typed.length] ?? '';
      await app.type(TYPED[typed.length - 1] ?? '', (lines) => onScreen(lines, `> ${typed}`), `${typed} is in the input box`);
    }
    await inBuffer(app, label(KINDS.at(-1) ?? 'note', ROWS_PER_ANSWER));
    await app.settled();
    const clears = clearsIn(app, from).length;
    expect(clears, `clears written for the one width change: ${clears}`).toBe(1);
    expectOnceInOrder(app.everyLine(), KINDS.flatMap((kind) => labels(kind, 1, ROWS_PER_ANSWER)));
    expect(onScreen(app.screen(), `> ${TYPED.slice(0, KINDS.length - 1)}`)).toBe(true);
    expect(firstViolations(watched)).toEqual([]);
  });
});
