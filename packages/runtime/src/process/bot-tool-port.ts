import { createBotTools } from '@momonga/tools';
import type { BotToolPort } from '../ports.ts';
import type { BotService } from '../service/bot-service.ts';

export const createBotToolPort = (service: BotService): BotToolPort => ({
  load: async (session, runId) => {
    const context = service.activeContextFor(session.id, runId);
    return {
      tools: createBotTools({
        ...(context?.botId === undefined ? {} : { currentBotId: context.botId }),
        ...(context?.hopCount === undefined ? {} : { currentHopCount: context.hopCount }),
        port: {
          status: () => service.snapshot(),
          getBot: (botIdOrName) => service.getBot(botIdOrName),
          listRoutinesFor: (botId) => service.snapshot().routines.filter((routine) => routine.botId === botId),
          listInbox: (unreadOnly) => service.listInbox(unreadOnly),
          createRoutine: (request, signal) => service.createRoutine(request, signal),
          updateRoutine: (routineId, request, signal) => service.updateRoutine(routineId, request, signal),
          triggerBot: (botIdOrName, request, signal) => service.triggerBot(botIdOrName, request, signal),
          handoff: (request, signal) => service.handoff(request, signal),
        },
      }),
    };
  },
});
