import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { reopenSessionCommand } from '@momonga/protocol';
import { encodePaste } from '../packages/cli/src/tui/terminal/pane-keys.ts';
import { TERMINAL_MODES } from '../packages/cli/src/tui/terminal/modes.ts';
import { DEFAULT_KEY_TABLE } from '../packages/cli/src/tui/keys/table.ts';
import { MIN_ROWS } from '../packages/cli/src/tui/terminal/constants.ts';
import { PANE_BORDER_ROWS, paneFits, paneRowsOf } from '../packages/cli/src/tui/screen/layout.ts';
import {
  TERMINAL_ENDED_HOST_STOPPED,
  TERMINAL_NEEDS_FULLSCREEN,
  TERMINAL_RULES_NOTICE,
  TERMINAL_STILL_RUNNING,
  TERMINAL_WINDOW_TOO_SMALL,
  approvalWaitingIndicator,
  terminalEndedExit,
  terminalEndedSignal,
} from '../packages/cli/src/tui/terminal-pane-texts.ts';
import { titleOf } from './support/cases.ts';
import { cliEnv, openerCallsOf, runCli, stopDaemonCli } from './support/cli.ts';
import { PROJECT_DIR_NAME, createE2eHome } from './support/home.ts';
import type { E2eHome } from './support/home.ts';
import { processRunning } from './support/process.ts';
import { PTY_COLUMNS, PTY_ROWS, spawnPty } from './support/pty.ts';
import type { Frame, PtySession, PtySize } from './support/pty.ts';
import { baseSettings, sandboxChoiceOf, startUpstream, writeSettingsFile } from './support/stack.ts';
import { textReply, toolCallReply } from './support/upstream.ts';
import type { FakeScriptedReply } from '@momonga/testkit';
import { E2E_RUN_COMPLETED_BOUND_MS, E2E_SUPERVISOR_CLOSE_BOUND_MS, E2E_TEST_TIMEOUT_MS, until } from './support/wait.ts';

const PANE_SHELL_ENV = { SHELL: '/bin/sh' } as const;
const SHELL_PROMPT = /\$\s*$/m;
const SIDEBAR_SESSIONS_HEADING = `Sessions in ${PROJECT_DIR_NAME}`;

const catV = (bytes: Uint8Array): string => [...bytes].map((byte) => (byte < 32 ? `^${String.fromCharCode(byte + 64)}` : byte === 127 ? '^?' : String.fromCharCode(byte))).join('');

const MOUSE_TRACKING_ON = TERMINAL_MODES.find((mode) => mode.name === 'mouse')?.enter ?? '';

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const wrapped = (text: string): RegExp => new RegExp(text.split(' ').map(literal).join('\\s+'));

const outputRow = (text: string): RegExp => new RegExp(`^${literal(text)}$`, 'm');

const paneGone = (pids: readonly number[]): { readonly lacks: string } => ({ lacks: `p${pids.join(':')}` });

type Prepared = { readonly home: E2eHome; readonly fake: Awaited<ReturnType<typeof startUpstream>> };

const prepare = async (scriptOf: (home: E2eHome) => FakeScriptedReply[] = () => []): Promise<Prepared> => {
  const home = await createE2eHome();
  const fake = await startUpstream(home, { home, script: scriptOf(home) });
  writeSettingsFile(home, baseSettings(home, sandboxChoiceOf({ home }).kind));
  const trusted = await runCli(home, ['trust', home.project, '--set', 'trusted']);
  expect(trusted.code, trusted.stderr).toBe(0);
  return { home, fake };
};

const startTui = async (home: E2eHome, args: readonly string[] = [], size?: PtySize): Promise<PtySession> => {
  const pty = await spawnPty(home, args, PANE_SHELL_ENV, size === undefined ? {} : { size });
  await pty.waitFor({ shows: '◇ manual', in: 'input' });
  return pty;
};

