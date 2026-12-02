import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MINIMAL_CHILD_PATH, releaseTargetOf, shortTempBase } from '@momonga/foundation';
import { stopSupervisorHolders } from '@momonga/testkit';
import xterm from '@xterm/headless';
import { createFakePrograms, fakeBrowserOf, removeFakePrograms } from '../../packages/testkit/src/fake-programs.ts';
import { startFakeChatCompletions } from '../../packages/testkit/src/fake-chat-completions.ts';
import type { FakeScriptedReply } from '../../packages/testkit/src/fake-chat-completions.ts';
import { RIPGREP_TARGETS, ripgrepCacheDir } from '../ripgrep-release.ts';
import type { DemoPlan, DemoSceneSpec } from './plan.ts';

export const TERMINAL_COLS = 120;
export const TERMINAL_ROWS = 34;

const STARTUP_BOUND_MS = 30_000;
const SCENE_BOUND_MS = 25_000;
const TYPE_CHAR_DELAY_MS = 28;
const DWELL_AFTER_OUTPUT_MS = 1_400;

export type CellSpan = {
  readonly text: string;
  readonly fg: string;
  readonly bg: string;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly inverse: boolean;
};

export type TerminalSnapshot = {
  readonly tMs: number;
  readonly lines: readonly (readonly CellSpan[])[];
  readonly cursor: { readonly x: number; readonly y: number };
};

export type RecordedScene = {
  readonly spec: DemoSceneSpec;
  readonly startedAtMs: number;
  readonly commandTypedAtMs: number;
  readonly outputSettledAtMs: number;
  readonly endedAtMs: number;
  readonly snapshots: readonly TerminalSnapshot[];
};

export type DemoRecording = {
  readonly cols: number;
  readonly rows: number;
  readonly scenes: readonly RecordedScene[];
};

const ANSI_16: readonly string[] = [
  '#1e222a',
  '#f38ba8',
  '#a6e3a1',
  '#f9e2af',
  '#89b4fa',
  '#cba6f7',
  '#94e2d5',
  '#cdd6f4',
  '#585b70',
  '#f38ba8',
  '#a6e3a1',
  '#f9e2af',
  '#89b4fa',
  '#cba6f7',
  '#94e2d5',
  '#ffffff',
];

