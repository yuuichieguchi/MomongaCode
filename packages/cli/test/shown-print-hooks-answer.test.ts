import { EXIT_OK, EXIT_WAITING_FOR_APPROVAL } from '@momonga/foundation';
import { describe, expect, it } from 'vitest';
import { runView } from './fake-backend.ts';
import { askedFrame, callFrame, completedFrame, gatedPrint, goesOnFrame, hooksEndedFrame, printWatch, printed, resolvedFrame, waitsFrame } from './shown-fixtures.ts';

const WAITING = runView({ id: 'run-1', status: 'WAITING_HUMAN' });
const COMPLETED = runView({ id: 'run-1', status: 'COMPLETED' });

describe('-p and an approval that PermissionRequest hooks may answer (design 6.3 "-p", plan D9)', () => {
  it('does not leave while the hooks may answer; when a hook answers the run goes on and -p prints to the end', async (context) => {
    const run = printed(context, [callFrame(1), askedFrame(2, { hooksMayAnswer: true }), waitsFrame(3), resolvedFrame(4, 'hook'), goesOnFrame(5), completedFrame(6)], COMPLETED, false);

    expect(await printWatch(run, { leaveWhenAsked: true })).toBe(EXIT_OK);

    const said = run.stderr.join('');
    expect(said).toContain('momonga: approval ap-1 resolved by a PermissionRequest hook: allow_once (Allow once); it takes no other answer');
    expect(said).not.toContain('waits for an answer this command cannot give');
  });

  it('stays until the journal records that the hooks ended with the approval pending, then leaves with the text it prints today', async (context) => {
    const gated = gatedPrint(context, [callFrame(1), askedFrame(2, { hooksMayAnswer: true }), waitsFrame(3)], [hooksEndedFrame(4)], WAITING);
    const exit = printWatch(gated.run, { leaveWhenAsked: true });
    expect(await gated.reachedGate).toEqual({ leaving: false });

    gated.open();
    expect(await exit).toBe(EXIT_WAITING_FOR_APPROVAL);
    const said = gated.run.stderr.join('');
    expect(said).toContain('momonga: run run-1 waits for an answer this command cannot give, and stays in the daemon; it goes on when you answer:\n');
    expect(said).toContain('  ap-1  momonga approve ap-1');
    expect(said).toContain('momonga attach run-1');
  });
});
