import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MINIMAL_CHILD_PATH, SECRET_STORE_SEARCHED_PROGRAMS, URL_OPENER_PROGRAMS, releaseTargetOf, shortTempBase } from '@momonga/foundation';
import xterm from '@xterm/headless';
import { createFakePrograms, fakeBrowserOf, fakeOpenerRecordOf, readOpenerRecord, removeFakePrograms } from '../../packages/testkit/src/fake-programs.ts';
import { startFakeChatCompletions } from '../../packages/testkit/src/fake-chat-completions.ts';
import type { FakeRoute, FakeScriptedReply, FakeStreamChunk } from '../../packages/testkit/src/fake-chat-completions.ts';
import { RIPGREP_TARGETS, ripgrepCacheDir } from '../ripgrep-release.ts';
import { launchHeadlessChromeCdp, resolveChromeBinary } from './chrome.ts';
import type { CdpClient } from './chrome.ts';
import type { DemoFactorySeedItem, DemoFactorySeedSpec, DemoProjectSpec } from './plan.ts';
import type { BrowserMeta, BrowserSnapshot, CellPoint, CellRect, CellSpan, DemoRecording, RecordedScene, RecordedSegment, TerminalSnapshot } from './recording.ts';
import { DEFAULT_CLICK_ZOOM, DEFAULT_FOCUS_ZOOM, DEFAULT_TYPE_ZOOM, keyChordOf, namesAnAccount } from './steps.ts';
import type { DemoReply, DemoSceneSpec, DemoStep, DemoSurface } from './steps.ts';

export type { CellSpan, DemoRecording, RecordedScene, TerminalSnapshot } from './recording.ts';

export const TERMINAL_COLS = 116;
export const TERMINAL_ROWS = 34;
export const TERMINAL_BG_HEX = '#1f1e2d';
export const TERMINAL_BG_OSC11 = 'rgb:1f1f/1e1e/2d2d';

const STARTUP_BOUND_MS = 30_000;
const WAIT_STEP_BOUND_MS = 25_000;
const WAIT_STEP_POLL_MS = 40;
const STARTUP_POLL_MS = 60;
const SNAPSHOT_INTERVAL_MS = 33;
const RESPONDER_TAIL_LIMIT = 256;
const CURSOR_TAIL_LIMIT = 32;
const STAND_IN_CHECK_TIMEOUT_MS = 10_000;
const TYPE_SETTLE_MS = 240;
const KEY_GAP_MS = 120;
const KEY_AFTER_DEFAULT_MS = 320;
const CLICK_TRAVEL_MS = 620;
const CLICK_TRAVEL_TICK_MS = 31;
const CLICK_PRESS_MS = 90;
const CLICK_AFTER_MS = 380;
const WAIT_DEFAULT_MAX_MS = 700;
const TRUST_TIMEOUT_MS = 30_000;
const DAEMON_STOP_TIMEOUT_MS = 20_000;
const PS_TIMEOUT_MS = 5_000;
const KILL_BOUND_MS = 5_000;
const KILL_POLL_MS = 100;

export type DemoStepReport = { readonly sceneId: string; readonly stepIndex: number; readonly step: DemoStep; readonly screen: readonly string[]; readonly cursor: { readonly x: number; readonly y: number; readonly visible: boolean } };
export type DemoRecordHooks = { readonly afterStep?: (report: DemoStepReport) => void };

const cellsOfCodePoint = (cp: number): number =>
  (cp >= 0x3000 && cp <= 0x30ff) ||
  (cp >= 0x3400 && cp <= 0x9fff) ||
  (cp >= 0xac00 && cp <= 0xd7af) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xff01 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x1f300 && cp <= 0x1faff)
    ? 2
    : 1;

export const cellWidthOf = (text: string): number => [...text].reduce((sum, ch) => sum + cellsOfCodePoint(ch.codePointAt(0) ?? 0), 0);

