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

const FIRST_SCENE_FRAMES = 165; // 5.5s
const OTHER_SCENE_FRAMES = 150; // 5.0s
const OUTRO_FRAMES = 105; // 3.5s
const XFADE_FRAMES = 8; // ~0.27s smooth ease-out blend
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

export const buildCompositorHtml = (plan: DemoPlan, recording: DemoRecording): string => {
  const sceneDurations = recording.scenes.map((_, index) => (index === 0 ? FIRST_SCENE_FRAMES : OTHER_SCENE_FRAMES));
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
    sceneDurations,
    outroFrames: OUTRO_FRAMES,
    xfadeFrames: XFADE_FRAMES,
    fps: VIDEO_FPS,
  }).replaceAll('</script>', '<\\/script>');

  const featureLine = escapeHtml(plan.highlights.join('  ·  '));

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
  }
  .app-window {
    position: absolute;
    left: 76px;
    top: 46px;
    width: 1768px;
    height: 988px;
    border-radius: 16px;
    background: #0d1016;
    border: 1px solid #1c222e;
    box-shadow: 0 0 0 1px #12161f;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .titlebar {
    position: relative;
    height: 50px;
    flex-shrink: 0;
    border-bottom: 1px solid #1c222e;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 23px;
    background: #0d1016;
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
    background: #141f2e;
    border: 1px solid #253042;
    border-radius: 8px;
    padding: 5px 12px;
    z-index: 1;
  }
  .window-content {
    position: relative;
    flex: 1;
    overflow: hidden;
    background: #0d1016;
  }
  .term-layer {
    position: absolute;
    inset: 0;
    padding: 24px 54px;
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 22.8px;
    line-height: 26px;
    color: #e6edf3;
    white-space: pre;
    overflow: hidden;
  }
  .term-row {
    height: 26px;
    white-space: pre;
  }
  .outro-layer {
    position: absolute;
    inset: 0;
    background: #0d1016;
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
    background: #10151e;
    border: 2px solid #2b3648;
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 34px;
  }
  .mascot-art {
    font-family: "JetBrainsMono Nerd Font", "SF Mono", Menlo, monospace;
    font-size: 21px;
    line-height: 23px;
    white-space: pre;
    color: #7cc4fa;
  }
  .art-amber { color: #e8a868; }
  .art-face { color: #f0f4f8; font-weight: 700; }
  .art-cyan { color: #7cc4fa; }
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
    background: #10151e;
    border: 2px solid #2e3b50;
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
    background: #151c28;
    border: 1px solid #3a465c;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .copy-btn.copied {
    background: #142c1e;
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
        <div class="term-layer" id="term-a"></div>
        <div class="term-layer" id="term-b" style="opacity:0"></div>

        <div class="outro-layer" id="outro-layer">
          <div class="mascot-card">
            <div class="mascot-art" id="mascot-art"></div>
          </div>
          <div class="outro-title">MomongaCode v${escapeHtml(plan.version)}</div>
          <div class="outro-sub">${escapeHtml(plan.subtitle)}</div>
          <div class="outro-feat">${featureLine}</div>
          <div class="install-box">
            <span class="install-cmd">${escapeHtml(plan.installCommand)}</span>
            <div class="copy-btn" id="copy-btn"></div>
          </div>
          <div class="outro-url">${escapeHtml(plan.websiteUrl)}</div>
        </div>
      </div>
    </div>
  </div>

<script>
const DATA = ${payloadJson};
const termA = document.getElementById('term-a');
const termB = document.getElementById('term-b');
const outroLayer = document.getElementById('outro-layer');
const titlebarPill = document.getElementById('titlebar-pill');
const mascotArt = document.getElementById('mascot-art');
const copyBtn = document.getElementById('copy-btn');

const COPY_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="9" y="5" width="10" height="10" rx="2" stroke="#b3becd" stroke-width="1.8"/><rect x="5" y="9" width="10" height="10" rx="2" fill="#151c28" stroke="#b3becd" stroke-width="1.8"/></svg>';
const CHECK_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 13l4 4L19 7" stroke="#7ee787" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp01(t), 3);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const renderSnapshotTo = (el, snap) => {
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
        const tmp = fg || '#e6edf3';
        fg = bg || '#0d1016';
        bg = tmp;
      }
      if (fg) styles.push('color:' + fg);
      if (bg) styles.push('background:' + bg);
      if (sp.bold) styles.push('font-weight:700');
      if (sp.dim) styles.push('opacity:0.65');
      if (sp.italic) styles.push('font-style:italic');
      if (sp.underline) styles.push('text-decoration:underline');
      if (styles.length === 0) html += esc(sp.text);
      else html += '<span style="' + styles.join(';') + '">' + esc(sp.text) + '</span>';
    }
    rows.push('<div class="term-row">' + (html || ' ') + '</div>');
  }
  el.innerHTML = rows.join('');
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

