import { describe, expect, it } from 'vitest';
import type { McpServerView } from '@momonga/protocol';
import { formatMcpServers } from '../../src/commands/mcp.ts';
import { mcpServerLine } from '../../src/tui/commands/mcp.ts';
import { contextOf, runSlash } from './slash-context.ts';
import { freshPlace } from './settings-harness.tsx';

const FAILURE = 'headersHelper of MCP server "host" exited with code 3.';
const unreachable: McpServerView = { name: 'host', scope: 'user', transport: 'http', url: 'https://host.example/mcp', auth: 'unreachable', detail: FAILURE };

describe('/mcp and momonga mcp, unchanged (design 10.1, 10.2, plan D10)', () => {
  it('/mcp shows unreachable with the failure text of the helper', () => {
    expect(mcpServerLine(unreachable)).toBe(`host  user  http  unreachable  https://host.example/mcp  ${FAILURE}`);
  });

  it('momonga mcp list shows unreachable with the failure text of the helper', () => {
    expect(formatMcpServers([unreachable]).split('\n')[1]).toBe(`host  user   http       unreachable  https://host.example/mcp  ${FAILURE}`);
  });

  it('/mcp on a row of the user settings asks before removing it', async () => {
    const place = freshPlace();
    const server: McpServerView = { name: 'files', scope: 'user', transport: 'stdio', auth: 'not_required' };
    const { context, recorded } = contextOf({}, { settingsPlace: { home: place.home, projectDir: place.project }, mcpServers: [server] }, { choices: [{ index: 0, alt: false }, undefined, undefined] });
    await runSlash('mcp', '', context);
    expect(recorded.picks.map((pick) => pick.title)).toContain('Remove files?');
  });
});
