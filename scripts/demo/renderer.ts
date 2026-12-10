import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { GIF_FPS, GIF_HEIGHT, GIF_WIDTH } from './plan.ts';
import type { DemoPlan } from './plan.ts';
import { buildSceneTrack } from './camera.ts';
import type { DemoRecording } from './recording.ts';

export { GIF_FPS, GIF_HEIGHT, GIF_WIDTH };

const execFileAsync = promisify(execFile);

export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;

const OUTRO_FRAMES = 100;
const EVAL_CARD_DEFAULT_SEC = 4.6;
const XFADE_FRAMES = 10;
const CANVAS_SUPERSAMPLE = 2;
const CHROME_READY_TIMEOUT_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 180_000;

export class RendererToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RendererToolError';
  }
}

const DEFAULT_CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
] as const;

export const resolveChromeBinary = (env: Readonly<Record<string, string | undefined>> = process.env): string | undefined => {
  const override = env['CHROME_PATH'];
  if (override !== undefined && override !== '' && fs.existsSync(override)) return override;
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
    for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
      if (dir === '') continue;
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return undefined;
};

export const resolveFfmpegBinary = (env: Readonly<Record<string, string | undefined>> = process.env): string | undefined => {
  const override = env['FFMPEG_PATH'];
  if (override !== undefined && override !== '' && fs.existsSync(override)) return override;
  for (const dir of (env['PATH'] ?? '').split(path.delimiter)) {
    if (dir === '') continue;
    const full = path.join(dir, 'ffmpeg');
    if (fs.existsSync(full)) return full;
  }
  return undefined;
};

export const assertRenderToolsAvailable = (env: Readonly<Record<string, string | undefined>> = process.env): { chrome: string; ffmpeg: string } => {
  const chrome = resolveChromeBinary(env);
  const ffmpeg = resolveFfmpegBinary(env);
  if (chrome === undefined) {
    throw new RendererToolError('Google Chrome / Chromium not found. Set CHROME_PATH or install Google Chrome.');
  }
  if (ffmpeg === undefined) {
    throw new RendererToolError('ffmpeg not found on PATH. Install ffmpeg (e.g. brew install ffmpeg).');
  }
  return { chrome, ffmpeg };
};

const escapeHtml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const fontFaceCss = (): string => {
  const homeFonts = path.join(os.homedir(), 'Library', 'Fonts');
  const faces: { file: string; weight: number }[] = [
    { file: path.join(homeFonts, 'JetBrainsMonoNerdFont-Regular.ttf'), weight: 400 },
    { file: path.join(homeFonts, 'JetBrainsMonoNerdFont-Medium.ttf'), weight: 500 },
    { file: path.join(homeFonts, 'JetBrainsMonoNerdFont-Bold.ttf'), weight: 700 },
  ];
  return faces
    .filter((entry) => fs.existsSync(entry.file))
    .map(
      (entry) => `@font-face {
  font-family: "JetBrainsMono Nerd Font";
  src: url("${pathToFileURL(entry.file).href}") format("truetype");
  font-weight: ${entry.weight};
  font-style: normal;
}`,
    )
    .join('\n');
};

const evalCardMarkup = (card: DemoPlan['evalCard']): string => {
  if (card === undefined) return '';
  const header = ['Arm', 'Strict pass', 'Tests pass', 'Stage 1 catches', 'Backtest FP'];
  const headRow = `<div class="eval-row head eval-item">${header.map((text) => `<span>${escapeHtml(text)}</span>`).join('')}</div>`;
  const bodyRows = card.rows
    .map(
      (row) =>
        `<div class="eval-row eval-item${row.highlight === true ? ' highlight' : ''}"><span>${escapeHtml(row.label)}</span>` +
        [row.strictPass, row.testsPass, row.stage1Catches, row.backtestFp].map((text) => `<span class="eval-cell-num">${escapeHtml(text)}</span>`).join('') +
        '</div>',
    )
    .join('\n          ');
  return `<div class="eval-layer" id="eval-layer">
          <div class="eval-title eval-item">${escapeHtml(card.title)}</div>
          <div class="eval-sub eval-item">${escapeHtml(card.subtitle)}</div>
          ${headRow}
          ${bodyRows}
          <div class="eval-callout eval-item">${escapeHtml(card.callout)}</div>
          <div class="eval-foot eval-item">${escapeHtml(card.footnote)}</div>
        </div>`;
};

