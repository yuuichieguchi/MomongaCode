import { createFactoryTools } from '@momonga/tools';
import type { FactoryToolPort } from '../ports.ts';
import type { FactoryService } from '../service/factory-service.ts';

export const createFactoryToolPort = (service: FactoryService): FactoryToolPort => ({
  load: async (session) => ({
    tools: createFactoryTools({
      currentCwd: session.cwd,
      port: {
        status: () => service.snapshot(),
        listItems: (filter) => service.listItems(filter),
        getItem: (idOrNumber) => service.getItem(idOrNumber),
        createItem: (request, signal) => service.createItem(request, signal),
        dispatchItem: (idOrNumber, request, signal) => service.dispatchItem(idOrNumber, request, signal),
      },
    }),
  }),
});
