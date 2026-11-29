import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { spawnSync } from '@momonga/testkit/child-process';
import type { FakeScriptEntry } from '@momonga/testkit';
import { runCli, stopDaemonCli } from './support/cli.ts';
import { readDb } from './support/db.ts';
import { createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import { CLIENT_STARTED_AT_SHAPE, EVENT_ID_SHAPE, STUB_DECLARED_NAME, STUB_FORMS, STUB_SECOND_DECLARED_NAME, STUB_WAKE_TAG, eventIdOf, wakeItemsApartFromTheirEvent, installStub, recordsTagged, untilStubRecords } from './support/integration-stub.ts';
import type { InstallStubOptions, InstalledStub, StubRecord } from './support/integration-stub.ts';
import { answerTrust, ptyHostPidOf, spawnPty, untilRunEnds } from './support/pty.ts';
import type { PtySession } from './support/pty.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, writeSettingsFile } from './support/stack.ts';
import { chatCompletions, messagesOf, textReply, toolCallReply } from './support/upstream.ts';
import { E2E_KILLED_GONE_BOUND_MS, E2E_RUN_COMPLETED_BOUND_MS, E2E_TEST_TIMEOUT_MS, until } from './support/wait.ts';

const TUI_SURFACE = 'surface-tui';
const TUI_SECOND = 'second-tui';
const surfaceEnv = { [STUB_DECLARED_NAME]: TUI_SURFACE, [STUB_SECOND_DECLARED_NAME]: TUI_SECOND };

type Prepared = { home: E2eHome; stub: InstalledStub; fake: Awaited<ReturnType<typeof startUpstream>> };

const prepare = async (stubOptions: InstallStubOptions, script: FakeScriptEntry[]): Promise<Prepared> => {
  const home = await createE2eHome();
  const stub = installStub(home, stubOptions);
  const fake = await startUpstream(home, { home, script });
  writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));
  return { home, stub, fake };
};

const productPidOf = (pty: PtySession): number | undefined => {
  const host = ptyHostPidOf(pty);
  if (host === undefined) return undefined;
  const listed = spawnSync('/usr/bin/pgrep', ['-P', String(host)], { encoding: 'utf8' });
  const [pid] = String(listed.stdout).split('\n').filter((line) => line !== '').map(Number);
  return pid;
};

const signalAlive = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
};

const stopTui = async (pty: PtySession): Promise<void> => {
  const product = productPidOf(pty);
  const host = ptyHostPidOf(pty);
  if (product !== undefined) signalAlive(product, 'SIGKILL');
  if (host !== undefined) signalAlive(-host, 'SIGKILL');
  if (host !== undefined) await until(() => spawnSync('/bin/kill', ['-0', String(host)]).status !== 0, { deadlineMs: E2E_KILLED_GONE_BOUND_MS, description: 'the pty host to be gone' });
};

const withTuis = async <T>(ptys: PtySession[], body: () => Promise<T>): Promise<T> => {
  try {
    return await body();
  } finally {
    for (const pty of ptys) await stopTui(pty);
  }
};

const openTui = async (home: E2eHome, args: readonly string[] = []): Promise<PtySession> => {
  const pty = await spawnPty(home, args, surfaceEnv);
  if (args.length === 0) await answerTrust(pty, 'trust');
  await pty.waitFor({ shows: 'mode: manual', in: 'footer' });
  return pty;
};

const submit = async (pty: PtySession, text: string): Promise<void> => {
  await pty.type(text);
  await pty.key('enter', { until: { shows: /^>$/, in: 'input' } });
};