export const createCursorVisibilityTracker = (): { feed: (chunk: string) => boolean } => {
  let visible = true;
  let tail = '';
  return {
    feed(chunk: string): boolean {
      const text = `${tail}${chunk}`;
      let consumed = 0;
      for (const match of text.matchAll(/\u001b\[\?([\d;]*)([hl])/g)) {
        if ((match[1] ?? '').split(';').includes('25')) visible = match[2] === 'h';
        consumed = match.index + match[0].length;
      }
      const unfinished = /\u001b(?:\[(?:\?[\d;]*)?)?$/.exec(text.slice(consumed));
      tail = unfinished !== null && unfinished[0].length <= CURSOR_TAIL_LIMIT ? unfinished[0] : '';
      return visible;
    },
  };
};

const execFileAsync = promisify(execFile);

export const assertStandInsFirst = async (env: Readonly<Record<string, string>>, bin: string, browser: string): Promise<void> => {
  const programs = [...URL_OPENER_PROGRAMS, ...SECRET_STORE_SEARCHED_PROGRAMS];
  const { stdout } = await execFileAsync('/bin/sh', ['-c', 'printenv BROWSER; for p in "$@"; do command -v "$p" || echo "missing:$p"; done', 'sh', ...programs], {
    env,
    timeout: STAND_IN_CHECK_TIMEOUT_MS,
  });
  const found = stdout.split('\n');
  if (found[0] !== browser) throw new Error(`BROWSER is ${JSON.stringify(found[0] ?? '')}, expected the stand-in ${browser}`);
  programs.forEach((program, index) => {
    const resolved = found[index + 1];
    const expected = path.join(bin, program);
    if (resolved !== expected) throw new Error(`${program} resolves to ${JSON.stringify(resolved ?? '')}, expected the stand-in ${expected}`);
  });
};

export const createTerminalQueryResponder = (): { feed: (chunk: string) => string } => {
  let tail = '';
  const queryMatchers: readonly { readonly re: RegExp; readonly reply: (match: RegExpExecArray) => string }[] = [
    { re: /\u001b\]11;\?(?:\u001b\\|\u0007)/, reply: () => `\u001b]11;${TERMINAL_BG_OSC11}\u001b\\` },
    { re: /\u001b\[\?u/, reply: () => '\u001b[?1u' },
    { re: /\u001b\[\?(\d+)\$p/, reply: (match) => `\u001b[?${match[1] ?? '0'};2$y` },
    { re: /\u001b\[c/, reply: () => '\u001b[?62;22c' },
  ];

  return {
    feed(chunk: string): string {
      if (chunk === '') return '';
      tail += chunk;
      const replies: string[] = [];
      for (;;) {
        let earliest: { index: number; length: number; response: string } | undefined;
        for (const matcher of queryMatchers) {
          const hit = matcher.re.exec(tail);
          if (hit === null) continue;
          if (earliest === undefined || hit.index < earliest.index) {
            earliest = { index: hit.index, length: hit[0].length, response: matcher.reply(hit) };
          }
        }
        if (earliest === undefined) break;
        replies.push(earliest.response);
        tail = `${tail.slice(0, earliest.index)}${tail.slice(earliest.index + earliest.length)}`;
      }
      if (tail.length > RESPONDER_TAIL_LIMIT) {
        tail = tail.slice(-RESPONDER_TAIL_LIMIT);
      }
      return replies.join('');
    },
  };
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

const cellColorCss = (isRgb: boolean, colorValue: number): string => {
  if (colorValue < 0) return '';
  if (isRgb) {
    const r = (colorValue >> 16) & 0xff;
    const g = (colorValue >> 8) & 0xff;
    const b = colorValue & 0xff;
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  }
  return color256ToCss(colorValue & 0xff);
};

const snapshotTerminal = (terminal: xterm.Terminal, tMs: number, cursorVisible: boolean): TerminalSnapshot => {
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
      const fg = cell.isFgDefault() ? '' : cellColorCss(cell.isFgRGB(), cell.getFgColor());
      const bg = cell.isBgDefault() ? '' : cellColorCss(cell.isBgRGB(), cell.getBgColor());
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
    cursor: { x: buffer.cursorX, y: buffer.cursorY, visible: cursorVisible },
  };
};

const screenRows = (terminal: xterm.Terminal): string[] => {
  const buffer = terminal.buffer.active;
  const rows: string[] = [];
  for (let row = 0; row < TERMINAL_ROWS; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    rows.push(line === undefined ? '' : line.translateToString(true));
  }
  return rows;
};

export const accountRowOf = (rows: readonly string[]): string | undefined => rows.find(namesAnAccount)?.trim();

const plainScreenText =(terminal: xterm.Terminal): string => screenRows(terminal).join('\n');

const locateOnScreen = (terminal: xterm.Terminal, label: string, occurrence = 1): CellRect => {
  const buffer = terminal.buffer.active;
  const reusableCell = buffer.getNullCell();
  let seen = 0;
  for (let row = 0; row < TERMINAL_ROWS; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (line === undefined) continue;
    let text = '';
    const startColOfUnit: number[] = [];
    const endColOfUnit: number[] = [];
    for (let col = 0; col < TERMINAL_COLS; col += 1) {
      const cell = line.getCell(col, reusableCell);
      if (cell === undefined) continue;
      const width = cell.getWidth();
      if (width === 0) continue;
      const chars = cell.getChars() || ' ';
      text += chars;
      for (let unit = 0; unit < chars.length; unit += 1) {
        startColOfUnit.push(col);
        endColOfUnit.push(col + width);
      }
    }
    for (let index = text.indexOf(label); index !== -1; index = text.indexOf(label, index + 1)) {
      seen += 1;
      if (seen !== occurrence) continue;
      const col = startColOfUnit[index];
      const end = endColOfUnit[index + label.length - 1];
      if (col === undefined || end === undefined) throw new Error(`cell map of row ${row} does not cover ${JSON.stringify(label)}`);
      return { col, row, cols: end - col, rows: 1 };
    }
  }
  throw new Error(`text ${JSON.stringify(label)} (occurrence ${occurrence}) is not on the screen; found ${seen}\n${plainScreenText(terminal)}`);
};

const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const typingDelayMs = (index: number): number => 26 + ((index * 37 + 11) % 5) * 5;

const sgrMouse = (button: number, point: CellPoint, final: 'M' | 'm'): string => `\u001b[<${button};${point.col + 1};${point.row + 1}${final}`;

export const clickCellOf = (target: CellRect): CellPoint => ({ col: target.col + Math.floor((target.cols - 1) / 2), row: target.row });

type ProductProcess = { readonly pid: number; readonly command: string };

const productProcessesOf = (psOutput: string, homeDir: string): ProductProcess[] => {
  const argument = `--home=${homeDir}`;
  return psOutput.split('\n').flatMap((line) => {
    const parsed = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (parsed?.[1] === undefined || parsed[2] === undefined) return [];
    const command = parsed[2];
    const hasArgument = command.split(argument).slice(1).some((after) => after === '' || after.startsWith(' '));
    return hasArgument ? [{ pid: Number(parsed[1]), command }] : [];
  });
};

export const productPidsOf = (psOutput: string, homeDir: string): number[] => productProcessesOf(psOutput, homeDir).map(({ pid }) => pid);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const listProductProcesses = async (homeDir: string): Promise<ProductProcess[]> => {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,command='], { timeout: PS_TIMEOUT_MS });
  return productProcessesOf(stdout, homeDir);
};

const stopProduct = async (cliBundle: string, env: Readonly<Record<string, string>>, projectDir: string, homeDir: string): Promise<string[]> => {
  const problems: string[] = [];
  try {
    await execFileAsync(process.execPath, [cliBundle, 'daemon', 'stop'], { env, cwd: projectDir, timeout: DAEMON_STOP_TIMEOUT_MS });
  } catch (error) {
    problems.push(`daemon stop failed: ${messageOf(error)}`);
  }
  let remaining: ProductProcess[];
  try {
    remaining = await listProductProcesses(homeDir);
  } catch (error) {
    problems.push(`ps failed: ${messageOf(error)}`);
    return problems;
  }
  for (const { pid, command } of remaining) {
    problems.push(`still running after daemon stop: ${pid} ${command}`);
    try {
      process.kill(pid, 'SIGKILL');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) problems.push(`SIGKILL ${pid} failed: ${messageOf(error)}`);
    }
  }
  const deadline = Date.now() + KILL_BOUND_MS;
  while (remaining.length > 0 && Date.now() < deadline) {
    await sleep(KILL_POLL_MS);
    try {
      remaining = await listProductProcesses(homeDir);
    } catch (error) {
      problems.push(`ps failed: ${messageOf(error)}`);
      return problems;
    }
  }
  for (const { pid, command } of remaining) problems.push(`still running ${KILL_BOUND_MS} ms after SIGKILL: ${pid} ${command}`);
  return problems;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const demoStreamedReply = (text: string, delayMs?: number, reasoning?: string): FakeScriptedReply => {
  const chunks: FakeStreamChunk[] = [];
  if (reasoning !== undefined && reasoning !== '') {
    const rWords = reasoning.match(/\S+\s*/g) ?? [reasoning];
    for (const word of rWords) chunks.push({ delta: { role: 'assistant', reasoning_content: word } });
  }
  const words = text.match(/\S+\s*/g) ?? [text];
  for (const word of words) chunks.push({ delta: { role: 'assistant', content: word } });
  chunks.push({ delta: {}, finishReason: 'stop' });
  return {
    kind: 'stream',
    chunks,
    ...(delayMs === undefined ? {} : { delayMs }),
  };
};

const scriptedReplyOf = (reply: DemoReply, callId: number): FakeScriptedReply => {
  if ('text' in reply) return demoStreamedReply(reply.text, reply.delayMs, reply.reasoning);
  return {
    kind: 'stream',
    ...(reply.delayMs === undefined ? {} : { delayMs: reply.delayMs }),
    chunks: [
      {
        delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_${callId}`, type: 'function', function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] },
        finishReason: 'tool_calls',
      },
    ],
  };
};

const lastUserMessageText = (body: unknown): string => {
  if (typeof body !== 'object' || body === null || !('messages' in body)) return '';
  const messages = (body as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (typeof msg === 'object' && msg !== null && (msg as { role?: unknown }).role === 'user') {
      const content = (msg as { content?: unknown }).content;
      return typeof content === 'string' ? content : JSON.stringify(content ?? '');
    }
  }
  return '';
};

const scriptAndRoutesOfReplies = (replies: readonly DemoReply[]): { script: FakeScriptedReply[]; routes: FakeRoute[] } => {
  let toolCalls = 0;
  const script: FakeScriptedReply[] = [];
  const lastUserRoutes: FakeRoute[] = [];
  const fallbackRoutes: FakeRoute[] = [];
  for (const reply of replies) {
    const callId = 'tool' in reply ? (toolCalls += 1) : 0;
    const scripted = scriptedReplyOf(reply, callId);
    if (reply.match !== undefined) {
      const needle = reply.match;
      lastUserRoutes.push({
        match: (body) => lastUserMessageText(body).includes(needle),
        reply: scripted,
      });
      fallbackRoutes.push({
        match: (body) => JSON.stringify(body).includes(needle),
        reply: scripted,
      });
    } else {
      script.push(scripted);
    }
  }
  return { script, routes: [...lastUserRoutes, ...fallbackRoutes] };
};

const factorySeedRoutesOf = (seed: DemoFactorySeedSpec | undefined): FakeRoute[] => {
  const items = seed?.items ?? [];
  const routes: FakeRoute[] = [];
  items.forEach((item, idx) => {
    const titleNeedle = item.title;
    if (item.stage === 'working') {
      routes.push({
        match: (body) => lastUserMessageText(body).includes(titleNeedle),
        reply: { kind: 'keep-alive', everyMs: 2_000 },
      });
      return;
    }
    if (item.stage === 'live' || item.stage === 'review') {
      const cat = item.category ?? 'tests';
      const replyText =
        item.lane === 'improve'
          ? `Root cause identified for ${item.title}.\n\nFACTORY_RULE_JSON: {"target":"factory/${cat}-seed-${idx + 1}","text":"Guard ${item.title} (${cat}) before reporting green.","scope":"project"}`
          : `Implemented ${item.title} cleanly in isolated git worktree and verified checks pass.`;
      routes.push({
        match: (body) => lastUserMessageText(body).includes(titleNeedle),
        reply: demoStreamedReply(replyText),
      });
    }
  });
  return routes;
};

const SEED_WAIT_BOUND_MS = 30_000;
const SEED_WAIT_POLL_MS = 200;

const seedDemoFactory = async (
  cliBundle: string,
  projectDir: string,
  env: Readonly<Record<string, string>>,
  seed: DemoFactorySeedSpec,
): Promise<void> => {
  const runCliJson = async <T>(args: readonly string[]): Promise<T> => {
    const { stdout } = await execFileAsync(process.execPath, [cliBundle, ...args], {
      cwd: projectDir,
      env,
      timeout: TRUST_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout) as T;
  };

  if (seed.maxConcurrent !== undefined) {
    await execFileAsync(process.execPath, [cliBundle, 'factory', 'config', '--max-concurrent', String(seed.maxConcurrent), '--json'], {
      cwd: projectDir,
      env,
      timeout: TRUST_TIMEOUT_MS,
    });
  }

  for (const bot of seed.bots) {
    const args = ['bot', 'create', bot.name, '--role', bot.role ?? 'specialist', '--instructions', bot.instructions, '--cwd', projectDir, '--json'];
    await execFileAsync(process.execPath, [cliBundle, ...args], { cwd: projectDir, env, timeout: TRUST_TIMEOUT_MS });
  }

  const items = seed.items ?? [];
  if (items.length === 0) return;

  const createSeedItem = async (item: DemoFactorySeedItem): Promise<{ id: string; number: number }> => {
    const sub = item.lane === 'improve' ? 'mistake' : 'add';
    const args = ['factory', sub, item.title];
    if (item.detail !== undefined && item.detail !== '') args.push('--detail', item.detail);
    if (item.category !== undefined) args.push('--category', item.category);
    if (item.bot !== undefined) args.push('--bot', item.bot);
    args.push('--cwd', projectDir, '--json');
    const res = await runCliJson<{ item: { id: string; number: number } }>(args);
    return res.item;
  };

  const waitFactoryStages = async (ids: readonly string[], expectedStage: DemoFactorySeedItem['stage']): Promise<void> => {
    if (ids.length === 0) return;
    const deadline = Date.now() + SEED_WAIT_BOUND_MS;
    while (Date.now() < deadline) {
      const snap = await runCliJson<{ items: Array<{ id: string; number: number; stage: string; lastError?: string }> }>(['factory', 'status', '--json']);
      const matched = ids.map((id) => snap.items.find((it) => it.id === id));
      if (matched.every((it) => it?.stage === expectedStage)) return;
      await sleep(SEED_WAIT_POLL_MS);
    }
    const snap = await runCliJson<{ items: Array<{ id: string; number: number; title: string; stage: string; lastError?: string }> }>(['factory', 'status', '--json']);
    const summary = ids
      .map((id) => {
        const it = snap.items.find((entry) => entry.id === id);
        return it ? `#${it.number} ${it.title}: ${it.stage}${it.lastError ? ` (${it.lastError})` : ''}` : `${id}: missing`;
      })
      .join('; ');
    throw new Error(`timed out waiting for factorySeed items to reach "${expectedStage}": ${summary}`);
  };

  // Phase A: live items (create -> wait review -> approve -> wait live)
  const liveSpecs = items.filter((item) => item.stage === 'live');
  const liveCreated: Array<{ id: string; number: number }> = [];
  for (const item of liveSpecs) liveCreated.push(await createSeedItem(item));
  await waitFactoryStages(liveCreated.map((it) => it.id), 'review');
  for (const it of liveCreated) {
    await execFileAsync(process.execPath, [cliBundle, 'factory', 'approve', String(it.number), '--json'], {
      cwd: projectDir,
      env,
      timeout: TRUST_TIMEOUT_MS,
    });
  }
  await waitFactoryStages(liveCreated.map((it) => it.id), 'live');

  // Phase B: review items (create -> wait review)
  const reviewSpecs = items.filter((item) => item.stage === 'review');
  const reviewCreated: Array<{ id: string; number: number }> = [];
  for (const item of reviewSpecs) reviewCreated.push(await createSeedItem(item));
  await waitFactoryStages(reviewCreated.map((it) => it.id), 'review');

  // Phase C: working items (held open with keep-alive routes -> wait working)
  const workingSpecs = items.filter((item) => item.stage === 'working');
  const workingCreated: Array<{ id: string; number: number }> = [];
  for (const item of workingSpecs) workingCreated.push(await createSeedItem(item));
  await waitFactoryStages(workingCreated.map((it) => it.id), 'working');

  // Phase D: intake items (assigned to busy bots so they stay queued in intake)
  const intakeSpecs = items.filter((item) => item.stage === 'intake');
  const intakeCreated: Array<{ id: string; number: number }> = [];
  for (const item of intakeSpecs) intakeCreated.push(await createSeedItem(item));
  await waitFactoryStages(intakeCreated.map((it) => it.id), 'intake');
};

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

const DEMO_APP_TEST = [
  "import assert from 'node:assert/strict';",
  "import test from 'node:test';",
  '',
  'const trim = (input) => input.trim();',
  '',
  "test('verifiedHandler trims surrounding spaces', () => {",
  "  assert.equal(trim('  momonga  '), 'momonga');",
  '});',
  '',
  "test('verifiedHandler keeps inner spaces', () => {",
  "  assert.equal(trim(' flying squirrel '), 'flying squirrel');",
  '});',
  '',
].join('\n');

const GIT_SETUP_TIMEOUT_MS = 15_000;

const writeProjectFile = (projectDir: string, relPath: string, content: string): void => {
  const resolved = path.resolve(projectDir, relPath);
  const rel = path.relative(projectDir, resolved);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`demo project file path escapes workspace: ${JSON.stringify(relPath)}`);
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, content, 'utf8');
};

const writeDemoProject = async (projectDir: string, project?: DemoProjectSpec): Promise<void> => {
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
  fs.writeFileSync(path.join(projectDir, 'src', 'app.test.mjs'), DEMO_APP_TEST, 'utf8');

  if (project?.files !== undefined) {
    for (const [relPath, content] of Object.entries(project.files)) {
      writeProjectFile(projectDir, relPath, content);
    }
  }

  const gitEnvOf = (): Record<string, string> => ({
    PATH: process.env['PATH'] ?? MINIMAL_CHILD_PATH,
    HOME: projectDir,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Momonga Demo',
    GIT_AUTHOR_EMAIL: 'demo@momongacode.com',
    GIT_COMMITTER_NAME: 'Momonga Demo',
    GIT_COMMITTER_EMAIL: 'demo@momongacode.com',
  });

  if (project?.gitCommit === true) {
    const gitEnv = gitEnvOf();
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: projectDir, env: gitEnv, timeout: GIT_SETUP_TIMEOUT_MS });
    await execFileAsync('git', ['add', '-A'], { cwd: projectDir, env: gitEnv, timeout: GIT_SETUP_TIMEOUT_MS });
    await execFileAsync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'feat: initial auth, api, and billing modules'], {
      cwd: projectDir,
      env: gitEnv,
      timeout: GIT_SETUP_TIMEOUT_MS,
    });
    for (const commit of project.gitCommits ?? []) {
      for (const [relPath, content] of Object.entries(commit.files)) {
        writeProjectFile(projectDir, relPath, content);
      }
      await execFileAsync('git', ['add', '-A'], { cwd: projectDir, env: gitEnv, timeout: GIT_SETUP_TIMEOUT_MS });
      await execFileAsync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', commit.message], {
        cwd: projectDir,
        env: gitEnv,
        timeout: GIT_SETUP_TIMEOUT_MS,
      });
    }
  }

  if (project?.workingTreeEdits !== undefined) {
    for (const [relPath, content] of Object.entries(project.workingTreeEdits)) {
      writeProjectFile(projectDir, relPath, content);
    }
  }
};

