import { EXIT_INTERRUPTED } from '@momonga/foundation';
import type { MomongaPaths } from '@momonga/foundation';
import { MCP_REAP_REASONS, escapeTerminalLine } from '@momonga/protocol';
import type { McpAuthorizationView, McpQuotaStatusResponse, McpReapReason, McpServerView } from '@momonga/protocol';
import { browserNotOpenedLine, cancelledLine } from '../plan/texts.ts';
import { AUTHORIZATION_POLL_INTERVAL_MS } from '../constants.ts';
import { headersHelperLoginText, mcpLoginCommand } from '../mcp/messages.ts';
import { pollUntil } from '../poll.ts';
import type { CliPorts } from '../ports.ts';
import type { McpFolder, RuntimeClient } from '../client/runtime-client.ts';
import { daemonReadyBoundMs, ensureCurrentDaemon, restoreDaemon } from '../daemon/ensure-daemon.ts';
import { stderrStopNotice } from '../daemon/stop-notice.ts';
import { ownClientRecord } from '../client/own-record.ts';
import type { ClientRecord } from '../client/client-record.ts';
import { connectRuntime, environmentSnapshot } from '../run/open-session.ts';
import { escapedLines } from '../terminal-writer.ts';

export class McpLoginFailed extends Error {
  readonly server: string;
  readonly code: string;

  constructor(server: string, code: string, message: string) {
    super(message);
    this.name = 'McpLoginFailed';
    this.server = server;
    this.code = code;
  }
}

const column = (values: readonly string[]): number => Math.max(...values.map((value) => value.length));

export const mcpAuthorizationInvitation = (server: string, url: string): string => escapedLines([`Authorize MCP server ${server} in your browser:`, url]);

export const formatMcpServers = (servers: readonly McpServerView[]): string => {
  if (servers.length === 0) return 'no MCP servers are configured for this folder';
  const rows = servers.map((server) => ({
    name: escapeTerminalLine(server.name),
    scope: escapeTerminalLine(server.scope),
    transport: escapeTerminalLine(server.transport),
    auth: escapeTerminalLine(server.auth),
    detail: escapeTerminalLine([server.url, server.source, server.detail, server.auth === 'required' ? `run: ${mcpLoginCommand(server.name)}` : undefined].filter((part) => part !== undefined).join('  ')),
  }));
  const widths = { name: column(['NAME', ...rows.map((row) => row.name)]), scope: column(['SCOPE', ...rows.map((row) => row.scope)]), transport: column(['TRANSPORT', ...rows.map((row) => row.transport)]), auth: column(['AUTH', ...rows.map((row) => row.auth)]) };
  const line = (row: { name: string; scope: string; transport: string; auth: string; detail: string }): string =>
    `${row.name.padEnd(widths.name)}  ${row.scope.padEnd(widths.scope)}  ${row.transport.padEnd(widths.transport)}  ${row.auth.padEnd(widths.auth)}  ${row.detail}`.trimEnd();
  return [line({ name: 'NAME', scope: 'SCOPE', transport: 'TRANSPORT', auth: 'AUTH', detail: 'DETAIL' }), ...rows.map(line)].join('\n');
};

type FolderRuntime = { client: RuntimeClient; folder: McpFolder; close(): Promise<void> };

export const folderRuntime = async (ports: CliPorts, paths: MomongaPaths, signal: AbortSignal): Promise<FolderRuntime> => {
  await ensureCurrentDaemon(ports, paths, { signal });
  const client = connectRuntime(ports, paths);
  const recordLife = new AbortController();
  const closeClient = async (): Promise<void> => {
    recordLife.abort();
    await client.close();
  };
  let record: ClientRecord;
  try {
    record = await ownClientRecord(ports, paths.home, { client, kind: 'command', follows: false, reconnectBoundMs: await daemonReadyBoundMs({ env: ports.env, home: paths.home, planProfiles: ports.planProfiles }, stderrStopNotice(ports)), restoreConnection: restoreDaemon(ports, paths), signal: recordLife.signal });
    await record.open({ source: 'command' });
  } catch (error) {
    await closeClient();
    throw error;
  }
  const close = async (): Promise<void> => {
    await record.detach('other');
    await closeClient();
  };
  try {
    return { client, folder: { cwd: ports.cwd, env: await environmentSnapshot(ports, signal) }, close };
  } catch (error) {
    await close();
    throw error;
  }
};

export const mcpList = async (ports: CliPorts, paths: MomongaPaths, json: boolean): Promise<number> => {
  const { client, folder, close } = await folderRuntime(ports, paths, ports.interrupt);
  try {
    const servers = await client.folderMcpServers(folder);
    ports.stdout.write(`${json ? JSON.stringify(servers) : formatMcpServers(servers)}\n`);
    return 0;
  } finally {
    await close();
  }
};

export type McpLoginOptions = { openBrowser: boolean; interrupt: AbortSignal };

