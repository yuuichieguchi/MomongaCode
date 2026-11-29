import { EXIT_WAITING_FOR_APPROVAL } from '@momonga/foundation';
import { describe, expect, it } from 'vitest';
import { runView } from './fake-backend.ts';
import { askedFrame, callFrame, gatedPrint, hooksEndedFrame, printWatch, waitsFrame } from './shown-fixtures.ts';

const WAITING = runView({ id: 'run-1', status: 'WAITING_HUMAN' });

describe('-p leaves at once, as today, when no hook may answer (design 6.3 "-p")', () => {
  for (const [name, announced] of [
    ['hooksMayAnswer false', { hooksMayAnswer: false }],
    ['hooksMayAnswer absent (no PermissionRequest hook, or a humanOnly approval)', {}],
  ] as const) it(name, async (context) => {
    const gated = gatedPrint(context, [callFrame(1), askedFrame(2, announced), waitsFrame(3)], [hooksEndedFrame(4)], WAITING);
    const exit = printWatch(gated.run, { leaveWhenAsked: true });
    expect(await gated.reachedGate).toEqual({ leaving: true });
    expect(await exit).toBe(EXIT_WAITING_FOR_APPROVAL);
    expect(gated.run.stderr.join('')).toContain('momonga: run run-1 waits for an answer this command cannot give, and stays in the daemon; it goes on when you answer:\n');
    gated.open();
  });
});
