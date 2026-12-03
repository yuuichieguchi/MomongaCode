import type { Session } from '@momonga/store';
import { fileFactsOf } from '../file-facts.ts';
import type { FileFact } from '../file-facts.ts';
import type { AgentCatalogPort, SkillsPort } from '../ports.ts';
import type { ClientValuesOf } from './client-values.ts';
import { loadSessionMcpServers } from './mcp-admin.ts';
import type { SettingsComposition } from './settings-port.ts';

export type SessionFileFactsOptions = {
  home: string;
  settings: SettingsComposition;
  skills: SkillsPort;
  agents: AgentCatalogPort;
  valuesOf: ClientValuesOf;
};

export const createSessionFileFacts =
  ({ home, settings, skills, agents, valuesOf }: SessionFileFactsOptions) =>
  async (session: Session, signal: AbortSignal, clientId: string | undefined): Promise<FileFact[]> => {
    const snapshot = await settings.userSnapshot(signal);
    const env = await settings.envFor(session, signal);
    const [loaded, mcp, skillSet, agentSet] = await Promise.all([
      settings.loadSessionSettings(session.cwd, snapshot, signal),
      loadSessionMcpServers({ home, settings }, session, env, snapshot, 'read', signal, valuesOf(clientId)),
      skills.load(session, signal),
      agents.load(session, signal),
    ]);
    return fileFactsOf({ settings: loaded.warnings, mcp: mcp.warnings, pendingServers: mcp.pendingApproval, skills: skillSet.warnings, agents: agentSet.warnings });
  };
