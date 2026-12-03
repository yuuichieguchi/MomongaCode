import type { PlanProfiles } from '@momonga/config';
import { loadUserModels, plainHttpWarningText } from '@momonga/config';
import type { UserModels } from '@momonga/config';
import { escapedLines } from './terminal-writer.ts';

type Announcer = { home: string; planProfiles: PlanProfiles; stderr: { write(text: string): void } };

const announced = new Set<string>();

export const announcePlainHttp = (ports: Announcer, servers: readonly string[]): void => {
  for (const server of servers) {
    const key = `${ports.home}\n${server}`;
    if (announced.has(key)) continue;
    announced.add(key);
    ports.stderr.write(`${escapedLines([`momonga: ${plainHttpWarningText(server)}`])}\n`);
  }
};

export const shellModelsOf = async (ports: Announcer, signal: AbortSignal): Promise<UserModels> => {
  const models = await loadUserModels({ home: ports.home, signal, planProfiles: ports.planProfiles });
  announcePlainHttp(ports, models.resolved.plainHttp);
  return models;
};