const prompt = async (pty: PtySession, fake: Prepared['fake'], text: string): Promise<void> => {
  const before = chatCompletions(fake).length;
  await pty.type(text);
  await pty.key('enter', { until: /\d+s · esc to cancel/ });
  await until(() => chatCompletions(fake).length > before, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the upstream to receive the prompt' });
  await untilRunEnds(pty, 'manual');
};

const exitTui = async (pty: PtySession): Promise<void> => {
  await pty.type('/exit');
  expect((await pty.key('enter', { until: 'exit' })).status).toEqual({ code: 0, signal: null });
};

const tagged = (records: readonly StubRecord[], tag: string): StubRecord[] => records.filter((record) => record.tag === tag);

const firstStart = async (stub: InstalledStub): Promise<StubRecord> => {
  const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionStart'), 'the hooks file of the stub to be read and its SessionStart hook to run when the terminal UI opens');
  return tagged(records, 'SessionStart')[0] as StubRecord;
};

const valuesOf = (record: StubRecord) => ({ tag: record.tag, declared: record.declared, surface: record.surface, secondDeclared: record.secondDeclared, second: record.second });

const carried = (record: StubRecord) => ({ tag: record.tag, declared: true, surface: TUI_SURFACE, secondDeclared: true, second: TUI_SECOND });

const notCarried = (record: StubRecord) => ({ tag: record.tag, declared: false, surface: '', secondDeclared: false, second: '' });

const CONTRACT_ERROR = 'does not match the Run API contract';

const ESCAPE_SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*\u0007|[@-Z\\-_])/g;

const unspaced = (text: string): string => text.replace(/\s+/g, '');