export const buildCompositorHtml = (plan: DemoPlan, recording: DemoRecording): string => {
  const scenes = recording.scenes.map((scene) => {
    const track = buildSceneTrack(scene, { cols: recording.cols, rows: recording.rows }, VIDEO_FPS);
    return { badge: scene.spec.badge, snapshots: scene.snapshots, frames: track.frames, snapshot: track.snapshot, camera: track.camera, pointer: track.pointer };
  });
  const payloadJson = JSON.stringify({
    version: plan.version,
    showVersion: plan.showVersion,
    lang: plan.lang,
    title: plan.title,
    subtitle: plan.subtitle,
    highlights: plan.highlights,
    installCommand: plan.installCommand,
    launchCommand: plan.launchCommand,
    websiteUrl: plan.websiteUrl,
    cols: recording.cols,
    rows: recording.rows,
    scenes,
    supersample: CANVAS_SUPERSAMPLE,
    outroFrames: OUTRO_FRAMES,
    xfadeFrames: XFADE_FRAMES,
    fps: VIDEO_FPS,
    evalCard: plan.evalCard === undefined ? null : { badge: plan.evalCard.badge, durationSec: plan.evalCard.durationSec ?? EVAL_CARD_DEFAULT_SEC },
  }).replaceAll('<', '\\u003c');

  const featureLine = escapeHtml(plan.highlights.join('  ·  '));
  const outroTitle = plan.showVersion ? `${plan.title} v${plan.version}` : plan.title;
  const evalCardHtml = evalCardMarkup(plan.evalCard);

  return `<!doctype html>
<html lang="${plan.lang}">
<head>
<meta charset="utf-8" />
<style>
  ${fontFaceCss()}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${VIDEO_WIDTH}px;
    height: ${VIDEO_HEIGHT}px;
    overflow: hidden;
    background: #06090f;
    color: #e6edf3;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Hiragino Sans", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: relative;
    width: 1920px;
    height: 1080px;
    background: #06090f;
    transform-origin: 0 0;
  }
  .pointer {
    position: absolute;
    left: 0;
    top: 0;
    width: 0;
    height: 0;
    opacity: 0;
    pointer-events: none;
    transform-origin: 0 0;
  }
  .pointer svg {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    filter: drop-shadow(0 2px 3px rgba(0, 0, 0, 0.45));
  }
  .pointer-ripple {
    position: absolute;
    left: 0;
    top: 0;
    width: 12px;
    height: 12px;
    border: 3px solid #ffffff;
    border-radius: 50%;
    opacity: 0;
    pointer-events: none;
    transform: translate(-50%, -50%);
  }
  .app-window {
    position: absolute;
    left: 76px;
    top: 46px;
    width: 1768px;
    height: 988px;
    border-radius: 16px;
    background: #1f1e2d;
    border: 1px solid #2e2d42;
    box-shadow: 0 0 0 1px #141320;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .titlebar {
    position: relative;
    height: 50px;
    flex-shrink: 0;
    border-bottom: 1px solid #2c2b3f;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 23px;
    background: #181724;
  }
  .traffic-group {
    display: flex;
    align-items: center;
    gap: 8px;
    z-index: 1;
  }
  .traffic { width: 14px; height: 14px; border-radius: 50%; }
  .traffic.red { background: #e06c75; }
  .traffic.yellow { background: #e5c07b; }
  .traffic.green { background: #98c379; }
  .titlebar-center {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 18px;
    font-weight: 500;
    color: #b3becd;
    letter-spacing: -0.01em;
  }
  .titlebar-pill {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 14px;
    font-weight: 500;
    color: #7cc4fa;
    background: #232236;
    border: 1px solid #353450;
    border-radius: 8px;
    padding: 5px 12px;
    z-index: 1;
  }
  .window-content {
    position: relative;
    flex: 1;
    width: 1768px;
    height: 938px;
    padding: 0;
    overflow: hidden;
    background: #1f1e2d;
  }
  .term-canvas {
    position: absolute;
    inset: 0;
    width: 1768px;
    height: 938px;
    display: block;
  }
  .eval-layer {
    position: absolute;
    inset: 0;
    background: #1f1e2d;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
  }
  .eval-title {
    font-size: 46px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #e6edf3;
    margin-bottom: 10px;
    text-align: center;
  }
  .eval-sub {
    font-size: 22px;
    font-weight: 400;
    color: #b3becd;
    margin-bottom: 34px;
    text-align: center;
  }
  .eval-row {
    display: grid;
    grid-template-columns: 560px 220px 220px 280px 280px;
    align-items: center;
    width: 1560px;
    height: 66px;
    margin-bottom: 10px;
    padding: 0 24px;
    border-radius: 12px;
    background: #262538;
    border: 2px solid #383752;
    font-size: 26px;
    color: #e6edf3;
  }
  .eval-row.head {
    height: 48px;
    background: transparent;
    border-color: transparent;
    font-size: 18px;
    font-weight: 500;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #7a869a;
  }
  .eval-row.highlight {
    background: #173324;
    border-color: #7ee787;
    color: #e6edf3;
  }
  .eval-cell-num {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-weight: 700;
    font-size: 30px;
  }
  .eval-row.highlight .eval-cell-num { color: #7ee787; }
  .eval-callout {
    width: 1560px;
    margin-top: 16px;
    padding: 20px 28px;
    border-radius: 12px;
    background: #262538;
    border-left: 6px solid #7cc4fa;
    font-size: 24px;
    line-height: 1.4;
    color: #e6edf3;
  }
  .eval-foot {
    margin-top: 22px;
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 18px;
    color: #7a869a;
  }
  .outro-layer {
    position: absolute;
    inset: 0;
    background: #1f1e2d;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
  }
  .mascot-card {
    width: 248px;
    height: 210px;
    border-radius: 18px;
    background: #262538;
    border: 2px solid #383752;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 34px;
  }
  .mascot-canvas {
    width: 248px;
    height: 210px;
    display: block;
  }
  .outro-title {
    font-size: 66px;
    font-weight: 700;
    letter-spacing: -0.025em;
    color: #e6edf3;
    margin-bottom: 14px;
  }
  .outro-sub {
    font-size: 28px;
    font-weight: 400;
    color: #b3becd;
    margin-bottom: 18px;
  }
  .outro-feat {
    font-size: 22px;
    font-weight: 500;
    color: #7cc4fa;
    margin-bottom: 42px;
  }
  .install-box {
    width: 780px;
    height: 76px;
    border-radius: 14px;
    background: #262538;
    border: 2px solid #383752;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 16px 0 32px;
    margin-bottom: 30px;
  }
  .install-cmd {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 21px;
    font-weight: 500;
    color: #e6edf3;
    white-space: pre;
  }
  .copy-btn {
    width: 46px;
    height: 46px;
    border-radius: 8px;
    background: #2e2d42;
    border: 1px solid #444260;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .copy-btn.copied {
    background: #173324;
    border: 2px solid #7ee787;
  }
  .outro-url {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 22px;
    color: #7cc4fa;
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="app-window">
      <div class="titlebar">
        <div class="traffic-group">
          <span class="traffic red"></span>
          <span class="traffic yellow"></span>
          <span class="traffic green"></span>
        </div>
        <div class="titlebar-center">${escapeHtml(plan.title)}</div>
        <div class="titlebar-pill" id="titlebar-pill"></div>
      </div>

      <div class="window-content">
        <canvas class="term-canvas" id="canvas-a" width="${1768 * CANVAS_SUPERSAMPLE}" height="${938 * CANVAS_SUPERSAMPLE}"></canvas>
        <canvas class="term-canvas" id="canvas-b" width="${1768 * CANVAS_SUPERSAMPLE}" height="${938 * CANVAS_SUPERSAMPLE}" style="opacity:0"></canvas>

        ${evalCardHtml}
        <div class="outro-layer" id="outro-layer">
          <div class="mascot-card" id="outro-el-0">
            <canvas class="mascot-canvas" id="mascot-canvas" width="248" height="210"></canvas>
          </div>
          <div class="outro-title" id="outro-el-1">${escapeHtml(outroTitle)}</div>
          <div class="outro-sub" id="outro-el-2">${escapeHtml(plan.subtitle)}</div>
          <div class="outro-feat" id="outro-el-3">${featureLine}</div>
          <div class="install-box" id="outro-el-4">
            <span class="install-cmd">${escapeHtml(plan.installCommand)}</span>
            <div class="copy-btn" id="copy-btn"></div>
          </div>
          <div class="outro-url" id="outro-el-5">${escapeHtml(plan.websiteUrl)}</div>
        </div>
      </div>
    </div>
    <div class="pointer-ripple" id="pointer-ripple"></div>
    <div class="pointer" id="pointer"><svg width="15" height="26" viewBox="0 0 15 26"><path d="M0 0 L0 21.5 L5.2 16.6 L8.6 24.6 L12.2 23.1 L8.9 15.3 L15.6 15.3 Z" fill="#ffffff" stroke="#14131f" stroke-width="1.5" stroke-linejoin="round"/></svg></div>
  </div>

<script>
const DATA = ${payloadJson};
const stage = document.querySelector('.stage');
const pointerEl = document.getElementById('pointer');
const rippleEl = document.getElementById('pointer-ripple');
const canvasA = document.getElementById('canvas-a');
const canvasB = document.getElementById('canvas-b');
const outroLayer = document.getElementById('outro-layer');
const evalLayer = document.getElementById('eval-layer');
const evalItems = Array.from(document.querySelectorAll('.eval-item'));
const titlebarPill = document.getElementById('titlebar-pill');
const mascotCanvas = document.getElementById('mascot-canvas');
const copyBtn = document.getElementById('copy-btn');
const outroItems = [0, 1, 2, 3, 4, 5].map((idx) => document.getElementById('outro-el-' + idx));

const COPY_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="9" y="5" width="10" height="10" rx="2" stroke="#b3becd" stroke-width="1.8"/><rect x="5" y="9" width="10" height="10" rx="2" fill="#2e2d42" stroke="#b3becd" stroke-width="1.8"/></svg>';
const CHECK_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#7ee787" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const TERMINAL_BG = '#1f1e2d';
const TERMINAL_FG = '#e6edf3';
const MONO_FONT_FAMILY = '"JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace';
const CELL_WIDTH = 1768 / DATA.cols;
const CELL_HEIGHT = 938 / DATA.rows;

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);

const charCells = (ch) => {
  const cp = ch.codePointAt(0) || 0;
  if (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff)
  ) {
    return 2;
  }
  return 1;
};

const SHADE_ALPHA = {
  '░': 0.22,
  '▒': 0.45,
  '▓': 0.72,
};

const drawBlockOrShade = (ctx, ch, x0, y0, x1, y1, color, dimAlpha) => {
  const xm = Math.round((x0 + x1) / 2);
  const ym = Math.round((y0 + y1) / 2);
  const w = x1 - x0;
  const h = y1 - y0;
  ctx.fillStyle = color;
  if (ch === '▄') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(x0, ym, w, y1 - ym);
    return true;
  }
  if (ch === '▀') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(x0, y0, w, ym - y0);
    return true;
  }
  if (ch === '█') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(x0, y0, w, h);
    return true;
  }
  if (ch === '▗') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(xm, ym, x1 - xm, y1 - ym);
    return true;
  }
  if (ch === '▖') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(x0, ym, xm - x0, y1 - ym);
    return true;
  }
  if (ch === '▝') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(xm, y0, x1 - xm, ym - y0);
    return true;
  }
  if (ch === '▘') {
    ctx.globalAlpha = dimAlpha;
    ctx.fillRect(x0, y0, xm - x0, ym - y0);
    return true;
  }
  const shade = SHADE_ALPHA[ch];
  if (shade !== undefined) {
    ctx.globalAlpha = shade * dimAlpha;
    ctx.fillRect(x0, y0, w, h);
    return true;
  }
  return false;
};

const BOX_CHARS = new Set(['─', '│', '┌', '┐', '└', '┘', '╭', '╮', '╰', '╯', '┬', '┴', '├', '┤', '┼']);

const drawBoxDrawing = (ctx, ch, x0, y0, x1, y1, color, dimAlpha) => {
  if (!BOX_CHARS.has(ch)) return false;
  const xm = (x0 + x1) * 0.5;
  const ym = (y0 + y1) * 0.5;
  const r = Math.min(x1 - x0, y1 - y0) * 0.36;
  ctx.save();
  ctx.globalAlpha = dimAlpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (ch === '─') {
    ctx.moveTo(x0, ym);
    ctx.lineTo(x1, ym);
  } else if (ch === '│') {
    ctx.moveTo(xm, y0);
    ctx.lineTo(xm, y1);
  } else if (ch === '┌') {
    ctx.moveTo(xm, y1);
    ctx.lineTo(xm, ym);
    ctx.lineTo(x1, ym);
  } else if (ch === '┐') {
    ctx.moveTo(x0, ym);
    ctx.lineTo(xm, ym);
    ctx.lineTo(xm, y1);
  } else if (ch === '└') {
    ctx.moveTo(xm, y0);
    ctx.lineTo(xm, ym);
    ctx.lineTo(x1, ym);
  } else if (ch === '┘') {
    ctx.moveTo(x0, ym);
    ctx.lineTo(xm, ym);
    ctx.lineTo(xm, y0);
  } else if (ch === '╭') {
    ctx.moveTo(xm, y1);
    ctx.arcTo(xm, ym, x1, ym, r);
    ctx.lineTo(x1, ym);
  } else if (ch === '╮') {
    ctx.moveTo(x0, ym);
    ctx.arcTo(xm, ym, xm, y1, r);
    ctx.lineTo(xm, y1);
  } else if (ch === '╰') {
    ctx.moveTo(xm, y0);
    ctx.arcTo(xm, ym, x1, ym, r);
    ctx.lineTo(x1, ym);
  } else if (ch === '╯') {
    ctx.moveTo(x0, ym);
    ctx.arcTo(xm, ym, xm, y0, r);
    ctx.lineTo(xm, y0);
  } else if (ch === '┬') {
    ctx.moveTo(x0, ym);
    ctx.lineTo(x1, ym);
    ctx.moveTo(xm, ym);
    ctx.lineTo(xm, y1);
  } else if (ch === '┴') {
    ctx.moveTo(x0, ym);
    ctx.lineTo(x1, ym);
    ctx.moveTo(xm, y0);
    ctx.lineTo(xm, ym);
  } else if (ch === '├') {
    ctx.moveTo(xm, y0);
    ctx.lineTo(xm, y1);
    ctx.moveTo(xm, ym);
    ctx.lineTo(x1, ym);
  } else if (ch === '┤') {
    ctx.moveTo(xm, y0);
    ctx.lineTo(xm, y1);
    ctx.moveTo(x0, ym);
    ctx.lineTo(xm, ym);
  } else if (ch === '┼') {
    ctx.moveTo(x0, ym);
    ctx.lineTo(x1, ym);
    ctx.moveTo(xm, y0);
    ctx.lineTo(xm, y1);
  }
  ctx.stroke();
  ctx.restore();
  return true;
};

const renderSnapshotToCanvas = (canvas, snap, timeSec) => {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(DATA.supersample, 0, 0, DATA.supersample, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = TERMINAL_BG;
  ctx.fillRect(0, 0, 1768, 938);

  const lines = snap.lines || [];
  for (let row = 0; row < DATA.rows; row += 1) {
    const spans = lines[row] || [];
    const y0 = Math.round(row * CELL_HEIGHT);
    const y1 = Math.round((row + 1) * CELL_HEIGHT);
    const rowH = y1 - y0;
    let col = 0;

    for (let i = 0; i < spans.length; i += 1) {
      const sp = spans[i];
      const chars = Array.from(sp.text);
      let spanCols = 0;
      for (let k = 0; k < chars.length; k += 1) spanCols += charCells(chars[k]);

      let fg = sp.fg || TERMINAL_FG;
      let bg = sp.bg || '';
      if (sp.inverse) {
        const nextBg = fg;
        fg = bg || TERMINAL_BG;
        bg = nextBg;
      }

      const spanX0 = Math.round(col * CELL_WIDTH);
      const spanX1 = Math.round((col + spanCols) * CELL_WIDTH);

      if (bg) {
        ctx.globalAlpha = 1;
        ctx.fillStyle = bg;
        ctx.fillRect(spanX0, y0, spanX1 - spanX0, rowH);
      }

      const dimAlpha = sp.dim ? 0.62 : 1;
      const fontWeight = sp.bold ? '700 ' : '400 ';
      const fontStyle = sp.italic ? 'italic ' : '';
      const fontSpec = fontStyle + fontWeight + '22px ' + MONO_FONT_FAMILY;

      let cellCol = col;
      for (let k = 0; k < chars.length; k += 1) {
        const ch = chars[k];
        const w = charCells(ch);
        const cx0 = Math.round(cellCol * CELL_WIDTH);
        const cx1 = Math.round((cellCol + w) * CELL_WIDTH);

        if (
          !drawBlockOrShade(ctx, ch, cx0, y0, cx1, y1, fg, dimAlpha) &&
          !drawBoxDrawing(ctx, ch, cx0, y0, cx1, y1, fg, dimAlpha) &&
          ch !== ' '
        ) {
          ctx.globalAlpha = dimAlpha;
          ctx.fillStyle = fg;
          ctx.font = fontSpec;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(ch, (cx0 + cx1) * 0.5, y0 + rowH * 0.52);
        }

        cellCol += w;
      }

      if (sp.underline && spanCols > 0) {
        ctx.globalAlpha = dimAlpha;
        ctx.fillStyle = fg;
        ctx.fillRect(spanX0, y1 - 3, spanX1 - spanX0, 1.5);
      }

      col += spanCols;
    }
  }

  const cursor = snap.cursor;
  if (cursor.visible) {
    const blinkOn = Math.floor(timeSec * 2) % 2 === 0;
    if (blinkOn) {
      const cx0 = Math.round(cursor.x * CELL_WIDTH);
      const cx1 = Math.round((cursor.x + 1) * CELL_WIDTH);
      const cy0 = Math.round(cursor.y * CELL_HEIGHT) + 3;
      const cy1 = Math.round((cursor.y + 1) * CELL_HEIGHT) - 3;
      ctx.globalAlpha = 0.72;
      ctx.fillStyle = '#e8a868';
      ctx.fillRect(cx0, cy0, Math.max(2, cx1 - cx0), Math.max(4, cy1 - cy0));
    }
  }
  ctx.globalAlpha = 1;
};

const renderMascotCanvas = (swing) => {
  const ctx = mascotCanvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, 248, 210);
  const rows = [
    [{ text: '     ', c: '' }, { text: '∩   ∩', c: '#e8a868' }],
    [{ text: '╭────', c: '#7cc4fa' }, { text: '(', c: '#e8a868' }, { text: '•ᴥ•', c: '#f0f4f8', bold: true }, { text: ')', c: '#e8a868' }, { text: '────╮', c: '#7cc4fa' }],
    [{ text: '╰╮', c: '#7cc4fa' }, { text: '░░░░░░░░░░░', c: '#7cc4fa' }, { text: '╭╯', c: '#7cc4fa' }],
    [{ text: ' ╰─╮', c: '#7cc4fa' }, { text: '░░░░░░░', c: '#7cc4fa' }, { text: '╭─╯', c: '#7cc4fa' }],
    [{ text: '   ╰─╮', c: '#7cc4fa' }, { text: '░░░', c: '#7cc4fa' }, { text: '╭─╯', c: '#7cc4fa' }],
    [{ text: '     ╰─', c: '#7cc4fa' }, { text: '┬', c: '#e8a868' }, { text: '─╯', c: '#7cc4fa' }],
    swing ? [{ text: '     ', c: '' }, { text: '╭─╯', c: '#e8a868' }] : [{ text: '       ', c: '' }, { text: '╰─╮', c: '#e8a868' }],
  ];
  const cw = 13.6;
  const ch = 23.5;
  const originX = (248 - 15 * cw) * 0.5;
  const originY = (210 - rows.length * ch) * 0.5;
  for (let r = 0; r < rows.length; r += 1) {
    let col = 0;
    const y0 = Math.round(originY + r * ch);
    const y1 = Math.round(originY + (r + 1) * ch);
    const parts = rows[r];
    for (let p = 0; p < parts.length; p += 1) {
      const part = parts[p];
      const chars = Array.from(part.text);
      for (let k = 0; k < chars.length; k += 1) {
        const chGlyph = chars[k];
        const x0 = Math.round(originX + col * cw);
        const x1 = Math.round(originX + (col + 1) * cw);
        if (chGlyph === '░' && part.c) {
          ctx.globalAlpha = 0.22;
          ctx.fillStyle = part.c;
          ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        } else if (part.c && drawBoxDrawing(ctx, chGlyph, x0, y0, x1, y1, part.c, 1)) {
          // drawn cleanly with continuous cell strokes
        } else if (chGlyph !== ' ' && part.c) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = part.c;
          ctx.font = (part.bold ? '700 ' : '400 ') + '21px ' + MONO_FONT_FAMILY;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(chGlyph, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
        }
        col += 1;
      }
    }
  }
  ctx.globalAlpha = 1;
};

const snapshotOf = (scene, frame) => scene.snapshots[scene.snapshot[frame]];

const applyView = (scene, frame) => {
  const camera = scene.camera[frame];
  stage.style.transform = 'translate(' + camera.tx + 'px, ' + camera.ty + 'px) scale(' + camera.scale + ')';
  const pointer = scene.pointer[frame];
  pointerEl.style.left = pointer.x + 'px';
  pointerEl.style.top = pointer.y + 'px';
  pointerEl.style.opacity = String(pointer.opacity);
  pointerEl.style.transform = pointer.ripple >= 0 && pointer.ripple < 0.25 ? 'scale(0.88)' : 'none';
  rippleEl.style.left = pointer.x + 'px';
  rippleEl.style.top = pointer.y + 'px';
  if (pointer.ripple < 0) {
    rippleEl.style.opacity = '0';
    return;
  }
  const size = 2 * (6 + 24 * pointer.ripple);
  rippleEl.style.width = size + 'px';
  rippleEl.style.height = size + 'px';
  rippleEl.style.opacity = String(0.55 * (1 - pointer.ripple));
};

const clearView = () => {
  stage.style.transform = 'none';
  pointerEl.style.opacity = '0';
  rippleEl.style.opacity = '0';
};

const applyOutroReveal = (outroSec) => {
  for (let i = 0; i < outroItems.length; i += 1) {
    const el = outroItems[i];
    if (!el) continue;
    const start = i * 0.07;
    const local = easeOutCubic((outroSec - start) / 0.24);
    const dy = (1 - local) * 12;
    el.style.opacity = String(local);
    el.style.transform = 'translateY(' + dy.toFixed(2) + 'px)';
  }
};

const sceneStarts = [];
let cursorFrame = 0;
for (let i = 0; i < DATA.scenes.length; i += 1) {
  sceneStarts.push(cursorFrame);
  cursorFrame += DATA.scenes[i].frames;
}
const evalStart = cursorFrame;
const evalFrames = DATA.evalCard ? Math.round(DATA.evalCard.durationSec * DATA.fps) : 0;
const outroStart = evalStart + evalFrames;
window.__totalFrames = outroStart + DATA.outroFrames;

const applyEvalReveal = (evalSec) => {
  for (let i = 0; i < evalItems.length; i += 1) {
    const el = evalItems[i];
    const start = i * 0.09;
    const local = easeOutCubic((evalSec - start) / 0.3);
    el.style.opacity = String(local);
    el.style.transform = 'translateY(' + ((1 - local) * 12).toFixed(2) + 'px)';
  }
};

const setEvalOpacity = (value) => {
  if (evalLayer) evalLayer.style.opacity = String(value);
};

const titlebarLabel = (badge) => (DATA.showVersion ? badge + '  ·  v' + DATA.version : badge);

window.__renderFrame = (frameIndex) => {
  const half = DATA.xfadeFrames / 2;
  const timeSec = frameIndex / DATA.fps;

  if (DATA.evalCard && frameIndex >= outroStart - half && frameIndex <= outroStart + half) {
    const alpha = easeOutCubic((frameIndex - (outroStart - half)) / DATA.xfadeFrames);
    clearView();
    canvasA.style.opacity = '0';
    canvasB.style.opacity = '0';
    setEvalOpacity(1);
    applyEvalReveal(1.5);
    outroLayer.style.opacity = String(alpha);
    titlebarPill.style.opacity = String(1 - alpha);
    titlebarPill.textContent = titlebarLabel(DATA.evalCard.badge);
    renderMascotCanvas(false);
    applyOutroReveal(alpha * 0.14);
    copyBtn.style.transform = 'scale(1)';
    copyBtn.className = 'copy-btn';
    copyBtn.innerHTML = COPY_SVG;
    return;
  }

  for (let i = 0; i < DATA.scenes.length; i += 1) {
    const boundary = sceneStarts[i] + DATA.scenes[i].frames;
    if (frameIndex >= boundary - half && frameIndex <= boundary + half) {
      const alpha = easeOutCubic((frameIndex - (boundary - half)) / DATA.xfadeFrames);
      const outScene = DATA.scenes[i];
      const outFrame = outScene.frames - 1;
      renderSnapshotToCanvas(canvasA, snapshotOf(outScene, outFrame), timeSec);
      canvasA.style.opacity = '1';

      if (i + 1 < DATA.scenes.length) {
        const inScene = DATA.scenes[i + 1];
        renderSnapshotToCanvas(canvasB, snapshotOf(inScene, 0), timeSec);
        canvasB.style.opacity = String(alpha);
        outroLayer.style.opacity = '0';
        setEvalOpacity(0);
        if (alpha < 0.5) applyView(outScene, outFrame);
        else applyView(inScene, 0);
        const activeScene = alpha < 0.5 ? outScene : inScene;
        titlebarPill.style.opacity = '1';
        titlebarPill.textContent = titlebarLabel(activeScene.badge);
      } else if (DATA.evalCard) {
        if (alpha < 0.5) applyView(outScene, outFrame);
        else clearView();
        canvasB.style.opacity = '0';
        outroLayer.style.opacity = '0';
        setEvalOpacity(alpha);
        applyEvalReveal(alpha * 0.14);
        titlebarPill.style.opacity = '1';
        titlebarPill.textContent = titlebarLabel(alpha < 0.5 ? outScene.badge : DATA.evalCard.badge);
      } else {
        if (alpha < 0.5) applyView(outScene, outFrame);
        else clearView();
        canvasB.style.opacity = '0';
        outroLayer.style.opacity = String(alpha);
        titlebarPill.style.opacity = String(1 - alpha);
        renderMascotCanvas(false);
        applyOutroReveal(alpha * 0.14);
        copyBtn.style.transform = 'scale(1)';
        copyBtn.className = 'copy-btn';
        copyBtn.innerHTML = COPY_SVG;
      }
      return;
    }
  }

  if (DATA.evalCard && frameIndex >= evalStart && frameIndex < outroStart) {
    const evalSec = (frameIndex - evalStart) / DATA.fps;
    clearView();
    canvasA.style.opacity = '0';
    canvasB.style.opacity = '0';
    outroLayer.style.opacity = '0';
    setEvalOpacity(1);
    applyEvalReveal(0.14 + evalSec);
    titlebarPill.style.opacity = '1';
    titlebarPill.textContent = titlebarLabel(DATA.evalCard.badge);
    return;
  }

  if (frameIndex < outroStart) {
    let sceneIdx = DATA.scenes.length - 1;
    for (let i = 0; i < DATA.scenes.length; i += 1) {
      if (frameIndex < sceneStarts[i] + DATA.scenes[i].frames) {
        sceneIdx = i;
        break;
      }
    }
    const scene = DATA.scenes[sceneIdx];
    const localFrame = frameIndex - sceneStarts[sceneIdx];
    renderSnapshotToCanvas(canvasA, snapshotOf(scene, localFrame), timeSec);
    applyView(scene, localFrame);
    canvasA.style.opacity = '1';
    canvasB.style.opacity = '0';
    outroLayer.style.opacity = '0';
    setEvalOpacity(0);
    titlebarPill.style.opacity = '1';
    titlebarPill.textContent = titlebarLabel(scene.badge);
    return;
  }

  const outroSec = (frameIndex - outroStart) / DATA.fps;
  clearView();
  canvasA.style.opacity = '0';
  canvasB.style.opacity = '0';
  setEvalOpacity(0);
  outroLayer.style.opacity = '1';
  titlebarPill.style.opacity = '0';
  renderMascotCanvas(Math.floor(outroSec / 0.35) % 2 === 1);
  applyOutroReveal(0.14 + outroSec);

  if (outroSec >= 1.38 && outroSec < 1.48) {
    const press = Math.sin(((outroSec - 1.38) / 0.10) * Math.PI);
    copyBtn.style.transform = 'scale(' + (1 - 0.10 * press).toFixed(3) + ')';
    copyBtn.className = 'copy-btn';
    copyBtn.innerHTML = COPY_SVG;
  } else if (outroSec >= 1.48) {
    copyBtn.style.transform = 'scale(1)';
    copyBtn.className = 'copy-btn copied';
    copyBtn.innerHTML = CHECK_SVG;
  } else {
    copyBtn.style.transform = 'scale(1)';
    copyBtn.className = 'copy-btn';
    copyBtn.innerHTML = COPY_SVG;
  }
};

window.__renderFrame(0);
</script>
</body>
</html>`;
};

