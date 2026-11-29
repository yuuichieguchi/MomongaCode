import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SANDBOX_NETWORK, EMPTY_FILE_RULES, EMPTY_PROTECTED_SET } from '@momonga/foundation';
import type { HookExecution } from '@momonga/protocol';
import { createUnsandboxed } from '@momonga/sandbox';
import { createMarkerOwners, createToolHooks, hostBashShell, nodeShellHost, unsettledKeys } from '@momonga/tools';
import type { HookRunContext } from '@momonga/tools';
import { createTempDir, pollUntil, REAL_PROCESS_TEST_TIMEOUT_MS, TEST_CHILD_UNPROTECTED, testProcessInspector, UNCONFIGURED_NETWORK } from '@momonga/testkit';

const HOST_BASH = await hostBashShell(nodeShellHost(), process.env);

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('T16 (c) a hook run in flight owns its marker', () => {
  it('while the hook runs its marker is not in the unsettled set, and the hook finishes untouched', async () => {
    const dir = createTempDir();
    dirs.push(dir);
    const markerDir = path.join(dir, 'markers');
    fs.mkdirSync(markerDir);
    const ready = path.join(dir, 'ready');
    const go = path.join(dir, 'go');
    const owners = createMarkerOwners();
    const executions: HookExecution[] = [];
    const context = {
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `touch ${ready}; while [ ! -e ${go} ]; do sleep 0.02; done` }] }] },
      sandbox: createUnsandboxed({ protection: TEST_CHILD_UNPROTECTED, platform: process.platform, killGraceMs: 200 }),
      sandboxPolicy: { writableRoots: [dir], writeDenied: [], writeDeniedLiterals: [], readDenied: [], network: 'deny', fileRules: EMPTY_FILE_RULES, protectedSet: EMPTY_PROTECTED_SET },
      env: { PATH: '/usr/bin:/bin' },
      shell: HOST_BASH,
      shellHost: nodeShellHost(),
      cwd: dir,
      projectDir: dir,
      markerDir,
      runId: 'run-1',
      session: { id: 's1', permissionMode: 'manual' },
      clock: { now: () => Date.now() },
      signal: new AbortController().signal,
      deadlineAt: Date.now() + 60_000,
      sandboxNetwork: DEFAULT_SANDBOX_NETWORK,
      outboundNetwork: UNCONFIGURED_NETWORK,
      eventFacts: () => ({ stdin: {}, values: undefined, eventId: '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' }),
      defer: async () => undefined,
      started: () => undefined,
      report: (execution: HookExecution) => void executions.push(execution),
      owners,
      inspector: testProcessInspector(),
    } as unknown as HookRunContext;
    const running = createToolHooks(context).preToolUse({ callId: 'c1', toolName: 'Bash', input: { command: 'ls' } });
    await pollUntil(() => fs.existsSync(ready), { description: 'the hook to start', boundMs: REAL_PROCESS_TEST_TIMEOUT_MS });
    expect(fs.readdirSync(markerDir).filter((name) => name.startsWith('hook-'))).toHaveLength(1);
    expect(await unsettledKeys(markerDir, owners)).toEqual([]);
    fs.writeFileSync(go, '');
    await running;
    expect(executions.map((execution) => execution.outcome)).toEqual(['success']);
  });
});
