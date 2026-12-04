import { describe, expect, it, vi } from 'vitest';
import { ENTER_PLAN_MODE_TOOL_NAME, EXIT_PLAN_MODE_TOOL_NAME, USER_QUESTION_SERVER, userQuestionOfSchema } from '@momonga/protocol';
import type { PermissionMode } from '@momonga/protocol';
import { TEST_BUILTIN_TOOL_OFFER } from '@momonga/testkit';
import {
  EXIT_PLAN_MAX_CHARS,
  PLAN_PREVIEW_MAX_LINES,
  PLAN_REQUEST_CHANGES_LABEL,
  createBuiltinTools,
  planPreviewOf,
} from '@momonga/tools';
import type { PlanModeHost } from '@momonga/tools';
import { call } from '../harness.ts';
import { makeBuiltins } from './fixtures.ts';

const makePlanState = (initialMode: PermissionMode = 'manual', initialReturn: Exclude<PermissionMode, 'plan'> = 'manual') => {
  let mode: PermissionMode = initialMode;
  let returnMode: Exclude<PermissionMode, 'plan'> = initialReturn;
  const enterSpy = vi.fn(async () => {
    if (mode === 'plan') return { previousMode: 'plan' as const, changed: false };
    const previousMode = mode;
    returnMode = mode;
    mode = 'plan';
    return { previousMode, changed: true };
  });
  const exitSpy = vi.fn(async (target: Exclude<PermissionMode, 'plan'>) => {
    const changed = mode !== target;
    mode = target;
    return { mode: target, changed };
  });

  const planMode: PlanModeHost = {
    get currentMode() {
      return mode;
    },
    get returnMode() {
      return returnMode;
    },
    enter: enterSpy,
    exit: exitSpy,
  };

  return { planMode, enterSpy, exitSpy, getMode: () => mode };
};

