import type { MomongaPaths } from '@momonga/foundation';
import { escapeTerminalLine } from '@momonga/protocol';
import type { LspServerStatusView, LspStatusView } from '@momonga/protocol';
import type { CliPorts } from '../ports.ts';
import { folderRuntime } from './mcp.ts';

const column = (values: readonly string[]): number => Math.max(...values.map((value) => value.length));

const serverDetailOf = (server: LspServerStatusView): string =>
  [server.detail, server.workspaceRoot === undefined ? undefined : `root: ${server.workspaceRoot}`]
    .filter((part) => part !== undefined)
    .join('  ');

/** Renders folder LSP configuration and live server status as an aligned table. */
export const formatLspStatus = (view: LspStatusView): string => {
  const header = [
    `LSP: ${view.enabled ? 'enabled' : 'disabled'}`,
    `Diagnostics on edit: ${view.diagnosticsOnEdit ? 'on' : 'off'}`,
    `Folder: ${view.trusted ? 'trusted' : 'untrusted (LSP stays inactive until trusted)'}`,
  ];
  if (view.servers.length === 0) return [...header, 'no language servers configured for this folder'].join('\n');

  const rows = view.servers.map((server) => ({
    id: escapeTerminalLine(server.id),
    state: escapeTerminalLine(server.state),
    source: escapeTerminalLine(server.source),
    command: escapeTerminalLine(server.command),
    extensions: escapeTerminalLine(server.extensions.join(', ')),
    pid: server.pid === undefined ? '-' : String(server.pid),
    detail: escapeTerminalLine(serverDetailOf(server)),
  }));

  const widths = {
    id: column(['ID', ...rows.map((r) => r.id)]),
    state: column(['STATE', ...rows.map((r) => r.state)]),
    source: column(['SOURCE', ...rows.map((r) => r.source)]),
    command: column(['COMMAND', ...rows.map((r) => r.command)]),
    extensions: column(['EXTENSIONS', ...rows.map((r) => r.extensions)]),
    pid: column(['PID', ...rows.map((r) => r.pid)]),
  };

  const line = (row: { id: string; state: string; source: string; command: string; extensions: string; pid: string; detail: string }): string =>
    `${row.id.padEnd(widths.id)}  ${row.state.padEnd(widths.state)}  ${row.source.padEnd(widths.source)}  ${row.command.padEnd(widths.command)}  ${row.extensions.padEnd(widths.extensions)}  ${row.pid.padEnd(widths.pid)}  ${row.detail}`.trimEnd();

  return [
    ...header,
    '',
    line({ id: 'ID', state: 'STATE', source: 'SOURCE', command: 'COMMAND', extensions: 'EXTENSIONS', pid: 'PID', detail: 'DETAIL' }),
    ...rows.map(line),
  ].join('\n');
};

export const lspStatus = async (ports: CliPorts, paths: MomongaPaths, json: boolean): Promise<number> => {
  const { client, folder, close } = await folderRuntime(ports, paths, ports.interrupt);
  try {
    const view = await client.lspStatus(folder);
    ports.stdout.write(`${json ? JSON.stringify(view) : formatLspStatus(view)}\n`);
    return 0;
  } finally {
    await close();
  }
};

export const lspRestart = async (ports: CliPorts, paths: MomongaPaths, server: string | undefined, json: boolean): Promise<number> => {
  const { client, folder, close } = await folderRuntime(ports, paths, ports.interrupt);
  try {
    const restarted = await client.lspRestart(folder, server);
    if (json) {
      ports.stdout.write(`${JSON.stringify({ restarted })}\n`);
    } else if (restarted.length === 0) {
      ports.stdout.write(server === undefined ? 'no running language servers to restart\n' : `language server ${escapeTerminalLine(server)} was not running\n`);
    } else {
      ports.stdout.write(`restarted (next LSP call will start fresh): ${restarted.map(escapeTerminalLine).join(', ')}\n`);
    }
    return 0;
  } finally {
    await close();
  }
};

export const lspStop = async (ports: CliPorts, paths: MomongaPaths, server: string | undefined, json: boolean): Promise<number> => {
  const { client, folder, close } = await folderRuntime(ports, paths, ports.interrupt);
  try {
    const stopped = await client.lspStop(folder, server);
    if (json) {
      ports.stdout.write(`${JSON.stringify({ stopped })}\n`);
    } else if (stopped.length === 0) {
      ports.stdout.write(server === undefined ? 'no running language servers to stop\n' : `language server ${escapeTerminalLine(server)} is not running\n`);
    } else {
      ports.stdout.write(`stopped language servers: ${stopped.map(escapeTerminalLine).join(', ')}\n`);
    }
    return 0;
  } finally {
    await close();
  }
};
