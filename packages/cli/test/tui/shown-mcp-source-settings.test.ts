import { describe, expect, it } from 'vitest';
import type { McpServerView } from '@momonga/protocol';
import { MCP_TITLE } from '../../src/tui/commands/mcp.ts';
import { integrationMcpFile } from '../shown-fixtures.ts';
import { contextOf, runSlash } from './slash-context.ts';
import { freshPlace } from './settings-harness.tsx';

const fromSettings = (userFile: string): McpServerView => ({ name: 'files', scope: 'user', transport: 'stdio', auth: 'not_required', source: userFile } as unknown as McpServerView);

const fromFile = (home: string): McpServerView => ({ name: 'host', scope: 'user', transport: 'http', url: 'https://host.example/mcp', auth: 'headers_helper', source: integrationMcpFile(home, 'host') } as unknown as McpServerView);

describe('/mcp on a server of settings.json that carries its source keeps main\'s Enter (design 2.4, 10.2)', () => {
  it('asks before removing it, unlike a server of an mcp file', async () => {
    const place = freshPlace();
    const { context, recorded } = contextOf({}, { settingsPlace: { home: place.home, projectDir: place.project }, mcpServers: [fromSettings(place.userFile), fromFile(place.home)] }, { choices: [{ index: 0, alt: false }, undefined, undefined] });
    await runSlash('mcp', '', context);
    expect(recorded.picks.map((pick) => pick.title)).toEqual([MCP_TITLE, 'Remove files?', MCP_TITLE]);
    expect(recorded.infos).toEqual([]);
  });
});
