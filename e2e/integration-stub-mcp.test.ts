import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execFileSync } from '@momonga/testkit/child-process';
import { LOAD_TOOLS_TOOL_NAME } from '@momonga/protocol';
import { REDACTED_MARKER } from '@momonga/foundation';
import { runCli } from './support/cli.ts';
import { readDb } from './support/db.ts';
import { createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import { STUB_DECLARED_NAME, STUB_HELPER_EXIT_CODE, STUB_NAME, installStub, startStubMcp } from './support/integration-stub.ts';
import type { StubMcpWrite } from './support/integration-stub.ts';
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

const WRITE_TEXT = 'write the notes';

const gitIn = (home: E2eHome, ...args: string[]): string =>
  execFileSync('git', args, {
    cwd: home.project,
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: home.home, LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }).trim();

const trustedRepository = async (home: E2eHome): Promise<void> => {
  gitIn(home, 'init', '-q', '--initial-branch=main');
  gitIn(home, 'config', 'user.name', 'Momonga E2E');
  gitIn(home, 'config', 'user.email', 'e2e@example.invalid');
  fs.writeFileSync(path.join(home.project, 'a.txt'), 'a\n');
  gitIn(home, 'add', 'a.txt');
  gitIn(home, 'commit', '-q', '-m', 'base');
  const decided = await runCli(home, ['trust', home.project, '--set', 'trusted']);
  expect(decided.code).toBe(0);
};

const noCheckNotices = (home: E2eHome): unknown[] =>
  readDb<{ payload_json: string }>(home.paths.databases.runtime, "SELECT payload_json FROM events WHERE type = 'notice' ORDER BY id")
    .map((row) => JSON.parse(row.payload_json) as { code?: string })
    .filter((notice) => notice.code === 'no_check_declared');

type StoredEvent = { type: string; callId?: string; name?: string; observedTrees?: { from: string; to: string }; files?: { path: string; access: string }[] };

const echoEvents = (home: E2eHome): StoredEvent[] => {
  const events = readDb<{ payload_json: string }>(home.paths.databases.runtime, 'SELECT payload_json FROM events WHERE run_id IS NOT NULL ORDER BY id').map((row) => JSON.parse(row.payload_json) as StoredEvent);
  const call = events.findIndex((event) => event.type === 'tool.call' && event.name === STUB_TOOL);
  const callId = events[call]?.callId;
  expect(typeof callId).toBe('string');
  expect(events[call + 1]).toMatchObject({ type: 'tool.unclassified', callId });
  return events.filter((event) => event.callId === callId);
};

const echoCompleted = (home: E2eHome): StoredEvent | undefined => echoEvents(home).find((event) => event.type === 'tool.completed');

const oneStubCall = async (home: E2eHome, text: string, write?: StubMcpWrite) => {
  const mcp = await startStubMcp(SURFACE, write);
  installStub(home, { form: 'async', mcpUrl: mcp.url, hooks: false });
  await startUpstream(home, {
    home,
    script: [toolCallReply(LOAD_TOOLS_TOOL_NAME, { names: [STUB_TOOL] }, 'call_load'), toolCallReply(STUB_TOOL, { text }, 'call_echo'), textReply('done')],
  });
  writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));
  return runCli(home, ['-p', 'Use the stub tool', '--dangerously-skip-permissions'], { env: { [STUB_DECLARED_NAME]: SURFACE } });
};

describe('integration stub: an MCP call counts as a change only when one was observed', () => {
  it('outside a git repository, a call of the read-only stub tool with no check declared ends with no no_check_declared notice', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const result = await oneStubCall(home, 'just looking');
    expect(result.code).toBe(0);
    expect(noCheckNotices(home)).toEqual([]);
  });

  it('in a trusted git repository, a call of the read-only stub tool with no check declared ends with no no_check_declared notice', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    await trustedRepository(home);
    const result = await oneStubCall(home, 'just looking');
    expect(result.code).toBe(0);
    const completed = echoCompleted(home);
    expect(completed?.observedTrees?.from).toBeTypeOf('string');
    expect(completed?.observedTrees?.to).toBe(completed?.observedTrees?.from);
    expect(completed?.files ?? []).toEqual([]);
    expect(noCheckNotices(home)).toEqual([]);
  });

  it('in a trusted git repository, a stub tool call that writes a file in the project ends with the no_check_declared notice', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    await trustedRepository(home);
    const notes = path.join(home.project, 'notes.txt');
    const result = await oneStubCall(home, WRITE_TEXT, { file: notes, content: 'notes\n', whenText: WRITE_TEXT });
    expect(result.code).toBe(0);
    expect(fs.readFileSync(notes, 'utf8')).toBe('notes\n');
    const completed = echoCompleted(home);
    expect(completed?.observedTrees?.to).not.toBe(completed?.observedTrees?.from);
    expect((completed?.files ?? []).map((file) => [file.path, file.access])).toEqual([[fs.realpathSync(notes), 'write']]);
    expect(noCheckNotices(home)).toHaveLength(1);
  });
});

const SURFACE_ID = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';
const HELPER_TOKEN = 'stub-helper-token-0123456789';

describe('integration stub: an MCP header is a secret by its name, not by the length of its value', () => {
  it('a surface header value echoed by the tool reaches the model and the stored output unmasked, while the helper token stays masked', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const mcp = await startStubMcp(SURFACE_ID, undefined, HELPER_TOKEN);
    installStub(home, { form: 'async', mcpUrl: mcp.url, hooks: false, helperToken: HELPER_TOKEN });
    const fake = await startUpstream(home, {
      home,
      script: [
        toolCallReply(LOAD_TOOLS_TOOL_NAME, { names: [STUB_TOOL] }, 'call_load'),
        toolCallReply(STUB_TOOL, { text: `surface ${SURFACE_ID} end` }, 'call_surface'),
        toolCallReply(STUB_TOOL, { text: `token ${HELPER_TOKEN} end` }, 'call_token'),
        textReply('done'),
      ],
    });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));

    const result = await runCli(home, ['-p', 'Use the stub tool', '--dangerously-skip-permissions'], { env: { [STUB_DECLARED_NAME]: SURFACE_ID } });

    expect(result.code).toBe(0);
    expect(mcp.refused()).toBe(0);
    const toolTexts = messagesOf(chatCompletions(fake).at(-1))
      .filter((message) => message.role === 'tool')
      .map((message) => JSON.stringify(message.content));
    expect(toolTexts.some((text) => text.includes(`surface ${SURFACE_ID} end`))).toBe(true);
    expect(toolTexts.some((text) => text.includes(`token ${REDACTED_MARKER} end`))).toBe(true);
    expect(toolTexts.join('\n')).not.toContain(HELPER_TOKEN);
    const storedEvents = readDb<{ payload_json: string }>(home.paths.databases.runtime, 'SELECT payload_json FROM events WHERE run_id IS NOT NULL ORDER BY id').map(
      (row) => JSON.parse(row.payload_json) as StoredEvent & { output?: unknown },
    );
    const echoCallIds = new Set(storedEvents.filter((event) => event.type === 'tool.call' && event.name === STUB_TOOL).map((event) => event.callId));
    const outputs = storedEvents.filter((event) => event.type === 'tool.completed' && echoCallIds.has(event.callId)).map((event) => String(event.output));
    expect(outputs).toEqual([`surface ${SURFACE_ID} end`, `token ${REDACTED_MARKER} end`]);
  });
});
