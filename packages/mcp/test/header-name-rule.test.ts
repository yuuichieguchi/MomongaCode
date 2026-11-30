import { nodeFileSystem, REDACTED_MARKER } from '@momonga/foundation';
import { describe, expect, it } from 'vitest';
import { createManagedConnection, createMcpToolSource } from '@momonga/mcp';
import type { McpServerConfig } from '@momonga/config';
import { createFakeClock, TEST_STDIO_LAUNCH } from '@momonga/testkit';
import { createToolRegistry } from '@momonga/tools';
import { BASE_ENV, makeDir, makeExecutor } from './mcp-harness.ts';
import { makeRemoteConnection, startHttpFixture } from './remote-harness.ts';
import { HELPER_COMMAND, exited, scriptedHelper } from './headers-helper-fakes.ts';

const UUID = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';
const TOKEN = 'static-fake-token-0123456789';
const BEARER_VALUE = `Bearer ${TOKEN}`;
const HEADERS = { 'X-Stub-Surface-ID': UUID, Authorization: BEARER_VALUE };

const WEAK = /could be guessed/i;
const SHORT = /too short to (be )?hid/i;

const credentialNoticesOf = (headers: Record<string, string>): string[] => {
  const notices: string[] = [];
  const config: McpServerConfig = { type: 'http', url: 'http://127.0.0.1:9/mcp', headers };
  const connection = createManagedConnection({
    launch: TEST_STDIO_LAUNCH,
    files: nodeFileSystem,
    clientVersion: '0.0.0-test',
    name: 'remote',
    config,
    scope: 'user',
    projectDir: makeDir(),
    baseEnv: BASE_ENV,
    clock: createFakeClock(1_000_000),
    onNotice: (message) => notices.push(message),
  });
  void connection.close();
  return notices.filter((notice) => WEAK.test(notice) || SHORT.test(notice));
};

describe('a configured header is a secret by its name, not by the length of its value', () => {
  it('leaves a plain-named header value and its encoded forms unmasked', async () => {
    const fixture = await startHttpFixture({ era: 'modern' });
    const { connection } = makeRemoteConnection({ fixture, headers: HEADERS });
    for (const text of [`surface ${UUID} end`, `json ${JSON.stringify(UUID)} end`, `url ${encodeURIComponent(`${UUID}/x y`)} end`, `b64 ${Buffer.from(UUID).toString('base64')} end`]) {
      expect(connection.redact(text)).toBe(text);
    }
  });

  it('masks a secret-named header value and its parts', async () => {
    const fixture = await startHttpFixture({ era: 'modern' });
    const { connection } = makeRemoteConnection({ fixture, headers: HEADERS });
    expect(connection.redact(`token ${TOKEN} end`)).toBe(`token ${REDACTED_MARKER} end`);
    expect(connection.redact(`sent ${BEARER_VALUE} upstream`)).not.toContain(TOKEN);
  });

  it('returns a tool result with the plain-named value unmasked and the token masked', async () => {
    const fixture = await startHttpFixture({ era: 'modern' });
    const { connection } = makeRemoteConnection({ fixture, headers: HEADERS });
    const registry = createToolRegistry();
    registry.addSource(createMcpToolSource({ server: 'remote', connection }));
    const set = await registry.snapshot();
    const executor = makeExecutor();
    expect((await executor.resultOf(set, 'mcp__remote__echo', { text: `surface ${UUID} end` })).output).toBe(`surface ${UUID} end`);
    expect((await executor.resultOf(set, 'mcp__remote__echo', { text: `token ${TOKEN} end` })).output).toBe(`token ${REDACTED_MARKER} end`);
  });
});

describe('credential notices of configured headers follow the name rule', () => {
  it('gives no notice for a plain-named header whose value is a common password', () => {
    expect(credentialNoticesOf({ 'X-Workspace': 'password' })).toEqual([]);
    expect(credentialNoticesOf({ 'X-Workspace': '12345678' })).toEqual([]);
  });

  it('still gives the guessable notice for a secret-named header with an 8-character common value', () => {
    const notices = credentialNoticesOf({ 'X-Api-Key': '12345678' });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(WEAK);
  });
});

describe('headers printed by a headersHelper follow the same name rule', () => {
  it('leaves the plain-named helper value unmasked and masks the helper token', async () => {
    const fixture = await startHttpFixture({ era: 'legacy' });
    const helper = scriptedHelper(exited(0, JSON.stringify(HEADERS)));
    const { connection } = makeRemoteConnection({
      fixture,
      connection: { config: { type: 'http', url: fixture.url, headersHelper: HELPER_COMMAND }, headersHelper: helper.port } as never,
    });
    await connection.connect();
    expect(helper.requests).toHaveLength(1);
    expect(connection.redact(`surface ${UUID} end`)).toBe(`surface ${UUID} end`);
    expect(connection.redact(`token ${TOKEN} end`)).toBe(`token ${REDACTED_MARKER} end`);
  });
});
