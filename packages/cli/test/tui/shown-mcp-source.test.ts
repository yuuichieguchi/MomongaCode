import { describe, expect, it } from 'vitest';
import type { McpServerView } from '@momonga/protocol';
import { MCP_TITLE } from '../../src/tui/commands/mcp.ts';
import { formatMcpServers } from '../../src/commands/mcp.ts';
import { integrationMcpFile, readOnlyServerText } from '../shown-fixtures.ts';
import { contextOf, runSlash } from './slash-context.ts';
import { freshPlace } from './settings-harness.tsx';

const fromFile = (home: string): McpServerView => ({ name: 'host', scope: 'user', transport: 'http', url: 'https://host.example/mcp', auth: 'headers_helper', source: integrationMcpFile(home, 'host') } as unknown as McpServerView);

describe('/mcp and momonga mcp show a server of ~/.momonga/mcp files with its source, read only (design 2.4, 10.2, plan D10, D11)', () => {
  it('/mcp names the absolute path of the file and the auth value headers_helper on the row', async () => {
    const place = freshPlace();
    const server = fromFile(place.home);
    const { context, recorded } = contextOf({}, { settingsPlace: { home: place.home, projectDir: place.project }, mcpServers: [server] }, { choices: [undefined] });
    await runSlash('mcp', '', context);
    const list = recorded.picks.find((pick) => pick.title === MCP_TITLE);
    const row = list?.rows[0]?.label ?? '';
    expect(row).toContain('headers_helper');
    expect(row).toContain(integrationMcpFile(place.home, 'host'));
  });

  it('/mcp on that row shows the read-only text, asks nothing and writes nothing', async () => {
    const place = freshPlace();
    const server = fromFile(place.home);
    const { context, recorded, backend } = contextOf({}, { settingsPlace: { home: place.home, projectDir: place.project }, mcpServers: [server] }, { choices: [{ index: 0, alt: false }, undefined] });
    await runSlash('mcp', '', context);
    expect(recorded.infos).toEqual([readOnlyServerText('host', integrationMcpFile(place.home, 'host'))]);
    expect(recorded.picks.map((pick) => pick.title)).toEqual([MCP_TITLE, MCP_TITLE]);
    expect(backend.calls.filter((call) => call.startsWith('write') || call.startsWith('edit'))).toEqual([]);
  });

  it('momonga mcp list names the source file of that server', () => {
    const file = integrationMcpFile('/home/u', 'host');
    expect(formatMcpServers([fromFile('/home/u')])).toContain(file);
  });
});
