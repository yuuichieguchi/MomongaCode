import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { titleOf } from './support/cases.ts';
import { readDb } from './support/db.ts';
import { createE2eHome } from './support/home.ts';
import { stopDaemonCli } from './support/cli.ts';
import { answerTrust, spawnPty, untilRunEnds } from './support/pty.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, upstreamModelRef, withStructuredModel, writeSettingsFile } from './support/stack.ts';
import { chatCompletions, hangReply, messagesOf, textReply, toolCallReply } from './support/upstream.ts';
import { E2E_RUN_COMPLETED_BOUND_MS, E2E_SUPERVISOR_CLOSE_BOUND_MS, E2E_TEST_TIMEOUT_MS, until } from './support/wait.ts';

const wrapped = (text: string): RegExp => new RegExp(text.split(' ').map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'));

const CLASSIFIER_MENU_SETTLED = [
  { shows: 'Auto-mode classifier', in: 'input' },
  { shows: "Use the session's model", in: 'input' },
  { shows: 'esc: go back', in: 'input' },
] as const;

const classifierConfirmSettled = (target: string) =>
  [
    { shows: `Use ${target} for the auto-mode classifier?`, in: 'input' },
    { shows: '2. Yes', in: 'input' },
    { shows: 'esc: No', in: 'input' },
  ] as const;

describe('cli: interactive TUI through a pty', () => {
  it(titleOf('cli-pty-approval'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const project = fs.realpathSync.native(home.project);
    const target = path.join(project, 'config.toml');
    fs.writeFileSync(target, 'greeting = "hello"\n');
    await startUpstream(home, {
      home,
      script: [
        toolCallReply('Read', { file_path: target }, 'call_read'),
        toolCallReply('Edit', { file_path: target, old_string: '"hello"', new_string: '"hello, momonga"' }, 'call_edit'),
        textReply('Edited the greeting.'),
      ],
    });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));

    const pty = await spawnPty(home, []);
    await answerTrust(pty, 'trust');
    await pty.waitFor({ shows: '◇ manual', in: 'input' });

    await pty.key('shiftTab', { until: { shows: '◇ acceptEdits', in: 'input' } });
    await pty.key('shiftTab', { until: { shows: '◇ plan', in: 'input' } });
    const entered = await pty.key('shiftTab', { until: [{ shows: '◇ auto', in: 'input' }, { shows: wrapped('measured for this version'), in: 'transcript' }] });
    expect(entered.region('transcript').join('\n').replace(/\s+/g, ' ')).toMatch(/auto: classifier \S+ has not been measured for this version/);
    await pty.key('shiftTab', { until: { shows: '◇ manual', in: 'input' } });

    await pty.type('change the greeting');
    await pty.key('enter', { until: 'Permission requested: Edit config.toml' });
    const prompt = await pty.waitForPrompt('+greeting = "hello, momonga"');
    expect(prompt.rows.join('\n')).toContain('-greeting = "hello"');
    await pty.key('1', { until: 'Edited the greeting.' });
    expect(fs.readFileSync(target, 'utf8')).toBe('greeting = "hello, momonga"\n');

    await pty.key('ctrlD', { until: 'Press ctrl+d again to exit' });
    expect((await pty.key('ctrlD', { until: 'exit' })).status).toEqual({ code: 0, signal: null });
  });

  it(titleOf('cli-pty-child-approval'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const project = fs.realpathSync.native(home.project);
    const target = path.join(project, 'config.toml');
    fs.writeFileSync(target, 'greeting = "hello"\n');
    await startUpstream(home, {
      home,
      script: [
        toolCallReply('Agent', { description: 'edit', prompt: 'Change the greeting', subagent_type: 'editor' }, 'call_agent'),
        toolCallReply('Read', { file_path: target }, 'call_child_read'),
        toolCallReply('Edit', { file_path: target, old_string: '"hello"', new_string: '"hello, momonga"' }, 'call_child_edit'),
        textReply('child edited the greeting'),
        textReply('Edited the greeting.'),
      ],
    });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));
    fs.mkdirSync(home.paths.agents, { recursive: true });
    fs.writeFileSync(path.join(home.paths.agents, 'editor.md'), '---\nname: editor\ndescription: edits files\ntools: Read, Edit\n---\nYou edit files.\n');

    const pty = await spawnPty(home, []);
    await answerTrust(pty, 'trust');
    await pty.waitFor({ shows: '◇ manual', in: 'input' });
    await pty.type('change the greeting');
    await pty.key('enter', { until: 'waiting for subagent editor' });
    await pty.waitFor('Permission requested: editor: Edit');
    await pty.waitForPrompt('+greeting = "hello, momonga"');
    expect(fs.readFileSync(target, 'utf8')).toBe('greeting = "hello"\n');
    await pty.key('1', { until: 'Edited the greeting.' });
    expect(fs.readFileSync(target, 'utf8')).toBe('greeting = "hello, momonga"\n');

    await pty.key('ctrlD', { until: 'Press ctrl+d again to exit' });
    expect((await pty.key('ctrlD', { until: 'exit' })).status).toEqual({ code: 0, signal: null });
  });

  it(titleOf('cli-pty-session'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const fake = await startUpstream(home, { home, script: [hangReply('working on it')] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));

    const pty = await spawnPty(home, []);
    await answerTrust(pty, 'decline');
    await pty.waitFor({ shows: '◇ manual', in: 'input' });

    await pty.type('/help');
    await pty.key('enter', { until: { shows: 'click on a menu row  complete it', in: 'transcript' } });
    const top = await pty.key('ctrlHome', {
      until: [
        { shows: /^Commands[^\n]*\n  \/help  list the commands/m, in: 'transcript' },
        { lacks: 'click on a menu row  complete it', in: 'transcript' },
      ],
    });
    for (const command of ['/help', '/clear', '/mode', '/exit']) expect(top.region('transcript').join('\n')).toContain(command);
    await pty.key('ctrlEnd', { until: { shows: 'click on a menu row  complete it', in: 'transcript' } });

    await pty.type('/mode plan');
    await pty.key('enter', { until: { shows: '◇ plan', in: 'input' } });
    await pty.key('shiftTab', { until: { shows: '◇ auto', in: 'input' } });
    await pty.key('shiftTab', { until: { shows: '◇ manual', in: 'input' } });

    await pty.type('line one\\');
    await pty.key('enter', { until: { lacks: 'line one\\', in: 'input' } });
    await pty.type('line two');
    await pty.key('enter', { until: /\d+s · esc to cancel/ });
    await until(() => chatCompletions(fake).length > 0, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the upstream to receive the request' });
    expect(messagesOf(chatCompletions(fake)[0]).at(-1)?.content).toContain('line one\nline two');

    await pty.key('escape', { until: 'CANCELLED' });
    await untilRunEnds(pty, 'manual');

    await pty.key('up', { until: { shows: 'line two', in: 'input' } });
    await pty.key('ctrlC', { until: { lacks: 'line', in: 'input' } });
    await pty.type('/exit');
    expect((await pty.key('enter', { until: 'exit' })).status).toEqual({ code: 0, signal: null });
    const history = fs.readFileSync(path.join(home.paths.state, 'history.jsonl'), 'utf8').split('\n').filter((line) => line !== '');
    expect(history.map((line) => JSON.parse(line))).toEqual(['/help', '/mode plan', 'line one\nline two', '/exit']);
  });

  it(titleOf('cli-pty-exit-daemon-stopped'), { timeout: E2E_TEST_TIMEOUT_MS + E2E_SUPERVISOR_CLOSE_BOUND_MS }, async () => {
    const home = await createE2eHome();
    await startUpstream(home, { home, script: [hangReply('unused')] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));

    const pty = await spawnPty(home, []);
    await answerTrust(pty, 'trust');
    await pty.waitFor({ shows: '◇ manual', in: 'input' });
    await stopDaemonCli(home, []);

    await pty.type('/exit');
    expect((await pty.key('enter', { until: 'exit' })).status).toEqual({ code: 0, signal: null });
  });

  it(titleOf('cli-pty-exit-running'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const fake = await startUpstream(home, { home, script: [hangReply('still thinking')] });
    writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));

    const pty = await spawnPty(home, []);
    await answerTrust(pty, 'trust');
    await pty.waitFor({ shows: '◇ manual', in: 'input' });
    await pty.type('a long task');
    await pty.key('enter', { until: /\d+s · esc to cancel/ });
    await until(() => chatCompletions(fake).length > 0, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the upstream to receive the request' });

    await pty.type('/exit');
    expect((await pty.key('enter', { until: 'exit' })).status).toEqual({ code: 0, signal: null });

    const [row] = readDb<{ status: string }>(home.paths.databases.runtime, 'SELECT status FROM runs');
    expect(row?.status).toBe('RUNNING');
  });

  it(titleOf('cli-pty-classifier-notice'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const home = await createE2eHome();
    const secondModel = 'guard-model';
    const secondRef = upstreamModelRef(secondModel);
    const sessionRef = upstreamModelRef('system');
    await startUpstream(home, { home, script: [textReply('ok')] });
    writeSettingsFile(home, withStructuredModel(baseSettings(home, sandboxChoiceOf({ home }).kind), secondModel));

    const pty = await spawnPty(home, []);
    await answerTrust(pty, 'trust');
    await pty.waitFor({ shows: '◇ manual', in: 'input' });

    await pty.type('/mode auto');
    await pty.key('enter', { until: [{ shows: '◇ auto', in: 'input' }, { shows: wrapped(`auto: classifier ${sessionRef} has not been measured for this version`), in: 'transcript' }] });

    await pty.type('/auto-mode');
    await pty.key('enter', { until: CLASSIFIER_MENU_SETTLED });
    await pty.key('down', { until: { shows: `› 2. ${secondRef}`, in: 'input' } });
    await pty.key('enter', { until: classifierConfirmSettled(secondRef) });
    await pty.key('down', { until: { shows: '› 2. Yes', in: 'input' } });
    const afterSecond = await pty.key('enter', {
      until: [
        { shows: `The auto-mode classifier is now ${secondRef}.`, in: 'transcript' },
        { shows: wrapped(`auto: classifier ${secondRef} has not been measured for this version`), in: 'transcript' },
        { shows: /^Ask anything$/m, in: 'input' },
      ],
    });
    const transcriptSecond = afterSecond.region('transcript').join('\n').replace(/\s+/g, ' ');
    expect(transcriptSecond.indexOf(`The auto-mode classifier is now ${secondRef}.`)).toBeLessThan(
      transcriptSecond.indexOf(`auto: classifier ${secondRef} has not been measured for this version`),
    );

    await pty.type('/auto-mode');
    const menu = await pty.key('enter', { until: CLASSIFIER_MENU_SETTLED });
    await pty.key('down', { until: { shows: `› 2. ${secondRef}`, in: 'input' } });
    if (menu.region('input').join('\n').includes('momonga-guard-small')) {
      await pty.key('down', { until: { shows: '› 3. momonga-guard-small', in: 'input' } });
      await pty.key('down', { until: { shows: '› 4. momonga-guard-base', in: 'input' } });
      await pty.key('down', { until: { shows: "› 5. Use the session's model", in: 'input' } });
    } else {
      await pty.key('down', { until: { shows: "› 3. Use the session's model", in: 'input' } });
    }
    await pty.key('enter', { until: classifierConfirmSettled("the session's model") });
    await pty.key('down', { until: { shows: '› 2. Yes', in: 'input' } });
    const afterInherit = await pty.key('enter', {
      until: [
        { shows: "The auto-mode classifier is now the session's model.", in: 'transcript' },
        { shows: new RegExp(`The auto-mode classifier is now the session's model\\.[\\s\\S]*${wrapped(`auto: classifier ${sessionRef} has not been measured for this version`).source}`), in: 'transcript' },
        { shows: /^Ask anything$/m, in: 'input' },
      ],
    });
    const transcriptInherit = afterInherit.region('transcript').join('\n').replace(/\s+/g, ' ');
    const inheritResultPos = transcriptInherit.lastIndexOf("The auto-mode classifier is now the session's model.");
    const inheritNoticePos = transcriptInherit.lastIndexOf(`auto: classifier ${sessionRef} has not been measured for this version`);
    expect(inheritResultPos).toBeGreaterThanOrEqual(0);
    expect(inheritResultPos).toBeLessThan(inheritNoticePos);

    await pty.key('ctrlD', { until: 'Press ctrl+d again to exit' });
    expect((await pty.key('ctrlD', { until: 'exit' })).status).toEqual({ code: 0, signal: null });
  });
});