const openPane = async (pty: PtySession): Promise<Frame> => {
  await pty.type('/terminal');
  return pty.key('enter', { until: [{ shows: wrapped(TERMINAL_RULES_NOTICE), in: 'transcript' }, { shows: SHELL_PROMPT, in: 'terminal' }] });
};

const runInPane = async (pty: PtySession, command: string, shows: RegExp): Promise<Frame> => {
  await pty.write(command);
  return pty.key('enter', { until: { shows, in: 'terminal' } });
};

const SHELL_PIDS = /^p(\d+):(\d+)$/m;

const panePids = async (home: E2eHome, pty: PtySession): Promise<number[]> => {
  await runInPane(pty, 'echo p$$:$PPID', SHELL_PIDS);
  const found = SHELL_PIDS.exec(pty.pane().join('\n'));
  if (found === null) throw new Error(`no shell pids in the pane:\n${pty.pane().join('\n')}`);
  const [shell, relay] = [Number(found[1]), Number(found[2])];
  await home.ledger.add(shell, 'terminal-host');
  await home.ledger.collect({});
  expect(home.ledger.entries().filter((entry) => entry.source === 'terminal-host' && entry.pgid !== shell)).toHaveLength(1);
  return [shell, relay];
};

const exitTui = async (pty: PtySession, parts: readonly string[] = []): Promise<Frame> => {
  await pty.press([...parts, '/exit'], { until: { shows: '/exit', in: 'input' } });
  const exited = await pty.key('enter', { until: 'exit' });
  expect(exited.status).toEqual({ code: 0, signal: null });
  return exited.frame;
};

const proveNothingLeft = async (home: E2eHome, pids: readonly number[]): Promise<void> => {
  await stopDaemonCli(home, []);
  await until(() => pids.every((pid) => !processRunning(pid)), { deadlineMs: E2E_SUPERVISOR_CLOSE_BOUND_MS, description: `the shell and relay ${pids.join(', ')} of the pane to be gone` });
  await home.ledger.collect({});
  expect(await home.ledger.survivors()).toEqual([]);
};

