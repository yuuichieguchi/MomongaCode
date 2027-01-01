import path from 'node:path';
import type {
  BotHandoffRequest,
  BotInboxItem,
  BotMissedPolicy,
  BotRecord,
  BotRoutineCreateRequest,
  BotRoutineMutationResponse,
  BotRoutineRecord,
  BotRoutineUpdateRequest,
  BotSchedule,
  BotStatusSnapshot,
  BotTrigger,
  BotTriggerRequest,
  BotTriggerResponse,
} from '@momonga/protocol';
import { BOT_MANAGE_TOOL_NAME, BOT_MISSED_POLICIES } from '@momonga/protocol';
import { ToolInputError, defineTool } from '../types.ts';
import type { AnyTool } from '../types.ts';

export { BOT_MANAGE_TOOL_NAME };

const BOT_TOOL_TIMEOUT_MS = 30_000;

export const BOT_MANAGE_ACTIONS = [
  'status',
  'inspect',
  'list_inbox',
  'create_routine',
  'update_routine',
  'trigger_run',
  'handoff',
] as const;

export type BotManageAction = (typeof BOT_MANAGE_ACTIONS)[number];

export type BotManageInput = {
  action: BotManageAction;
  bot?: string;
  routineId?: string;
  name?: string;
  prompt?: string;
  triggerKind?: 'schedule' | 'file_watch' | 'git_watch' | 'manual' | 'handoff';
  intervalSeconds?: number;
  cron?: string;
  at?: string;
  missedPolicy?: BotMissedPolicy;
  watchPaths?: string[];
  gitRefs?: string[];
  enabled?: boolean;
  paused?: boolean;
  unreadOnly?: boolean;
  toBot?: string;
  dryRun?: boolean;
};

export type BotManageToolPort = {
  status(): BotStatusSnapshot;
  getBot(botIdOrName: string): BotRecord | undefined;
  listRoutinesFor(botId: string): readonly BotRoutineRecord[];
  listInbox(unreadOnly?: boolean): readonly BotInboxItem[];
  createRoutine(request: BotRoutineCreateRequest, signal: AbortSignal): Promise<BotRoutineMutationResponse>;
  updateRoutine(routineId: string, request: BotRoutineUpdateRequest, signal: AbortSignal): Promise<BotRoutineMutationResponse>;
  triggerBot(botIdOrName: string, request: BotTriggerRequest, signal: AbortSignal): Promise<BotTriggerResponse>;
  handoff(request: BotHandoffRequest, signal: AbortSignal): Promise<BotTriggerResponse>;
};

export type BotToolsOptions = {
  readonly port: BotManageToolPort;
  readonly currentBotId?: string;
  readonly currentHopCount?: number;
};

const VALID_TRIGGER_KINDS = new Set(['schedule', 'file_watch', 'git_watch', 'manual', 'handoff']);
const FORBIDDEN_WATCH_SEGMENTS = new Set(['.git', '.momonga', '.worktrees', '.momonga-worktrees']);

const validateWatchPath = (rawPath: string): string => {
  const trimmed = rawPath.trim();
  if (trimmed === '') {
    throw new ToolInputError('file_watch watchPaths entries must be non-empty relative paths');
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('~')) {
    throw new ToolInputError(`file_watch path "${trimmed}" must be relative to the bot folder`);
  }
  const normalized = trimmed.replaceAll('\\', '/');
  const segments = normalized.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (segments.some((seg) => seg === '..')) {
    throw new ToolInputError(`file_watch path "${trimmed}" must not escape the bot folder`);
  }
  if (segments.some((seg) => FORBIDDEN_WATCH_SEGMENTS.has(seg))) {
    throw new ToolInputError(`file_watch path "${trimmed}" cannot target internal metadata directories (.git/.momonga)`);
  }
  return trimmed;
};

