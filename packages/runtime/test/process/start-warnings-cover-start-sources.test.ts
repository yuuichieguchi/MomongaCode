import { PLAN_PROFILES } from '@momonga/config';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadUserSettings } from '@momonga/config';
import { createAgentsPort, createChildRuns, createSkillsPort } from '@momonga/runtime';
import { createNodeSkillFileSystem, createSkillLoader } from '@momonga/skills';
import { REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { clientValuesOf } from '../../src/process/client-values.ts';
import { loadSessionMcpServers } from '../../src/process/mcp-admin.ts';
import { createSessionFileFacts } from '../../src/process/session-file-facts.ts';
import { createSession, makeRuntimeFixture, signalNever, writeJson, writeProjectSettings, writeUserSettings } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const writeText = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
};

describe('the start route file facts hold every text the start sources of the terminal UI gave (warnings once, design 3.1, pinned before the change)', () => {
  it('a user settings, hooks, project settings, MCP file, skill and agent warning: nothing the settings, skill, agent and MCP sources gave is dropped', async () => {
    const f = await makeRuntimeFixture();
    const { home, project } = f.temp;
    writeUserSettings(home, { colourScheme: 'dark' });
    writeText(path.join(home, '.momonga', 'hooks', 'bad.json'), '{');
    writeProjectSettings(project, { unknownProjectKey: true });
    writeJson(path.join(home, '.momonga', 'mcp', 'bad.json'), { mcpServers: { host: { type: 'http', url: 'https://host.example/mcp', unknownKey: true } } });
    writeText(path.join(home, '.agents', 'skills', 'nameless', 'SKILL.md'), '---\nname: nameless\n---\nBody.\n');
    writeText(path.join(home, '.momonga', 'agents', 'broken.md'), '---\nname: broken\n---\nYou are broken.\n');
    const session = createSession(f.store, project);
    const skills = createSkillsPort({ loader: createSkillLoader({ home, fileSystem: createNodeSkillFileSystem() }), settings: f.composition.settings });
    const agents = createAgentsPort({ home, fileSystem: createNodeSkillFileSystem(), settings: f.composition.settings, runs: createChildRuns({ store: f.store, listing: async () => ({ models: [], views: { models: [] } as never }) }) });

    const settingsSource = (await loadUserSettings({ planProfiles: PLAN_PROFILES, env: {}, home, signal: signalNever() })).warnings;
    const skillSource = (await skills.load(session, signalNever())).warnings;
    const agentSource = (await agents.load(session, signalNever())).warnings;
    const mcpSource = (await loadSessionMcpServers({ home, settings: f.composition }, session, await f.composition.envFor(session, signalNever()), await f.composition.admitUserSnapshot(signalNever()), 'admit', signalNever(), {})).warnings;
    const facts = (await createSessionFileFacts({ home, settings: f.composition, skills, agents, valuesOf: clientValuesOf(f.store.clients) })(session, signalNever(), undefined)).map((fact) => fact.message);

    expect(settingsSource.some((warning) => warning.includes('colourScheme'))).toBe(true);
    expect(settingsSource.some((warning) => warning.startsWith(`Ignored ${path.join(home, '.momonga', 'hooks', 'bad.json')}: `))).toBe(true);
    expect(mcpSource.filter((warning) => warning.startsWith(`Ignored ${path.join(home, '.momonga', 'mcp', 'bad.json')}: `))).toHaveLength(1);
    expect(skillSource.some((warning) => warning.includes('nameless') && warning.includes('the description is missing or empty'))).toBe(true);
    expect(agentSource.some((warning) => warning.includes('broken.md') && warning.includes('the description is missing or empty'))).toBe(true);
    const dropped = [...settingsSource, ...skillSource, ...agentSource, ...mcpSource].filter((text) => !facts.includes(text));
    expect(dropped).toEqual([]);
    expect(new Set(facts).size).toBe(facts.length);
  });
});