const settled = (view: McpAuthorizationView): McpAuthorizationView => {
  if (view.status === 'failed') {
    throw new McpLoginFailed(view.server, view.failure?.code ?? 'unknown', view.failure?.message ?? `the runtime gave no reason for the failed authorization of MCP server ${view.server}`);
  }
  return view;
};

export const mcpLogin = async (ports: CliPorts, paths: MomongaPaths, server: string, options: McpLoginOptions): Promise<number> => {
  const { client, folder, close } = await folderRuntime(ports, paths, options.interrupt);
  try {
    const started = settled(await client.startFolderMcpAuthorization(folder, server));
    if (started.status === 'completed') {
      const helped = (await client.folderMcpServers(folder)).some((view) => view.name === server && view.auth === 'headers_helper');
      ports.stdout.write(`${escapedLines([helped ? headersHelperLoginText(server) : `MCP server ${server} is authorized`])}\n`);
      return 0;
    }
    if (started.url === undefined) throw new Error(`the runtime started the authorization of MCP server ${server} without an authorization URL`);
    ports.stdout.write(`${mcpAuthorizationInvitation(server, started.url)}\n`);
    let finished: McpAuthorizationView;
    const ended = new AbortController();
    try {
      if (options.openBrowser) {
        ports.openUrl(new URL(started.url), AbortSignal.any([options.interrupt, ended.signal]), (message) =>
          ports.stderr.write(`${escapedLines([browserNotOpenedLine(message)])}\n`),
        );
      }
      finished = await pollUntil(
        ports.clock,
        async () => {
          const view = await client.folderMcpAuthorization(folder.cwd, server);
          return view.status === 'awaiting_user' ? undefined : view;
        },
        {
          boundMs: Math.max(0, started.expiresAt - ports.clock.now()) + AUTHORIZATION_POLL_INTERVAL_MS,
          intervalMs: AUTHORIZATION_POLL_INTERVAL_MS,
          description: `the browser authorization of MCP server ${server}`,
          signal: options.interrupt,
        },
      );
    } catch (error) {
      await client.cancelFolderMcpAuthorization(folder.cwd, server);
      if (options.interrupt.aborted) {
        ports.stderr.write(`${escapedLines([cancelledLine(`authorization of MCP server ${server}`)])}\n`);
        return EXIT_INTERRUPTED;
      }
      throw error;
    } finally {
      ended.abort();
    }
    settled(finished);
    ports.stdout.write(`${escapedLines([`MCP server ${server} is authorized`])}\n`);
    return 0;
  } finally {
    await close();
  }
};

export const formatMcpQuotaStatus = (status: McpQuotaStatusResponse): string => {
  const head = `MCP bounds: maxMemoryMb=${status.maxMemoryMb} MB  idleReapMs=${status.idleReapMs} ms  totalRss=${status.totalRssMb} MB`;
  if (status.servers.length === 0) return `${head}\nno live MCP pool connections`;
  const rows = status.servers.map((srv) => {
    const mem = srv.rssMb === null ? 'n/a' : `${srv.rssMb} MB${srv.overMemoryBound ? ' [OVER]' : ''}`;
    const idle = srv.idleMs === null ? 'n/a' : `${Math.round(srv.idleMs / 1000)}s${srv.idleEligible ? ' [IDLE]' : ''}`;
    return `  ${escapeTerminalLine(srv.name)}  ${srv.transport}  ${srv.connected ? 'connected' : 'idle'}  pid=${srv.pid ?? '-'}  rss=${mem}  idle=${idle}`;
  });
  return [head, ...rows].join('\n');
};

export const mcpQuotaStatus = async (ports: CliPorts, paths: MomongaPaths, json: boolean): Promise<number> => {
  const { client, close } = await folderRuntime(ports, paths, ports.interrupt);
  try {
    const status = await client.mcpQuotaStatus(ports.interrupt);
    ports.stdout.write(`${json ? JSON.stringify(status) : formatMcpQuotaStatus(status)}\n`);
    return 0;
  } finally {
    await close();
  }
};

export const mcpReap = async (
  ports: CliPorts,
  paths: MomongaPaths,
  server: string | undefined,
  reasonRaw: string | undefined,
  json: boolean,
): Promise<number> => {
  const reason: McpReapReason | undefined =
    reasonRaw === undefined ? undefined : MCP_REAP_REASONS.find((candidate) => candidate === reasonRaw);
  if (reasonRaw !== undefined && reason === undefined) {
    throw new Error(`--reason must be one of ${MCP_REAP_REASONS.join(', ')}`);
  }
  const { client, close } = await folderRuntime(ports, paths, ports.interrupt);
  try {
    const reaped = await client.reapMcpServers(
      {
        ...(server === undefined ? {} : { server }),
        ...(reason === undefined ? {} : { reason }),
      },
      ports.interrupt,
    );
    ports.stdout.write(`${json ? JSON.stringify(reaped) : escapeTerminalLine(reaped.summary)}\n`);
    return 0;
  } finally {
    await close();
  }
};
