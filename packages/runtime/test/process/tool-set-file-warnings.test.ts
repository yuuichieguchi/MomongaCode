import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MCP_MODERN_SERVER_PATH, NEVER_CANCELLED, REAL_PROCESS_TEST_TIMEOUT_MS } from '@momonga/testkit';
import { createRun, createSession, makeRuntimeFixture, signalNever, writeJson, writeUserSettings } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const fixtureServer = { command: process.execPath, args: [MCP_MODERN_SERVER_PATH] };

const toolEnv = (): Readonly<Record<string, string>> => Object.freeze({ PATH: '/usr/bin:/bin' });

const PENDING = 'MCP server waiting needs approval before it can run';

describe('the tool set keeps file facts apart from run facts (design 3.1)', () => {
  it('gives settings warnings, MCP file warnings and pending project servers as fileWarnings, and a failed server only as a run notice', async () => {
    const f = await makeRuntimeFixture();
    await f.store.trust.setAsked(f.temp.project, 'trusted', NEVER_CANCELLED);
    writeJson(path.join(f.temp.project, '.mcp.json'), { mcpServers: { waiting: fixtureServer } });
    writeUserSettings(f.temp.home, {
      momongaTestUnknown: 1,
      mcpServers: { broken: { command: 'x', args: ['${MOMONGA_TEST_UNSET_VARIABLE}'] }, fx: fixtureServer },
    });

    const set = (await f.toolRuntime.port.toolSet(await createRun(f.store, createSession(f.store, f.temp.project).id), { signal: signalNever(), env: toolEnv() })) as Awaited<
      ReturnType<typeof f.toolRuntime.port.toolSet>
    > & { fileWarnings?: readonly string[] };

    const fileWarnings = set.fileWarnings ?? [];
    expect(fileWarnings[0]?.endsWith(`${path.join('.momonga', 'settings.json')}: unknown setting "momongaTestUnknown" ignored`)).toBe(true);
    expect(fileWarnings.indexOf(PENDING)).toBe(fileWarnings.length - 1);
    expect(new Set(fileWarnings).size).toBe(fileWarnings.length);
    expect(fileWarnings.some((message) => message.startsWith('MCP server broken was skipped: '))).toBe(false);
    expect(set.notices.filter((message) => message.startsWith('MCP server broken was skipped: '))).toHaveLength(1);
    expect(set.notices).not.toContain(PENDING);
    expect(fileWarnings.some((message) => message.startsWith('an MCP credential is a reference'))).toBe(true);
    expect(set.notices.some((message) => message.startsWith('an MCP credential is a reference'))).toBe(false);
    expect(set.notices.some((message) => message.includes('momongaTestUnknown'))).toBe(false);
  });
});