const buildTrigger = (input: BotManageInput): BotTrigger => {
  const kind = input.triggerKind ?? 'manual';
  if (!VALID_TRIGGER_KINDS.has(kind)) {
    throw new ToolInputError(`unsupported triggerKind "${String(kind)}": expected schedule, file_watch, git_watch, manual, or handoff`);
  }
  if (kind === 'schedule') {
    let schedule: BotSchedule;
    if (input.cron !== undefined && input.cron.trim() !== '') {
      schedule = { mode: 'cron', expression: input.cron.trim() };
    } else if (input.intervalSeconds !== undefined) {
      schedule = { mode: 'every', intervalSeconds: input.intervalSeconds };
    } else if (input.at !== undefined && input.at.trim() !== '') {
      schedule = { mode: 'at', isoTime: input.at.trim() };
    } else {
      throw new ToolInputError('schedule trigger requires cron, intervalSeconds, or at');
    }
    return {
      kind: 'schedule',
      schedule,
      missedPolicy: input.missedPolicy ?? 'skip',
    };
  }
  if (kind === 'file_watch') {
    if (!input.watchPaths || input.watchPaths.length === 0) {
      throw new ToolInputError('file_watch trigger requires watchPaths');
    }
    return { kind: 'file_watch', paths: input.watchPaths.map(validateWatchPath) };
  }
  if (kind === 'git_watch') {
    return { kind: 'git_watch', ...(input.gitRefs ? { refs: input.gitRefs } : {}) };
  }
  if (kind === 'handoff') {
    return { kind: 'handoff' };
  }
  return { kind: 'manual' };
};

const isMutationAction = (action: BotManageAction): boolean =>
  action === 'create_routine' || action === 'update_routine' || action === 'trigger_run' || action === 'handoff';

