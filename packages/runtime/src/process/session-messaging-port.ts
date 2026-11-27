import { createSessionMessagingTools } from '@momonga/tools';
import type { SessionMessagingToolPort } from '@momonga/tools';
import type { SessionMessagingPort } from '../ports.ts';
import type { SessionMessagingService } from '../service/session-messaging.ts';

export const createSessionMessagingPort = (service: SessionMessagingService): SessionMessagingPort => ({
  load: async (session, runId) => {
    const port: SessionMessagingToolPort = {
      listActive: (signal) => service.listActive({ callerSessionId: session.id, includeSelf: false, signal }),
      send: (input, signal) =>
        service.send({
          to: input.to,
          text: input.text,
          ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
          fromSessionId: session.id,
          fromRunId: runId,
          byPerson: false,
          signal,
        }),
    };
    return { tools: createSessionMessagingTools({ port, self: { id: session.id, name: session.name } }) };
  },
});
