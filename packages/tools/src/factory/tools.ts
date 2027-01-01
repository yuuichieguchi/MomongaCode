import {
  FACTORY_CATEGORIES,
  FACTORY_LANES,
  FACTORY_MANAGE_TOOL_NAME,
  FACTORY_STAGES,
  isFactoryCategory,
  isFactoryLane,
  isFactoryStage,
} from '@momonga/protocol';
import type {
  FactoryCategory,
  FactoryCreateItemRequest,
  FactoryDispatchRequest,
  FactoryItem,
  FactoryLane,
  FactoryMutationResponse,
  FactoryStage,
  FactoryStatusSnapshot,
} from '@momonga/protocol';
import { ToolInputError, defineTool } from '../types.ts';
import type { AnyTool } from '../types.ts';

export { FACTORY_MANAGE_TOOL_NAME };

const FACTORY_TOOL_TIMEOUT_MS = 30_000;

export const FACTORY_MANAGE_ACTIONS = [
  'status',
  'list_items',
  'inspect_item',
  'create_task',
  'record_mistake',
  'dispatch',
] as const;

export type FactoryManageAction = (typeof FACTORY_MANAGE_ACTIONS)[number];

export type FactoryManageInput = {
  action: FactoryManageAction;
  itemId?: string;
  lane?: FactoryLane;
  stage?: FactoryStage;
  botId?: string;
  title?: string;
  description?: string;
  category?: FactoryCategory;
  cwd?: string;
  worktreeMode?: 'isolated' | 'shared';
  dryRun?: boolean;
};

export type FactoryManageToolPort = {
  status(): FactoryStatusSnapshot;
  listItems(filter?: { readonly lane?: FactoryLane; readonly stage?: FactoryStage; readonly botId?: string }): readonly FactoryItem[];
  getItem(idOrNumber: string): FactoryItem | undefined;
  createItem(request: FactoryCreateItemRequest, signal: AbortSignal): Promise<FactoryMutationResponse>;
  dispatchItem(idOrNumber: string, request: FactoryDispatchRequest, signal: AbortSignal): Promise<FactoryMutationResponse>;
};

export type FactoryToolsOptions = {
  readonly port: FactoryManageToolPort;
  readonly currentCwd?: string;
  readonly currentBotId?: string;
};

const isMutationAction = (action: FactoryManageAction): boolean =>
  action === 'create_task' || action === 'record_mistake' || action === 'dispatch';

