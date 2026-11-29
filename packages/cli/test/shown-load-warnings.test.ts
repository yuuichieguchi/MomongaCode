import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadMcpServers } from '@momonga/config';
import type { RuntimeClient } from '../src/client/runtime-client.ts';
import type { SessionView } from '../src/client/views.ts';
import { mcpWarningSource, settingsWarningSource } from '../src/tui/notices.ts';
import type { NoticeContext } from '../src/tui/notices.ts';
import { integrationHooksFile, integrationMcpFile } from './shown-fixtures.ts';
import { freshPlace, writeSettings } from './tui/settings-harness.tsx';

const startUpWarnings = (home: string): Promise<readonly string[]> => settingsWarningSource({ env: {}, home, interrupt: new AbortController().signal })({} as NoticeContext);

const writeText = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
};

describe('the TUI start-up warning shows the load warnings of integration files, with absolute paths (design 2.4, plan C4)', () => {
  it('a hooks file that is not JSON: Ignored <absolute path>: <reason>', async () => {
    const place = freshPlace();
    const file = integrationHooksFile(place.home, 'bad');
    writeText(file, '{');
    const warnings = await startUpWarnings(place.home);
    expect(warnings.filter((warning) => warning.startsWith(`Ignored ${file}: `))).toHaveLength(1);
  });

  it('an mcp file that fails the schema gives no line in the start-up settings warnings and one line in the MCP warnings', async () => {
    const place = freshPlace();
    const file = integrationMcpFile(place.home, 'bad');
    writeSettings(file, { mcpServers: { host: { type: 'http', url: 'https://host.example/mcp', unknownKey: true } } });
    const settingsLines = await startUpWarnings(place.home);
    expect(settingsLines.filter((warning) => warning.includes(file))).toEqual([]);
    const servers = await loadMcpServers({ signal: new AbortController().signal, home: place.home, projectDir: place.project, trust: { isTrusted: () => false }, env: {}, referenceEnv: {} });
    const runtime = { mcpWarnings: async () => servers.warnings } as unknown as RuntimeClient;
    const mcpLines = await mcpWarningSource({ runtime, session: { id: 'session-1' } as SessionView });
    expect(mcpLines.filter((warning) => warning.startsWith(`Ignored ${file}: `))).toHaveLength(1);
    expect(mcpLines.filter((warning) => warning.includes(file))).toHaveLength(1);
  });

  it('an item with async and asyncRewake in a hooks file is skipped with its warning', async () => {
    const place = freshPlace();
    const file = integrationHooksFile(place.home, 'both');
    writeSettings(file, { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'both.sh', async: true, asyncRewake: true }] }] } });
    const warnings = await startUpWarnings(place.home);
    expect(warnings).toContain(`Hook "both.sh" in ${file} was skipped: "async" and "asyncRewake" cannot be used together.`);
  });
});
