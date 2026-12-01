import { describe, expect, it, vi } from 'vitest';
import { pollUntil } from '@momonga/testkit';
import { FRAME_BOUND_MS, KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import { frame as runFrame } from '../tui-harness.tsx';
import { SMALL, ask, begin, clearsIn, expectOnceInOrder, firstViolations, inBuffer, label, labels, onScreen, repeatedLabels, shown, streamRows } from './scrollback-live-region-support.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS * 2 });

const QUESTION = 'tell me';
const LISTS_TWO_SUBAGENTS = { columns: SMALL.columns, rows: 13 } as const;
const NARROW_COLUMNS = 30;

const childFrame = (event: Record<string, unknown>) => runFrame({ runId: 'child-1', ...event });

describe('a subagent shown, a width change, then the main view again (case 30 and the return)', () => {
  it('after the reprint of the subagent conversation, going back to main prints the question and the answer rows once each and in order, with nothing twice in the buffer', async () => {
    const { app, watched } = await begin({ size: LISTS_TWO_SUBAGENTS });
    await ask(app, QUESTION);
    await streamRows(app, 'm1', 'answer', 1, 6);
    const follow = app.backend.following();
    follow.onChildStarted('reviewer', 'child-1', 0, 'scripted-model', undefined);
    follow.onChildEvent(childFrame({ type: 'user.message', text: 'review it' }), 'reviewer');
    await shown(app, 'reviewer');
    await app.type(`${KEYS.down}${KEYS.down}`, () => true, 'the list is entered');
    await app.type(KEYS.enter, (lines) => onScreen(lines, '> review it') && onScreen(lines, '· running · model'), 'the subagent is shown');
    const childRows = async (from: number, to: number): Promise<void> => {
      for (let index = from; index <= to; index += 1) {
        follow.onChildEvent(childFrame({ type: 'agent.message.delta', attempt: 0, itemId: 'c1', text: `${label('child', index)}\n\n` }), 'reviewer');
        await inBuffer(app, label('child', index));
      }
    };
    await childRows(1, 13);
    const resizedFrom = app.bytes().length;
    await app.resize(NARROW_COLUMNS, LISTS_TWO_SUBAGENTS.rows);
    await pollUntil(async () => clearsIn(app, resizedFrom).length > 0, { description: 'the reprint started', boundMs: FRAME_BOUND_MS });
    await childRows(14, 15);
    expect(clearsIn(app, resizedFrom)).toHaveLength(1);
    expectOnceInOrder(app.everyLine(), labels('child', 1, 14));
    await app.type(KEYS.down, () => true, 'the list is entered');
    await app.type(KEYS.enter, (lines) => !onScreen(lines, '> review it') && !onScreen(lines, '· running · model'), 'the main view is shown');
    await inBuffer(app, label('answer', 6));
    const buffer = app.everyLine();
    const dump = `buffer:\n${buffer.map((line, index) => `${String(index).padStart(3)}|${line}`).join('\n')}`;
    expectOnceInOrder(buffer, [`> ${QUESTION}`, ...labels('answer', 1, 6)]);
    expect(repeatedLabels(buffer), dump).toEqual([]);
    expect(app.screen().at(-1), dump).toBe('');
    expect(firstViolations(watched), dump).toEqual([]);
  });
});
