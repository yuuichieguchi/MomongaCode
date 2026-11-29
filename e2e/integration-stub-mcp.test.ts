import { describe, expect, it } from 'vitest';
import { LOAD_TOOLS_TOOL_NAME } from '@momonga/protocol';
import { runCli } from './support/cli.ts';
import { createE2eHome } from './support/home.ts';
import { STUB_DECLARED_NAME, STUB_HELPER_EXIT_CODE, STUB_NAME, installStub, startStubMcp } from './support/integration-stub.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, writeSettingsFile } from './support/stack.ts';
import { chatCompletions, messagesOf, textReply, toolCallReply } from './support/upstream.ts';
import { E2E_TEST_TIMEOUT_MS } from './support/wait.ts';

const SURFACE = 'surface-mcp';
const STUB_TOOL = `mcp__${STUB_NAME}__echo`;

const toolNamesOf = (body: unknown): string[] => ((body as { tools?: { function?: { name?: string } }[] }).tools ?? []).map((tool) => tool.function?.name ?? '');

describe('integration stub: the MCP server of an mcp file', () => {
  it('the tool is deferred and callable through LoadTools in the first run, with the header from headersHelper and the server instructions in the system context', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const mcp = await startStubMcp(SURFACE);
    installStub(home, { form: 'async', mcpUrl: mcp.url });
    const fake = await startUpstream(home, {
      home,
      script: [toolCallReply(LOAD_TOOLS_TOOL_NAME, { names: [STUB_TOOL] }, 'call_load'), toolCallReply(STUB_TOOL, { text: 'hi from the surface' }, 'call_echo'), textReply('done')],
    });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));

    const result = await runCli(home, ['-p', 'Use the stub tool', '--dangerously-skip-permissions'], { env: { [STUB_DECLARED_NAME]: SURFACE } });

    const requests = chatCompletions(fake);
    expect(mcp.surfaces.filter((surface) => surface === SURFACE).length).toBeGreaterThan(0);
    expect(mcp.refused()).toBe(0);
    const firstTools = toolNamesOf(requests[0]?.body);
    expect(firstTools).toContain(LOAD_TOOLS_TOOL_NAME);
    expect(firstTools).not.toContain(STUB_TOOL);
    const system = messagesOf(requests[0]).find((message) => message.role === 'system');
    expect(String(system?.content)).toContain(
      `# MCP Server Instructions\n\nThe following MCP servers have provided instructions for how to use their tools and resources:\n\n## ${STUB_NAME}\nModern HTTP fixture`,
    );
    const toolMessages = messagesOf(requests.at(-1)).filter((message) => message.role === 'tool');
    expect(toolMessages.some((message) => JSON.stringify(message.content).includes('hi from the surface'))).toBe(true);
    expect(result.code).toBe(0);
  });

  it('momonga mcp list shows the source file and headers_helper inside a client that has the declared value, and unreachable with the helper failure outside one and inside a client marked MOMONGACODE=1', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const mcp = await startStubMcp(SURFACE);
    const stub = installStub(home, { form: 'async', mcpUrl: mcp.url });
    await startUpstream(home, { home, script: [] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));

    const inside = await runCli(home, ['mcp', 'list'], { env: { [STUB_DECLARED_NAME]: SURFACE } });
    expect(inside.stdout).toContain(stub.mcpFile ?? '');
    expect(inside.stdout).toMatch(new RegExp(`^${STUB_NAME}\\s.*\\sheaders_helper(\\s|$)`, 'm'));
    expect(inside.code).toBe(0);

    const outside = await runCli(home, ['mcp', 'list']);
    expect(outside.stdout).toMatch(new RegExp(`^${STUB_NAME}\\s.*\\sunreachable(\\s|$)`, 'm'));
    expect(`${outside.stdout}${outside.stderr}`).toContain(`headersHelper of MCP server "${STUB_NAME}" exited with code ${STUB_HELPER_EXIT_CODE}.`);

    const marked = await runCli(home, ['mcp', 'list'], { env: { [STUB_DECLARED_NAME]: SURFACE, MOMONGACODE: '1' } });
    expect(marked.stdout).toMatch(new RegExp(`^${STUB_NAME}\\s.*\\sunreachable(\\s|$)`, 'm'));
    expect(`${marked.stdout}${marked.stderr}`).toContain(`headersHelper of MCP server "${STUB_NAME}" exited with code ${STUB_HELPER_EXIT_CODE}.`);
  });
});