const firstClickOrigin = (to: CellPoint): CellPoint => {
  const below = { col: Math.min(TERMINAL_COLS - 2, to.col + 18), row: Math.min(TERMINAL_ROWS - 2, to.row + 6) };
  return below.col === to.col && below.row === to.row ? { col: Math.max(0, to.col - 18), row: Math.max(0, to.row - 6) } : below;
};

type BrowserSurface = 'webui-desktop' | 'webui-mobile';

const WEBUI_VIEWPORTS: Readonly<Record<BrowserSurface, { readonly width: number; readonly height: number; readonly deviceScaleFactor: number; readonly mobile: boolean }>> = {
  'webui-desktop': { width: 1414, height: 730, deviceScaleFactor: 1, mobile: false },
  'webui-mobile': { width: 390, height: 740, deviceScaleFactor: 2, mobile: true },
};

const BROWSER_SAMPLE_MS = 65;

const pointToGridCell = (x: number, y: number, vw: number, vh: number): CellPoint => ({
  col: Math.max(-0.5, Math.min(TERMINAL_COLS - 0.5, (x / vw) * TERMINAL_COLS - 0.5)),
  row: Math.max(-0.5, Math.min(TERMINAL_ROWS - 0.5, (y / vh) * TERMINAL_ROWS - 0.5)),
});

