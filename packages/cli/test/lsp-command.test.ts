import { describe, expect, it } from 'vitest';
import { formatLspStatus } from '../src/commands/lsp.ts';
import { SHELL_SLASH_COMMANDS } from '../src/tui/commands/shell-commands.ts';

describe('/lsp slash command and formatting', () => {
  it('registers /lsp with status, restart, and stop subcommands', () => {
    const cmd = SHELL_SLASH_COMMANDS.find((entry) => entry.name === 'lsp');
    expect(cmd).toBeDefined();
    expect(cmd?.standalone).toBe(true);
    expect(cmd?.subcommands?.map((s) => s.name)).toEqual(['status', 'restart', 'stop']);
  });

  it('formats aligned status output with PID, extensions, and trust header', () => {
    const text = formatLspStatus({
      enabled: true,
      diagnosticsOnEdit: true,
      trusted: true,
      servers: [
        {
          id: 'typescript',
          state: 'running',
          source: 'builtin',
          command: 'typescript-language-server',
          extensions: ['.ts', '.tsx'],
          pid: 12345,
          workspaceRoot: '/work/repo',
        },
        {
          id: 'go',
          state: 'missing',
          source: 'builtin',
          command: 'gopls',
          extensions: ['.go'],
        },
      ],
    });
    expect(text).toContain('LSP: enabled');
    expect(text).toContain('Diagnostics on edit: on');
    expect(text).toContain('Folder: trusted');
    expect(text).toContain('12345');
    expect(text).toContain('root: /work/repo');
    expect(text).toContain('gopls');
  });
});