const color256ToCss = (index: number): string => {
  if (index < 16) return ANSI_16[index] ?? '#cdd6f4';
  if (index < 232) {
    const offset = index - 16;
    const r = Math.floor(offset / 36);
    const g = Math.floor((offset % 36) / 6);
    const b = offset % 6;
    const channel = (v: number): number => (v === 0 ? 0 : 55 + v * 40);
    return `#${[channel(r), channel(g), channel(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  }
  const gray = 8 + (index - 232) * 10;
  const hex = gray.toString(16).padStart(2, '0');
  return `#${hex}${hex}${hex}`;
};

const cellColorCss = (mode: 'fg' | 'bg', colorMode: number, colorValue: number): string => {
  if (colorMode === 0) return mode === 'fg' ? '' : '';
  if (colorValue < 0) return '';
  if (colorMode === 0x02000000 || (colorValue > 255 && colorMode !== 0x01000000)) {
    const r = (colorValue >> 16) & 0xff;
    const g = (colorValue >> 8) & 0xff;
    const b = colorValue & 0xff;
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  }
  return color256ToCss(colorValue & 0xff);
};

const snapshotTerminal = (terminal: xterm.Terminal, tMs: number): TerminalSnapshot => {
  const buffer = terminal.buffer.active;
  const lines: CellSpan[][] = [];
  const reusableCell = buffer.getNullCell();

  for (let row = 0; row < TERMINAL_ROWS; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (line === undefined) {
      lines.push([]);
      continue;
    }
    const spans: CellSpan[] = [];
    let current: CellSpan | undefined;

    for (let col = 0; col < TERMINAL_COLS; col += 1) {
      const cell = line.getCell(col, reusableCell);
      if (cell === undefined) continue;
      const width = cell.getWidth();
      if (width === 0) continue;
      const chars = cell.getChars() || ' ';
      const fg = cell.isFgDefault() ? '' : cellColorCss('fg', cell.getFgColorMode(), cell.getFgColor());
      const bg = cell.isBgDefault() ? '' : cellColorCss('bg', cell.getBgColorMode(), cell.getBgColor());
      const bold = cell.isBold() !== 0;
      const dim = cell.isDim() !== 0;
      const italic = cell.isItalic() !== 0;
      const underline = cell.isUnderline() !== 0;
      const inverse = cell.isInverse() !== 0;

      if (
        current !== undefined &&
        current.fg === fg &&
        current.bg === bg &&
        current.bold === bold &&
        current.dim === dim &&
        current.italic === italic &&
        current.underline === underline &&
        current.inverse === inverse
      ) {
        current = { ...current, text: `${current.text}${chars}` };
      } else {
        if (current !== undefined) spans.push(current);
        current = { text: chars, fg, bg, bold, dim, italic, underline, inverse };
      }
    }
    if (current !== undefined) spans.push(current);

    while (spans.length > 0) {
      const last = spans[spans.length - 1];
      if (last !== undefined && last.bg === '' && !last.inverse && last.text.trimEnd() === '') {
        spans.pop();
      } else {
        if (last !== undefined && last.bg === '' && !last.inverse) {
          spans[spans.length - 1] = { ...last, text: last.text.trimEnd() };
        }
        break;
      }
    }
    lines.push(spans);
  }

  return {
    tMs,
    lines,
    cursor: { x: buffer.cursorX, y: buffer.cursorY },
  };
};

const plainScreenText = (terminal: xterm.Terminal): string => {
  const buffer = terminal.buffer.active;
  const rows: string[] = [];
  for (let row = 0; row < TERMINAL_ROWS; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    rows.push(line === undefined ? '' : line.translateToString(true));
  }
  return rows.join('\n');
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const demoTextReply = (text: string): FakeScriptedReply => ({
  kind: 'stream',
  chunks: [{ delta: { role: 'assistant', content: text } }, { delta: {}, finishReason: 'stop' }],
});

const resolveRipgrep = (repoRoot: string): string | undefined => {
  const target = releaseTargetOf(process.platform, process.arch);
  if (target !== undefined) {
    const member = RIPGREP_TARGETS[target].memberPath.split('/');
    const localPinned = path.join(repoRoot, '.cache', 'ripgrep', ...member);
    if (fs.existsSync(localPinned)) return localPinned;
    const configuredPinned = path.join(ripgrepCacheDir, ...member);
    if (fs.existsSync(configuredPinned)) return configuredPinned;
  }
  const pathDirs = (process.env['PATH'] ?? '').split(path.delimiter);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, 'rg');
    if (dir !== '' && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
};

const writeDemoProject = (projectDir: string): void => {
  fs.mkdirSync(path.join(projectDir, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(projectDir, '.claude', 'settings.json'),
    `${JSON.stringify(
      {
        permissions: {
          allow: ['Bash(git:*)', 'Read(src/**)'],
          deny: ['Bash(git push --force:*)', 'Read(.env*)'],
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(projectDir, 'src', 'app.ts'),
    ['export const verifiedHandler = (input: string): string => {', '  return input.trim();', '};', ''].join('\n'),
    'utf8',
  );
};

export const recordDemoSession = async (repoRoot: string, plan: DemoPlan): Promise<DemoRecording> => {
  const cliBundle = path.join(repoRoot, 'packages', 'cli', 'dist', 'main.js');
  const ptyHost = path.join(repoRoot, 'e2e', 'support', 'pty-host.py');
  const pythonBin = fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';

  const tempBase = fs.realpathSync(shortTempBase(process.platform, os.tmpdir()));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tempBase, 'mmd-')));
  fs.chmodSync(root, 0o700);
  const homeDir = root;
  const projectDir = path.join(root, 'demo-app');
  const momongaDir = path.join(homeDir, '.momonga');
  const upstreamSocket = path.join(root, 'u.sock');
  fs.mkdirSync(momongaDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(projectDir, { recursive: true, mode: 0o700 });
  writeDemoProject(projectDir);

  const fakePrograms = createFakePrograms();
  const fakeUpstream = await startFakeChatCompletions({
    scenario: 'tools-ok',
    socketPath: upstreamSocket,
    modelId: 'momonga-demo-model',
    contextWindow: 32_768,
    script: [
      demoTextReply('src/app.ts exports verifiedHandler, trimming input cleanly inside the sandbox boundary.'),
      demoTextReply('Ready.'),
    ],
  });

  const ripgrepPath = resolveRipgrep(repoRoot);
  const settings = {
    models: {
      start: 'demo/momonga-demo-model',
      connections: [
        {
          adapter: 'chat-completions',
          provider: 'demo',
          socketPath: upstreamSocket,
          models: [
            {
              id: 'momonga-demo-model',
              capabilities: { contextWindow: 32_768, maxOutputTokens: 2_048 },
            },
          ],
        },
      ],
    },
    sandbox: process.platform === 'darwin' ? 'seatbelt' : 'none',
    ...(ripgrepPath === undefined ? {} : { tools: { ripgrep: ripgrepPath } }),
  };
  fs.writeFileSync(path.join(momongaDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });

  const env: Record<string, string> = {
    PATH: `${fakePrograms.bin}${path.delimiter}${process.env['PATH'] ?? MINIMAL_CHILD_PATH}`,
    BROWSER: fakeBrowserOf(fakePrograms.bin),
    HOME: homeDir,
    TMPDIR: root,
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
  };

  let ptyChild: ReturnType<typeof spawn> | undefined;
  const terminal = new xterm.Terminal({
    cols: TERMINAL_COLS,
    rows: TERMINAL_ROWS,
    allowProposedApi: true,
    scrollback: 500,
    convertEol: true,
  });

  try {
    // Pre-trust throwaway project so TUI opens directly on the startup banner
    await new Promise<void>((resolve, reject) => {
      const trust = spawn(process.execPath, [cliBundle, 'trust', projectDir, '--set', 'trusted'], {
        cwd: projectDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let errText = '';
      trust.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        errText += chunk;
      });
      trust.once('error', reject);
      trust.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`trust exited ${code}: ${errText}`))));
    });

    ptyChild = spawn(pythonBin, [ptyHost, String(TERMINAL_COLS), String(TERMINAL_ROWS), process.execPath, cliBundle], {
      cwd: projectDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let activeSnapshots: TerminalSnapshot[] | undefined;
    let sceneOriginMs = Date.now();
    let renderChain = Promise.resolve();
    let ptyStderr = '';

    const captureNow = async (): Promise<void> => {
      await renderChain;
      if (activeSnapshots !== undefined) {
        activeSnapshots.push(snapshotTerminal(terminal, Date.now() - sceneOriginMs));
      }
    };

    terminal.onData((answer) => {
      if (ptyChild?.stdin?.writable) ptyChild.stdin.write(answer);
    });

    ptyChild.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      renderChain = renderChain.then(
        () =>
          new Promise<void>((resolve) => {
            terminal.write(chunk, () => {
              if (activeSnapshots !== undefined) {
                activeSnapshots.push(snapshotTerminal(terminal, Date.now() - sceneOriginMs));
              }
              resolve();
            });
          }),
      );
    });

    ptyChild.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      ptyStderr += chunk;
    });

    const ptyClosed = new Promise<number | null>((resolve) => {
      ptyChild?.once('close', (code) => resolve(code));
    });

    const waitForScreen = async (predicate: (text: string) => boolean, boundMs: number, description: string): Promise<void> => {
      const deadline = Date.now() + boundMs;
      while (Date.now() < deadline) {
        if (ptyChild?.exitCode !== null && ptyChild?.exitCode !== undefined) {
          await renderChain;
          throw new Error(`PTY exited early (${ptyChild.exitCode}) waiting for ${description}\n${plainScreenText(terminal)}\n${ptyStderr}`);
        }
        await renderChain;
        const text = plainScreenText(terminal);
        if (predicate(text)) return;
        await sleep(60);
      }
      await renderChain;
      throw new Error(`timed out waiting for ${description}\n${plainScreenText(terminal)}`);
    };

    const typeCommand = async (command: string): Promise<void> => {
      for (const ch of command) {
        ptyChild?.stdin?.write(ch);
        await sleep(TYPE_CHAR_DELAY_MS);
      }
      await captureNow();
    };

    await waitForScreen(
      (text) => text.includes('◇ manual') && text.includes('MomongaCode') && text.includes('What shall we build in demo-app?'),
      STARTUP_BOUND_MS,
      'MomongaCode desktop startup banner',
    );
    await sleep(300);

    const sendNavKey = async (nav: 'up' | 'down' | 'left' | 'right' | 'enter' | 'escape' | 'ctrlX_s'): Promise<void> => {
      if (nav === 'ctrlX_s') {
        ptyChild?.stdin?.write('\u0018');
        await sleep(120);
        ptyChild?.stdin?.write('s');
        return;
      }
      const navBytes: Record<'up' | 'down' | 'left' | 'right' | 'enter' | 'escape', string> = {
        up: '\u001b[A',
        down: '\u001b[B',
        right: '\u001b[C',
        left: '\u001b[D',
        enter: '\r',
        escape: '\u001b',
      };
      ptyChild?.stdin?.write(navBytes[nav]);
    };

    const recordedScenes: RecordedScene[] = [];

    for (const spec of plan.scenes) {
      sceneOriginMs = Date.now();
      activeSnapshots = [];
      await captureNow();

      if (spec.preHoldMs !== undefined && spec.preHoldMs > 0) {
        await sleep(spec.preHoldMs);
        await captureNow();
      }

      let commandTypedAtMs: number;
      if (spec.keySequence !== undefined && spec.keySequence.length > 0) {
        for (const nav of spec.keySequence) {
          await sendNavKey(nav);
          await sleep(350);
          await captureNow();
        }
        commandTypedAtMs = Date.now() - sceneOriginMs;
      } else {
        await typeCommand(spec.command ?? '');
        commandTypedAtMs = Date.now() - sceneOriginMs;
        ptyChild.stdin?.write('\r');
      }

      await waitForScreen((text) => text.includes(spec.waitFor), SCENE_BOUND_MS, `scene ${spec.id} output (${spec.waitFor})`);
      let outputSettledAtMs = Date.now() - sceneOriginMs;
      await sleep(DWELL_AFTER_OUTPUT_MS);
      await captureNow();

      if (spec.pressKeysAfter !== undefined) {
        for (const nav of spec.pressKeysAfter) {
          await sendNavKey(nav);
          await sleep(280);
          await captureNow();
        }
        await sleep(600);
        await captureNow();
      }

      if (spec.closeKey === 'escape') {
        ptyChild.stdin?.write('\u001b');
        await waitForScreen((text) => text.includes('◇ manual') && !text.includes(spec.waitFor), 8_000, `close ${spec.id}`);
        await sleep(250);
        await captureNow();
      }

      if (spec.followUp !== undefined) {
        await typeCommand(spec.followUp.command);
        ptyChild.stdin?.write('\r');
        await waitForScreen((text) => text.includes(spec.followUp!.waitFor), SCENE_BOUND_MS, `scene ${spec.id} followUp (${spec.followUp.waitFor})`);
        outputSettledAtMs = Date.now() - sceneOriginMs;
        await sleep(DWELL_AFTER_OUTPUT_MS);
        await captureNow();
        if (spec.followUp.closeKey === 'escape') {
          ptyChild.stdin?.write('\u001b');
          await waitForScreen((text) => text.includes('◇ manual') && !text.includes(spec.followUp!.waitFor), 8_000, `close ${spec.followUp.waitFor}`);
          await sleep(250);
          await captureNow();
        }
      }

      const endedAtMs = Date.now() - sceneOriginMs;
      recordedScenes.push({
        spec,
        startedAtMs: 0,
        commandTypedAtMs,
        outputSettledAtMs,
        endedAtMs,
        snapshots: activeSnapshots,
      });
      activeSnapshots = undefined;
    }

    // Clean exit
    ptyChild.stdin?.write('\u0004');
    await waitForScreen((text) => text.includes('Press ctrl+d again to exit'), 8_000, 'ctrl+d exit hint').catch(() => undefined);
    ptyChild.stdin?.write('\u0004');
    await Promise.race([ptyClosed, sleep(5_000)]);

    return {
      cols: TERMINAL_COLS,
      rows: TERMINAL_ROWS,
      scenes: recordedScenes,
    };
  } finally {
    if (ptyChild !== undefined && ptyChild.exitCode === null && ptyChild.signalCode === null) {
      ptyChild.kill('SIGKILL');
    }
    terminal.dispose();
    await fakeUpstream.close().catch(() => undefined);
    await stopSupervisorHolders(homeDir).catch(() => undefined);
    try {
      removeFakePrograms(fakePrograms.root, fakePrograms.token);
    } catch {
      // best-effort cleanup
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
};
