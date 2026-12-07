import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT_WAITING_FOR_APPROVAL } from '@momonga/foundation';
import type { FakeScriptEntry } from '@momonga/testkit';
import { skipCase, titleOf } from './support/cases.ts';
import { runCli, startCli } from './support/cli.ts';
import type { RunningCli } from './support/cli.ts';
import { readDb } from './support/db.ts';
import { createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import {
  CLIENT_STARTED_AT_SHAPE,
  EVENT_ID_SHAPE,
  STUB_DECLARED_NAME,
  STUB_PERMISSION_STATUS_TAG,
  STUB_SECOND_DECLARED_NAME,
  STUB_WAKE_TAG,
  STUB_HOOK_SETTLED_BOUND_MS,
  eventIdOf,
  installStub,
  permissionAnswer,
  recordsTagged,
  untilStubRecords,
} from './support/integration-stub.ts';
import type { InstallStubOptions, InstalledStub, StubRecord } from './support/integration-stub.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, writeSettingsFile } from './support/stack.ts';
import { chatCompletions, hangReply, messagesOf, textReply, toolCallReply } from './support/upstream.ts';
import { E2E_READY_DEADLINE_MS, E2E_RUN_COMPLETED_BOUND_MS, E2E_TEST_TIMEOUT_MS, until } from './support/wait.ts';

const OUTER_SURFACE = 'surface-outer';
const OUTER_SECOND = 'second-outer';
const RUN_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'] as const;
const surfaceEnv = { [STUB_DECLARED_NAME]: OUTER_SURFACE, [STUB_SECOND_DECLARED_NAME]: OUTER_SECOND };

type Prepared = { home: E2eHome; stub: InstalledStub; fake: Awaited<ReturnType<typeof startUpstream>> };

const prepare = async (stubOptions: InstallStubOptions, script: (home: E2eHome) => FakeScriptEntry[]): Promise<Prepared> => {
  const home = await createE2eHome();
  const stub = installStub(home, stubOptions);
  const fake = await startUpstream(home, { home, script: script(home) });
  writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));
  return { home, stub, fake };
};

const withClient = async <T>(running: RunningCli, body: () => Promise<T>): Promise<T> => {
  try {
    return await body();
  } finally {
    running.kill('SIGKILL');
    await running.result.catch(() => undefined);
  }
};

const sessionStartOf = async (stub: InstalledStub): Promise<StubRecord> => {
  const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionStart'), 'the hooks file of the stub to be read and its SessionStart hook to run at open', E2E_READY_DEADLINE_MS + STUB_HOOK_SETTLED_BOUND_MS);
  return records.find((record) => record.tag === 'SessionStart') as StubRecord;
};

const isStatusRow = (record: StubRecord): boolean => !record.tag.startsWith(STUB_WAKE_TAG);

const valuesOf = (record: StubRecord) => ({ tag: record.tag, declared: record.declared, surface: record.surface, secondDeclared: record.secondDeclared, second: record.second, marker: record.marker });

const carried = (record: StubRecord, surface: string, second: string) => ({ tag: record.tag, declared: true, surface, secondDeclared: true, second, marker: '1' });

const notCarried = (record: StubRecord) => ({ tag: record.tag, declared: false, surface: '', secondDeclared: false, second: '', marker: '1' });

const rootRunIdsOf = (home: E2eHome): string[] => readDb<{ id: string }>(home.paths.databases.runtime, 'SELECT id FROM runs WHERE parent_run_id IS NULL').map((row) => row.id);