const rectToGridFocus = (rect: { left: number; top: number; width: number; height: number }, vw: number, vh: number): CellRect => {
  const col = Math.max(0, Math.min(TERMINAL_COLS - 1, (rect.left / vw) * TERMINAL_COLS));
  const row = Math.max(0, Math.min(TERMINAL_ROWS - 1, (rect.top / vh) * TERMINAL_ROWS));
  const endCol = Math.max(col + 0.5, Math.min(TERMINAL_COLS, ((rect.left + rect.width) / vw) * TERMINAL_COLS));
  const endRow = Math.max(row + 0.5, Math.min(TERMINAL_ROWS, ((rect.top + rect.height) / vh) * TERMINAL_ROWS));
  return { col, row, cols: endCol - col, rows: endRow - row };
};

type LocatedWebRect = {
  readonly found: true;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly cy: number;
  readonly labelText: string;
};

const evalCdpValue = async <T>(cdp: CdpClient, expression: string): Promise<T> => {
  const res = await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  const exc = res['exceptionDetails'] as { text?: string } | undefined;
  if (exc !== undefined) throw new Error(`browser eval failed: ${exc.text ?? 'unknown error'}`);
  return (res['result'] as { value?: T } | undefined)?.value as T;
};

const locateWebElement = async (
  cdp: CdpClient,
  selector: string | undefined,
  text: string | undefined,
): Promise<LocatedWebRect | undefined> => {
  const expr = `(() => {
    const sel = ${JSON.stringify(selector ?? null)};
    const wantedText = ${JSON.stringify(text ?? null)};
    const candidates = Array.from(document.querySelectorAll(sel || 'button, a, [role="button"], input, textarea, [data-approval-option], .modal-card, .msg, .action-card'));
    const visible = candidates.filter((el) => {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    });
    const matching = wantedText
      ? visible.filter((el) => ((el.innerText || el.textContent || '').includes(wantedText)))
      : visible;
    const pick = wantedText && matching.length > 1
      ? matching.reduce((best, cur) => {
          const br = best.getBoundingClientRect();
          const cr = cur.getBoundingClientRect();
          return cr.width * cr.height < br.width * br.height ? cur : best;
        })
      : matching[0];
    if (!pick) return { found: false };
    let r = pick.getBoundingClientRect();
    if (r.top < 16 || r.bottom > window.innerHeight - 16) {
      pick.scrollIntoView({ block: 'center', behavior: 'instant' });
      r = pick.getBoundingClientRect();
    }
    let cx = r.left + r.width / 2;
    let cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (hit !== pick && !pick.contains(hit)) {
      const probes = [
        [r.left + r.width - Math.min(36, r.width * 0.15), cy],
        [r.left + Math.min(36, r.width * 0.15), cy],
        [cx, r.top + r.height - Math.min(24, r.height * 0.15)],
        [cx, r.top + Math.min(24, r.height * 0.15)],
      ];
      for (const [px, py] of probes) {
        const pHit = document.elementFromPoint(px, py);
        if (pHit === pick || pick.contains(pHit)) {
          cx = px;
          cy = py;
          break;
        }
      }
    }
    return {
      found: true,
      left: r.left,
      top: r.top,
      width: r.width,
      height: r.height,
      cx,
      cy,
      labelText: (pick.innerText || pick.getAttribute('aria-label') || pick.getAttribute('title') || '').trim(),
    };
  })()`;
  const result = await evalCdpValue<LocatedWebRect | { found: false }>(cdp, expr);
  return result.found ? result : undefined;
};

const extractWebUiSessionUrls = async (
  bin: string,
  terminal: xterm.Terminal,
): Promise<{ tokenizedUrl: string; displayUrl: string; lanUrl?: string }> => {
  const calls = readOpenerRecord(fakeOpenerRecordOf(bin));
  let tokenizedUrl: string | undefined;
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const candidate = calls[i]?.args[0];
    if (candidate !== undefined && /^https?:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]+$/i.test(candidate)) {
      tokenizedUrl = candidate;
      break;
    }
  }
  const buffer = terminal.buffer.active;
  const joined: string[] = [];
  for (let y = 0; y < buffer.length; y += 1) {
    const line = buffer.getLine(y);
    if (line === undefined) continue;
    const str = line.translateToString(true);
    if (line.isWrapped && joined.length > 0) joined[joined.length - 1] += str;
    else joined.push(str);
  }
  const fullText = joined.join('\n');
  if (tokenizedUrl === undefined) {
    const hit = /https?:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]+/i.exec(fullText);
    if (hit !== null) tokenizedUrl = hit[0];
  }
  if (tokenizedUrl === undefined) {
    throw new Error('Web UI URL with token was not recorded by the browser stand-in or terminal output');
  }
  const parsed = new URL(tokenizedUrl);
  const token = parsed.hash.replace(/^#token=/, '');
  let displayUrl = `${parsed.origin}/`;
  let lanUrl: string | undefined;

  const probeOrigin = async (origin: string): Promise<{ url?: string; lanUrls?: string[] } | undefined> => {
    try {
      const res = await fetch(`${origin}/api/server-info`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return undefined;
      return (await res.json()) as { url?: string; lanUrls?: string[] };
    } catch {
      return undefined;
    }
  };

  let info = await probeOrigin(parsed.origin);
  if (info === undefined) {
    const candidateIps: string[] = [];
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry.family === 'IPv4' && !entry.internal && entry.address !== '') {
          candidateIps.push(entry.address);
        }
      }
    }
    const lanHit = /LAN:\s+(https?:\/\/(?!127\.0\.0\.1)(?:\d+\.){3}\d+:\d+)/i.exec(fullText);
    const candidateOrigins = [
      ...(lanHit?.[1] !== undefined ? [lanHit[1]] : []),
      ...candidateIps.map((ip) => `http://${ip}:${parsed.port}`),
    ];
    for (const lanOrigin of [...new Set(candidateOrigins)]) {
      const lanInfo = await probeOrigin(lanOrigin);
      if (lanInfo !== undefined) {
        info = lanInfo;
        tokenizedUrl = `${lanOrigin}/#token=${token}`;
        lanUrl = `${lanOrigin}/`;
        break;
      }
    }
  }
  if (info !== undefined) {
    if (typeof info.url === 'string' && info.url !== '') displayUrl = info.url;
    if (Array.isArray(info.lanUrls) && typeof info.lanUrls[0] === 'string' && info.lanUrls[0] !== '') {
      lanUrl = info.lanUrls[0];
    }
  }
  return { tokenizedUrl, displayUrl, ...(lanUrl === undefined ? {} : { lanUrl }) };
};

