import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REAL_PROCESS_TEST_TIMEOUT_MS, driveFakeTime } from '@momonga/testkit';
import { SERVER, clientFixture, runOf, sessionOf, toolSetOf as listedSetOf } from './mcp-client-fixtures.ts';
import type { ClientFixture } from './mcp-client-fixtures.ts';
import type { Session } from '@momonga/store';
import type { TempHome } from './helpers.ts';

vi.setConfig({ testTimeout: REAL_PROCESS_TEST_TIMEOUT_MS });

const FAILING_START = "require('node:fs').appendFileSync(process.argv[1], 'x'); process.exit(3);";

const attemptsFile = (temp: TempHome): string => path.join(temp.root, 'attempts');

const failingServer = (temp: TempHome) => ({ mcpServers: { [SERVER]: { command: process.execPath, args: ['-e', FAILING_START, attemptsFile(temp)] } } });

const listFailures = (notices: readonly string[]): string[] => notices.filter((notice) => notice.includes('failed to list tools'));

const CONNECT_BOUND_MS = 120_000;

const toolSetOf = async (f: ClientFixture, session: Session, runId: string) => {
  let done = false;
  const listing = listedSetOf(f, session, runId).finally(() => {
    done = true;
  });
  await driveFakeTime(f.timers, { done: () => done, horizonAt: f.timers.now() + CONNECT_BOUND_MS, description: 'the tool set of the run' });
  return listing;
};

const attemptsOf = (temp: TempHome): number => (fs.existsSync(attemptsFile(temp)) ? fs.readFileSync(attemptsFile(temp), 'utf8').length : 0);

describe('the list-failure warning of an unreachable server in another session (10.5)', () => {
  it('warns again in another session', async () => {
    const f = await clientFixture({ user: failingServer });
    const one = sessionOf(f.store, f.temp.project);
    const two = sessionOf(f.store, f.temp.project);

    await toolSetOf(f, one, await runOf(f.store, one.id));
    await toolSetOf(f, one, await runOf(f.store, one.id));
    const other = await toolSetOf(f, two, await runOf(f.store, two.id));

    expect(listFailures(other.notices)).toHaveLength(1);
  });
});

describe('a later claim of a run makes no extra attempt while the breaker is open (10.5)', () => {
  it('leaves the attempts at three when a run that already started lists its tools again', async () => {
    const f = await clientFixture({ user: failingServer });
    const session = sessionOf(f.store, f.temp.project);
    const runs: string[] = [];
    for (const _run of [1, 2, 3]) {
      const runId = await runOf(f.store, session.id);
      runs.push(runId);
      await toolSetOf(f, session, runId);
    }

    await toolSetOf(f, session, runs[2] ?? '');

    expect(attemptsOf(f.temp)).toBe(3);
  });
});