describe('integration stub: momonga -p', () => {
  for (const { form, title, skip } of [
    { form: 'async' as const, title: titleOf('integration-stub-print-lifecycle-async'), skip: skipCase('integration-stub-print-lifecycle-async') },
    { form: 'awaited' as const, title: titleOf('integration-stub-print-lifecycle-awaited'), skip: skipCase('integration-stub-print-lifecycle-awaited') },
  ]) {
    it.skipIf(skip)(title, { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
      const { home, stub, fake } = await prepare({ form }, (created) => [toolCallReply('Read', { file_path: path.join(created.project, 'notes.txt') }), textReply('read it')]);
      fs.writeFileSync(path.join(home.project, 'notes.txt'), 'notes\n');
      if (form === 'awaited') stub.answer('SessionStart', { stdout: 'stub context from the surface' });

      const running = startCli(home, ['-p', 'Read the notes', '--dangerously-skip-permissions'], { env: surfaceEnv });
      await withClient(running, async () => {
        const start = await sessionStartOf(stub);
        const result = await running.result;
        expect(result.code).toBe(0);
        const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook of the -p client after it exited');
        const end = records.find((record) => record.tag === 'SessionEnd') as StubRecord;
        const project = fs.realpathSync.native(home.project);

        expect(start.stdin['source']).toBe('startup');
        expect(start.stdin['hook_event_name']).toBe('SessionStart');
        expect(typeof start.stdin['client_id']).toBe('string');
        expect(end.stdin['client_id']).toBe(start.stdin['client_id']);
        expect(end.stdin['reason']).toBe('other');
        expect(start.stdin['client_pid']).toBe(running.pid);
        expect(String(start.stdin['client_started_at'])).toMatch(CLIENT_STARTED_AT_SHAPE);
        expect(end.stdin['client_started_at']).toBe(start.stdin['client_started_at']);
        expect(start.stdin['project_dir']).toBe(project);

        const [rootRun] = rootRunIdsOf(home);
        for (const event of RUN_EVENTS) {
          const [record] = recordsTagged(stub, event);
          expect(record?.stdin['run_id'], event).toBe(rootRun);
          expect(record?.stdin['client_id'], event).toBe(start.stdin['client_id']);
          expect(record?.stdin['project_dir'], event).toBe(project);
        }
        for (const record of records) expect(valuesOf(record)).toEqual(carried(record, OUTER_SURFACE, OUTER_SECOND));
        if (form === 'awaited') expect(JSON.stringify(messagesOf(chatCompletions(fake)[0]))).toContain('stub context from the surface');
        if (form === 'async') expect(records.filter(isStatusRow).map((record) => record.tag)).toEqual(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']);
      });
    });
  }

  it.skipIf(skipCase('integration-stub-print-event-id'))(titleOf('integration-stub-print-event-id'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, (created) => [toolCallReply('Read', { file_path: path.join(created.project, 'notes.txt') }), textReply('read it')]);
    fs.writeFileSync(path.join(home.project, 'notes.txt'), 'notes\n');
    const running = startCli(home, ['-p', 'Read the notes', '--dangerously-skip-permissions'], { env: surfaceEnv });
    await withClient(running, async () => {
      expect((await running.result).code).toBe(0);
      const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook of the -p client');
      for (const record of records) expect(eventIdOf(record), record.tag).toMatch(EVENT_ID_SHAPE);
      const firings = ['SessionStart', ...RUN_EVENTS, 'SessionEnd'].map((tag) => {
        const [record] = recordsTagged(stub, tag);
        if (record === undefined) throw new Error(`no ${tag} hook ran`);
        return eventIdOf(record);
      });
      expect(new Set(firings).size).toBe(firings.length);
      expect([...firings].sort()).toEqual(firings);
    });
  });

  it.skipIf(skipCase('integration-stub-print-bash-marker'))(titleOf('integration-stub-print-bash-marker'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, fake } = await prepare({ form: 'async' }, () => [toolCallReply('Bash', { command: `printf 'marker=%s\\n' "\${MOMONGACODE-unset}"` }), textReply('printed')]);

    const result = await runCli(home, ['-p', 'Print the marker', '--dangerously-skip-permissions'], { env: surfaceEnv });

    const toolMessage = messagesOf(chatCompletions(fake).at(-1)).find((message) => message.role === 'tool');
    expect(JSON.stringify(toolMessage?.content)).toContain('marker=1');
    expect(result.code).toBe(0);
  });

  it.skipIf(skipCase('integration-stub-print-bash-cd'))(titleOf('integration-stub-print-bash-cd'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, () => [toolCallReply('Bash', { command: 'cd sub' }), toolCallReply('Bash', { command: 'pwd' }), textReply('printed')]);
    const project = fs.realpathSync.native(home.project);
    fs.mkdirSync(path.join(project, 'sub'));

    const result = await runCli(home, ['-p', 'Change folder', '--dangerously-skip-permissions'], { env: surfaceEnv });
    expect(result.code).toBe(0);

    const ofPwd = (record: StubRecord): boolean => (record.stdin['tool_input'] as { command?: unknown } | undefined)?.command === 'pwd';
    const records = await untilStubRecords(stub, (all) => ['PreToolUse', 'PostToolUse'].every((tag) => all.some((record) => record.tag === tag && ofPwd(record))), 'the async PreToolUse and PostToolUse hooks of the pwd call');
    const facts = records.filter((record) => (record.tag === 'PreToolUse' || record.tag === 'PostToolUse') && ofPwd(record)).map((record) => ({ tag: record.tag, cwd: record.stdin['cwd'], projectDir: record.stdin['project_dir'] }));
    expect(facts).toEqual([
      { tag: 'PreToolUse', cwd: path.join(project, 'sub'), projectDir: project },
      { tag: 'PostToolUse', cwd: path.join(project, 'sub'), projectDir: project },
    ]);
  });

  for (const { marker, title, skip } of [
    { marker: '1' as const, title: titleOf('integration-stub-print-marker-1'), skip: skipCase('integration-stub-print-marker-1') },
    { marker: 'true' as const, title: titleOf('integration-stub-print-marker-true'), skip: skipCase('integration-stub-print-marker-true') },
  ]) {
    it.skipIf(skip)(title, { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
      const { home, stub } = await prepare({ form: 'async' }, () => [textReply('answered')]);

      const result = await runCli(home, ['-p', 'Say something'], { env: { ...surfaceEnv, MOMONGACODE: marker } });
      expect(result.code).toBe(0);

      const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionStart') && all.some((record) => record.tag === 'SessionEnd'), 'SessionStart and SessionEnd of the stub for the client');
      const rows = records.filter((record) => ['SessionStart', 'Stop', 'SessionEnd'].includes(record.tag));
      expect(rows.map((record) => record.tag)).toEqual(['SessionStart', 'Stop', 'SessionEnd']);
      for (const record of rows) expect(valuesOf(record)).toEqual(marker === '1' ? notCarried(record) : carried(record, OUTER_SURFACE, OUTER_SECOND));
    });
  }

  it.skipIf(skipCase('integration-stub-print-permission-allow'))(titleOf('integration-stub-print-permission-allow'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, (created) => [toolCallReply('Write', { file_path: path.join(created.project, 'allowed.txt'), content: 'written\n' }), textReply('wrote it')]);
    stub.answer('PermissionRequest', { stdout: permissionAnswer('allow') });

    const result = await runCli(home, ['-p', 'Write the file'], { env: surfaceEnv });

    const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'PermissionRequest') && all.some((record) => record.tag === STUB_PERMISSION_STATUS_TAG), 'the PermissionRequest status and answering items of the stub to be run');
    expect(records.find((record) => record.tag === 'PermissionRequest')?.stdin['tool_name']).toBe('Write');
    expect(records.find((record) => record.tag === STUB_PERMISSION_STATUS_TAG)?.stdin['tool_name']).toBe('Write');
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/momonga: approval \S+ resolved by a PermissionRequest hook: allow_once[^\n]*; it takes no other answer/);
    expect(fs.readFileSync(path.join(home.project, 'allowed.txt'), 'utf8')).toBe('written\n');
    expect(recordsTagged(stub, 'Notification')).toEqual([]);
  });

  it.skipIf(skipCase('integration-stub-print-permission-deny'))(titleOf('integration-stub-print-permission-deny'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub, fake } = await prepare({ form: 'awaited' }, (created) => [toolCallReply('Write', { file_path: path.join(created.project, 'denied.txt'), content: 'written\n' }), textReply('understood the refusal')]);
    stub.answer('PermissionRequest', { stdout: permissionAnswer('deny', 'the surface refuses writes') });

    const result = await runCli(home, ['-p', 'Write the file'], { env: surfaceEnv });

    await untilStubRecords(stub, (records) => records.some((record) => record.tag === 'PermissionRequest'), 'the PermissionRequest hook of the stub to be asked');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('understood the refusal');
    expect(result.stderr).toMatch(/momonga: approval \S+ resolved by a PermissionRequest hook: reject_once/);
    expect(fs.existsSync(path.join(home.project, 'denied.txt'))).toBe(false);
    const toolMessage = messagesOf(chatCompletions(fake).at(-1)).find((message) => message.role === 'tool');
    expect(JSON.stringify(toolMessage?.content)).toContain(JSON.stringify('A PermissionRequest hook rejected this call, so it was not run.\nthe surface refuses writes').slice(1, -1));
  });

  it.skipIf(skipCase('integration-stub-print-human-only'))(titleOf('integration-stub-print-human-only'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, (created) => [toolCallReply('Write', { file_path: path.join(created.project, '.git', 'config'), content: '[core]\n' }), textReply('never reached')]);
    stub.answer('PermissionRequest', { stdout: permissionAnswer('allow') });

    const result = await runCli(home, ['-p', 'Write the git config'], { env: surfaceEnv });

    const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'Notification') && all.some((record) => record.tag === 'SessionEnd'), 'the Notification hook of the stub for a humanOnly approval, and the SessionEnd after -p left');
    const notification = records.find((record) => record.tag === 'Notification');
    expect(notification?.stdin['notification_type']).toBe('permission_prompt');
    expect(notification?.stdin['message']).toBe('MomongaCode needs your permission to use Write');
    expect(recordsTagged(stub, 'PermissionRequest')).toEqual([]);
    expect(recordsTagged(stub, STUB_PERMISSION_STATUS_TAG)).toEqual([]);
    expect(result.code).toBe(EXIT_WAITING_FOR_APPROVAL);
    expect(fs.existsSync(path.join(home.project, '.git', 'config'))).toBe(false);
  });

  it.skipIf(skipCase('integration-stub-print-post-tool-failure'))(titleOf('integration-stub-print-post-tool-failure'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, (created) => [toolCallReply('Read', { file_path: path.join(created.project, 'missing.txt') }), textReply('it is missing')]);

    const result = await runCli(home, ['-p', 'Read the missing file', '--dangerously-skip-permissions'], { env: surfaceEnv });
    expect(result.code).toBe(0);

    const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'PostToolUseFailure'), 'the PostToolUseFailure hook of the stub after the Read failed');
    const failure = records.find((record) => record.tag === 'PostToolUseFailure');
    expect(failure?.stdin['tool_name']).toBe('Read');
    expect(typeof failure?.stdin['error']).toBe('string');
    expect(String(failure?.stdin['error'])).not.toBe('');
    expect(recordsTagged(stub, 'PostToolUse')).toEqual([]);
  });

  it.skipIf(skipCase('integration-stub-print-subagent'))(titleOf('integration-stub-print-subagent'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, () => [
      toolCallReply('Agent', { description: 'look', prompt: 'Say hi', subagent_type: 'looker' }, 'call_agent'),
      textReply('child says hi'),
      textReply('root is done'),
    ]);
    fs.mkdirSync(home.paths.agents, { recursive: true });
    fs.writeFileSync(path.join(home.paths.agents, 'looker.md'), '---\nname: looker\ndescription: looks at things\ntools: Read\n---\nYou look at things.\n');

    const result = await runCli(home, ['-p', 'Ask the looker', '--dangerously-skip-permissions'], { env: surfaceEnv });
    expect(result.code).toBe(0);

    const start = await sessionStartOf(stub);
    const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SubagentStop') && all.some((record) => record.tag === 'SessionEnd'), 'SubagentStop and SessionEnd of the stub');
    const [rootRun] = rootRunIdsOf(home);
    const [child] = readDb<{ session_id: string }>(home.paths.databases.runtime, 'SELECT session_id FROM runs WHERE parent_run_id IS NOT NULL');
    for (const record of [records.find((row) => row.tag === 'SubagentStart'), records.find((row) => row.tag === 'SubagentStop')]) {
      expect(record?.stdin['session_id']).toBe(start.stdin['session_id']);
      expect(record?.stdin['agent_id']).toBe(child?.session_id);
      expect(record?.stdin['agent_type']).toBe('looker');
      expect(record?.stdin['run_id']).toBe(rootRun);
      expect(record?.stdin['client_id']).toBe(start.stdin['client_id']);
    }
  });

  it.skipIf(skipCase('integration-stub-print-stop-failure'))(titleOf('integration-stub-print-stop-failure'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'awaited' }, () => [textReply('never reached')]);
    stub.answer('UserPromptSubmit', { stderr: 'the surface blocks this prompt', code: 2 });

    const result = await runCli(home, ['-p', 'Say hello'], { env: surfaceEnv });

    const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'StopFailure'), 'the StopFailure hook of the stub after the run failed');
    const failure = records.find((record) => record.tag === 'StopFailure');
    const [row] = readDb<{ id: string; status: string; error_json: string | null }>(home.paths.databases.runtime, 'SELECT id, status, error_json FROM runs');
    const code = (JSON.parse(row?.error_json ?? '{}') as { code?: string }).code;
    expect(row?.status).toBe('FAILED');
    expect(typeof code).toBe('string');
    expect(failure?.stdin['reason']).toBe(code);
    expect(failure?.stdin['run_id']).toBe(row?.id);
    expect(recordsTagged(stub, 'StopCancelled')).toEqual([]);
    expect(result.code).toBe(1);
  });

  it.skipIf(skipCase('integration-stub-print-stop-cancelled'))(titleOf('integration-stub-print-stop-cancelled'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub, fake } = await prepare({ form: 'async' }, () => [hangReply('still thinking')]);

    const running = startCli(home, ['-p', 'Think for a long time'], { env: surfaceEnv });
    await withClient(running, async () => {
      await sessionStartOf(stub);
      await until(() => chatCompletions(fake).length > 0, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the upstream to receive the request' });
      running.interrupt();
      await running.result;
      const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'StopCancelled'), 'the StopCancelled hook of the stub after the run was cancelled');
      const cancelled = records.find((record) => record.tag === 'StopCancelled');
      const [row] = readDb<{ id: string; status: string }>(home.paths.databases.runtime, 'SELECT id, status FROM runs');
      expect(row?.status).toBe('CANCELLED');
      expect(cancelled?.stdin['reason']).toBe('RUNNING');
      expect(cancelled?.stdin['run_id']).toBe(row?.id);
      expect(recordsTagged(stub, 'StopFailure')).toEqual([]);
    });
  });

  it.skipIf(skipCase('integration-stub-print-sigterm'))(titleOf('integration-stub-print-sigterm'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub, fake } = await prepare({ form: 'awaited' }, () => [hangReply('still thinking')]);

    const running = startCli(home, ['-p', 'Think for a long time'], { env: surfaceEnv });
    await withClient(running, async () => {
      const start = await sessionStartOf(stub);
      await until(() => chatCompletions(fake).length > 0, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the upstream to receive the request' });
      running.kill('SIGTERM');
      await running.result;
      const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook of the stub after the -p client was ended by SIGTERM');
      const end = records.find((record) => record.tag === 'SessionEnd') as StubRecord;
      expect(end.stdin['reason']).toBe('other');
      expect(end.stdin['client_id']).toBe(start.stdin['client_id']);
      expect(valuesOf(end)).toEqual(carried(end, OUTER_SURFACE, OUTER_SECOND));
    });
  });

  it(titleOf('integration-stub-print-dash-dash-status'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const fake = await startUpstream(home, { home, script: [textReply('status is fine')] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));

    const result = await runCli(home, ['-p', '--', 'status']);

    expect(chatCompletions(fake)).toHaveLength(1);
    expect(messagesOf(chatCompletions(fake)[0]).at(-1)?.content).toContain('status');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('status is fine');
  });

  it.skipIf(skipCase('integration-stub-print-resume'))(titleOf('integration-stub-print-resume'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'awaited' }, () => [textReply('first answer'), textReply('second answer')]);
    const first = await runCli(home, ['-p', 'First question'], { env: surfaceEnv });
    expect(first.code).toBe(0);
    const [session] = readDb<{ id: string }>(home.paths.databases.runtime, 'SELECT id FROM sessions');
    const elsewhere = path.join(home.root, 'elsewhere');
    fs.mkdirSync(elsewhere, { mode: 0o700 });
    const project = fs.realpathSync.native(home.project);

    const resumed = await runCli(home, ['-p', '--resume', session?.id ?? '', 'Second question'], { cwd: elsewhere, env: { [STUB_DECLARED_NAME]: 'surface-second', [STUB_SECOND_DECLARED_NAME]: 'second-second' } });

    expect(resumed.stderr).toContain(`momonga: Resumed in ${project}.`);
    expect(resumed.code).toBe(0);
    expect(resumed.stdout).toContain('second answer');
    const records = await untilStubRecords(stub, (all) => all.filter((record) => record.tag === 'SessionStart').length === 2, 'the SessionStart resume of the second client');
    const second = records.filter((record) => record.tag === 'SessionStart')[1] as StubRecord;
    expect(second.stdin['source']).toBe('resume');
    expect(second.stdin['project_dir']).toBe(project);
    expect(valuesOf(second)).toEqual(carried(second, 'surface-second', 'second-second'));
  });
});