const expectNoContractError = async (pty: PtySession): Promise<void> => {
  const shown = unspaced((await pty.written()).replace(ESCAPE_SEQUENCE, ''));
  expect(shown).not.toContain(unspaced(CONTRACT_ERROR));
};

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('integration stub: the terminal UI', () => {
  for (const form of STUB_FORMS) {
    it(`the terminal UI fires SessionStart startup at open and SessionEnd prompt_input_exit at /exit with the same client, its hooks carrying both declared values (${form} form)`, { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
      const { home, stub, fake } = await prepare({ form }, [textReply('hello from the model')]);
      if (form === 'awaited') stub.answer('SessionStart', { stdout: 'stub context for the tui' });

      const pty = await openTui(home);
      await withTuis([pty], async () => {
        const start = await firstStart(stub);
        expect(start.stdin['source']).toBe('startup');
        expect(start.stdin['client_pid']).toBe(productPidOf(pty));
        expect(String(start.stdin['client_started_at'])).toMatch(CLIENT_STARTED_AT_SHAPE);
        expect(start.stdin['project_dir']).toBe(fs.realpathSync.native(home.project));

        await prompt(pty, fake, 'say hello');
        if (form === 'awaited') expect(JSON.stringify(messagesOf(chatCompletions(fake)[0]))).toContain('stub context for the tui');
        await untilStubRecords(stub, (all) => tagged(all, 'Stop').length === 1, 'the Stop hook of the run, while the terminal UI is open');
        await expectNoContractError(pty);
        await exitTui(pty);

        const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook after /exit');
        const end = tagged(records, 'SessionEnd')[0];
        expect(end?.stdin['reason']).toBe('prompt_input_exit');
        expect(end?.stdin['client_id']).toBe(start.stdin['client_id']);
        expect(end?.stdin['client_pid']).toBe(start.stdin['client_pid']);
        const [run] = readDb<{ id: string }>(home.paths.databases.runtime, 'SELECT id FROM runs');
        expect(recordsTagged(stub, 'UserPromptSubmit')[0]?.stdin['run_id']).toBe(run?.id);
        for (const record of records) expect(valuesOf(record)).toEqual(carried(record));
      });
    });
  }

  it('a terminal UI ended by SIGTERM gets SessionEnd other', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, [textReply('unused')]);

    const pty = await openTui(home);
    await withTuis([pty], async () => {
      const start = await firstStart(stub);
      await expectNoContractError(pty);
      const product = productPidOf(pty);
      expect(product).toBe(start.stdin['client_pid']);
      signalAlive(product as number, 'SIGTERM');
      const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook after the terminal UI was ended by SIGTERM');
      const end = tagged(records, 'SessionEnd')[0] as StubRecord;
      expect(end.stdin['reason']).toBe('other');
      expect(end.stdin['client_id']).toBe(start.stdin['client_id']);
      expect(valuesOf(end)).toEqual(carried(end));
    });
  });

  it('/clear and /resume end the old record and start the new one, paired by client_id', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, [textReply('unused')]);

    const pty = await openTui(home);
    await withTuis([pty], async () => {
      const first = await firstStart(stub);
      const firstSession = String(first.stdin['session_id']);

      await submit(pty, '/clear');
      const afterClear = await untilStubRecords(stub, (all) => tagged(all, 'SessionStart').length === 2 && tagged(all, 'SessionEnd').length === 1, 'SessionEnd clear and SessionStart clear after /clear');
      const clearedEnd = tagged(afterClear, 'SessionEnd')[0];
      const clearedStart = tagged(afterClear, 'SessionStart')[1];
      expect(clearedEnd?.stdin).toMatchObject({ reason: 'clear', client_id: first.stdin['client_id'], session_id: firstSession });
      expect(clearedStart?.stdin['source']).toBe('clear');
      expect(clearedStart?.stdin['session_id']).not.toBe(firstSession);
      expect(clearedStart?.stdin['client_id']).not.toBe(first.stdin['client_id']);

      await submit(pty, `/resume ${firstSession}`);
      const afterResume = await untilStubRecords(stub, (all) => tagged(all, 'SessionStart').length === 3 && tagged(all, 'SessionEnd').length === 2, 'SessionEnd resume and SessionStart resume after /resume');
      const resumedEnd = tagged(afterResume, 'SessionEnd')[1];
      const resumedStart = tagged(afterResume, 'SessionStart')[2];
      expect(resumedEnd?.stdin).toMatchObject({ reason: 'resume', client_id: clearedStart?.stdin['client_id'], session_id: clearedStart?.stdin['session_id'] });
      expect(resumedStart?.stdin).toMatchObject({ source: 'resume', session_id: firstSession });
      expect([first, clearedStart].map((record) => record?.stdin['client_id'])).not.toContain(resumedStart?.stdin['client_id']);
      await expectNoContractError(pty);

      await exitTui(pty);
      const final = await untilStubRecords(stub, (all) => tagged(all, 'SessionEnd').length === 3, 'SessionEnd after /exit');
      expect(tagged(final, 'SessionEnd')[2]?.stdin).toMatchObject({ reason: 'prompt_input_exit', client_id: resumedStart?.stdin['client_id'] });
    });
  });

  it('every hook of the terminal UI carries an event_id, hooks of one event share it, and of two SessionEnd records the later one has the greater id', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub } = await prepare({ form: 'async' }, [textReply('unused')]);

    const pty = await openTui(home);
    await withTuis([pty], async () => {
      await firstStart(stub);
      await submit(pty, '/clear');
      await untilStubRecords(stub, (all) => tagged(all, 'SessionStart').length === 2 && tagged(all, 'SessionEnd').length === 1, 'SessionEnd clear and SessionStart clear after /clear');
      await exitTui(pty);
      const records = await untilStubRecords(stub, (all) => tagged(all, 'SessionEnd').length === 2, 'the two SessionEnd hooks');
      for (const record of records) expect(eventIdOf(record), record.tag).toMatch(EVENT_ID_SHAPE);
      const [, clearedStart] = tagged(records, 'SessionStart');
      if (clearedStart === undefined) throw new Error('expected two SessionStart hooks');
      expect(records.some((record) => record.tag.startsWith(STUB_WAKE_TAG))).toBe(true);
      expect(wakeItemsApartFromTheirEvent(records)).toEqual([]);
      const [clearedEnd, exitEnd] = tagged(records, 'SessionEnd');
      if (clearedEnd === undefined || exitEnd === undefined) throw new Error('expected two SessionEnd hooks');
      expect(clearedEnd.stdin['reason']).toBe('clear');
      expect(exitEnd.stdin['reason']).toBe('prompt_input_exit');
      expect(eventIdOf(clearedEnd)).not.toBe(eventIdOf(clearedStart));
      expect(eventIdOf(exitEnd) > eventIdOf(clearedEnd)).toBe(true);
    });
  });

  it('a wake on Stop starts a new run after the first run ends while the terminal UI is open, and none for a -p client after it closed', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub, fake } = await prepare({ form: 'async' }, [textReply('first answer'), textReply('woken and answering'), textReply('the -p answer')]);

    const pty = await openTui(home);
    await withTuis([pty], async () => {
      await firstStart(stub);
      stub.triggerWake('Stop', 'the surface has a new message');
      await prompt(pty, fake, 'first question');
      await until(() => chatCompletions(fake).length > 1, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the run the Stop wake started to call the model' });
      const woken = messagesOf(chatCompletions(fake)[1]).filter((message) => message.role === 'user').at(-1);
      expect(String(woken?.content)).toMatch(new RegExp(`^Hook "${escaped(stub.wakeCommandOf('Stop'))}" woke the session:\\nthe surface has a new message`));
      await untilRunEnds(pty, 'manual');
      await untilStubRecords(stub, (all) => tagged(all, `${STUB_WAKE_TAG}Stop`).length === 2, 'the Stop wake hook of the run the wake started, while the terminal UI is open');
      await pty.waitFor([{ shows: 'woke the session:', in: 'transcript' }, { shows: 'the surface has a new message', in: 'transcript' }, { shows: 'woken and answering', in: 'transcript' }]);
      await expectNoContractError(pty);
      expect(unspaced((await pty.written()).replace(ESCAPE_SEQUENCE, ''))).toContain(unspaced('woken and answering'));
      await exitTui(pty);
      await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook after /exit');

      stub.triggerWake('Stop', 'a message after the terminal UI closed');
      const [session] = readDb<{ id: string }>(home.paths.databases.runtime, 'SELECT id FROM sessions');
      const printed = await runCli(home, ['-p', '--resume', session?.id ?? '', 'a -p question'], { env: surfaceEnv });
      expect(printed.code).toBe(0);
      await untilStubRecords(stub, (all) => tagged(all, 'SessionEnd').length === 2, 'the SessionEnd hook of the -p client');
      expect(stub.wakeTriggerPending('Stop')).toBe(true);
      expect(chatCompletions(fake)).toHaveLength(3);
      expect(tagged(stub.records(), `${STUB_WAKE_TAG}Stop`)).toHaveLength(2);
    });
  });

  it('a run that goes on after its terminal UI closed carries the values in the hooks of events before the close and none after it', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const stub = installStub(home, { form: 'async' });
    const notes = path.join(home.project, 'notes.txt');
    fs.writeFileSync(notes, 'notes\n');
    const fake = await startUpstream(home, { home, script: [toolCallReply('Read', { file_path: notes }), textReply('read them')] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home, needsBash: true }).kind));
    const held = fake.hold();

    const pty = await openTui(home);
    await withTuis([pty], async () => {
      await firstStart(stub);
      await pty.type('read the notes');
      await pty.key('enter', { until: /\d+s · esc to cancel/ });
      await held.waitForRequest({ timeoutMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the held model request of the run' });
      await expectNoContractError(pty);
      await exitTui(pty);
      const closed = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'the SessionEnd hook after /exit while the run goes on');
      const end = tagged(closed, 'SessionEnd')[0] as StubRecord;
      expect(valuesOf(end)).toEqual(carried(end));
      const prompted = tagged(closed, 'UserPromptSubmit')[0] as StubRecord;
      expect(valuesOf(prompted)).toEqual(carried(prompted));
      held.release();
      const after = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'Stop'), 'the Stop hook of the run that went on after the close');
      for (const tag of ['PreToolUse', 'PostToolUse', 'Stop']) {
        const record = tagged(after, tag)[0] as StubRecord;
        expect(record, tag).toBeDefined();
        expect(valuesOf(record)).toEqual(notCarried(record));
      }
    });
  });

  it('a daemon stop and restart with the terminal UI still open fires no SessionStart and no SessionEnd on reconnect', { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home, stub, fake } = await prepare({ form: 'awaited' }, [textReply('after the restart')]);

    const pty = await openTui(home);
    await withTuis([pty], async () => {
      const start = await firstStart(stub);
      await stopDaemonCli(home, []);
      await prompt(pty, fake, 'are you back');
      const records = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'Stop'), 'the Stop hook of the run after the restart');
      expect(tagged(records, 'SessionStart')).toHaveLength(1);
      expect(tagged(records, 'SessionEnd')).toEqual([]);
      expect(tagged(records, 'UserPromptSubmit')[0]?.stdin['client_id']).toBe(start.stdin['client_id']);
      await exitTui(pty);
      const ended = await untilStubRecords(stub, (all) => all.some((record) => record.tag === 'SessionEnd'), 'SessionEnd after /exit');
      expect(tagged(ended, 'SessionEnd')).toHaveLength(1);
      expect(tagged(ended, 'SessionEnd')[0]?.stdin['client_id']).toBe(start.stdin['client_id']);
    });
  });
});