export const createFactoryTools = (options: FactoryToolsOptions): AnyTool[] => [
  defineTool<FactoryManageInput>({
    name: FACTORY_MANAGE_TOOL_NAME,
    tier: 'optional',
    deferByDefault: true,
    planModePerCall: true,
    output: 'harness',
    kind: 'other',
    sideEffect: 'write',
    subjectKind: 'none',
    description:
      'Inspect and queue safe MomongaFactory workflows across the Build (isolated git worktree tasks) and Improve (self-improving standing-rule drafts) lanes: read status/KPIs, list or inspect cards, create Build tasks, record recurring mistakes, or dispatch an idle bot (supports dryRun: true). Human-only governance actions (approving rules/merges, Approve All, rejecting, deleting items, resuming global pause, or changing factory concurrency config) are intentionally excluded.',
    conciseDescription: 'Inspect factory lanes/KPIs, create build tasks, log mistakes, or dispatch items safely.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...FACTORY_MANAGE_ACTIONS],
          description: 'Operation: status, list_items, inspect_item, create_task, record_mistake, or dispatch.',
        },
        itemId: {
          type: 'string',
          description: 'Factory item id or number (e.g. 101 or #101) for inspect_item or dispatch.',
        },
        lane: {
          type: 'string',
          enum: [...FACTORY_LANES],
          description: 'Optional lane filter for list_items (build or improve).',
        },
        stage: {
          type: 'string',
          enum: [...FACTORY_STAGES],
          description: 'Optional stage filter for list_items (intake, working, review, or live).',
        },
        botId: {
          type: 'string',
          description: 'Optional bot id filter or target bot for dispatch/create_task.',
        },
        title: {
          type: 'string',
          description: 'Short card title for create_task or record_mistake.',
        },
        description: {
          type: 'string',
          description: 'Detailed requirements or mistake evidence for create_task or record_mistake.',
        },
        category: {
          type: 'string',
          enum: [...FACTORY_CATEGORIES],
          description: 'Optional category tag (tests, oracles, format, dates, sources, math, tone, memory, files, security, other).',
        },
        cwd: {
          type: 'string',
          description: 'Project folder path for create_task or record_mistake (defaults to session folder).',
        },
        worktreeMode: {
          type: 'string',
          enum: ['isolated', 'shared'],
          description: 'Worktree mode for create_task (defaults to isolated).',
        },
        dryRun: {
          type: 'boolean',
          description: 'When true, preview validation without creating or dispatching.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    conciseParameterDescriptions: {
      action: 'Action name.',
      itemId: 'Item id or #number.',
      lane: 'build or improve.',
      stage: 'intake/working/review/live.',
      botId: 'Bot id.',
      title: 'Card title.',
      description: 'Details or evidence.',
      category: 'Category tag.',
      cwd: 'Project folder.',
      worktreeMode: 'isolated or shared.',
      dryRun: 'Preview only.',
    },
    timeoutMs: FACTORY_TOOL_TIMEOUT_MS,
    title: (input) => `FactoryManage ${input.action}`,
    subject: () => ({ kind: 'none', tool: FACTORY_MANAGE_TOOL_NAME }),
    execute: async (input, ctx) => {
      const { action } = input;
      if (!FACTORY_MANAGE_ACTIONS.includes(action)) {
        throw new ToolInputError(`unsupported FactoryManage action: ${String(action)}`);
      }
      if (action === 'status') {
        return { status: 'completed', output: JSON.stringify(options.port.status(), null, 2) };
      }
      if (action === 'list_items') {
        if (input.lane !== undefined && !isFactoryLane(input.lane)) {
          throw new ToolInputError(`invalid lane: ${String(input.lane)}`);
        }
        if (input.stage !== undefined && !isFactoryStage(input.stage)) {
          throw new ToolInputError(`invalid stage: ${String(input.stage)}`);
        }
        const items = options.port.listItems({
          ...(input.lane === undefined ? {} : { lane: input.lane }),
          ...(input.stage === undefined ? {} : { stage: input.stage }),
          ...(input.botId === undefined ? {} : { botId: input.botId }),
        });
        return { status: 'completed', output: JSON.stringify({ items }, null, 2) };
      }
      if (action === 'inspect_item') {
        if (!input.itemId || input.itemId.trim() === '') {
          throw new ToolInputError('inspect_item requires itemId');
        }
        const item = options.port.getItem(input.itemId);
        if (item === undefined) {
          return { status: 'failed', output: `No factory item found with id or number "${input.itemId}".` };
        }
        return { status: 'completed', output: JSON.stringify({ item }, null, 2) };
      }
      if (action === 'create_task' || action === 'record_mistake') {
        if (!input.title || input.title.trim() === '') {
          throw new ToolInputError(`${action} requires title`);
        }
        if (input.category !== undefined && !isFactoryCategory(input.category)) {
          throw new ToolInputError(`invalid category: ${String(input.category)}`);
        }
        const cwd = input.cwd?.trim() || options.currentCwd;
        if (!cwd) {
          throw new ToolInputError(`${action} requires cwd`);
        }
        const lane: FactoryLane = action === 'create_task' ? 'build' : 'improve';
        const res = await options.port.createItem(
          {
            lane,
            title: input.title.trim(),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.category === undefined ? {} : { category: input.category }),
            cwd,
            ...(lane === 'build' && input.worktreeMode !== undefined ? { worktreeMode: input.worktreeMode } : {}),
            ...(input.botId !== undefined
              ? { assignedBotId: input.botId }
              : options.currentBotId !== undefined
                ? { assignedBotId: options.currentBotId }
                : {}),
            ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          },
          ctx.signal,
        );
        return { status: 'completed', output: JSON.stringify(res, null, 2) };
      }
      if (action === 'dispatch') {
        if (!input.itemId || input.itemId.trim() === '') {
          throw new ToolInputError('dispatch requires itemId');
        }
        const res = await options.port.dispatchItem(
          input.itemId,
          {
            ...(input.botId === undefined ? {} : { botId: input.botId }),
            ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          },
          ctx.signal,
        );
        return { status: isMutationAction(action) && res.dryRun !== true && res.item.stage !== 'working' ? 'failed' : 'completed', output: JSON.stringify(res, null, 2) };
      }
      throw new ToolInputError(`unsupported action: ${String(action)}`);
    },
  }),
];