type CdpClient = {
  call(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): void;
};

const connectCdp = (wsUrl: string): Promise<CdpClient> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (err: Error) => void }>();

    ws.addEventListener('open', () => {
      resolve({
        call: (method, params = {}) =>
          new Promise((res, rej) => {
            const id = nextId;
            nextId += 1;
            pending.set(id, { resolve: res, reject: rej });
            ws.send(JSON.stringify({ id, method, params }));
          }),
        close: () => {
          ws.close();
        },
      });
    });

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
      if (msg.id === undefined) return;
      const entry = pending.get(msg.id);
      if (entry === undefined) return;
      pending.delete(msg.id);
      if (msg.error !== undefined) entry.reject(new Error(msg.error.message ?? `CDP error on ${msg.id}`));
      else entry.resolve(msg.result ?? {});
    });

    ws.addEventListener('error', (event) => {
      reject(new Error(`CDP WebSocket error: ${String(event)}`));
    });
  });

const waitForDevToolsPort = (stderrStream: NodeJS.ReadableStream, timeoutMs: number): Promise<number> =>
  new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Chrome DevTools did not start within ${timeoutMs}ms\n${buffer}`));
    }, timeoutMs);

    const onData = (chunk: string): void => {
      buffer += chunk;
      const match = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(buffer);
      if (match?.[1] !== undefined) {
        cleanup();
        resolve(Number(match[1]));
      }
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      stderrStream.off('data', onData);
    };

    stderrStream.on('data', onData);
  });

export const renderDemoArtifacts = async (
  plan: DemoPlan,
  recording: DemoRecording,
  repoRoot: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<{ mp4Path: string; gifPath: string; totalFrames: number }> => {
  const { chrome, ffmpeg } = assertRenderToolsAvailable(env);

  const workRoot = fs.realpathSync(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'momonga-demo-render-')));
  const chromeProfile = path.join(workRoot, 'chrome-profile');
  const htmlPath = path.join(workRoot, 'compositor.html');
  const tmpMp4 = path.join(workRoot, 'output.mp4');
  const tmpGif = path.join(workRoot, 'output.gif');
  fs.mkdirSync(chromeProfile, { recursive: true, mode: 0o700 });
  fs.writeFileSync(htmlPath, buildCompositorHtml(plan, recording), 'utf8');

  const chromeChild = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--remote-debugging-port=0',
      `--window-size=${VIDEO_WIDTH},${VIDEO_HEIGHT}`,
      '--hide-scrollbars',
      `--user-data-dir=${chromeProfile}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  chromeChild.stderr.setEncoding('utf8');

  let cdp: CdpClient | undefined;
  let ffmpegChild: ReturnType<typeof spawn> | undefined;

  try {
    const debugPort = await waitForDevToolsPort(chromeChild.stderr, CHROME_READY_TIMEOUT_MS);
    const targetsRes = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = (await targetsRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl !== undefined) ?? targets[0];
    if (pageTarget?.webSocketDebuggerUrl === undefined) {
      throw new Error('Chrome DevTools exposed no page target');
    }

    cdp = await connectCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.call('Page.enable');
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.call('Page.navigate', { url: pathToFileURL(htmlPath).href });

    const readyDeadline = Date.now() + 10_000;
    let totalFrames = 0;
    while (Date.now() < readyDeadline) {
      const res = await cdp.call('Runtime.evaluate', {
        expression: 'typeof window.__renderFrame === "function" ? window.__totalFrames : 0',
        returnByValue: true,
      });
      const val = (res['result'] as { value?: unknown } | undefined)?.value;
      if (typeof val === 'number' && val > 0) {
        totalFrames = val;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (totalFrames === 0) throw new Error('compositor page failed to initialize __renderFrame');

    await cdp.call('Runtime.evaluate', {
      expression: 'document.fonts.ready.then(() => document.fonts.size)',
      awaitPromise: true,
      returnByValue: true,
    });

    ffmpegChild = spawn(
      ffmpeg,
      [
        '-y',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        '-framerate',
        String(VIDEO_FPS),
        '-i',
        '-',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '17',
        '-preset',
        'medium',
        '-movflags',
        '+faststart',
        tmpMp4,
      ],
      { stdio: ['pipe', 'ignore', 'pipe'] },
    );

    let ffmpegStderr = '';
    ffmpegChild.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      ffmpegStderr += chunk;
    });
    const ffmpegExited = once(ffmpegChild, 'close');

    for (let frame = 0; frame < totalFrames; frame += 1) {
      await cdp.call('Runtime.evaluate', {
        expression: `window.__renderFrame(${frame})`,
        returnByValue: true,
      });
      const shot = await cdp.call('Page.captureScreenshot', { format: 'png' });
      const b64 = shot['data'];
      if (typeof b64 !== 'string') throw new Error(`missing screenshot data at frame ${frame}`);
      const pngBuffer = Buffer.from(b64, 'base64');
      if (ffmpegChild.stdin !== null && !ffmpegChild.stdin.write(pngBuffer)) {
        await once(ffmpegChild.stdin, 'drain');
      }
    }

    ffmpegChild.stdin?.end();
    const [mp4Code] = (await ffmpegExited) as [number | null];
    if (mp4Code !== 0) {
      throw new Error(`ffmpeg MP4 encode failed with code ${mp4Code}:\n${ffmpegStderr}`);
    }

    await execFileAsync(
      ffmpeg,
      [
        '-y',
        '-i',
        tmpMp4,
        '-vf',
        `fps=${plan.gif.fps},scale=${plan.gif.width}:${plan.gif.height}:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=${plan.gif.maxColors}:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
        '-loop',
        '0',
        tmpGif,
      ],
      { timeout: FFMPEG_TIMEOUT_MS },
    );

    fs.mkdirSync(plan.outDir, { recursive: true });
    fs.copyFileSync(tmpMp4, `${plan.mp4Path}.tmp`);
    fs.renameSync(`${plan.mp4Path}.tmp`, plan.mp4Path);
    fs.copyFileSync(tmpGif, `${plan.gifPath}.tmp`);
    fs.renameSync(`${plan.gifPath}.tmp`, plan.gifPath);

    if (plan.updateReadmeGif) {
      const readmeGif = path.join(repoRoot, 'docs', 'assets', 'momongacode-demo.gif');
      fs.mkdirSync(path.dirname(readmeGif), { recursive: true });
      fs.copyFileSync(plan.gifPath, `${readmeGif}.tmp`);
      fs.renameSync(`${readmeGif}.tmp`, readmeGif);
    }

    return { mp4Path: plan.mp4Path, gifPath: plan.gifPath, totalFrames };
  } finally {
    cdp?.close();
    if (ffmpegChild !== undefined && ffmpegChild.exitCode === null && ffmpegChild.signalCode === null) {
      ffmpegChild.kill('SIGKILL');
    }
    if (chromeChild.exitCode === null && chromeChild.signalCode === null) {
      chromeChild.kill('SIGKILL');
    }
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
};
