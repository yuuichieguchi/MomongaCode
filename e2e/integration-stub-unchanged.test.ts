import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from './support/cli.ts';
import { createE2eHome } from './support/home.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, writeSettingsFile } from './support/stack.ts';
import { chatCompletions, textReply, toolCallReply } from './support/upstream.ts';
import { E2E_TEST_TIMEOUT_MS } from './support/wait.ts';

describe('integration stub: nothing installed', () => {
  it('with neither a hooks file nor an mcp file, a plain -p run with a tool call reads, answers and exits as before', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    fs.writeFileSync(path.join(home.project, 'notes.txt'), 'plain notes\n');
    const fake = await startUpstream(home, { home, script: [toolCallReply('Read', { file_path: path.join(home.project, 'notes.txt') }), textReply('the notes are plain')] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));

    const result = await runCli(home, ['-p', 'Read the notes', '--dangerously-skip-permissions']);

    expect(result.code).toBe(0);
    expect(result.stdout).toBe('the notes are plain\n');
    expect(result.stderr).not.toContain('Ignored');
    const requests = chatCompletions(fake);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[0]?.body)).not.toContain('MCP Server Instructions');
  });
});