const runBrowserScene = async (params: {
  readonly cdp: CdpClient;
  readonly spec: DemoSceneSpec;
  readonly surface: BrowserSurface;
  readonly sceneIndex: number;
  readonly tokenizedUrl: string;
  readonly displayUrl: string;
  readonly lanUrl?: string;
  readonly assetsDir: string;
  readonly initialLastClickCell?: CellPoint;
  readonly reuseOpenPage?: boolean;
}): Promise<{ readonly scene: RecordedScene; readonly lastClickCell?: CellPoint }> => {
  const { cdp, spec, surface, sceneIndex, tokenizedUrl, displayUrl, lanUrl, assetsDir, reuseOpenPage = false } = params;
  const vp = WEBUI_VIEWPORTS[surface];

  if (!reuseOpenPage) {
    await cdp.call('Page.navigate', { url: 'about:blank' });
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.deviceScaleFactor,
      mobile: vp.mobile,
    });
    await cdp.call('Emulation.setTouchEmulationEnabled', vp.mobile ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
    await cdp.call('Page.navigate', { url: tokenizedUrl });

    const readyDeadline = Date.now() + STARTUP_BOUND_MS;
    let hydrated = false;
    while (Date.now() < readyDeadline) {
      hydrated = await evalCdpValue<boolean>(
        cdp,
        'Boolean(document.querySelector("#composer-input") && document.body && document.body.innerText.trim().length > 0)',
      );
      if (hydrated) break;
      await sleep(60);
    }
    if (!hydrated) {
      const diag = await evalCdpValue<string>(
        cdp,
        `(async () => {
          const tok = location.hash.startsWith('#token=') ? location.hash.slice(7) : '';
          const sRes = await fetch('/api/auth/session', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({ token: tok }) }).catch((e) => ({ status: String(e) }));
          const sBody = typeof sRes.text === 'function' ? await sRes.text().catch(() => '') : '';
          const cRes = await fetch('/api/auth/check').catch((e) => ({ status: String(e) }));
          return JSON.stringify({ href: location.href, sStatus: sRes.status, sBody, cStatus: cRes.status, text: document.body ? document.body.innerText.slice(0, 400) : '' });
        })()`,
      );
      throw new Error(`Web UI failed to hydrate for scene "${spec.id}" (${surface}); url=${displayUrl}; diag=${diag}`);
    }
    await evalCdpValue<number>(cdp, 'document.fonts.ready.then(() => document.fonts.size)');
    await sleep(250);
  }

  const originMs = Date.now();
  const sceneMs = (): number => Date.now() - originMs;
  const browserSnapshots: BrowserSnapshot[] = [];
  let lastHash = '';
  let captureQueue = Promise.resolve();

  const captureBrowserNow = (tMs?: number): Promise<void> => {
    const task = async (): Promise<void> => {
      const stamp = tMs ?? sceneMs();
      const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
      const b64 = shot['data'];
      if (typeof b64 !== 'string' || b64 === '') return;
      const buf = Buffer.from(b64, 'base64');
      const digest = createHash('sha1').update(buf).digest('hex');
      if (digest === lastHash) return;
      lastHash = digest;
      const filePath = path.join(assetsDir, `web-${sceneIndex}-${String(browserSnapshots.length).padStart(4, '0')}.png`);
      fs.writeFileSync(filePath, buf);
      browserSnapshots.push({ tMs: stamp, imagePath: filePath });
    };
    captureQueue = captureQueue.then(task);
    return captureQueue;
  };

  await captureBrowserNow(0);
  let sampling = true;
  const samplerLoop = (async (): Promise<void> => {
    while (sampling) {
      await sleep(BROWSER_SAMPLE_MS);
      if (!sampling) break;
      await captureBrowserNow();
    }
  })();

  let lastClickCell = params.initialLastClickCell;
  const segments: RecordedSegment[] = [];
  let previousEndMs = 0;

  try {
    for (const [stepIndex, step] of spec.steps.entries()) {
      const startMs = previousEndMs;
      let segment: RecordedSegment;
      try {
        if (step.do === 'hold') {
          await sleep(step.ms);
          await captureBrowserNow();
          segment = { kind: 'hold', startMs, endMs: sceneMs() };
        } else if (step.do === 'waitWeb') {
          const deadline = Date.now() + WAIT_STEP_BOUND_MS;
          let matched = false;
          while (Date.now() < deadline) {
            matched = await evalCdpValue<boolean>(
              cdp,
              `(() => {
                const bodyText = document.body ? document.body.innerText : '';
                const wantText = ${JSON.stringify(step.text ?? null)};
                const wantSel = ${JSON.stringify(step.selector ?? null)};
                const goneText = ${JSON.stringify(step.goneText ?? null)};
                if (goneText !== null) return !bodyText.includes(goneText);
                if (wantText !== null && !bodyText.includes(wantText)) return false;
                if (wantSel !== null) {
                  const el = document.querySelector(wantSel);
                  if (!el) return false;
                  const s = getComputedStyle(el);
                  const r = el.getBoundingClientRect();
                  if (s.display === 'none' || s.visibility === 'hidden' || r.width <= 1 || r.height <= 1) return false;
                }
                return true;
              })()`,
            );
            if (matched) break;
            await sleep(WAIT_STEP_POLL_MS);
          }
          if (!matched) {
            const pagePreview = await evalCdpValue<string>(
              cdp,
              'document.body ? document.body.innerText.slice(0, 1500) : ""',
            );
            throw new Error(`timed out waiting for ${JSON.stringify(step)}\n${pagePreview}`);
          }
          await captureBrowserNow();
          segment = { kind: 'wait', startMs, endMs: sceneMs(), maxMs: step.maxMs ?? WAIT_DEFAULT_MAX_MS };
        } else if (step.do === 'clickWeb') {
          const target = await locateWebElement(cdp, step.selector, step.text);
          if (target === undefined) {
            throw new Error(`element not found for clickWeb selector=${JSON.stringify(step.selector)} text=${JSON.stringify(step.text)}`);
          }
          if (namesAnAccount(target.labelText)) {
            throw new Error(`element ${JSON.stringify(target.labelText)} names an account or sign-in; not clicking`);
          }
          const to = pointToGridCell(target.cx, target.cy, vp.width, vp.height);
          const from = lastClickCell ?? firstClickOrigin(to);
          await sleep(CLICK_TRAVEL_MS);
          await evalCdpValue<void>(
            cdp,
            `(() => {
              const el = document.elementFromPoint(${target.cx}, ${target.cy});
              const pick = (el && (${JSON.stringify(step.selector ?? null)} ? el.closest(${JSON.stringify(step.selector ?? null)}) : el)) || document.querySelector(${JSON.stringify(step.selector ?? 'button')});
              window.__demoClickTarget = pick || el || null;
              window.__demoClickFired = false;
              if (window.__demoClickTarget) {
                window.__demoClickTarget.addEventListener('click', () => { window.__demoClickFired = true; }, { once: true, capture: true });
              }
            })()`,
          );
          const pressMs = sceneMs();
          if (vp.mobile) {
            await cdp.call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: target.cx, y: target.cy }] });
            await sleep(CLICK_PRESS_MS);
            await cdp.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          } else {
            await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.cx, y: target.cy });
            await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.cx, y: target.cy, button: 'left', buttons: 1, clickCount: 1 });
            await sleep(CLICK_PRESS_MS);
            await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.cx, y: target.cy, button: 'left', buttons: 0, clickCount: 1 });
          }
          await sleep(40);
          await evalCdpValue<void>(
            cdp,
            `(() => {
              if (!window.__demoClickFired && window.__demoClickTarget && typeof window.__demoClickTarget.click === 'function') {
                window.__demoClickTarget.click();
              }
              delete window.__demoClickTarget;
              delete window.__demoClickFired;
            })()`,
          );
          await sleep(CLICK_AFTER_MS);
          await captureBrowserNow();
          lastClickCell = to;
          segment = { kind: 'click', startMs, pressMs, endMs: sceneMs(), from, to, zoom: step.zoom ?? 1 };
        } else if (step.do === 'typeWeb') {
          const targetSel = step.selector ?? '#composer-input';
          const target = await locateWebElement(cdp, targetSel, undefined);
          if (target === undefined) {
            throw new Error(`input element ${JSON.stringify(targetSel)} not found`);
          }
          const focus = rectToGridFocus(target, vp.width, vp.height);
          await cdp.call('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.cx, y: target.cy, button: 'left', clickCount: 1 });
          await cdp.call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.cx, y: target.cy, button: 'left', clickCount: 1 });
          await evalCdpValue<void>(cdp, `document.querySelector(${JSON.stringify(targetSel)})?.focus()`);
          await sleep(80);
          for (const [index, ch] of [...step.text].entries()) {
            await cdp.call('Input.insertText', { text: ch });
            await sleep(typingDelayMs(index));
          }
          await sleep(TYPE_SETTLE_MS);
          await captureBrowserNow();
          const endMs = sceneMs();
          if (step.submit !== false) {
            await cdp.call('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
              text: '\r',
            });
            await cdp.call('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: 'Enter',
              code: 'Enter',
              windowsVirtualKeyCode: 13,
            });
            await sleep(120);
            await captureBrowserNow();
          }
          segment = { kind: 'type', startMs, endMs, focus, zoom: step.zoom ?? 1 };
        } else if (step.do === 'focusWeb') {
          const target = await locateWebElement(cdp, step.selector, step.text);
          if (target === undefined) {
            throw new Error(`element not found for focusWeb selector=${JSON.stringify(step.selector)} text=${JSON.stringify(step.text)}`);
          }
          const focus = rectToGridFocus(target, vp.width, vp.height);
          await sleep(step.ms);
          await captureBrowserNow();
          segment = { kind: 'focus', startMs, endMs: sceneMs(), focus, zoom: step.zoom ?? 1.12 };
        } else if (step.do === 'scrollWeb') {
          const sel = step.selector ?? '.transcript-scroll';
          await evalCdpValue<void>(
            cdp,
            `(() => {
              const el = document.querySelector(${JSON.stringify(sel)});
              if (el) {
                el.scrollTop = ${step.to === 'bottom' ? 'el.scrollHeight' : '0'};
                el.dispatchEvent(new Event('scroll'));
              }
            })()`,
          );
          await sleep(150);
          await captureBrowserNow();
          segment = { kind: 'hold', startMs, endMs: sceneMs() };
        } else {
          throw new Error(`unsupported browser step ${(step as { do?: string }).do}`);
        }
      } catch (error) {
        throw new Error(`scene "${spec.id}" step ${stepIndex + 1} ${JSON.stringify(step)}: ${messageOf(error)}`, { cause: error });
      }
      segments.push(segment);
      previousEndMs = segment.endMs;
    }
  } finally {
    sampling = false;
    await samplerLoop;
    await captureBrowserNow();
  }

  const browserMeta: BrowserMeta = {
    surface,
    viewport: { width: vp.width, height: vp.height },
    displayUrl,
    ...(lanUrl === undefined ? {} : { lanUrl }),
  };

  return {
    scene: {
      spec,
      endedAtMs: previousEndMs,
      segments,
      snapshots: [],
      browser: browserMeta,
      browserSnapshots,
    },
    ...(lastClickCell === undefined ? {} : { lastClickCell }),
  };
};