const renderMascot = (swing) => {
  const tail = swing
    ? '     <span class="art-amber">╭─╯</span>'
    : '       <span class="art-amber">╰─╮</span>';
  mascotArt.innerHTML = [
    '     <span class="art-amber">∩   ∩</span>',
    '<span class="art-cyan">╭────</span><span class="art-amber">(</span><span class="art-face">•ᴥ•</span><span class="art-amber">)</span><span class="art-cyan">────╮</span>',
    '<span class="art-cyan">╰╮░░░░░░░░░░░╭╯</span>',
    '<span class="art-cyan"> ╰─╮░░░░░░░╭─╯</span>',
    '<span class="art-cyan">   ╰─╮░░░╭─╯</span>',
    '<span class="art-cyan">     ╰─</span><span class="art-amber">┬</span><span class="art-cyan">─╯</span>',
    tail,
  ].join('\\n');
};

const sceneStarts = [];
let cursorFrame = 0;
for (let i = 0; i < DATA.sceneDurations.length; i += 1) {
  sceneStarts.push(cursorFrame);
  cursorFrame += DATA.sceneDurations[i];
}
const outroStart = cursorFrame;
window.__totalFrames = cursorFrame + DATA.outroFrames;

window.__renderFrame = (frameIndex) => {
  const half = DATA.xfadeFrames / 2;

  // Check transitions between scenes or into Outro
  for (let i = 0; i < DATA.sceneDurations.length; i += 1) {
    const boundary = sceneStarts[i] + DATA.sceneDurations[i];
    if (frameIndex >= boundary - half && frameIndex <= boundary + half) {
      const alpha = easeOutCubic((frameIndex - (boundary - half)) / DATA.xfadeFrames);
      const outScene = DATA.scenes[i];
      const outSnap = snapshotForProgress(outScene, 1);
      renderSnapshotTo(termA, outSnap);
      termA.style.opacity = '1';

      if (i + 1 < DATA.scenes.length) {
        const inScene = DATA.scenes[i + 1];
        renderSnapshotTo(termB, snapshotForProgress(inScene, 0));
        termB.style.opacity = String(alpha);
        outroLayer.style.opacity = '0';
        const activeScene = alpha < 0.5 ? outScene : inScene;
        titlebarPill.style.opacity = '1';
        titlebarPill.textContent = activeScene.spec.badge + '  ·  v' + DATA.version;
      } else {
        termB.style.opacity = '0';
        outroLayer.style.opacity = String(alpha);
        titlebarPill.style.opacity = String(1 - alpha);
        renderMascot(false);
        copyBtn.className = 'copy-btn';
        copyBtn.innerHTML = COPY_SVG;
      }
      return;
    }
  }

  if (frameIndex < outroStart) {
    let sceneIdx = DATA.scenes.length - 1;
    for (let i = 0; i < DATA.scenes.length; i += 1) {
      if (frameIndex < sceneStarts[i] + DATA.sceneDurations[i]) {
        sceneIdx = i;
        break;
      }
    }
    const scene = DATA.scenes[sceneIdx];
    const localFrame = frameIndex - sceneStarts[sceneIdx];
    const progress = localFrame / Math.max(1, DATA.sceneDurations[sceneIdx] - 1);
    renderSnapshotTo(termA, snapshotForProgress(scene, Math.min(1, progress / 0.88)));
    termA.style.opacity = '1';
    termB.style.opacity = '0';
    outroLayer.style.opacity = '0';
    titlebarPill.style.opacity = '1';
    titlebarPill.textContent = scene.spec.badge + '  ·  v' + DATA.version;
    return;
  }

  const outroSec = (frameIndex - outroStart) / DATA.fps;
  termA.style.opacity = '0';
  termB.style.opacity = '0';
  outroLayer.style.opacity = '1';
  titlebarPill.style.opacity = '0';
  renderMascot(Math.floor(outroSec / 0.35) % 2 === 1);
  if (outroSec >= 1.5) {
    copyBtn.className = 'copy-btn copied';
    copyBtn.innerHTML = CHECK_SVG;
  } else {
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