describe('the terminal pane through a pty', () => {
  it(titleOf('terminal-pane-open'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    const opened = await openPane(pty);
    expect(opened.region('terminal')[0]).toMatch(/^─/);
    const pids = await panePids(home, pty);
    const shown = await runInPane(pty, 'echo m$((40+2))', outputRow('m42'));
    expect(shown.region('transcript').join('\n')).not.toMatch(outputRow('m42'));
    await exitTui(pty, ['ctrlX', 't']);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-toggle'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    const drafted = await pty.press(['ctrlX', 't', 'hello draft'], { until: { shows: 'hello draft', in: 'input' } });
    expect(drafted.rows.filter((row) => row.includes('hello draft'))).toHaveLength(1);
    expect(drafted.region('input').join('\n')).toContain('hello draft');
    await pty.press(['ctrlX', 't'], { until: { caretOn: SHELL_PROMPT } });
    const back = await runInPane(pty, 'echo m$((2+3))', outputRow('m5'));
    expect(back.region('input').join('\n')).toContain('hello draft');
    await pty.press(['ctrlX', 't'], { until: { caretOn: 'hello draft' } });
    await pty.key('ctrlC', { until: { lacks: 'hello draft', in: 'input' } });
    await exitTui(pty);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-approval'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const targetOf = (home: E2eHome): string => path.join(fs.realpathSync.native(home.project), 'config.toml');
    const { home, fake } = await prepare((created) => [
      toolCallReply('Read', { file_path: targetOf(created) }, 'call_read'),
      toolCallReply('Edit', { file_path: targetOf(created), old_string: '"hello"', new_string: '"hello, momonga"' }, 'call_edit'),
      textReply('Edited the greeting.'),
    ]);
    const target = targetOf(home);
    fs.writeFileSync(target, 'greeting = "hello"\n');
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    await pty.press(['ctrlX', 't', 'change the greeting'], { until: { shows: 'change the greeting', in: 'input' } });
    const held = fake.hold();
    await pty.key('enter', { until: /\d+s · esc to cancel/ });
    await held.waitForRequest({ timeoutMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the first model request of the run' });
    await pty.press(['ctrlX', 't'], { until: { caretOn: SHELL_PROMPT } });
    await runInPane(pty, 'echo m$((3+4))', outputRow('m7'));
    held.release();
    const indicator = approvalWaitingIndicator(DEFAULT_KEY_TABLE);
    const waiting = await pty.waitFor([{ shows: indicator, in: 'terminal' }, { shows: 'Permission requested: Edit config.toml' }]);
    expect(waiting.region('terminal')[0]?.endsWith(indicator)).toBe(true);
    await pty.key('1', { until: { shows: /\$ 1$/m, in: 'terminal' } });
    expect(fs.readFileSync(target, 'utf8')).toBe('greeting = "hello"\n');
    await pty.press(['ctrlX', 't'], { until: { lacks: indicator } });
    await pty.key('1', { until: 'Edited the greeting.' });
    expect(fs.readFileSync(target, 'utf8')).toBe('greeting = "hello, momonga"\n');
    await exitTui(pty);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-exit'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    await pty.write('exit');
    const ended = await pty.key('enter', { until: [{ shows: outputRow(terminalEndedExit(0)), in: 'transcript' }, paneGone(pids)] });
    expect(ended.region('transcript').filter((row) => row === terminalEndedExit(0))).toHaveLength(1);
    await until(() => pids.every((pid) => !processRunning(pid)), { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the shell and relay of the pane to end after exit' });
    await pty.type('back in the draft');
    await pty.key('ctrlC', { until: { lacks: 'back in the draft', in: 'input' } });
    const left = await exitTui(pty);
    expect(left.lines.join('\n')).not.toContain(TERMINAL_STILL_RUNNING);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-reopen'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const first = await startTui(home);
    await openPane(first);
    const pids = await panePids(home, first);
    await runInPane(first, 'echo m$((40+2))', outputRow('m42'));
    const left = await exitTui(first, ['ctrlX', 't']);
    const lines = left.lines.map((line) => line.trimEnd());
    const reopenPrefix = reopenSessionCommand('');
    const reopenAt = lines.findIndex((line) => line.startsWith(reopenPrefix));
    expect(reopenAt, lines.join('\n')).not.toBe(-1);
    expect(lines[reopenAt + 1]).toBe(TERMINAL_STILL_RUNNING);
    const sessionId = lines[reopenAt]?.slice(reopenPrefix.length) ?? '';
    expect(sessionId).toMatch(/^\S+$/);
    expect(pids.every((pid) => processRunning(pid))).toBe(true);

    const second = await spawnPty(home, ['--resume', sessionId], PANE_SHELL_ENV);
    const resumed = await second.waitFor([{ shows: '◇ manual', in: 'input' }, { shows: outputRow('m42'), in: 'terminal' }, { shows: outputRow(`p${pids.join(':')}`), in: 'terminal' }]);
    expect(resumed.region('transcript').join('\n')).not.toMatch(wrapped(TERMINAL_RULES_NOTICE));
    await second.type('/terminal close');
    await second.key('enter', { until: [{ shows: outputRow(terminalEndedSignal('SIGHUP')), in: 'transcript' }, paneGone(pids)] });
    await until(() => pids.every((pid) => !processRunning(pid)), { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the shell and relay of the pane to end after /terminal close' });
    const closed = await exitTui(second);
    expect(closed.lines.join('\n')).not.toContain(TERMINAL_STILL_RUNNING);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-daemon-stop'), { timeout: E2E_TEST_TIMEOUT_MS + E2E_SUPERVISOR_CLOSE_BOUND_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    await stopDaemonCli(home, []);
    const stopped = await pty.waitFor([{ shows: outputRow(TERMINAL_ENDED_HOST_STOPPED), in: 'transcript' }, paneGone(pids)]);
    expect(stopped.region('transcript').filter((row) => row === TERMINAL_ENDED_HOST_STOPPED)).toHaveLength(1);
    await until(() => pids.every((pid) => !processRunning(pid)), { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the shell and relay of the pane to end with the daemon' });
    await exitTui(pty);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-refusals'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await pty.type('/tui scrollback');
    await pty.key('enter', {
      until: [
        { lacks: '/tui scrollback', in: 'input' },
        { lacks: SIDEBAR_SESSIONS_HEADING },
        { shows: 'screen: scrollback', in: 'transcript' },
        { shows: '◇ manual', in: 'input' },
      ],
    });
    await pty.type('/terminal');
    const refused = await pty.key('enter', {
      until: [
        { shows: wrapped(TERMINAL_NEEDS_FULLSCREEN), in: 'transcript' },
        { shows: '◇ manual', in: 'input' },
      ],
    });
    expect(refused.region('screen').join('\n')).not.toMatch(wrapped(TERMINAL_RULES_NOTICE));
    await exitTui(pty);

    const smallRows = MIN_ROWS;
    expect(paneFits(smallRows)).toBe(false);
    const small = await startTui(home, [], { columns: PTY_COLUMNS, rows: smallRows });
    await small.type('/terminal');
    const tooSmall = await small.key('enter', { until: wrapped(TERMINAL_WINDOW_TOO_SMALL) });
    expect(tooSmall.region('screen').join('\n')).not.toMatch(wrapped(TERMINAL_RULES_NOTICE));
    await exitTui(small);
    await proveNothingLeft(home, []);
  });
  it(titleOf('terminal-pane-chord-one-write'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    await pty.press(['ctrlX', 't'], { until: { caretOn: 'Ask anything' } });
    const typedAtOnce = 'echo m$((8+8))';
    const focused = await pty.press(['ctrlX', 't', typedAtOnce], { until: { caretOn: SHELL_PROMPT } });
    expect(focused.rows.join('\n')).not.toContain(typedAtOnce);
    const after = await runInPane(pty, 'echo m$((4+5))', outputRow('m9'));
    const screen = after.rows.join('\n');
    expect(screen).not.toContain(typedAtOnce);
    expect(screen).not.toContain('m16');
    expect(pty.pane().join('\n')).toMatch(/\$ echo m\$\(\(4\+5\)\)$/m);
    await exitTui(pty, ['ctrlX', 't']);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-mouse-off'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const first = await startTui(home);
    expect(await first.written()).toContain(MOUSE_TRACKING_ON);
    await first.type('/tui mouse off');
    await first.key('enter', { until: { lacks: '/tui mouse off', in: 'input' } });
    await exitTui(first);
    const second = await startTui(home);
    await openPane(second);
    const pids = await panePids(home, second);
    await runInPane(second, 'echo m$((5+6))', outputRow('m11'));
    expect(await second.written()).not.toContain(MOUSE_TRACKING_ON);
    await exitTui(second, ['ctrlX', 't']);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-paste'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    const pasted = 'p1\np2';
    await runInPane(pty, 'stty -icrnl; echo r$((2*3)); cat -v; stty icrnl', outputRow('r6'));
    await pty.paste(pasted, { until: { changed: 'terminal' } });
    await pty.key('ctrlD', { until: { shows: outputRow(catV(encodePaste(pasted, { bracketedPaste: false })).repeat(2)), in: 'terminal' } });
    await pty.key('ctrlD', { until: { caretOn: SHELL_PROMPT } });
    await runInPane(pty, "stty -icrnl; printf '\\033[?2004h'; echo r$((3*3)); cat -v; stty icrnl", outputRow('r9'));
    await pty.paste(pasted, { until: { changed: 'terminal' } });
    await pty.key('ctrlD', { until: { shows: outputRow(catV(encodePaste(pasted, { bracketedPaste: true })).repeat(2)), in: 'terminal' } });
    await pty.key('ctrlD', { until: { caretOn: SHELL_PROMPT } });
    await exitTui(pty, ['ctrlX', 't']);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-scroll'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    await runInPane(pty, 'i=1; while [ $i -le 120 ]; do echo n$i; i=$((i+1)); done', outputRow('n120'));
    const bottom = pty.pane();
    await pty.key('shiftPageUp', { until: { lacks: 'n120' } });
    const scrolled = pty.pane();
    expect(scrolled[paneRowsOf(PTY_ROWS) - PANE_BORDER_ROWS - 1]).toBe(bottom[0]);
    await pty.press(['echo m$((6+6))', 'enter'], { until: { shows: outputRow('m12'), in: 'terminal' } });
    await exitTui(pty, ['ctrlX', 't']);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-environment'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const env = cliEnv(home, PANE_SHELL_ENV);
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    const checks: readonly string[] = [
      `[ "$SHELL" = '/bin/sh' ]`,
      `[ "$HOME" = '${home.home}' ]`,
      `[ "$BROWSER" = '${env['BROWSER'] ?? ''}' ]`,
    ];
    for (const [index, check] of checks.entries()) {
      await runInPane(pty, `${check} && echo ok$((${index}+100)) || echo no$((${index}+100))`, new RegExp(`^(?:ok|no)${index + 100}$`, 'm'));
      expect(pty.pane().join('\n')).toMatch(outputRow(`ok${index + 100}`));
    }
    await exitTui(pty, ['ctrlX', 't']);
    await proveNothingLeft(home, pids);
  });

  it(titleOf('terminal-pane-link'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const url = 'https://example.com/momonga-pane-link';
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    const shown = await runInPane(pty, `printf '\\033]8;;${url}\\033\\\\'link$((7*7))'\\033]8;;\\033\\\\\\n'`, outputRow('link49'));
    const row = shown.rows.findIndex((line) => /link49\s*$/.test(line));
    const column = (shown.rows[row] ?? '').indexOf('link49');
    expect(openerCallsOf(home)).toEqual([]);
    await pty.click(row + 1, column + 1);
    await until(() => openerCallsOf(home).length > 0, { deadlineMs: E2E_RUN_COMPLETED_BOUND_MS, description: 'the stand-in browser to record the opened link' });
    const calls = openerCallsOf(home);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toContain(url);
    await exitTui(pty, ['ctrlX', 't']);
    expect(openerCallsOf(home)).toHaveLength(1);
    await proveNothingLeft(home, pids);
  });
  it(titleOf('terminal-pane-scrollback-shown'), { timeout: E2E_TEST_TIMEOUT_MS }, async () => {
    const { home } = await prepare();
    const pty = await startTui(home);
    await openPane(pty);
    const pids = await panePids(home, pty);
    await runInPane(pty, 'echo m$((7+8))', outputRow('m15'));
    await pty.press(['ctrlX', 't', '/tui scrollback'], { until: { shows: '/tui scrollback', in: 'input' } });
    await pty.key('enter', {
      until: [
        { lacks: outputRow('m15') },
        paneGone(pids),
        { lacks: SIDEBAR_SESSIONS_HEADING },
        { shows: 'screen: scrollback', in: 'transcript' },
        { shows: '◇ manual', in: 'input' },
      ],
    });
    expect(pids.every((pid) => processRunning(pid))).toBe(true);
    await pty.type('hello draft');
    await pty.key('ctrlC', { until: { lacks: 'hello draft', in: 'input' } });
    await pty.type('/terminal');
    await pty.key('enter', {
      until: [
        { shows: wrapped(TERMINAL_NEEDS_FULLSCREEN), in: 'transcript' },
        { shows: '◇ manual', in: 'input' },
      ],
    });
    await pty.type('/tui fullscreen');
    await pty.key('enter', { until: { shows: outputRow('m15'), in: 'terminal' } });
    const unfocused = await pty.type('typed after the return');
    expect(unfocused.rows.filter((row) => row.includes('typed after the return'))).toHaveLength(1);
    expect(unfocused.region('input').join('\n')).toContain('typed after the return');
    await pty.key('ctrlC', { until: { lacks: 'typed after the return', in: 'input' } });
    await exitTui(pty);
    await proveNothingLeft(home, pids);
  });
});
