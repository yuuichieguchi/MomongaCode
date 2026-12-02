import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { DemoPlan } from './plan.ts';
import type { DemoRecording } from './recorder.ts';

const execFileAsync = promisify(execFile);

export const VIDEO_WIDTH = 1920;
export const VIDEO_HEIGHT = 1080;
export const VIDEO_FPS = 30;
export const GIF_WIDTH = 960;
export const GIF_HEIGHT = 540;
export const GIF_FPS = 15;

const INTRO_FRAMES = 105; // 3.5s
const SCENE_FRAMES = 195; // 6.5s per scene
const OUTRO_FRAMES = 105; // 3.5s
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

export const buildCompositorHtml = (plan: DemoPlan, recording: DemoRecording): string => {
  const payloadJson = JSON.stringify({
    version: plan.version,
    lang: plan.lang,
    title: plan.title,
    subtitle: plan.subtitle,
    highlights: plan.highlights,
    installCommand: plan.installCommand,
    launchCommand: plan.launchCommand,
    websiteUrl: plan.websiteUrl,
    cols: recording.cols,
    rows: recording.rows,
    scenes: recording.scenes,
    introFrames: INTRO_FRAMES,
    sceneFrames: SCENE_FRAMES,
    outroFrames: OUTRO_FRAMES,
  }).replaceAll('</script>', '<\\/script>');

  const highlightPills = plan.highlights
    .map((item, idx) => `<div class="pill" data-pill="${idx}"><span class="pill-dot"></span><span>${escapeHtml(item)}</span></div>`)
    .join('');

  return `<!doctype html>
<html lang="${plan.lang}">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${VIDEO_WIDTH}px;
    height: ${VIDEO_HEIGHT}px;
    overflow: hidden;
    background: #070913;
    color: #eef2ff;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Hiragino Sans", "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: relative;
    width: 1920px;
    height: 1080px;
    overflow: hidden;
    background:
      radial-gradient(1200px 700px at 18% 15%, rgba(99, 102, 241, 0.24), transparent 65%),
      radial-gradient(1000px 650px at 85% 82%, rgba(45, 212, 191, 0.16), transparent 65%),
      linear-gradient(155deg, #070913 0%, #0d1226 52%, #090d1c 100%);
  }
  .grid-overlay {
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(148, 163, 184, 0.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.05) 1px, transparent 1px);
    background-size: 48px 48px;
    mask-image: radial-gradient(circle at center, black 45%, transparent 95%);
  }
  .layer {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    opacity: 0;
    pointer-events: none;
  }
  /* Intro */
  .intro-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    max-width: 1420px;
    padding: 0 64px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: 24px;
    margin-bottom: 24px;
  }
  .mascot {
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 46px;
    font-weight: 700;
    color: #5eead4;
    background: rgba(94, 234, 212, 0.09);
    border: 1px solid rgba(94, 234, 212, 0.35);
    border-radius: 20px;
    padding: 14px 24px;
    box-shadow: 0 0 40px rgba(45, 212, 191, 0.18);
  }
  .brand-title {
    font-size: 92px;
    font-weight: 800;
    letter-spacing: -0.03em;
    background: linear-gradient(180deg, #ffffff 15%, #cbd5e1 100%);
    -webkit-background-clip: text;
    color: transparent;
  }
  .version-badge {
    font-family: "SF Mono", Menlo, Monaco, monospace;
    font-size: 30px;
    font-weight: 700;
    color: #c7d2fe;
    background: rgba(99, 102, 241, 0.22);
    border: 1px solid rgba(129, 140, 248, 0.5);
    padding: 10px 22px;
    border-radius: 999px;
    box-shadow: 0 0 36px rgba(99, 102, 241, 0.28);
  }
  .subtitle {
    font-size: 32px;
    line-height: 1.45;
    color: #94a3b8;
    margin-bottom: 44px;
    max-width: 1180px;
  }
  .pills {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 18px;
  }
  .pill {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 24px;
    font-weight: 600;
    color: #e2e8f0;
    background: rgba(15, 23, 42, 0.78);
    border: 1px solid rgba(148, 163, 184, 0.24);
    border-radius: 14px;
    padding: 14px 24px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    opacity: 0;
    transform: translateY(18px);
  }
  .pill-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #5eead4;
    box-shadow: 0 0 12px #5eead4;
  }

  /* Terminal Scene */
  .scene-layer {
    justify-content: flex-start;
    padding: 46px 90px 44px;
  }
  .scene-header {
    width: 100%;
    max-width: 1680px;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    margin-bottom: 24px;
  }
  .scene-meta {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .scene-badge {
    display: inline-flex;
    align-self: flex-start;
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: #5eead4;
    background: rgba(45, 212, 191, 0.12);
    border: 1px solid rgba(94, 234, 212, 0.32);
    padding: 6px 14px;
    border-radius: 999px;
  }
  .scene-title {
    font-size: 40px;
    font-weight: 750;
    letter-spacing: -0.02em;
    color: #f8fafc;
  }
  .scene-caption {
    font-size: 22px;
    color: #94a3b8;
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
  }
  .version-chip-top {
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 20px;
    font-weight: 700;
    color: #a5b4fc;
    background: rgba(99, 102, 241, 0.16);
    border: 1px solid rgba(129, 140, 248, 0.35);
    padding: 8px 16px;
    border-radius: 10px;
  }
  .terminal-viewport {
    width: 1680px;
    height: 820px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: visible;
  }
  .terminal-window {
    width: 1340px;
    height: 816px;
    background: #141622;
    border: 1px solid rgba(148, 163, 184, 0.24);
    border-radius: 18px;
    box-shadow:
      0 30px 90px rgba(0, 0, 0, 0.65),
      0 0 0 1px rgba(255, 255, 255, 0.04) inset;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transform-origin: center center;
    will-change: transform;
  }
  .chrome-bar {
    height: 44px;
    background: rgba(24, 29, 46, 0.96);
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    display: flex;
    align-items: center;
    padding: 0 18px;
    gap: 10px;
  }
  .traffic { width: 13px; height: 13px; border-radius: 50%; }
  .traffic.red { background: #ff5f56; }
  .traffic.yellow { background: #ffbd2e; }
  .traffic.green { background: #27c93f; }
  .chrome-title {
    margin-left: 12px;
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 16px;
    color: #94a3b8;
  }
  .term-body {
    flex: 1;
    padding: 16px 26px;
    font-family: "SF Mono", Menlo, Monaco, "JetBrains Mono", Consolas, monospace;
    font-size: 18px;
    line-height: 21.5px;
    color: #e2e8f0;
    white-space: pre;
    overflow: hidden;
  }
  .term-row {
    height: 21.5px;
    white-space: pre;
  }

  /* Outro */
  .outro-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 26px;
  }
  .outro-title {
    font-size: 76px;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #f8fafc;
  }
  .install-box {
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 28px;
    color: #5eead4;
    background: rgba(15, 23, 42, 0.92);
    border: 1px solid rgba(94, 234, 212, 0.38);
    border-radius: 16px;
    padding: 22px 36px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
  }
  .install-sub {
    font-family: "SF Mono", Menlo, Monaco, Consolas, monospace;
    font-size: 24px;
    color: #cbd5e1;
  }
  .outro-url {
    font-size: 26px;
    font-weight: 600;
    color: #a5b4fc;
  }
</style>
</head>
<body>
  <div class="stage">
    <div class="grid-overlay"></div>

    <div class="layer" id="intro-layer">
      <div class="intro-card">
        <div class="brand-row">
          <div class="mascot">(•ᴥ•)</div>
          <div class="brand-title">${escapeHtml(plan.title)}</div>
          <div class="version-badge">v${escapeHtml(plan.version)}</div>
        </div>
        <div class="subtitle">${escapeHtml(plan.subtitle)}</div>
        <div class="pills">${highlightPills}</div>
      </div>
    </div>

    <div class="layer scene-layer" id="scene-layer">
      <div class="scene-header">
        <div class="scene-meta">
          <div class="scene-badge" id="scene-badge"></div>
          <div class="scene-title" id="scene-title"></div>
          <div class="scene-caption" id="scene-caption"></div>
        </div>
        <div class="version-chip-top">MomongaCode v${escapeHtml(plan.version)}</div>
      </div>
      <div class="terminal-viewport">
        <div class="terminal-window" id="terminal-window">
          <div class="chrome-bar">
            <span class="traffic red"></span>
            <span class="traffic yellow"></span>
            <span class="traffic green"></span>
            <span class="chrome-title">momonga — verified terminal session</span>
          </div>
          <div class="term-body" id="term-body"></div>
        </div>
      </div>
    </div>

    <div class="layer" id="outro-layer">
      <div class="outro-card">
        <div class="brand-row">
          <div class="mascot">(•ᴥ•)</div>
          <div class="outro-title">MomongaCode v${escapeHtml(plan.version)}</div>
        </div>
        <div class="install-box">$ ${escapeHtml(plan.installCommand)}</div>
        <div class="install-sub">$ ${escapeHtml(plan.launchCommand)}</div>
        <div class="outro-url">${escapeHtml(plan.websiteUrl)}</div>
      </div>
    </div>
  </div>

<script>
const DATA = ${payloadJson};
const introLayer = document.getElementById('intro-layer');
const sceneLayer = document.getElementById('scene-layer');
const outroLayer = document.getElementById('outro-layer');
const sceneBadge = document.getElementById('scene-badge');
const sceneTitle = document.getElementById('scene-title');
const sceneCaption = document.getElementById('scene-caption');
const terminalWindow = document.getElementById('terminal-window');
const termBody = document.getElementById('term-body');
const pills = Array.from(document.querySelectorAll('.pill'));

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const easeInOutCubic = (t) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const renderSnapshot = (snap) => {
  const rows = [];
  for (let r = 0; r < DATA.rows; r += 1) {
    const spans = snap.lines[r] || [];
    let html = '';
    for (let i = 0; i < spans.length; i += 1) {
      const sp = spans[i];
      const styles = [];
      let fg = sp.fg;
      let bg = sp.bg;
      if (sp.inverse) {
        const tmp = fg || '#e2e8f0';
        fg = bg || '#0e111c';
        bg = tmp;
      }
      if (fg) styles.push('color:' + fg);
      if (bg) styles.push('background:' + bg);
      if (sp.bold) styles.push('font-weight:700');
      if (sp.dim) styles.push('opacity:0.65');
      if (sp.italic) styles.push('font-style:italic');
      if (sp.underline) styles.push('text-decoration:underline');
      if (styles.length === 0) {
        html += esc(sp.text);
      } else {
        html += '<span style="' + styles.join(';') + '">' + esc(sp.text) + '</span>';
      }
    }
    rows.push('<div class="term-row">' + (html || ' ') + '</div>');
  }
  termBody.innerHTML = rows.join('');
};

const snapshotForProgress = (scene, progress01) => {
  const snaps = scene.snapshots;
  if (!snaps || snaps.length === 0) return { lines: [], cursor: { x: 0, y: 0 } };
  const targetMs = clamp01(progress01) * Math.max(1, scene.endedAtMs);
  let chosen = snaps[0];
  for (let i = 0; i < snaps.length; i += 1) {
    if (snaps[i].tMs <= targetMs) chosen = snaps[i];
    else break;
  }
  return chosen;
};

window.__totalFrames = DATA.introFrames + DATA.scenes.length * DATA.sceneFrames + DATA.outroFrames;

window.__renderFrame = (frameIndex) => {
  const introEnd = DATA.introFrames;
  const scenesEnd = introEnd + DATA.scenes.length * DATA.sceneFrames;

  introLayer.style.opacity = '0';
  sceneLayer.style.opacity = '0';
  outroLayer.style.opacity = '0';

  if (frameIndex < introEnd) {
    const t = frameIndex / DATA.introFrames;
    const fadeIn = easeOutCubic(frameIndex / 14);
    const fadeOut = frameIndex > introEnd - 12 ? clamp01((introEnd - frameIndex) / 12) : 1;
    introLayer.style.opacity = String(fadeIn * fadeOut);
    pills.forEach((pill, idx) => {
      const p = easeOutCubic((frameIndex - (18 + idx * 10)) / 18);
      pill.style.opacity = String(p);
      pill.style.transform = 'translateY(' + ((1 - p) * 20).toFixed(2) + 'px)';
    });
    return;
  }

  if (frameIndex < scenesEnd) {
    const local = frameIndex - introEnd;
    const sceneIdx = Math.min(DATA.scenes.length - 1, Math.floor(local / DATA.sceneFrames));
    const sceneFrame = local - sceneIdx * DATA.sceneFrames;
    const scene = DATA.scenes[sceneIdx];
    const progress = sceneFrame / Math.max(1, DATA.sceneFrames - 1);

    const fadeIn = easeOutCubic(sceneFrame / 10);
    const fadeOut = sceneFrame > DATA.sceneFrames - 10 ? clamp01((DATA.sceneFrames - sceneFrame) / 10) : 1;
    sceneLayer.style.opacity = String(fadeIn * fadeOut);

    sceneBadge.textContent = scene.spec.badge;
    sceneTitle.textContent = scene.spec.title;
    sceneCaption.textContent = scene.spec.caption;

    const snap = snapshotForProgress(scene, Math.min(1, progress / 0.9));
    renderSnapshot(snap);

    const zoomStart = 0.35;
    const zoomEnd = 0.85;
    let zoom = 0;
    if (progress > zoomStart && progress < zoomEnd) {
      zoom = easeInOutCubic((progress - zoomStart) / 0.16);
    } else if (progress >= zoomEnd) {
      zoom = 1 - easeInOutCubic((progress - zoomEnd) / 0.12);
    }
    const scale = 1 + 0.035 * zoom;
    const shiftY = 0;
    terminalWindow.style.transform = 'scale(' + scale.toFixed(4) + ') translateY(' + shiftY.toFixed(2) + 'px)';
    return;
  }

  const outroFrame = frameIndex - scenesEnd;
  const fadeIn = easeOutCubic(outroFrame / 14);
  outroLayer.style.opacity = String(fadeIn);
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
        '18',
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
        `fps=${GIF_FPS},scale=${GIF_WIDTH}:${GIF_HEIGHT}:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3`,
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