export const recordDemoSession = async (
  repoRoot: string,
  plan: { readonly scenes: readonly DemoSceneSpec[]; readonly replies: readonly DemoReply[]; readonly project?: DemoProjectSpec },
  hooks: DemoRecordHooks = {},
): Promise<DemoRecording> => {
  const cliBundle = path.join(repoRoot, 'packages', 'cli', 'dist', 'main.js');
  const ptyHost = path.join(repoRoot, 'e2e', 'support', 'pty-host.py');
  const pythonBin = fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';

  const tempBase = fs.realpathSync(shortTempBase(process.platform, os.tmpdir()));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tempBase, 'mmd-')));
  const homeDir = root;
  const projectDir = path.join(root, 'demo-app');
  const momongaDir = path.join(homeDir, '.momonga');
  const upstreamSocket = path.join(root, 'u.sock');
  const hasBrowserScenes = plan.scenes.some((scene) => scene.surface !== undefined && scene.surface !== 'terminal');
  let assetsDir: string | undefined = hasBrowserScenes ? fs.realpathSync(fs.mkdtempSync(path.join(tempBase, 'mmd-web-'))) : undefined;

  let fakePrograms: ReturnType<typeof createFakePrograms> | undefined;
  let fakeUpstream: Awaited<ReturnType<typeof startFakeChatCompletions>> | undefined;
  let createdTerminal: xterm.Terminal | undefined;
  let ptyChild: ReturnType<typeof spawn> | undefined;
  let recChromeChild: ReturnType<typeof spawn> | undefined;
  let recChromeCdp: CdpClient | undefined;
  let productStarted: { readonly env: Readonly<Record<string, string>> } | undefined;
  let outcome: { readonly ok: true; readonly recording: DemoRecording } | { readonly ok: false; readonly error: unknown };
  let sampleTimer: ReturnType<typeof setInterval> | undefined;

  try {
    fs.chmodSync(root, 0o700);
    fs.mkdirSync(momongaDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(projectDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(homeDir, '.profile'), "PS1='demo-app $ '\n", 'utf8');
    await writeDemoProject(projectDir, plan.project);

    fakePrograms = createFakePrograms();
    const { bin } = fakePrograms;
    const { script, routes: replyRoutes } = scriptAndRoutesOfReplies(plan.replies);
    const routes = [...factorySeedRoutesOf(plan.project?.factorySeed), ...replyRoutes];
    fakeUpstream = await startFakeChatCompletions({
      scenario: 'tools-ok',
      socketPath: upstreamSocket,
      modelId: 'momonga-demo-model',
      contextWindow: 128_000,
      latencyMs: 35,
      script,
      ...(routes.length === 0 ? {} : { routes }),
    });

    const ripgrepPath = resolveRipgrep(repoRoot);
    if (ripgrepPath !== undefined) {
      const rgLink = path.join(bin, 'rg');
      if (!fs.existsSync(rgLink)) fs.symlinkSync(ripgrepPath, rgLink);
    }
    const nodeLink = path.join(bin, 'node');
    if (!fs.existsSync(nodeLink)) fs.symlinkSync(process.execPath, nodeLink);
    const settings = {
      models: {
        start: 'demo/momonga-demo-model',
        effort: 'medium',
        connections: [
          {
            adapter: 'chat-completions',
            provider: 'demo',
            socketPath: upstreamSocket,
            models: [
              {
                id: 'momonga-demo-model',
                capabilities: {
                  contextWindow: 128_000,
                  maxOutputTokens: 2_048,
                  reasoning: { control: 'reasoning_effort', lowest: 'low' },
                },
              },
            ],
          },
        ],
      },
      sandbox: process.platform === 'darwin' ? 'seatbelt' : 'none',
    };
    fs.writeFileSync(path.join(momongaDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });

    const browserStandIn = fakeBrowserOf(bin);
    const env: Record<string, string> = {
      PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? MINIMAL_CHILD_PATH}`,
      BROWSER: browserStandIn,
      HOME: homeDir,
      TMPDIR: root,
      SHELL: '/bin/sh',
      LANG: 'en_US.UTF-8',
      COLORTERM: 'truecolor',
      TERM: 'xterm-256color',
      TERM_PROGRAM: 'ghostty',
    };

    const terminal = new xterm.Terminal({
      cols: TERMINAL_COLS,
      rows: TERMINAL_ROWS,
      allowProposedApi: true,
      scrollback: 500,
      convertEol: true,
    });
    createdTerminal = terminal;

    await assertStandInsFirst(env, bin, browserStandIn);

    productStarted = { env };
    try {
      await execFileAsync(process.execPath, [cliBundle, 'trust', projectDir, '--set', 'trusted'], { cwd: projectDir, env, timeout: TRUST_TIMEOUT_MS });
    } catch (error) {
      throw new Error(`trust exited: ${messageOf(error)}`, { cause: error });
    }
    if (plan.project?.evolveOracles === true) {
      try {
        await execFileAsync(process.execPath, [cliBundle, 'oracle', 'evolve'], { cwd: projectDir, env, timeout: TRUST_TIMEOUT_MS });
      } catch (error) {
        throw new Error(`oracle evolve exited: ${messageOf(error)}`, { cause: error });
      }
    }
    if (plan.project?.factorySeed !== undefined) {
      try {
        await seedDemoFactory(cliBundle, projectDir, env, plan.project.factorySeed);
      } catch (error) {
        throw new Error(`factorySeed failed: ${messageOf(error)}`, { cause: error });
      }
    }

    ptyChild = spawn(pythonBin, [ptyHost, String(TERMINAL_COLS), String(TERMINAL_ROWS), process.execPath, cliBundle], {
      cwd: projectDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let activeSnapshots: TerminalSnapshot[] | undefined;
    let lastSnapshotKey: string | undefined;
    let sceneOriginMs = Date.now();
    let cursorVisible = true;
    let renderChain = Promise.resolve();
    let ptyStderr = '';
    const responder = createTerminalQueryResponder();
    const cursorTracker = createCursorVisibilityTracker();

    const sceneMs = (): number => Date.now() - sceneOriginMs;

    const record = (tMs: number = sceneMs()): void => {
      if (activeSnapshots === undefined) return;
      const snapshot = snapshotTerminal(terminal, tMs, cursorVisible);
      const key = JSON.stringify({ lines: snapshot.lines, cursor: snapshot.cursor });
      if (key === lastSnapshotKey) return;
      lastSnapshotKey = key;
      activeSnapshots.push(snapshot);
    };

    const captureNow = async (): Promise<void> => {
      await renderChain;
      record();
    };

    const send = (bytes: string): void => {
      ptyChild?.stdin?.write(bytes);
    };

    terminal.onData((answer) => {
      if (ptyChild?.stdin?.writable) ptyChild.stdin.write(answer);
    });

    ptyChild.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      const reply = responder.feed(chunk);
      if (reply !== '' && ptyChild?.stdin?.writable) {
        ptyChild.stdin.write(reply);
      }
      const visibleAfterChunk = cursorTracker.feed(chunk);
      renderChain = renderChain.then(
        () =>
          new Promise<void>((resolve) => {
            terminal.write(chunk, () => {
              cursorVisible = visibleAfterChunk;
              record();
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

    const waitForScreen = async (predicate: (text: string) => boolean, boundMs: number, pollMs: number, description: string): Promise<void> => {
      const deadline = Date.now() + boundMs;
      while (Date.now() < deadline) {
        if (ptyChild?.exitCode !== null && ptyChild?.exitCode !== undefined) {
          await renderChain;
          throw new Error(`PTY exited early (${ptyChild.exitCode}) waiting for ${description}\n${plainScreenText(terminal)}\n${ptyStderr}`);
        }
        await renderChain;
        const text = plainScreenText(terminal);
        if (predicate(text)) return;
        await sleep(pollMs);
      }
      await renderChain;
      throw new Error(`timed out waiting for ${description}\n${plainScreenText(terminal)}`);
    };

    await waitForScreen(
      (text) =>
        (text.includes('◇ manual') || text.includes('◇ acceptEdits') || text.includes('◇ auto')) &&
        text.includes('MomongaCode') &&
        text.includes('What shall we build in demo-app?'),
      STARTUP_BOUND_MS,
      STARTUP_POLL_MS,
      'MomongaCode desktop startup banner',
    );
    await sleep(400);
    await renderChain;
    if (plainScreenText(terminal).includes('/login connects it')) {
      send('\u001b');
      await waitForScreen((text) => !text.includes('/login connects it'), 4_000, STARTUP_POLL_MS, 'dismiss ChatGPT invite line').catch(() => undefined);
      await sleep(250);
    }

    let lastClickCell: CellPoint | undefined;

    const runHold = async (step: Extract<DemoStep, { do: 'hold' }>, startMs: number): Promise<RecordedSegment> => {
      await sleep(step.ms);
      return { kind: 'hold', startMs, endMs: sceneMs() };
    };

    const startCellOfTyping = (at: string | undefined): CellPoint => {
      if (at !== undefined) {
        const located = locateOnScreen(terminal, at);
        return { col: located.col, row: located.row };
      }
      if (!cursorVisible) throw new Error("the terminal's cursor is hidden; a type step here needs at, the text on screen where the typing appears");
      return { col: terminal.buffer.active.cursorX, row: terminal.buffer.active.cursorY };
    };

    const runType = async (step: Extract<DemoStep, { do: 'type' }>, startMs: number): Promise<RecordedSegment> => {
      await renderChain;
      const start = startCellOfTyping(step.at);
      const rowBeforeTyping = accountRowOf(screenRows(terminal));
      if (rowBeforeTyping !== undefined) throw new Error(`not typing: the screen shows ${JSON.stringify(rowBeforeTyping)}, which names an account or a sign-in`);
      for (const [index, character] of [...step.text].entries()) {
        send(character);
        await sleep(typingDelayMs(index));
      }
      await sleep(TYPE_SETTLE_MS);
      await captureNow();
      const endMs = sceneMs();
      if (step.submit !== false) {
        await renderChain;
        const row = accountRowOf(screenRows(terminal));
        if (row !== undefined) throw new Error(`not pressing enter: the screen shows ${JSON.stringify(row)}, which names an account or a sign-in`);
        send('\r');
      }
      return {
        kind: 'type',
        startMs,
        endMs,
        focus: { col: start.col, row: start.row, cols: Math.min(cellWidthOf(step.text), TERMINAL_COLS - start.col), rows: 1 },
        zoom: step.zoom ?? DEFAULT_TYPE_ZOOM,
      };
    };

    const runKey = async (step: Extract<DemoStep, { do: 'key' }>, startMs: number): Promise<RecordedSegment> => {
      const chord = keyChordOf(step.key);
      for (const [index, part] of chord.entries()) {
        if (index > 0) await sleep(KEY_GAP_MS);
        send(part);
      }
      await sleep(step.afterMs ?? KEY_AFTER_DEFAULT_MS);
      await captureNow();
      return { kind: 'key', startMs, endMs: sceneMs() };
    };

    const runClick = async (step: Extract<DemoStep, { do: 'click' }>, startMs: number): Promise<RecordedSegment> => {
      await renderChain;
      const target = locateOnScreen(terminal, step.on, step.occurrence);
      const rowText = screenRows(terminal)[target.row] ?? '';
      if (namesAnAccount(rowText)) throw new Error(`the row ${JSON.stringify(rowText.trim())} names an account or a sign-in; not clicking`);
      const to = clickCellOf(target);
      const from = lastClickCell ?? firstClickOrigin(to);
      let sentCell = from;
      for (let elapsed = CLICK_TRAVEL_TICK_MS; elapsed <= CLICK_TRAVEL_MS; elapsed += CLICK_TRAVEL_TICK_MS) {
        await sleep(CLICK_TRAVEL_TICK_MS);
        const eased = easeInOutCubic(elapsed / CLICK_TRAVEL_MS);
        const cell = { col: Math.round(from.col + (to.col - from.col) * eased), row: Math.round(from.row + (to.row - from.row) * eased) };
        if (cell.col !== sentCell.col || cell.row !== sentCell.row) {
          send(sgrMouse(35, cell, 'M'));
          sentCell = cell;
        }
      }
      send(sgrMouse(35, to, 'M'));
      const pressMs = sceneMs();
      send(sgrMouse(0, to, 'M'));
      await sleep(CLICK_PRESS_MS);
      send(sgrMouse(0, to, 'm'));
      await sleep(CLICK_AFTER_MS);
      await captureNow();
      lastClickCell = to;
      return { kind: 'click', startMs, pressMs, endMs: sceneMs(), from, to, zoom: step.zoom ?? DEFAULT_CLICK_ZOOM };
    };

    const runWait = async (step: Extract<DemoStep, { do: 'wait' }>, startMs: number, sceneId: string): Promise<RecordedSegment> => {
      const { for: appears, gone } = step;
      const predicate = appears !== undefined ? (text: string): boolean => text.includes(appears) : (text: string): boolean => gone !== undefined && !text.includes(gone);
      await waitForScreen(predicate, WAIT_STEP_BOUND_MS, WAIT_STEP_POLL_MS, `${JSON.stringify(step)} in scene "${sceneId}"`);
      return { kind: 'wait', startMs, endMs: sceneMs(), maxMs: step.maxMs ?? WAIT_DEFAULT_MAX_MS };
    };

    const runFocus = async (step: Extract<DemoStep, { do: 'focus' }>, startMs: number): Promise<RecordedSegment> => {
      await renderChain;
      const focus = locateOnScreen(terminal, step.on);
      await sleep(step.ms);
      return { kind: 'focus', startMs, endMs: sceneMs(), focus, zoom: step.zoom ?? DEFAULT_FOCUS_ZOOM };
    };

    const runStep = (step: DemoStep, startMs: number, sceneId: string): Promise<RecordedSegment> => {
      switch (step.do) {
        case 'hold':
          return runHold(step, startMs);
        case 'type':
          return runType(step, startMs);
        case 'key':
          return runKey(step, startMs);
        case 'click':
          return runClick(step, startMs);
        case 'wait':
          return runWait(step, startMs, sceneId);
        case 'focus':
          return runFocus(step, startMs);
        default:
          throw new Error(`terminal step runner received unsupported browser step "${step.do}"`);
      }
    };

    const recordedScenes: RecordedScene[] = [];
    let webUrls: { tokenizedUrl: string; displayUrl: string; lanUrl?: string } | undefined;
    let activeBrowserSurface: BrowserSurface | undefined;

    for (const [sceneIndex, spec] of plan.scenes.entries()) {
      const surface: DemoSurface = spec.surface ?? 'terminal';
      if (surface !== 'terminal') {
        await renderChain;
        if (assetsDir === undefined) {
          throw new Error('browser assetsDir was not initialized');
        }
        if (webUrls === undefined) {
          const calls = readOpenerRecord(fakeOpenerRecordOf(bin));
          const hasTokenUrl = calls.some((call) =>
            call.args.some((arg) => /^https?:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]+$/i.test(arg)),
          );
          if (!hasTokenUrl) {
            for (const ch of '/webui') {
              send(ch);
              await sleep(15);
            }
            send('\r');
            await waitForScreen(
              (text) => text.includes('Press Ctrl+C to stop.'),
              15_000,
              STARTUP_POLL_MS,
              'Web UI startup',
            );
            const openerDeadline = Date.now() + 5_000;
            while (Date.now() < openerDeadline) {
              const recorded = readOpenerRecord(fakeOpenerRecordOf(bin));
              if (
                recorded.some((call) =>
                  call.args.some((arg) => /^https?:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]+$/i.test(arg)),
                )
              ) {
                break;
              }
              await sleep(100);
            }
            await sleep(200);
          }
          webUrls = await extractWebUiSessionUrls(bin, terminal);
        }
        if (recChromeCdp === undefined) {
          const chrome = resolveChromeBinary();
          if (chrome === undefined) {
            throw new Error('Google Chrome / Chromium not found for Web UI recording');
          }
          const recProfile = path.join(root, 'chrome-rec');
          fs.mkdirSync(recProfile, { recursive: true, mode: 0o700 });
          const launched = await launchHeadlessChromeCdp({
            chrome,
            profileDir: recProfile,
            windowWidth: 1414,
            windowHeight: 750,
          });
          recChromeChild = launched.child;
          recChromeCdp = launched.cdp;
        }
        const reuseOpenPage = activeBrowserSurface === surface;
        const browserResult = await runBrowserScene({
          cdp: recChromeCdp,
          spec,
          surface,
          sceneIndex,
          tokenizedUrl: webUrls.tokenizedUrl,
          displayUrl: webUrls.displayUrl,
          ...(webUrls.lanUrl === undefined ? {} : { lanUrl: webUrls.lanUrl }),
          assetsDir,
          ...(lastClickCell === undefined ? {} : { initialLastClickCell: lastClickCell }),
          reuseOpenPage,
        });
        activeBrowserSurface = surface;
        lastClickCell = browserResult.lastClickCell;
        recordedScenes.push(browserResult.scene);
        continue;
      }

      activeBrowserSurface = undefined;
      await renderChain;
      sceneOriginMs = Date.now();
      activeSnapshots = [];
      lastSnapshotKey = undefined;
      record(0);
      const snapshots = activeSnapshots;
      sampleTimer = setInterval(() => record(), SNAPSHOT_INTERVAL_MS);

      try {
        const segments: RecordedSegment[] = [];
        let previousEndMs = 0;
        for (const [stepIndex, step] of spec.steps.entries()) {
          let segment: RecordedSegment;
          try {
            segment = await runStep(step, previousEndMs, spec.id);
          } catch (error) {
            throw new Error(`scene "${spec.id}" step ${stepIndex + 1} ${JSON.stringify(step)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
          }
          segments.push(segment);
          previousEndMs = segment.endMs;
          await renderChain;
          hooks.afterStep?.({
            sceneId: spec.id,
            stepIndex,
            step,
            screen: screenRows(terminal),
            cursor: { x: terminal.buffer.active.cursorX, y: terminal.buffer.active.cursorY, visible: cursorVisible },
          });
        }

        recordedScenes.push({ spec, endedAtMs: previousEndMs, segments, snapshots });
      } finally {
        if (sampleTimer !== undefined) {
          clearInterval(sampleTimer);
          sampleTimer = undefined;
        }
        activeSnapshots = undefined;
      }
    }

    if (webUrls !== undefined) {
      send('\u0003');
      await sleep(250);
    }
    send('\u0004');
    await waitForScreen((text) => text.includes('Press ctrl+d again to exit'), 8_000, STARTUP_POLL_MS, 'ctrl+d exit hint').catch(() => undefined);
    send('\u0004');
    await Promise.race([ptyClosed, sleep(5_000)]);

    const capturedAssetsDir = assetsDir;
    outcome = {
      ok: true,
      recording: {
        cols: TERMINAL_COLS,
        rows: TERMINAL_ROWS,
        scenes: recordedScenes,
        ...(capturedAssetsDir === undefined
          ? {}
          : {
              assetsDir: capturedAssetsDir,
              cleanup: () => {
                fs.rmSync(capturedAssetsDir, { recursive: true, force: true });
              },
            }),
      },
    };
  } catch (error) {
    outcome = { ok: false, error };
  }

  recChromeCdp?.close();
  if (recChromeChild !== undefined && recChromeChild.exitCode === null && recChromeChild.signalCode === null) {
    recChromeChild.kill('SIGKILL');
  }
  if (sampleTimer !== undefined) {
    clearInterval(sampleTimer);
    sampleTimer = undefined;
  }
  if (ptyChild !== undefined && ptyChild.exitCode === null && ptyChild.signalCode === null) {
    ptyChild.kill('SIGKILL');
  }
  createdTerminal?.dispose();
  const problems: string[] = [];
  if (fakeUpstream !== undefined) {
    try {
      await fakeUpstream.close();
    } catch (error) {
      problems.push(`fake model server close failed: ${messageOf(error)}`);
    }
  }
  if (productStarted !== undefined) {
    problems.push(...(await stopProduct(cliBundle, productStarted.env, projectDir, homeDir)));
  }
  if (fakePrograms !== undefined) {
    try {
      removeFakePrograms(fakePrograms.root, fakePrograms.token);
    } catch (error) {
      problems.push(`removing the fake programs failed: ${messageOf(error)}`);
    }
  }
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (error) {
    problems.push(`removing the temporary home failed: ${messageOf(error)}`);
  }
  if (!outcome.ok && assetsDir !== undefined) {
    try {
      fs.rmSync(assetsDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error after failure
    }
  }

  if (!outcome.ok) {
    if (problems.length === 0) throw outcome.error;
    throw new Error(`${messageOf(outcome.error)}\ncleanup: ${problems.join('; ')}`, { cause: outcome.error });
  }
  if (problems.length > 0) throw new Error(`demo recording left the product running: ${problems.join('; ')}`);
  return outcome.recording;
};