export const createBotTools = (options: BotToolsOptions): AnyTool[] => [
  defineTool<BotManageInput>({
    name: BOT_MANAGE_TOOL_NAME,
    tier: 'optional',
    deferByDefault: true,
    planModePerCall: true,
    output: 'harness',
    kind: 'other',
    sideEffect: 'write',
    subjectKind: 'none',
    description:
      'Inspect and operate safe Bot Mode workflows: check bot status, inspect a bot and its routines, read Bot Inbox items, create or update routines (with offline dryRun validation), trigger a bot run, or hand off work to another named bot. Human-only actions (permission mode changes, bypassPermissions, approval card resolution, webhook secrets, deleting bots, unpausing routines, and clearing global pause) are intentionally excluded.',
    conciseDescription: 'Inspect bots, inbox, and routines; create/update routines, trigger runs, or hand off work safely.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...BOT_MANAGE_ACTIONS],
          description: 'Operation to perform: status, inspect, list_inbox, create_routine, update_routine, trigger_run, or handoff.',
        },
        bot: {
          type: 'string',
          description: 'Bot id or name for inspect, create_routine, or trigger_run.',
        },
        routineId: {
          type: 'string',
          description: 'Routine id for update_routine or optional routineId for trigger_run.',
        },
        name: {
          type: 'string',
          description: 'Routine name for create_routine or update_routine.',
        },
        prompt: {
          type: 'string',
          description: 'Task prompt text for create_routine, update_routine, trigger_run, or handoff.',
        },
        triggerKind: {
          type: 'string',
          enum: ['schedule', 'file_watch', 'git_watch', 'manual', 'handoff'],
          description: 'Trigger type for create_routine or update_routine.',
        },
        intervalSeconds: {
          type: 'integer',
          minimum: 10,
          description: 'Interval in seconds for an every-schedule routine.',
        },
        cron: {
          type: 'string',
          description: '5-field cron expression for a cron-schedule routine.',
        },
        at: {
          type: 'string',
          description: 'ISO-8601 timestamp for a one-shot at-schedule routine.',
        },
        missedPolicy: {
          type: 'string',
          enum: [...BOT_MISSED_POLICIES],
          description: 'How to handle schedules missed during sleep: skip (default) or coalesce.',
        },
        watchPaths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Paths relative to the bot folder for a file_watch routine.',
        },
        gitRefs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Git refs to watch for a git_watch routine (defaults to HEAD).',
        },
        enabled: {
          type: 'boolean',
          description: 'Enable or disable the routine.',
        },
        paused: {
          type: 'boolean',
          description: 'Set to true to pause the routine (unpausing a paused routine is human-only).',
        },
        unreadOnly: {
          type: 'boolean',
          description: 'When true, list_inbox returns only unread items.',
        },
        toBot: {
          type: 'string',
          description: 'Target bot id or name for handoff.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Validate and preview next fire times or dispatch plan without mutating state.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    conciseParameterDescriptions: {
      action: 'status, inspect, list_inbox, create_routine, update_routine, trigger_run, or handoff.',
      bot: 'Bot id or name.',
      routineId: 'Routine id.',
      name: 'Routine name.',
      prompt: 'Prompt text.',
      triggerKind: 'Trigger kind.',
      intervalSeconds: 'Every-schedule seconds (>=10).',
      cron: '5-field cron string.',
      at: 'ISO-8601 timestamp.',
      missedPolicy: 'skip or coalesce.',
      watchPaths: 'Relative watched paths.',
      gitRefs: 'Git refs.',
      enabled: 'Enable routine.',
      paused: 'Pause routine (true only).',
      unreadOnly: 'Unread items only.',
      toBot: 'Target bot.',
      dryRun: 'Preview only.',
    },
    timeoutMs: BOT_TOOL_TIMEOUT_MS,
    title: (input) => `BotManage ${input.action}`,
    subject: () => ({ kind: 'none', tool: BOT_MANAGE_TOOL_NAME }),
    execute: async (input, ctx) => {
      const { action } = input;
      if (!BOT_MANAGE_ACTIONS.includes(action)) {
        throw new ToolInputError(`unsupported BotManage action: ${String(action)}`);
      }
      if (action === 'status') {
        return {
          status: 'completed',
          output: JSON.stringify(options.port.status(), null, 2),
        };
      }
      if (action === 'inspect') {
        if (!input.bot) throw new ToolInputError('inspect requires bot');
        const bot = options.port.getBot(input.bot);
        if (bot === undefined) {
          return { status: 'failed', output: `No bot found matching "${input.bot}".` };
        }
        const routines = options.port.listRoutinesFor(bot.id);
        return {
          status: 'completed',
          output: JSON.stringify({ bot, routines }, null, 2),
        };
      }
      if (action === 'list_inbox') {
        const items = options.port.listInbox(input.unreadOnly === true);
        return {
          status: 'completed',
          output: JSON.stringify({ count: items.length, items: items.slice(0, 50) }, null, 2),
        };
      }
      if (action === 'create_routine') {
        if (!input.bot || !input.name || !input.prompt) {
          throw new ToolInputError('create_routine requires bot, name, and prompt');
        }
        const res = await options.port.createRoutine(
          {
            botId: input.bot,
            name: input.name,
            prompt: input.prompt,
            trigger: buildTrigger(input),
            ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
            ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          },
          ctx.signal,
        );
        return { status: 'completed', output: JSON.stringify(res, null, 2) };
      }
      if (action === 'update_routine') {
        if (!input.routineId) throw new ToolInputError('update_routine requires routineId');
        if (input.paused === false) {
          throw new ToolInputError('Unpausing a paused routine is a human-only action; use MomongaBot UI or /bot routine resume.');
        }
        const update: BotRoutineUpdateRequest = {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
          ...(input.triggerKind === undefined ? {} : { trigger: buildTrigger(input) }),
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(input.paused === undefined ? {} : { paused: input.paused }),
          ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
        };
        const res = await options.port.updateRoutine(input.routineId, update, ctx.signal);
        return { status: 'completed', output: JSON.stringify(res, null, 2) };
      }
      if (action === 'trigger_run') {
        if (!input.bot) throw new ToolInputError('trigger_run requires bot');
        const res = await options.port.triggerBot(
          input.bot,
          {
            ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
            ...(input.routineId === undefined ? {} : { routineId: input.routineId }),
            ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          },
          ctx.signal,
        );
        return { status: 'completed', output: JSON.stringify(res, null, 2) };
      }
      if (action === 'handoff') {
        if (!input.toBot || !input.prompt) {
          throw new ToolInputError('handoff requires toBot and prompt');
        }
        const res = await options.port.handoff(
          {
            toBot: input.toBot,
            prompt: input.prompt,
            ...(options.currentBotId === undefined ? {} : { fromBotId: options.currentBotId }),
            ...(options.currentHopCount === undefined ? {} : { hopCount: options.currentHopCount }),
            ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
          },
          ctx.signal,
        );
        return { status: isMutationAction(action) && !res.accepted && !res.dryRun ? 'failed' : 'completed', output: JSON.stringify(res, null, 2) };
      }
      throw new ToolInputError(`unsupported action: ${String(action)}`);
    },
  }),
];