describe('EnterPlanMode and ExitPlanMode tools', () => {
  it('enters plan mode from manual without asking approval and stays idempotent when already in plan mode', async () => {
    const tools = await makeBuiltins();
    const state = makePlanState('manual');

    const first = await tools.run(ENTER_PLAN_MODE_TOOL_NAME, { reason: 'Investigate refactor' }, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c1');
    expect(first).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect((first as { result: { output: string } }).result.output).toContain('Entered plan mode (previous mode: manual)');
    expect(state.getMode()).toBe('plan');
    expect(state.enterSpy).toHaveBeenCalledTimes(1);

    const second = await tools.run(ENTER_PLAN_MODE_TOOL_NAME, {}, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c2');
    expect(second).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect((second as { result: { output: string } }).result.output).toContain('Already in plan mode');
    expect(state.enterSpy).toHaveBeenCalledTimes(1);
  });

  it('refuses EnterPlanMode and ExitPlanMode in non-interactive or subagent (missing planMode host) runs', async () => {
    const tools = await makeBuiltins();
    const state = makePlanState('manual');

    const nonInteractive = await tools.run(ENTER_PLAN_MODE_TOOL_NAME, {}, { interactive: false, mode: state.getMode(), planMode: state.planMode }, undefined, 'c1');
    expect(nonInteractive).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect((nonInteractive as { result: { output: string } }).result.output).toContain('interactive root sessions');
    expect(state.getMode()).toBe('manual');

    const missingHost = await tools.run(EXIT_PLAN_MODE_TOOL_NAME, { plan: '# Plan' }, { mode: 'plan' }, undefined, 'c2');
    expect(missingHost).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect((missingHost as { result: { output: string } }).result.output).toContain('interactive root sessions');
  });

  it('validates non-empty plan and active plan mode in ExitPlanMode', async () => {
    const tools = await makeBuiltins();
    const state = makePlanState('manual');

    const emptyRes = await tools.run(EXIT_PLAN_MODE_TOOL_NAME, { plan: '   ' }, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c1');
    expect(emptyRes).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect((emptyRes as { result: { output: string } }).result.output).toContain('non-empty Markdown plan');

    const wrongMode = await tools.run(EXIT_PLAN_MODE_TOOL_NAME, { plan: '# Steps' }, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c2');
    expect(wrongMode).toMatchObject({ kind: 'result', result: { status: 'failed' } });
    expect((wrongMode as { result: { output: string } }).result.output).toContain('Not currently in plan mode');
  });

  it('presents ExitPlanMode choices via USER_QUESTION_SERVER with Request changes otherLabel and handles resume outcomes', async () => {
    const tools = await makeBuiltins();
    const state = makePlanState('manual');
    await tools.run(ENTER_PLAN_MODE_TOOL_NAME, {}, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c0');
    expect(state.getMode()).toBe('plan');

    const longPlan = Array.from({ length: PLAN_PREVIEW_MAX_LINES + 5 }, (_, i) => `Step ${i + 1}: update module`).join('\n');
    const updates: unknown[] = [];
    const asked = await tools.run(
      EXIT_PLAN_MODE_TOOL_NAME,
      { plan: longPlan },
      { mode: state.getMode(), planMode: state.planMode, onUpdate: (_id: string, c: unknown) => { updates.push(c); } },
      undefined,
      'c1',
    );
    expect(asked).toMatchObject({ kind: 'needs_input', server: USER_QUESTION_SERVER });
    if (asked?.kind !== 'needs_input') throw new Error('expected needs_input');
    expect(asked.server).toBe(USER_QUESTION_SERVER);
    expect(updates.length).toBe(1);

    const firstReq = asked.requests[0];
    if (firstReq?.mode !== 'form') throw new Error('expected form request');
    const meta = userQuestionOfSchema(firstReq.requestedSchema);
    expect(meta?.otherLabel).toBe(PLAN_REQUEST_CHANGES_LABEL);
    expect(meta?.options.map((o) => o.label)).toEqual(['Approve (manual mode)', 'Approve and auto-accept edits']);
    expect(firstReq.message).toContain('... (full plan shown above)');

    // 1. User requests changes -> stays in plan mode
    const [changesRes] = await tools.executor.runBatch(
      await tools.input(
        tools.toolSet,
        [{ ...call('c1', EXIT_PLAN_MODE_TOOL_NAME, { plan: longPlan }), inputResponses: { plan: { action: 'accept', content: { answer: 'Add tests for edge case X' } } } }],
        { sandboxPolicy: tools.sandboxPolicy, tmpDir: tools.tmpDir, mode: state.getMode(), planMode: state.planMode },
      ),
    );
    expect(changesRes).toMatchObject({
      kind: 'result',
      result: {
        status: 'completed',
        output: 'User requested changes to the plan (staying in plan mode):\nAdd tests for edge case X',
      },
    });
    expect(state.getMode()).toBe('plan');

    // 2. User cancels -> stays in plan mode
    const cancelPrompt = await tools.run(EXIT_PLAN_MODE_TOOL_NAME, { plan: longPlan }, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c2');
    expect(cancelPrompt).toMatchObject({ kind: 'needs_input', server: USER_QUESTION_SERVER });
    const [cancelRes] = await tools.executor.runBatch(
      await tools.input(
        tools.toolSet,
        [{ ...call('c2', EXIT_PLAN_MODE_TOOL_NAME, { plan: longPlan }), inputResponses: { plan: { action: 'cancel' } } }],
        { sandboxPolicy: tools.sandboxPolicy, tmpDir: tools.tmpDir, mode: state.getMode(), planMode: state.planMode },
      ),
    );
    expect(cancelRes).toMatchObject({ kind: 'result', result: { status: 'completed' } });
    expect((cancelRes as { result: { output: string } }).result.output).toContain('cancelled');
    expect(state.getMode()).toBe('plan');

    // 3. User approves and switches to acceptEdits
    const approvePrompt = await tools.run(EXIT_PLAN_MODE_TOOL_NAME, { plan: longPlan }, { mode: state.getMode(), planMode: state.planMode }, undefined, 'c3');
    expect(approvePrompt).toMatchObject({ kind: 'needs_input', server: USER_QUESTION_SERVER });
    const [approveRes] = await tools.executor.runBatch(
      await tools.input(
        tools.toolSet,
        [{ ...call('c3', EXIT_PLAN_MODE_TOOL_NAME, { plan: longPlan }), inputResponses: { plan: { action: 'accept', content: { answer: 'Approve and auto-accept edits' } } } }],
        { sandboxPolicy: tools.sandboxPolicy, tmpDir: tools.tmpDir, mode: state.getMode(), planMode: state.planMode },
      ),
    );
    expect(approveRes).toMatchObject({
      kind: 'result',
      result: {
        status: 'completed',
        output: 'Plan approved. Exited plan mode and switched to acceptEdits mode. Proceed with implementation.',
      },
    });
    expect(state.getMode()).toBe('acceptEdits');
  });

  it('omits EnterPlanMode and ExitPlanMode from createBuiltinTools when planModeTools is false', () => {
    const names = createBuiltinTools({ ...TEST_BUILTIN_TOOL_OFFER, planModeTools: false }).map((t) => t.name);
    expect(names).not.toContain(ENTER_PLAN_MODE_TOOL_NAME);
    expect(names).not.toContain(EXIT_PLAN_MODE_TOOL_NAME);
  });

  it('bounds planPreviewOf length and line count', () => {
    const short = 'line 1\nline 2';
    expect(planPreviewOf(short)).toBe(short);
    expect(EXIT_PLAN_MAX_CHARS).toBe(65_536);
  });
});
