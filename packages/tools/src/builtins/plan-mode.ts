import { safeSlice } from '@momonga/foundation';
import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  USER_QUESTION_SERVER,
  userQuestionSchemaOf,
} from '@momonga/protocol';
import type { ElicitationRequestView, PermissionMode } from '@momonga/protocol';
import { defineTool, ToolInputRequired } from '../types.ts';

export const PLAN_MODE_TOOL_TIMEOUT_MS = 5_000;
export const EXIT_PLAN_MAX_CHARS = 65_536;
export const PLAN_PREVIEW_MAX_LINES = 12;
export const PLAN_PREVIEW_MAX_CHARS = 600;
export const PLAN_REQUEST_CHANGES_LABEL = 'Request changes';

export type NonPlanMode = Exclude<PermissionMode, 'plan'>;

type EnterPlanModeInput = { reason?: string };
type ExitPlanModeInput = { plan: string };

const NON_PLAN_MODES: ReadonlySet<string> = new Set(['manual', 'acceptEdits', 'auto', 'bypassPermissions']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNonPlanMode = (value: unknown): value is NonPlanMode =>
  typeof value === 'string' && NON_PLAN_MODES.has(value);

/** Produces a bounded preview for the plan approval prompt while full text is streamed above. */
export const planPreviewOf = (plan: string): string => {
  const lines = plan.split('\n');
  let clipped = lines.slice(0, PLAN_PREVIEW_MAX_LINES).join('\n');
  let truncated = lines.length > PLAN_PREVIEW_MAX_LINES;
  if (clipped.length > PLAN_PREVIEW_MAX_CHARS) {
    clipped = safeSlice(clipped, 0, PLAN_PREVIEW_MAX_CHARS);
    truncated = true;
  }
  return truncated ? `${clipped}\n... (full plan shown above)` : clipped;
};

type ExitChoiceSpec = {
  readonly approve: { readonly label: string; readonly description: string };
  readonly approveTarget: NonPlanMode;
  readonly alternate: { readonly label: string; readonly description: string };
  readonly alternateTarget: NonPlanMode;
};

const exitOptionsFor = (returnMode: NonPlanMode): ExitChoiceSpec =>
  returnMode === 'acceptEdits'
    ? {
        approve: {
          label: 'Approve (acceptEdits mode)',
          description: 'Exit plan mode and return to acceptEdits mode',
        },
        approveTarget: 'acceptEdits',
        alternate: {
          label: 'Approve (manual mode)',
          description: 'Exit plan mode and switch to manual mode',
        },
        alternateTarget: 'manual',
      }
    : {
        approve: {
          label: `Approve (${returnMode} mode)`,
          description: `Exit plan mode and return to ${returnMode} mode`,
        },
        approveTarget: returnMode,
        alternate: {
          label: 'Approve and auto-accept edits',
          description: 'Exit plan mode and switch to acceptEdits mode',
        },
        alternateTarget: 'acceptEdits',
      };

const acceptAnswerOf = (responses: Readonly<Record<string, unknown>>): { action: 'accept'; answer: string } | { action: 'cancelled' } => {
  const record = responses['plan'];
  if (!isRecord(record) || record['action'] !== 'accept' || !isRecord(record['content'])) {
    return { action: 'cancelled' };
  }
  const answer = typeof record['content']['answer'] === 'string' ? record['content']['answer'].trim() : '';
  return { action: 'accept', answer };
};

export const enterPlanModeTool = defineTool<EnterPlanModeInput>({
  name: ENTER_PLAN_MODE_TOOL_NAME,
  tier: 'common',
  kind: 'think',
  output: 'harness',
  sideEffect: 'read_only',
  description:
    'Switches the interactive root session into read-only plan mode before making multi-file changes or when requirements are ambiguous. Requires no confirmation to enter. In plan mode, inspect the folder and code with read-only tools, then call ExitPlanMode with the completed Markdown plan for user approval before editing files.',
  conciseDescription:
    'Enters read-only plan mode for investigation and planning before edits; finish by calling ExitPlanMode for approval.',
  conciseParameterDescriptions: {
    reason: 'Optional reason for planning',
  },
  inputSchema: {
    type: 'object',
    properties: {
      reason: {
        type: 'string',
        maxLength: 500,
        description: 'Optional brief reason for entering plan mode',
      },
    },
    additionalProperties: false,
  },
  timeoutMs: PLAN_MODE_TOOL_TIMEOUT_MS,
  title: (input) => {
    const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
    return reason === '' ? 'Enter plan mode' : `Enter plan mode: ${reason}`;
  },
  subject: () => ({ kind: 'none', tool: ENTER_PLAN_MODE_TOOL_NAME }),
  execute: async (input, ctx) => {
    if (ctx.interactive === false || ctx.planMode === undefined) {
      return {
        status: 'failed',
        output: 'EnterPlanMode is only available in interactive root sessions. Present your plan directly in plain text instead.',
      };
    }
    if (ctx.planMode.currentMode === 'plan') {
      return {
        status: 'completed',
        output: 'Already in plan mode. Continue exploring with read-only tools and call ExitPlanMode when your plan is ready for approval.',
      };
    }
    const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
    const { previousMode } = await ctx.planMode.enter(reason === '' ? undefined : reason);
    return {
      status: 'completed',
      output: `Entered plan mode (previous mode: ${previousMode}). Only read-only tools are allowed until you present your plan with ExitPlanMode and the user approves it.`,
    };
  },
});

export const exitPlanModeTool = defineTool<ExitPlanModeInput>({
  name: EXIT_PLAN_MODE_TOOL_NAME,
  tier: 'common',
  kind: 'think',
  output: 'harness',
  sideEffect: 'read_only',
  description:
    'Submits a complete Markdown implementation plan for user approval in order to exit plan mode and return to implementation. The user can approve the plan (returning to the previous mode or switching to acceptEdits), request revisions while staying in plan mode, or cancel.',
  conciseDescription:
    'Submits a completed Markdown plan for user approval to exit plan mode.',
  conciseParameterDescriptions: {
    plan: 'Complete Markdown implementation plan',
  },
  inputSchema: {
    type: 'object',
    properties: {
      plan: {
        type: 'string',
        minLength: 1,
        maxLength: EXIT_PLAN_MAX_CHARS,
        description: 'Complete Markdown implementation plan to present to the user for approval',
      },
    },
    required: ['plan'],
    additionalProperties: false,
  },
  timeoutMs: PLAN_MODE_TOOL_TIMEOUT_MS,
  title: () => 'Approve plan',
  subject: () => ({ kind: 'none', tool: EXIT_PLAN_MODE_TOOL_NAME }),
  execute: async (input, ctx) => {
    const rawPlan = typeof input?.plan === 'string' ? input.plan : '';
    const trimmed = rawPlan.trim();
    if (trimmed === '') {
      return { status: 'failed', output: 'ExitPlanMode requires a non-empty Markdown plan.' };
    }
    if (rawPlan.length > EXIT_PLAN_MAX_CHARS) {
      return { status: 'failed', output: `Plan exceeds maximum length of ${EXIT_PLAN_MAX_CHARS} characters.` };
    }
    if (ctx.interactive === false || ctx.planMode === undefined) {
      return {
        status: 'failed',
        output: 'ExitPlanMode is only available in interactive root sessions. Present your plan directly in plain text instead.',
      };
    }
    if (ctx.planMode.currentMode !== 'plan') {
      return {
        status: 'failed',
        output: `Not currently in plan mode (current mode: ${ctx.planMode.currentMode}).`,
      };
    }

    const fallback = exitOptionsFor(ctx.planMode.returnMode);
    if (ctx.resume?.inputResponses !== undefined) {
      const checkpoint = isRecord(ctx.resume.checkpoint) ? ctx.resume.checkpoint : undefined;
      const approveLabel = typeof checkpoint?.['approveLabel'] === 'string' ? checkpoint['approveLabel'] : fallback.approve.label;
      const approveTarget: NonPlanMode = isNonPlanMode(checkpoint?.['returnMode']) ? checkpoint['returnMode'] : fallback.approveTarget;
      const alternateLabel = typeof checkpoint?.['alternateLabel'] === 'string' ? checkpoint['alternateLabel'] : fallback.alternate.label;
      const alternateTarget: NonPlanMode = isNonPlanMode(checkpoint?.['alternateMode']) ? checkpoint['alternateMode'] : fallback.alternateTarget;

      const parsed = acceptAnswerOf(ctx.resume.inputResponses);
      if (parsed.action === 'cancelled') {
        return {
          status: 'completed',
          output: 'Plan approval was cancelled by the user. Stay in plan mode and wait for further instructions or revise the plan.',
        };
      }
      if (parsed.answer === approveLabel) {
        await ctx.planMode.exit(approveTarget);
        return {
          status: 'completed',
          output: `Plan approved. Exited plan mode and returned to ${approveTarget} mode. Proceed with implementation.`,
        };
      }
      if (parsed.answer === alternateLabel) {
        await ctx.planMode.exit(alternateTarget);
        return {
          status: 'completed',
          output: `Plan approved. Exited plan mode and switched to ${alternateTarget} mode. Proceed with implementation.`,
        };
      }
      return {
        status: 'completed',
        output: `User requested changes to the plan (staying in plan mode):\n${parsed.answer === '' ? '(no details provided)' : parsed.answer}`,
      };
    }

    ctx.update([{ type: 'content', content: { type: 'text', text: trimmed } }]);
    const preview = planPreviewOf(trimmed);
    const request: ElicitationRequestView = {
      key: 'plan',
      mode: 'form',
      message: preview,
      requestedSchema: userQuestionSchemaOf({
        header: 'Approve plan',
        question: preview,
        multiSelect: false,
        otherLabel: PLAN_REQUEST_CHANGES_LABEL,
        options: [fallback.approve, fallback.alternate],
      }),
    };
    throw new ToolInputRequired({
      server: USER_QUESTION_SERVER,
      requests: [request],
      checkpoint: {
        version: 1,
        returnMode: fallback.approveTarget,
        approveLabel: fallback.approve.label,
        alternateLabel: fallback.alternate.label,
        alternateMode: fallback.alternateTarget,
      },
    });
  },
});
