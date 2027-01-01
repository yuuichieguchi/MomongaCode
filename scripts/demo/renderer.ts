import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { CHROME_READY_TIMEOUT_MS, connectCdp, resolveChromeBinary, waitForDevToolsPort } from './chrome.ts';
import type { CdpClient } from './chrome.ts';
import { GIF_FPS, GIF_HEIGHT, GIF_WIDTH } from './plan.ts';
import type { DemoPlan } from './plan.ts';
import { buildSceneTrack } from './camera.ts';
import type { DemoRecording } from './recording.ts';

export { GIF_FPS, GIF_HEIGHT, GIF_WIDTH, resolveChromeBinary };

const execFileAsync = promisify(execFile);

export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;

const OUTRO_FRAMES = 100;
const EVAL_CARD_DEFAULT_SEC = 4.6;
const XFADE_FRAMES = 14;
const CANVAS_SUPERSAMPLE = 2;
const FFMPEG_TIMEOUT_MS = 180_000;

export class RendererToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RendererToolError';
  }
}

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
    const surface = scene.browser?.surface ?? scene.spec.surface ?? 'terminal';
    const browserSnapshots = scene.browserSnapshots?.map((snap) => ({
      tMs: snap.tMs,
      url: pathToFileURL(snap.imagePath).href,
    }));
    return {
      badge: scene.spec.badge,
      caption: scene.spec.caption,
      surface,
      displayUrl: scene.browser?.displayUrl ?? null,
      lanUrl: scene.browser?.lanUrl ?? null,
      snapshots: browserSnapshots !== undefined && browserSnapshots.length > 0 ? [] : scene.snapshots,
      browserSnapshots: browserSnapshots ?? [],
      frames: track.frames,
      snapshot: track.snapshot,
      camera: track.camera,
      pointer: track.pointer,
    };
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
    z-index: 26;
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
    z-index: 25;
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
    z-index: 5;
  }
  .browser-window {
    position: absolute;
    left: 76px;
    top: 22px;
    width: 1768px;
    height: 966px;
    border-radius: 16px;
    background: #0d1117;
    border: 1px solid #30363d;
    box-shadow: 0 28px 80px rgba(0, 0, 0, 0.68), 0 0 0 1px rgba(255, 255, 255, 0.06);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    opacity: 0;
    pointer-events: none;
    z-index: 10;
  }
  .browser-titlebar {
    position: relative;
    height: 54px;
    flex-shrink: 0;
    border-bottom: 1px solid #30363d;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 20px;
    background: #161b22;
    gap: 14px;
  }
  .browser-left {
    display: flex;
    align-items: center;
    gap: 14px;
    z-index: 1;
  }
  .browser-nav-btns {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #8b949e;
  }
  .browser-nav-btn {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid rgba(255, 255, 255, 0.06);
    font-size: 14px;
    line-height: 1;
  }
  .browser-tab {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 14px;
    border-radius: 8px;
    background: #0d1117;
    border: 1px solid #30363d;
    color: #e6edf3;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: -0.01em;
    transform-origin: left center;
  }
  .browser-tab-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #7fb2c9;
  }
  .browser-titlebar-pill {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 14px;
    font-weight: 500;
    color: #7fb2c9;
    background: #21262d;
    border: 1px solid #30363d;
    border-radius: 8px;
    padding: 5px 12px;
    z-index: 1;
  }
  .browser-content {
    position: relative;
    flex: 1;
    width: 1768px;
    height: 912px;
    padding: 0;
    overflow: hidden;
    background: #0d1117;
  }
  .macos-dock {
    position: absolute;
    left: 50%;
    bottom: 18px;
    transform: translateX(-50%) translateY(110px);
    opacity: 0;
    pointer-events: none;
    z-index: 18;
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 10px 18px 8px;
    border-radius: 22px;
    background: rgba(24, 29, 38, 0.92);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 22px 54px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
  .dock-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
  }
  .dock-icon {
    width: 54px;
    height: 54px;
    border-radius: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.4);
  }
  .dock-icon-terminal {
    background: linear-gradient(160deg, #2b2940, #171624);
    border: 1px solid #444260;
    color: #7cc4fa;
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 20px;
    font-weight: 700;
  }
  .dock-icon-browser {
    background: linear-gradient(155deg, #3b9eff, #2468d8 58%, #35a7bd);
    border: 1px solid rgba(255, 255, 255, 0.25);
  }
  .dock-sep {
    width: 1px;
    height: 38px;
    background: rgba(255, 255, 255, 0.14);
    margin-bottom: 6px;
  }
  .dock-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.85);
    opacity: 0;
  }
  .dock-dot.active {
    opacity: 1;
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
    min-width: 780px;
    max-width: 1520px;
    height: 76px;
    gap: 24px;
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
  .web-frame {
    position: absolute;
    inset: 0;
    width: 1768px;
    height: 912px;
    object-fit: cover;
    display: block;
    opacity: 0;
    pointer-events: none;
  }
  .browser-url-bar {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 18px;
    border-radius: 8px;
    background: #0d1117;
    border: 1px solid #30363d;
    color: #e6edf3;
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 14px;
    font-weight: 500;
  }
  .browser-lock {
    color: #7ec97e;
    display: inline-flex;
    align-items: center;
  }
  .mobile-layer {
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: none;
    z-index: 15;
  }
  .mobile-copy {
    position: absolute;
    left: 118px;
    top: 214px;
    width: 780px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
  }
  .mobile-badge {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 15px;
    font-weight: 600;
    color: #7fb2c9;
    background: #161b22;
    border: 1px solid #30363d;
    border-radius: 999px;
    padding: 7px 16px;
    margin-bottom: 26px;
  }
  .mobile-title {
    font-size: 58px;
    font-weight: 700;
    line-height: 1.1;
    letter-spacing: -0.025em;
    color: #f0f6fc;
    margin-bottom: 20px;
  }
  .mobile-sub {
    font-size: 25px;
    line-height: 1.45;
    color: #8b949e;
    margin-bottom: 34px;
  }
  .mobile-points {
    display: flex;
    flex-direction: column;
    gap: 16px;
    margin-bottom: 34px;
  }
  .mobile-point {
    display: flex;
    align-items: center;
    gap: 14px;
    font-size: 22px;
    font-weight: 500;
    color: #e6edf3;
  }
  .mobile-point-icon {
    width: 34px;
    height: 34px;
    border-radius: 10px;
    background: rgba(126, 201, 126, 0.14);
    border: 1px solid rgba(126, 201, 126, 0.35);
    color: #7ec97e;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .mobile-url-chip {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    padding: 12px 20px;
    border-radius: 12px;
    background: #161b22;
    border: 1px solid #30363d;
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 18px;
    color: #7fb2c9;
  }
  .phone-frame {
    position: absolute;
    left: 1140px;
    top: 66px;
    width: 456px;
    height: 948px;
    padding: 12px;
    border-radius: 56px;
    background: linear-gradient(145deg, #2b313a 0%, #161b22 55%, #21262d 100%);
    box-shadow: 0 38px 90px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.14);
  }
  .phone-bezel {
    width: 100%;
    height: 100%;
    border-radius: 44px;
    background: #161b22;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .phone-status {
    height: 44px;
    flex-shrink: 0;
    padding: 0 26px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: #f0f6fc;
    font-size: 14px;
    font-weight: 600;
    position: relative;
  }
  .dynamic-island {
    position: absolute;
    left: 50%;
    top: 10px;
    transform: translateX(-50%);
    width: 114px;
    height: 26px;
    border-radius: 16px;
    background: #05070a;
    border: 1px solid rgba(255, 255, 255, 0.06);
  }
  .phone-url-bar {
    height: 36px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 18px 4px;
    border-bottom: 1px solid #30363d;
  }
  .phone-url-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 14px;
    border-radius: 999px;
    background: #0d1117;
    border: 1px solid #30363d;
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 11.5px;
    color: #8b949e;
  }
  .mobile-screen {
    position: relative;
    width: 432px;
    height: 820px;
    flex-shrink: 0;
    overflow: hidden;
    background: #0d1117;
  }
  .mobile-img {
    width: 432px;
    height: 820px;
    object-fit: cover;
    display: block;
  }
  .phone-home-bar {
    height: 24px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #161b22;
  }
  .phone-home-pill {
    width: 136px;
    height: 5px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.34);
  }
  .touch-dot {
    position: absolute;
    left: 0;
    top: 0;
    width: 28px;
    height: 28px;
    margin-left: -14px;
    margin-top: -14px;
    border-radius: 50%;
    background: rgba(127, 178, 201, 0.42);
    border: 2.5px solid #ffffff;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
    opacity: 0;
    pointer-events: none;
    z-index: 25;
  }
  .touch-ripple {
    position: absolute;
    left: 0;
    top: 0;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 3px solid #7fb2c9;
    transform: translate(-50%, -50%);
    opacity: 0;
    pointer-events: none;
    z-index: 24;
  }
  .caption-bar {
    position: fixed;
    left: 50%;
    bottom: 14px;
    transform: translateX(-50%);
    max-width: 1768px;
    padding: 9px 26px;
    border-radius: 12px;
    background: rgba(20, 26, 42, 0.97);
    border: 2px solid #7cc4fa;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.8);
    color: #ffffff;
    font-size: 24px;
    line-height: 28px;
    font-weight: 700;
    letter-spacing: -0.01em;
    text-align: center;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    z-index: 30;
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="app-window" id="app-window">
      <div class="titlebar">
        <div class="traffic-group">
          <span class="traffic red"></span>
          <span class="traffic yellow"></span>
          <span class="traffic green"></span>
        </div>
        <div class="titlebar-center" id="titlebar-center">${escapeHtml(plan.title)}</div>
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
    <div class="browser-window" id="browser-window">
      <div class="browser-titlebar">
        <div class="browser-left">
          <div class="traffic-group">
            <span class="traffic red"></span>
            <span class="traffic yellow"></span>
            <span class="traffic green"></span>
          </div>
          <div class="browser-nav-btns" aria-hidden="true">
            <span class="browser-nav-btn">‹</span>
            <span class="browser-nav-btn">›</span>
            <span class="browser-nav-btn">↻</span>
          </div>
          <div class="browser-tab" id="browser-tab">
            <span class="browser-tab-dot"></span>
            <span>MomongaCode</span>
          </div>
        </div>
        <div class="titlebar-center" id="browser-url-center"></div>
        <div class="browser-titlebar-pill" id="browser-titlebar-pill"></div>
      </div>
      <div class="browser-content">
        <img class="web-frame" id="web-img-a" alt="" />
        <img class="web-frame" id="web-img-b" alt="" />
      </div>
    </div>
    <div class="macos-dock" id="macos-dock" aria-hidden="true">
      <div class="dock-item dock-terminal">
        <div class="dock-icon dock-icon-terminal"><span>&gt;_</span></div>
        <span class="dock-dot active"></span>
      </div>
      <div class="dock-sep"></div>
      <div class="dock-item dock-browser" id="dock-browser-item">
        <div class="dock-icon dock-icon-browser" id="dock-browser-icon">
          <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
            <circle cx="16" cy="16" r="12.5" stroke="#ffffff" stroke-width="1.8" opacity="0.92"/>
            <polygon points="16,7 19.2,16 16,25 12.8,16" fill="#ffffff" opacity="0.95"/>
            <polygon points="16,7 19.2,16 16,16" fill="#e05a5a"/>
            <circle cx="16" cy="16" r="2" fill="#0d1117"/>
          </svg>
        </div>
        <span class="dock-dot" id="dock-browser-dot"></span>
      </div>
    </div>
    <div class="mobile-layer" id="mobile-layer">
      <div class="mobile-copy" id="mobile-copy">
        <div class="mobile-badge" id="mobile-badge">3 · Mobile — Continue Over LAN</div>
        <div class="mobile-title">Continue on Mobile<br />or Tablet</div>
        <div class="mobile-sub">Scan the LAN QR code from your terminal or Web UI — same live session over Wi-Fi, zero cloud.</div>
        <div class="mobile-points">
          <div class="mobile-point"><span class="mobile-point-icon">✓</span><span>Live-synced transcript, diffs &amp; tool cards</span></div>
          <div class="mobile-point"><span class="mobile-point-icon">✓</span><span>Touch drawer for Sessions, Agents &amp; Tools</span></div>
          <div class="mobile-point"><span class="mobile-point-icon">✓</span><span>Approve &amp; run commands remotely from anywhere</span></div>
        </div>
        <div class="mobile-url-chip" id="mobile-url-chip">http://192.168.1.42</div>
      </div>
      <div class="phone-frame" id="phone-frame">
        <div class="phone-bezel">
          <div class="phone-status">
            <span>9:41</span>
            <span class="dynamic-island"></span>
            <span style="display:inline-flex;align-items:center;gap:6px;">
              <svg width="15" height="11" viewBox="0 0 15 11" fill="currentColor"><rect x="0" y="7" width="2.5" height="4" rx="0.8"/><rect x="4" y="5" width="2.5" height="6" rx="0.8"/><rect x="8" y="3" width="2.5" height="8" rx="0.8"/><rect x="12" y="0" width="2.5" height="11" rx="0.8"/></svg>
              <svg width="22" height="11" viewBox="0 0 22 11" fill="none"><rect x="0.7" y="0.7" width="18" height="9.6" rx="2.4" stroke="currentColor" stroke-width="1.2"/><rect x="2.3" y="2.3" width="14.8" height="6.4" rx="1.2" fill="currentColor"/><rect x="19.8" y="3.5" width="1.6" height="4" rx="0.8" fill="currentColor"/></svg>
            </span>
          </div>
          <div class="phone-url-bar">
            <span class="phone-url-pill" id="phone-url-pill">127.0.0.1</span>
          </div>
          <div class="mobile-screen">
            <img class="mobile-img" id="mobile-img" alt="" />
          </div>
          <div class="phone-home-bar"><span class="phone-home-pill"></span></div>
        </div>
      </div>
    </div>
    <div class="touch-ripple" id="touch-ripple"></div>
    <div class="touch-dot" id="touch-dot"></div>
    <div class="pointer-ripple" id="pointer-ripple"></div>
    <div class="pointer" id="pointer"><svg width="15" height="26" viewBox="0 0 15 26"><path d="M0 0 L0 21.5 L5.2 16.6 L8.6 24.6 L12.2 23.1 L8.9 15.3 L15.6 15.3 Z" fill="#ffffff" stroke="#14131f" stroke-width="1.5" stroke-linejoin="round"/></svg></div>
  </div>
  <div class="caption-bar" id="caption-bar"></div>

<script>
const DATA = ${payloadJson};
const stage = document.querySelector('.stage');
const appWindow = document.getElementById('app-window');
const browserWindow = document.getElementById('browser-window');
const browserTab = document.getElementById('browser-tab');
const browserUrlCenter = document.getElementById('browser-url-center');
const browserTitlebarPill = document.getElementById('browser-titlebar-pill');
const macosDock = document.getElementById('macos-dock');
const dockBrowserIcon = document.getElementById('dock-browser-icon');
const dockBrowserDot = document.getElementById('dock-browser-dot');
const mobileLayer = document.getElementById('mobile-layer');
const mobileCopy = document.getElementById('mobile-copy');
const phoneFrame = document.getElementById('phone-frame');
const mobileBadge = document.getElementById('mobile-badge');
const mobileUrlChip = document.getElementById('mobile-url-chip');
const phoneUrlPill = document.getElementById('phone-url-pill');
const mobileImg = document.getElementById('mobile-img');
const webImgA = document.getElementById('web-img-a');
const webImgB = document.getElementById('web-img-b');
const titlebarCenter = document.getElementById('titlebar-center');
const pointerEl = document.getElementById('pointer');
const rippleEl = document.getElementById('pointer-ripple');
const touchDot = document.getElementById('touch-dot');
const touchRipple = document.getElementById('touch-ripple');
const captionBar = document.getElementById('caption-bar');
const canvasA = document.getElementById('canvas-a');
const canvasB = document.getElementById('canvas-b');
const outroLayer = document.getElementById('outro-layer');
const evalLayer = document.getElementById('eval-layer');
const evalItems = Array.from(document.querySelectorAll('.eval-item'));
const titlebarPill = document.getElementById('titlebar-pill');
const mascotCanvas = document.getElementById('mascot-canvas');
const copyBtn = document.getElementById('copy-btn');
const outroItems = [0, 1, 2, 3, 4, 5].map((idx) => document.getElementById('outro-el-' + idx));

const M_SCREEN_LEFT = 1152;
const M_SCREEN_TOP = 158;
const M_SCREEN_W = 432;
const M_SCREEN_H = 820;

const setImgSrc = async (img, url) => {
  if (!url) return;
  if (img.dataset.currentSrc !== url) {
    img.dataset.currentSrc = url;
    img.src = url;
  }
  if (!img.complete) {
    await new Promise((resolve) => {
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    });
  }
  if (typeof img.decode === 'function') {
    await img.decode().catch(() => {});
  }
};

const formatHostUrl = (urlStr) => {
  if (!urlStr) return '';
  return urlStr.replace(/[/]+$/, '').replace(/^https?:[/][/]/, '');
};

const updateBrowserChrome = (scene) => {
  if (!scene) return;
  const label = formatHostUrl(scene.displayUrl) || '127.0.0.1:3742';
  browserUrlCenter.innerHTML = '<span class="browser-url-bar"><span class="browser-lock">🔒</span><span>http://' + label + '</span></span>';
  browserTitlebarPill.textContent = titlebarLabel(scene.badge);
};

const updateMobileChrome = (scene) => {
  if (!scene) return;
  mobileBadge.textContent = scene.badge || 'Mobile · LAN';
  const targetUrl = scene.lanUrl || scene.displayUrl || 'http://192.168.1.42';
  mobileUrlChip.textContent = targetUrl.replace(/[/]+$/, '');
  phoneUrlPill.textContent = '🔒 ' + (formatHostUrl(targetUrl) || 'lan');
};

const COPY_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="9" y="5" width="10" height="10" rx="2" stroke="#b3becd" stroke-width="1.8"/><rect x="5" y="9" width="10" height="10" rx="2" fill="#2e2d42" stroke="#b3becd" stroke-width="1.8"/></svg>';
const CHECK_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#7ee787" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const TERMINAL_BG = '#1f1e2d';
const TERMINAL_FG = '#e6edf3';
const MONO_FONT_FAMILY = '"JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace';
const CELL_WIDTH = 1768 / DATA.cols;
const CELL_HEIGHT = 938 / DATA.rows;

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const easeOutBackSoft = (t) => {
  const u = clamp01(t) - 1;
  const c1 = 1.25;
  const c3 = c1 + 1;
  return 1 + c3 * u * u * u + c1 * u * u;
};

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

const snapshotOf = (scene, frame) => {
  const idx = scene.snapshot[frame] || 0;
  if (scene.surface !== 'terminal') {
    return (scene.browserSnapshots && scene.browserSnapshots[idx]) || (scene.browserSnapshots && scene.browserSnapshots[0]) || null;
  }
  return (scene.snapshots && scene.snapshots[idx]) || { lines: [], cursor: { x: 0, y: 0, visible: false } };
};

const applyPointerForSurface = (scene, frame) => {
  const pointer = scene.pointer[frame];
  if (scene.surface === 'webui-mobile') {
    pointerEl.style.opacity = '0';
    rippleEl.style.opacity = '0';
    const nx = (pointer.x - 77) / 1768;
    const ny = (pointer.y - 97) / 938;
    const tx = M_SCREEN_LEFT + nx * M_SCREEN_W;
    const ty = M_SCREEN_TOP + ny * M_SCREEN_H;
    touchDot.style.left = tx.toFixed(1) + 'px';
    touchDot.style.top = ty.toFixed(1) + 'px';
    touchDot.style.opacity = String(pointer.opacity);
    touchDot.style.transform = pointer.ripple >= 0 && pointer.ripple < 0.25 ? 'scale(0.84)' : 'none';
    touchRipple.style.left = tx.toFixed(1) + 'px';
    touchRipple.style.top = ty.toFixed(1) + 'px';
    if (pointer.ripple < 0) {
      touchRipple.style.opacity = '0';
      return;
    }
    const size = 2 * (10 + 26 * pointer.ripple);
    touchRipple.style.width = size + 'px';
    touchRipple.style.height = size + 'px';
    touchRipple.style.opacity = String(0.65 * (1 - pointer.ripple));
    return;
  }
  touchDot.style.opacity = '0';
  touchRipple.style.opacity = '0';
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

const applyView = (scene, frame) => {
  if (scene.surface === 'webui-mobile') {
    stage.style.transform = 'none';
  } else {
    const camera = scene.camera[frame];
    stage.style.transform = 'translate(' + camera.tx + 'px, ' + camera.ty + 'px) scale(' + camera.scale + ')';
  }
  applyPointerForSurface(scene, frame);
};

const clearView = () => {
  stage.style.transform = 'none';
  pointerEl.style.opacity = '0';
  rippleEl.style.opacity = '0';
  touchDot.style.opacity = '0';
  touchRipple.style.opacity = '0';
};

const resetLayers = () => {
  appWindow.style.opacity = '1';
  appWindow.style.transform = 'none';
  appWindow.style.filter = 'none';
  browserWindow.style.opacity = '0';
  browserWindow.style.transform = 'none';
  browserWindow.style.transformOrigin = '50% 50%';
  browserWindow.style.filter = 'none';
  browserTab.style.opacity = '1';
  browserTab.style.transform = 'none';
  browserUrlCenter.style.opacity = '1';
  macosDock.style.opacity = '0';
  macosDock.style.transform = 'translateX(-50%) translateY(110px)';
  dockBrowserIcon.style.transform = 'none';
  dockBrowserIcon.style.boxShadow = '';
  dockBrowserDot.style.opacity = '0';
  mobileLayer.style.opacity = '0';
  mobileLayer.style.transform = 'none';
  mobileCopy.style.opacity = '1';
  mobileCopy.style.transform = 'none';
  phoneFrame.style.opacity = '1';
  phoneFrame.style.transform = 'none';
};

const transitionFramesFor = (outScene, inScene) => {
  if (outScene && inScene && outScene.surface === 'terminal' && inScene.surface === 'webui-desktop') return 54;
  if (outScene && inScene && inScene.surface === 'webui-mobile' && outScene.surface !== 'webui-mobile') return 24;
  if (outScene && !inScene && outScene.surface === 'webui-mobile') return 18;
  return DATA.xfadeFrames;
};

const drawSlot = async (slot, scene, frame, timeSec, opacity) => {
  const isCanvas = slot === 'A' ? canvasA : canvasB;
  const isImg = slot === 'A' ? webImgA : webImgB;
  if (scene.surface === 'terminal') {
    isImg.style.opacity = '0';
    renderSnapshotToCanvas(isCanvas, snapshotOf(scene, frame), timeSec);
    isCanvas.style.opacity = String(opacity);
  } else if (scene.surface === 'webui-desktop') {
    isCanvas.style.opacity = '0';
    const snap = snapshotOf(scene, frame);
    if (snap && snap.url) await setImgSrc(isImg, snap.url);
    isImg.style.opacity = String(opacity);
  }
};

const hideSlot = (slot) => {
  const isCanvas = slot === 'A' ? canvasA : canvasB;
  const isImg = slot === 'A' ? webImgA : webImgB;
  isCanvas.style.opacity = '0';
  isImg.style.opacity = '0';
};

const findLastDesktopScene = (beforeIdx) => {
  for (let k = beforeIdx; k >= 0; k -= 1) {
    if (DATA.scenes[k].surface !== 'webui-mobile') return DATA.scenes[k];
  }
  return null;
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

const setCaption = (text, alpha) => {
  if (!captionBar) return;
  const shown = typeof text === 'string' ? text : '';
  if (captionBar.textContent !== shown) captionBar.textContent = shown;
  captionBar.style.opacity = shown ? String(clamp01(alpha)) : '0';
};

const titlebarLabel = (badge) => (DATA.showVersion ? badge + '  ·  v' + DATA.version : badge);

window.__renderFrame = async (frameIndex) => {
  const half = DATA.xfadeFrames / 2;
  const timeSec = frameIndex / DATA.fps;

  if (DATA.evalCard && frameIndex >= outroStart - half && frameIndex <= outroStart + half) {
    const alpha = easeOutCubic((frameIndex - (outroStart - half)) / DATA.xfadeFrames);
    clearView();
    resetLayers();
    hideSlot('A');
    hideSlot('B');
    setEvalOpacity(1);
    applyEvalReveal(1.5);
    outroLayer.style.opacity = String(alpha);
    setCaption('', 0);
    titlebarPill.style.opacity = String(1 - alpha);
    titlebarPill.textContent = titlebarLabel(DATA.evalCard.badge);
    titlebarCenter.textContent = DATA.title;
    renderMascotCanvas(false);
    applyOutroReveal(alpha * 0.14);
    copyBtn.style.transform = 'scale(1)';
    copyBtn.className = 'copy-btn';
    copyBtn.innerHTML = COPY_SVG;
    return;
  }

  for (let i = 0; i < DATA.scenes.length; i += 1) {
    const outScene = DATA.scenes[i];
    const inScene = i + 1 < DATA.scenes.length ? DATA.scenes[i + 1] : null;
    const span = transitionFramesFor(outScene, inScene);
    const spanHalf = span / 2;
    const boundary = sceneStarts[i] + outScene.frames;
    if (frameIndex >= boundary - spanHalf && frameIndex <= boundary + spanHalf) {
      const progress = clamp01((frameIndex - (boundary - spanHalf)) / span);
      const alpha = easeOutCubic(progress);
      const outFrame = outScene.frames - 1;

      if (inScene !== null) {
        outroLayer.style.opacity = '0';
        setEvalOpacity(0);

        if (outScene.surface === 'terminal' && inScene.surface === 'webui-desktop') {
          resetLayers();
          await drawSlot('A', outScene, outFrame, timeSec, 1);
          await drawSlot('B', inScene, 0, timeSec, 1);
          titlebarCenter.textContent = DATA.title;
          titlebarPill.style.opacity = '1';
          titlebarPill.textContent = titlebarLabel(outScene.badge);
          setCaption(outScene.caption, 1 - alpha);
          updateBrowserChrome(inScene);
          browserWindow.style.transformOrigin = '52.2% 98.3%';
          if (progress <= 0.22) {
            const t = easeOutCubic(progress / 0.22);
            macosDock.style.opacity = String(t);
            macosDock.style.transform = 'translateX(-50%) translateY(' + (110 * (1 - t)).toFixed(2) + 'px)';
            appWindow.style.transform = 'translateY(' + (-14 * t).toFixed(2) + 'px) scale(' + (1 - 0.03 * t).toFixed(4) + ')';
            browserWindow.style.opacity = '0';
          } else if (progress <= 0.46) {
            const b = (progress - 0.22) / 0.24;
            const hop = Math.abs(Math.sin(b * Math.PI * 1.5));
            macosDock.style.opacity = '1';
            macosDock.style.transform = 'translateX(-50%) translateY(0px)';
            dockBrowserIcon.style.transform = 'translateY(' + (-24 * hop).toFixed(2) + 'px) scale(' + (1 + 0.08 * hop).toFixed(4) + ')';
            dockBrowserIcon.style.boxShadow = '0 10px 28px rgba(86, 182, 194, ' + (0.45 * hop + 0.2).toFixed(2) + ')';
            dockBrowserDot.style.opacity = String(clamp01(b * 2.5));
            appWindow.style.transform = 'translateY(-14px) scale(0.97)';
            browserWindow.style.opacity = '0';
          } else if (progress <= 0.86) {
            const u = (progress - 0.46) / 0.40;
            const eu = easeOutCubic(u);
            const eb = easeOutBackSoft(u);
            macosDock.style.opacity = '1';
            macosDock.style.transform = 'translateX(-50%) translateY(0px)';
            dockBrowserDot.style.opacity = '1';
            dockBrowserIcon.style.transform = 'scale(' + (1 - 0.06 * Math.sin(u * Math.PI)).toFixed(4) + ')';
            appWindow.style.opacity = String(1 - eu);
            appWindow.style.transform = 'translateY(-14px) scale(' + (0.97 - 0.09 * eu).toFixed(4) + ')';
            appWindow.style.filter = 'blur(' + (4 * eu).toFixed(2) + 'px)';
            const scaleX = 0.08 + 0.92 * eb;
            const scaleY = 0.06 + 0.94 * eb;
            browserWindow.style.opacity = String(clamp01(u / 0.22));
            browserWindow.style.transform = 'scale(' + scaleX.toFixed(4) + ', ' + scaleY.toFixed(4) + ')';
            const tabP = clamp01((u - 0.30) / 0.45);
            const et = easeOutBackSoft(tabP);
            browserTab.style.opacity = String(clamp01(tabP * 2));
            browserTab.style.transform = 'translateX(' + (-18 * (1 - easeOutCubic(tabP))).toFixed(2) + 'px) scaleX(' + (0.35 + 0.65 * et).toFixed(4) + ')';
            browserUrlCenter.style.opacity = String(clamp01((u - 0.25) / 0.40));
            webImgB.style.opacity = String(clamp01((u - 0.15) / 0.45));
          } else {
            const d = easeOutCubic((progress - 0.86) / 0.14);
            appWindow.style.opacity = '0';
            browserWindow.style.opacity = '1';
            browserWindow.style.transform = 'none';
            browserTab.style.opacity = '1';
            browserTab.style.transform = 'none';
            browserUrlCenter.style.opacity = '1';
            macosDock.style.opacity = String(1 - d);
            macosDock.style.transform = 'translateX(-50%) translateY(' + (110 * d).toFixed(2) + 'px)';
          }
          clearView();
          return;
        }

        if (inScene.surface === 'webui-mobile' && outScene.surface !== 'webui-mobile') {
          resetLayers();
          if (outScene.surface === 'webui-desktop') {
            appWindow.style.opacity = '0';
            hideSlot('A');
            await drawSlot('B', outScene, outFrame, timeSec, 1);
            browserWindow.style.opacity = String(1 - 0.84 * alpha);
            browserWindow.style.transform = 'translateX(' + (-76 * alpha).toFixed(2) + 'px) scale(' + (1 - 0.10 * alpha).toFixed(4) + ')';
            browserWindow.style.filter = 'blur(' + (5 * alpha).toFixed(2) + 'px)';
            updateBrowserChrome(outScene);
          } else {
            await drawSlot('A', outScene, outFrame, timeSec, 1);
            hideSlot('B');
            appWindow.style.opacity = String(1 - 0.84 * alpha);
            appWindow.style.transform = 'scale(' + (1 - 0.10 * alpha).toFixed(4) + ')';
            appWindow.style.filter = 'blur(' + (5 * alpha).toFixed(2) + 'px)';
            titlebarCenter.textContent = DATA.title;
            titlebarPill.textContent = titlebarLabel(outScene.badge);
          }
          const snap = snapshotOf(inScene, 0);
          if (snap && snap.url) await setImgSrc(mobileImg, snap.url);
          updateMobileChrome(inScene);
          mobileLayer.style.opacity = '1';
          mobileCopy.style.opacity = String(alpha);
          mobileCopy.style.transform = 'translateX(' + (-28 * (1 - alpha)).toFixed(2) + 'px)';
          const phoneScale = 0.84 + 0.16 * easeOutBackSoft(progress);
          const phoneY = 72 * (1 - alpha);
          phoneFrame.style.opacity = String(clamp01(progress / 0.42));
          phoneFrame.style.transform = 'translateY(' + phoneY.toFixed(2) + 'px) scale(' + phoneScale.toFixed(4) + ')';
          if (alpha < 0.5) applyView(outScene, outFrame);
          else applyView(inScene, 0);
          setCaption(outScene.surface === 'webui-mobile' ? '' : outScene.caption, outScene.surface === 'webui-mobile' ? 0 : 1 - alpha);
          return;
        }

        resetLayers();
        if (outScene.surface === 'webui-desktop' && inScene.surface === 'webui-desktop') {
          appWindow.style.opacity = '0';
          browserWindow.style.opacity = '1';
          await drawSlot('A', outScene, outFrame, timeSec, 1);
          await drawSlot('B', inScene, 0, timeSec, alpha);
          updateBrowserChrome(alpha < 0.5 ? outScene : inScene);
        } else {
          await drawSlot('A', outScene, outFrame, timeSec, 1);
          await drawSlot('B', inScene, 0, timeSec, alpha);
          const activeScene = alpha < 0.5 ? outScene : inScene;
          titlebarCenter.textContent = DATA.title;
          titlebarPill.style.opacity = '1';
          titlebarPill.textContent = titlebarLabel(activeScene.badge);
        }
        setCaption(alpha < 0.5 ? outScene.caption : inScene.caption, 1);
        if (alpha < 0.5) applyView(outScene, outFrame);
        else applyView(inScene, 0);
        return;
      }

      if (DATA.evalCard) {
        resetLayers();
        if (outScene.surface === 'webui-desktop') {
          browserWindow.style.opacity = String(1 - alpha);
          await drawSlot('A', outScene, outFrame, timeSec, 1);
          updateBrowserChrome(outScene);
        } else {
          await drawSlot('A', outScene, outFrame, timeSec, 1);
        }
        hideSlot('B');
        if (alpha < 0.5) applyView(outScene, outFrame);
        else clearView();
        outroLayer.style.opacity = '0';
        setEvalOpacity(alpha);
        setCaption(outScene.surface === 'webui-mobile' ? '' : outScene.caption, outScene.surface === 'webui-mobile' ? 0 : 1 - alpha);
        applyEvalReveal(alpha * 0.14);
        titlebarCenter.textContent = DATA.title;
        titlebarPill.style.opacity = '1';
        titlebarPill.textContent = titlebarLabel(alpha < 0.5 ? outScene.badge : DATA.evalCard.badge);
        return;
      }

      if (outScene.surface === 'webui-mobile') {
        resetLayers();
        const bgScene = findLastDesktopScene(i - 1);
        if (bgScene && bgScene.surface === 'webui-desktop') {
          await drawSlot('B', bgScene, bgScene.frames - 1, timeSec, 1);
          updateBrowserChrome(bgScene);
          browserWindow.style.opacity = String(0.16 * (1 - alpha));
          browserWindow.style.transform = 'translateX(-76px) scale(0.90)';
          browserWindow.style.filter = 'blur(5px)';
        }
        hideSlot('A');
        const snap = snapshotOf(outScene, outFrame);
        if (snap && snap.url) await setImgSrc(mobileImg, snap.url);
        updateMobileChrome(outScene);
        mobileLayer.style.opacity = String(1 - alpha);
        mobileLayer.style.transform = 'translateY(' + (-16 * alpha).toFixed(2) + 'px)';
        const winScale = 0.94 + 0.06 * alpha;
        appWindow.style.opacity = String(alpha);
        appWindow.style.transform = 'scale(' + winScale.toFixed(4) + ')';
        if (alpha < 0.5) applyView(outScene, outFrame);
        else clearView();
        outroLayer.style.opacity = '1';
        setCaption('', 0);
        titlebarCenter.textContent = DATA.title;
        titlebarPill.style.opacity = '0';
        renderMascotCanvas(false);
        applyOutroReveal(alpha * 0.14);
        copyBtn.style.transform = 'scale(1)';
        copyBtn.className = 'copy-btn';
        copyBtn.innerHTML = COPY_SVG;
        return;
      }

      resetLayers();
      if (outScene.surface === 'webui-desktop') {
        await drawSlot('B', outScene, outFrame, timeSec, 1);
        browserWindow.style.opacity = String(1 - alpha);
        updateBrowserChrome(outScene);
        hideSlot('A');
      } else {
        await drawSlot('A', outScene, outFrame, timeSec, 1);
        hideSlot('B');
      }
      if (alpha < 0.5) applyView(outScene, outFrame);
      else clearView();
      outroLayer.style.opacity = String(alpha);
      setCaption(outScene.caption, 1 - alpha);
      titlebarCenter.textContent = DATA.title;
      titlebarPill.style.opacity = String(1 - alpha);
      renderMascotCanvas(false);
      applyOutroReveal(alpha * 0.14);
      copyBtn.style.transform = 'scale(1)';
      copyBtn.className = 'copy-btn';
      copyBtn.innerHTML = COPY_SVG;
      return;
    }
  }

  if (DATA.evalCard && frameIndex >= evalStart && frameIndex < outroStart) {
    const evalSec = (frameIndex - evalStart) / DATA.fps;
    clearView();
    resetLayers();
    hideSlot('A');
    hideSlot('B');
    outroLayer.style.opacity = '0';
    setEvalOpacity(1);
    setCaption('', 0);
    applyEvalReveal(0.14 + evalSec);
    titlebarCenter.textContent = DATA.title;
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
    outroLayer.style.opacity = '0';
    setEvalOpacity(0);

    if (scene.surface === 'webui-mobile') {
      resetLayers();
      const bgScene = findLastDesktopScene(sceneIdx - 1);
      if (bgScene && bgScene.surface === 'webui-desktop') {
        appWindow.style.opacity = '0';
        hideSlot('A');
        await drawSlot('B', bgScene, bgScene.frames - 1, timeSec, 1);
        browserWindow.style.opacity = '0.16';
        browserWindow.style.transform = 'translateX(-76px) scale(0.90)';
        browserWindow.style.filter = 'blur(5px)';
        updateBrowserChrome(bgScene);
      } else if (bgScene) {
        await drawSlot('A', bgScene, bgScene.frames - 1, timeSec, 1);
        hideSlot('B');
        appWindow.style.opacity = '0.16';
        appWindow.style.transform = 'scale(0.92)';
        appWindow.style.filter = 'blur(5px)';
        titlebarCenter.textContent = DATA.title;
      } else {
        appWindow.style.opacity = '0';
        hideSlot('A');
        hideSlot('B');
      }
      const snap = snapshotOf(scene, localFrame);
      if (snap && snap.url) await setImgSrc(mobileImg, snap.url);
      updateMobileChrome(scene);
      mobileLayer.style.opacity = '1';
      setCaption('', 0);
      applyView(scene, localFrame);
      return;
    }

    if (scene.surface === 'webui-desktop') {
      resetLayers();
      appWindow.style.opacity = '0';
      hideSlot('A');
      await drawSlot('B', scene, localFrame, timeSec, 1);
      browserWindow.style.opacity = '1';
      setCaption(scene.caption, 1);
      updateBrowserChrome(scene);
      applyView(scene, localFrame);
      return;
    }

    resetLayers();
    await drawSlot('A', scene, localFrame, timeSec, 1);
    hideSlot('B');
    setCaption(scene.caption, 1);
    applyView(scene, localFrame);
    titlebarCenter.textContent = DATA.title;
    titlebarPill.style.opacity = '1';
    titlebarPill.textContent = titlebarLabel(scene.badge);
    return;
  }

  const outroSec = (frameIndex - outroStart) / DATA.fps;
  clearView();
  resetLayers();
  hideSlot('A');
  hideSlot('B');
  setEvalOpacity(0);
  setCaption('', 0);
  outroLayer.style.opacity = '1';
  titlebarCenter.textContent = DATA.title;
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

void window.__renderFrame(0);
</script>
</body>
</html>`;
};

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
      '--use-mock-keychain',
      '--password-store=basic',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-sync',
      '--disable-extensions',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--force-color-profile=srgb',
      '--remote-debugging-port=0',
      `--window-size=${VIDEO_WIDTH},${VIDEO_HEIGHT}`,
      '--hide-scrollbars',
      `--user-data-dir=${chromeProfile}`,
      'about:blank',
    ],
    {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: chromeProfile,
        TMPDIR: chromeProfile,
      },
    },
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
        '-vf',
        'scale=in_range=full:out_range=tv:out_color_matrix=bt709',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-color_range',
        'tv',
        '-colorspace',
        'bt709',
        '-color_primaries',
        'bt709',
        '-color_trc',
        'iec61966-2-1',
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
        awaitPromise: true,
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
